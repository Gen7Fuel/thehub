const { createHash } = require('node:crypto');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { createGunzip } = require('node:zlib');
const { BlobServiceClient } = require('@azure/storage-blob');

const DAY_MS = 24 * 60 * 60 * 1000;
const MIB = 1024 * 1024;
const MAX_ARCHIVE_DAYS = 7;
const MAX_MANIFESTS = 64;
const MAX_LISTED_BLOBS = 256;
const MAX_RECORDS = 100_000;
const MAX_COMPRESSED_BYTES = 32 * MIB;
const MAX_EXPANDED_BYTES = 128 * MIB;
const MAX_RECORD_BYTES = 4 * MIB;
const MAX_MANIFEST_BYTES = 16 * 1024;
const MAX_CONCURRENT_SCANS = 2;
const SCAN_TIMEOUT_MS = 25_000;
const COLLECTIONS = new Map([['access', 'accesslogs'], ['change', 'changelogs']]);
const MANIFEST_SUFFIX = '.manifest.json';
const BATCH_ID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const UTF8 = new TextDecoder('utf-8', { fatal: true });
let activeScans = 0;

class HubLogArchiveError extends Error {
  constructor(statusCode, message, options) {
    super(message, options);
    this.name = 'HubLogArchiveError';
    this.statusCode = statusCode;
  }
}

const badArchive = cause => new HubLogArchiveError(502, 'An archived log batch is missing or failed verification.', { cause });
const scanTooLarge = () => new HubLogArchiveError(422, 'This archive range is too large to search. Choose fewer UTC dates.');

function archiveContainer() {
  const { AZURE_STORAGE_CONNECTION_STRING: connection, AZURE_CONTAINER: container } = process.env;
  if (!connection || !container) throw new HubLogArchiveError(503, 'Archived log storage is unavailable.');
  return BlobServiceClient.fromConnectionString(connection, { retryOptions: { maxTries: 2 } })
    .getContainerClient(container);
}

function parseJson(bytes) {
  try {
    return JSON.parse(UTF8.decode(bytes));
  } catch (error) {
    throw badArchive(error);
  }
}

async function readManifest(container, name, day, type, prefix, signal) {
  const batchPrefix = `${prefix}${type}-${day}-`;
  const batchId = name.slice(batchPrefix.length, -MANIFEST_SUFFIX.length);
  if (!name.startsWith(batchPrefix) || !BATCH_ID.test(batchId)) throw badArchive();

  const { readableStreamBody } = await container.getBlobClient(name).download(0, undefined, { abortSignal: signal });
  if (!readableStreamBody) throw badArchive();

  const chunks = [];
  let size = 0;
  await pipeline(readableStreamBody, async (source) => {
    for await (const chunk of source) {
      size += chunk.length;
      if (size > MAX_MANIFEST_BYTES) throw badArchive();
      chunks.push(chunk);
    }
  }, { signal });

  const manifest = parseJson(Buffer.concat(chunks, size));
  const dataBlob = `${batchPrefix}${batchId}.jsonl.gz`;
  const from = new Date(`${day}T00:00:00.000Z`);
  const to = new Date(from.getTime() + DAY_MS);
  if (manifest?.schemaVersion !== 1 || manifest.collection !== COLLECTIONS.get(type)
    || manifest.archiveDateUtc !== day || manifest.batchId !== batchId || manifest.dataBlob !== dataBlob
    || manifest.compression !== 'gzip' || manifest.format !== 'json-lines'
    || manifest.range?.fromInclusive !== from.toISOString() || manifest.range?.toExclusive !== to.toISOString()
    || !Number.isSafeInteger(manifest.contentLength) || manifest.contentLength <= 0
    || !Number.isSafeInteger(manifest.recordCount) || manifest.recordCount <= 0
    || typeof manifest.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(manifest.sha256)) throw badArchive();

  return manifest;
}

function checkRecord(record, day) {
  if (typeof record?._id !== 'string' || !/^[a-f0-9]{24}$/.test(record._id)
    || typeof record.createdAt !== 'string') throw badArchive();
  const timestamp = new Date(record.createdAt);
  if (!Number.isFinite(timestamp.getTime()) || timestamp.toISOString() !== record.createdAt
    || !record.createdAt.startsWith(`${day}T`)) throw badArchive();
}

async function readBatch(container, manifest, totals, seen, onRecord, signal) {
  if (totals.compressed + manifest.contentLength > MAX_COMPRESSED_BYTES
    || totals.records + manifest.recordCount > MAX_RECORDS) throw scanTooLarge();

  const { readableStreamBody } = await container.getBlobClient(manifest.dataBlob).download(0, undefined, { abortSignal: signal });
  if (!readableStreamBody) throw badArchive();

  const hash = createHash('sha256');
  let compressed = 0;
  let records = 0;
  const inspectCompressed = new Transform({
    transform(chunk, _encoding, callback) {
      compressed += chunk.length;
      if (compressed > manifest.contentLength) return callback(badArchive());
      hash.update(chunk);
      callback(null, chunk);
    },
  });

  await pipeline(readableStreamBody, inspectCompressed, createGunzip(), async (source) => {
    let parts = [];
    let lineBytes = 0;
    for await (const chunk of source) {
      totals.expanded += chunk.length;
      if (totals.expanded > MAX_EXPANDED_BYTES) throw scanTooLarge();

      for (let offset = 0; offset < chunk.length;) {
        const newline = chunk.indexOf(10, offset);
        const end = newline === -1 ? chunk.length : newline;
        lineBytes += end - offset;
        if (lineBytes > MAX_RECORD_BYTES) throw scanTooLarge();
        if (end > offset) parts.push(chunk.subarray(offset, end));
        offset = end + 1;
        if (newline === -1) break;

        signal.throwIfAborted();
        if (++records > manifest.recordCount) throw badArchive();
        const record = parseJson(parts.length === 1 ? parts[0] : Buffer.concat(parts, lineBytes));
        parts = [];
        lineBytes = 0;
        checkRecord(record, manifest.archiveDateUtc);
        if (!seen.has(record._id)) {
          seen.add(record._id);
          onRecord(record);
        }
      }
    }
    // The writer terminates every JSON line, including the final record.
    if (lineBytes !== 0) throw badArchive();
  }, { signal });

  if (compressed !== manifest.contentLength || records !== manifest.recordCount
    || hash.digest('hex') !== manifest.sha256) throw badArchive();
  totals.compressed += compressed;
  totals.records += records;
}

// onRecord receives candidates during streaming. Only return them to a client
// once the scan resolves and every batch has passed integrity verification.
async function scanArchivedHubLogs({ type, from, to, signal, onRecord, containerClient }) {
  const start = from instanceof Date ? from.getTime() : NaN;
  const end = to instanceof Date ? to.getTime() : NaN;
  if (!COLLECTIONS.has(type) || !Number.isFinite(start) || !Number.isFinite(end)
    || start % DAY_MS !== 0 || end % DAY_MS !== 0 || end < start || end - start >= MAX_ARCHIVE_DAYS * DAY_MS
    || !/^\d{4}-/.test(from.toISOString()) || !/^\d{4}-/.test(to.toISOString())) {
    throw new HubLogArchiveError(400, `Choose a valid range of up to ${MAX_ARCHIVE_DAYS} UTC dates.`);
  }
  signal?.throwIfAborted();
  if (activeScans >= MAX_CONCURRENT_SCANS) {
    throw new HubLogArchiveError(503, 'Archived logs are busy. Try again shortly.');
  }
  activeScans++;
  const timeout = AbortSignal.timeout(SCAN_TIMEOUT_MS);
  const scanSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;

  try {
    const container = containerClient || archiveContainer();
    const totals = { listed: 0, manifests: 0, records: 0, compressed: 0, expanded: 0 };
    const seen = new Set();
    const availableDays = [];
    for (let timestamp = start; timestamp <= end; timestamp += DAY_MS) {
      scanSignal.throwIfAborted();
      const day = new Date(timestamp).toISOString().slice(0, 10);
      const prefix = `hub/logs/${type}/${day.replace(/-/g, '/')}/`;
      const pages = container.listBlobsFlat({ prefix, abortSignal: scanSignal }).byPage({ maxPageSize: 64 });
      let hasArchive = false;
      for await (const page of pages) {
        for (const { name } of page.segment.blobItems) {
          scanSignal.throwIfAborted();
          if (++totals.listed > MAX_LISTED_BLOBS) throw scanTooLarge();
          if (!name.endsWith(MANIFEST_SUFFIX)) continue;
          if (++totals.manifests > MAX_MANIFESTS) throw scanTooLarge();
          const manifest = await readManifest(container, name, day, type, prefix, scanSignal);
          await readBatch(container, manifest, totals, seen, onRecord, scanSignal);
          hasArchive = true;
        }
      }
      if (hasArchive) availableDays.push(day);
    }
    scanSignal.throwIfAborted();
    return { availableDays };
  } catch (error) {
    signal?.throwIfAborted();
    if (timeout.aborted) throw new HubLogArchiveError(503, 'Archive search timed out. Choose fewer UTC dates.');
    if (error instanceof HubLogArchiveError) throw error;
    if (error?.statusCode === 404 || (typeof error?.code === 'string' && error.code.startsWith('Z_'))) throw badArchive(error);
    throw new HubLogArchiveError(503, 'Archived log storage is unavailable.', { cause: error });
  } finally {
    activeScans--;
  }
}

module.exports = { HubLogArchiveError, MAX_ARCHIVE_DAYS, scanArchivedHubLogs };
