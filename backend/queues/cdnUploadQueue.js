const { createWorker } = require('../runtime/workers');
const { cdnServiceUrl } = require('../utils/cdnService');
const { Queue } = require('bullmq')
const connection = require('../utils/redisClient')

const cdnUploadQueue = new Queue('cdnUploadQueue', {
  connection,
  defaultJobOptions: {
    removeOnComplete: {
      count: 20,
      age: 1800, // Keep completed jobs for 30 minutes
    },
    removeOnFail: {
      count: 100, // Keep up to 100 failed jobs
      age: 259200, // Keep failed jobs for 3 days (72 hours)
    },
  },
})

// Helper function to dynamically load the ESM BOLPhoto model
let _BOLPhoto
async function getBOLPhoto() {
  if (_BOLPhoto) return _BOLPhoto
  const mod = await import('../models/FuelRec.js')
  _BOLPhoto = mod.BOLPhoto || mod.default
  return _BOLPhoto
}

/**
 * Direct binary pipeline helper to upload stream/buffer to CDN container
 */
async function uploadToCdn(fileBuffer, originalName, mimeType = 'image/jpeg', convertToPng = false) {
  const formData = new FormData()
  // Re-construct Blob from Buffer in Node environment
  const fileBlob = new Blob([Buffer.from(fileBuffer)], { type: mimeType })
  formData.append('file', fileBlob, originalName)

  const response = await fetch(cdnServiceUrl(convertToPng ? 'upload-png' : 'upload'), {
    method: 'POST',
    body: formData,
    ...(convertToPng && { signal: AbortSignal.timeout(60000) }),
  })

  if (!response.ok) {
    throw new Error(`CDN server rejected upload with status: ${response.status}`)
  }

  const data = await response.json()
  // Extract filename returned by CDN (e.g. data.filename or parsed from data.url)
  return data.filename || data.fileName
}

const cdnUploadWorker = createWorker(
  'cdnUploadQueue',
  async (job) => {
    if (job.name === 'upload-file') {
      const { bufferBase64, originalName, mimeType, convertToPng, metadata } = job.data
      let { filename } = job.data
      if (!filename) {
        filename = await uploadToCdn(Buffer.from(bufferBase64, 'base64'), originalName, mimeType, convertToPng)
        if (!filename) throw new Error('CDN upload returned no filename.')
        await job.updateData({ metadata, filename })
      }
      // Other jobs on this shared queue can prune completed jobs sooner.
      await connection.set(receiptKey(job.id), JSON.stringify({ metadata, filename }), 'EX', 86400)
      return { filename }
    }

    const { recordId, originalName, buffer, mimeType } = job.data
    console.log(`🤖 [CDN Worker] Piping direct binary buffer to CDN for Record ID: ${recordId}`)

    // 1. Pipe binary buffer directly to CDN
    const finalFilename = await uploadToCdn(buffer, originalName, mimeType)

    if (!finalFilename) {
      throw new Error(`CDN upload returned invalid or empty filename.`)
    }

    // 2. Fetch Mongoose model dynamically
    const BOLPhoto = await getBOLPhoto()

    // 3. Update MongoDB document with the final CDN filename
    const updated = await BOLPhoto.findByIdAndUpdate(
      recordId,
      {
        $set: {
          filename: finalFilename,
          uploadStatus: 'completed',
        },
      },
      { new: true }
    )

    console.log(`🎉 [CDN Worker] Successfully attached CDN filename '${finalFilename}' to Record ${recordId}`)
    return updated
  },
  {
    connection,
    concurrency: 2,
    stalledInterval: 45000,
    maxStalledCount: 1,
  }
)

cdnUploadWorker?.on('failed', (job, err) => {
  console.error(`❌ [CDN Worker] Job ${job?.id} (${job?.name}) failed:`, err)
})

const receiptKey = id => cdnUploadQueue.toKey(`file-receipt:${id}`)

function enqueueFileUpload(buffer, { originalName, mimeType, convertToPng, ...metadata }, { jobId } = {}) {
  return cdnUploadQueue.add('upload-file', {
    metadata,
    originalName,
    mimeType,
    convertToPng,
    bufferBase64: buffer.toString('base64'),
  }, {
    jobId,
    attempts: 2,
    backoff: { type: 'fixed', delay: 2000 },
    removeOnComplete: true,
    removeOnFail: { age: 3600, count: 20 },
  })
}

async function getFileUpload(id) {
  if (typeof id !== 'string' || !/^(?:\d+|invoice-photo-[a-f0-9-]{36})$/.test(id)) return null
  const readReceipt = async () => {
    const receipt = await connection.get(receiptKey(id))
    return receipt ? { ...JSON.parse(receipt), status: 'ready' } : null
  }
  const receipt = await readReceipt()
  if (receipt) return receipt

  const job = await cdnUploadQueue.getJob(id)
  if (!job) return readReceipt()
  if (job.name !== 'upload-file') return null
  const state = await job.getState()
  if (state === 'completed' || state === 'unknown') return readReceipt()
  return { metadata: job.data.metadata, status: state === 'failed' ? 'failed' : 'uploading' }
}

module.exports = { cdnUploadQueue, cdnUploadWorker, enqueueFileUpload, getFileUpload }
