import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { gzipSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import reader from '../services/hubLogArchiveReader.js'

const { scanArchivedHubLogs } = reader
const firstDay = '2026-11-27'
const lastDay = '2026-11-29'
const midnight = day => new Date(`${day}T00:00:00.000Z`)

function row(day, number, overrides = {}) {
  return {
    _id: number.toString(16).padStart(24, '0'),
    createdAt: `${day}T12:34:56.789Z`,
    message: 'View café 🚴',
    ...overrides,
  }
}

function batch(day, rows, { type = 'access', serial = 1, manifest: overrides = {}, compress = gzipSync } = {}) {
  const batchId = `ab012345-6789-4abc-8def-${serial.toString().padStart(12, '0')}`
  const name = `hub/logs/${type}/${day.replace(/-/g, '/')}/${type}-${day}-${batchId}`
  const dataBlob = `${name}.jsonl.gz`
  const body = compress(Buffer.from(rows.map(record => `${JSON.stringify(record)}\n`).join('')))
  const manifest = {
    schemaVersion: 1,
    collection: type === 'access' ? 'accesslogs' : 'changelogs',
    archiveDateUtc: day,
    range: {
      fromInclusive: midnight(day).toISOString(),
      toExclusive: new Date(midnight(day).getTime() + 86_400_000).toISOString(),
    },
    recordCount: rows.length,
    contentLength: body.length,
    sha256: createHash('sha256').update(body).digest('hex'),
    compression: 'gzip',
    format: 'json-lines',
    batchId,
    dataBlob,
    ...overrides,
  }
  return [[`${name}.manifest.json`, Buffer.from(JSON.stringify(manifest))], [dataBlob, body]]
}

function fakeContainer(blobs = []) {
  const contents = new Map(blobs)
  return {
    listBlobsFlat: vi.fn(({ prefix }) => ({
      async *byPage() {
        const blobItems = [...contents.keys()].filter(name => name.startsWith(prefix)).sort().map(name => ({ name }))
        yield { segment: { blobItems } }
      },
    })),
    getBlobClient: vi.fn(name => ({
      async download() {
        if (!contents.has(name)) throw Object.assign(new Error('private fixture blob name'), { statusCode: 404 })
        const bytes = contents.get(name)
        return { readableStreamBody: Readable.from([bytes.subarray(0, 11), bytes.subarray(11)]) }
      },
    })),
  }
}

const scan = (containerClient, options = {}) => scanArchivedHubLogs({
  type: 'access', from: midnight(firstDay), to: midnight(lastDay), onRecord: () => {}, containerClient, ...options,
})

describe('Hub Logs Azure archive reader', () => {
  it('streams real gzip JSON lines across UTC days and deduplicates multiple batches', async () => {
    const first = row(firstDay, 1)
    const second = row(firstDay, 2, { message: '🚴'.repeat(5000) })
    const last = row(lastDay, 3)
    const unrelated = batch(firstDay, [first], { type: 'change' })
    const orphan = 'hub/logs/access/2026/11/28/access-2026-11-28-orphan.jsonl.gz'
    const container = fakeContainer([
      ...batch(firstDay, [first]), ...batch(firstDay, [first, second], { serial: 2 }),
      ...batch(lastDay, [last]), ...unrelated, [orphan, Buffer.alloc(0)],
    ])
    const onRecord = vi.fn()

    expect(await scan(container, { onRecord })).toEqual({ availableDays: [firstDay, lastDay] })
    expect(onRecord.mock.calls).toEqual([[first], [second], [last]])
    expect(container.listBlobsFlat.mock.calls.map(([{ prefix }]) => prefix)).toEqual([
      'hub/logs/access/2026/11/27/', 'hub/logs/access/2026/11/28/', 'hub/logs/access/2026/11/29/',
    ])
    expect(container.getBlobClient).toHaveBeenCalledTimes(6)
    expect(container.getBlobClient).not.toHaveBeenCalledWith(orphan)
  })

  it('returns an empty result for dates without manifests', async () => {
    const container = fakeContainer()
    expect(await scan(container, { type: 'change' })).toEqual({ availableDays: [] })
    expect(container.getBlobClient).not.toHaveBeenCalled()
  })

  it('rejects a manifest pointing to an unexpected blob before reading it', async () => {
    const container = fakeContainer(batch(firstDay, [row(firstDay, 1)], { manifest: { dataBlob: 'other/private.jsonl.gz' } }))
    await expect(scan(container)).rejects.toMatchObject({ statusCode: 502 })
    expect(container.getBlobClient).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['checksum', { sha256: 'a'.repeat(64) }],
    ['record count', { recordCount: 2 }],
    ['compressed length', { contentLength: 1 }],
  ])('rejects a mismatched %s', async (_name, manifest) => {
    const container = fakeContainer(batch(firstDay, [row(firstDay, 1)], { manifest }))
    await expect(scan(container)).rejects.toMatchObject({ statusCode: 502 })
  })

  it('rejects a manifest whose data blob is missing', async () => {
    const [manifest] = batch(firstDay, [row(firstDay, 1)])
    await expect(scan(fakeContainer([manifest]))).rejects.toMatchObject({ statusCode: 502 })
  })

  it('rejects truncated gzip even if the bytes match the manifest', async () => {
    const container = fakeContainer(batch(firstDay, [row(firstDay, 1)], { compress: bytes => gzipSync(bytes).subarray(0, -2) }))
    await expect(scan(container)).rejects.toMatchObject({ statusCode: 502 })
  })

  it.each([
    row(lastDay, 1),
    row(firstDay, 1, { _id: 'invalid-mongo-id' }),
    row(firstDay, 1, { createdAt: `${firstDay}T12:34:56.789+00:00` }),
  ])('rejects malformed or wrong-date records despite an intact batch', async (record) => {
    await expect(scan(fakeContainer(batch(firstDay, [record])))).rejects.toMatchObject({ statusCode: 502 })
  })

  it('enforces the UTC date bound before listing blobs', async () => {
    const container = fakeContainer()
    await expect(scan(container, { to: midnight('2026-12-04') })).rejects.toMatchObject({ statusCode: 400 })
    expect(container.listBlobsFlat).not.toHaveBeenCalled()
  })

  it('enforces the scan budget before downloading a large batch', async () => {
    const container = fakeContainer(batch(firstDay, [row(firstDay, 1)], { manifest: { recordCount: 100_001 } }))
    await expect(scan(container)).rejects.toMatchObject({ statusCode: 422 })
    expect(container.getBlobClient).toHaveBeenCalledTimes(1)
  })

  it('enforces the decoded line length cap on a highly compressed row', async () => {
    const container = fakeContainer(batch(firstDay, [row(firstDay, 1, { message: 'a'.repeat(4 * 1024 * 1024) })]))
    await expect(scan(container)).rejects.toMatchObject({ statusCode: 422 })
  })

  it('aborts an interrupted scan before accepting the next row', async () => {
    const controller = new AbortController()
    const reason = new Error('fixture disconnected')
    const onRecord = vi.fn(() => controller.abort(reason))
    const container = fakeContainer(batch(firstDay, [row(firstDay, 1), row(firstDay, 2)]))

    await expect(scan(container, { signal: controller.signal, onRecord })).rejects.toBe(reason)
    expect(onRecord).toHaveBeenCalledTimes(1)
  })

  it('limits concurrent scans and releases slots after completion', async () => {
    const { promise, resolve } = Promise.withResolvers()
    const container = { listBlobsFlat: () => ({ async *byPage() {
      await promise
      yield { segment: { blobItems: [] } }
    } }) }
    const scanning = [scan(container), scan(container)]
    try {
      await expect(scan(container)).rejects.toMatchObject({ statusCode: 503, message: expect.stringContaining('busy') })
    } finally {
      resolve()
      await Promise.all(scanning)
    }
    expect(await scan(container)).toEqual({ availableDays: [] })
  })
})
