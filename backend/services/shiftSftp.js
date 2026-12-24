const { createHash } = require('node:crypto')
const { readFile } = require('node:fs/promises')
const SftpClient = require('ssh2-sftp-client')
const Location = require('../models/Location')

const timeoutMs = 15000
const defaultBridge = 'http://24.50.55.130:5000'

class ShiftSftpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

const normalizeSite = (site) => String(site || '').trim().toUpperCase().replace(/\s+/g, '_')
const normalizeType = (type) => String(type).toLowerCase() === 'br' ? 'br' : 'sft'

async function locationDirectory(site) {
  const key = normalizeSite(site)
  if (!key) throw new ShiftSftpError(400, 'A site is required')
  const locations = await Location.find({}, 'site stationName INDNumber').maxTimeMS(timeoutMs).lean().catch(() => {
    throw new ShiftSftpError(502, 'Could not resolve the shift report site')
  })
  const matching = locations.filter((location) =>
    [location.site, location.stationName].some((name) => normalizeSite(name) === key))
  const folder = String(matching[0]?.INDNumber || '')
  if (matching.length !== 1 || !/^[a-zA-Z0-9_-]+$/.test(folder)) {
    throw new ShiftSftpError(400, 'Unknown or ambiguous shift report site')
  }
  return `/backoffice/${folder}`
}

async function directConfig() {
  const { SFTP_HOST: host, SFTP_PORT, SFTP_USERNAME: username, SFTP_PRIVATE_KEY_FILE, SFTP_HOST_KEY_SHA256 } = process.env
  const port = Number(SFTP_PORT)
  if (!host || !username || !SFTP_PRIVATE_KEY_FILE || !/^SHA256:[A-Za-z0-9+/]{43}$/.test(SFTP_HOST_KEY_SHA256 || '') ||
      !/^\d+$/.test(SFTP_PORT || '') || port < 1 || port > 65535) {
    throw new ShiftSftpError(503, 'Direct shift SFTP configuration is incomplete or invalid')
  }
  const privateKey = await readFile(SFTP_PRIVATE_KEY_FILE).catch(() => {
    throw new ShiftSftpError(503, 'Direct shift SFTP private key is unavailable')
  })
  if (privateKey.length === 0) {
    throw new ShiftSftpError(503, 'Direct shift SFTP private key is unavailable')
  }

  return {
    host,
    port,
    username,
    privateKey,
    readyTimeout: timeoutMs,
    hostVerifier: (key) => {
      const hash = createHash('sha256').update(key).digest('base64').replace(/=+$/, '')
      return `SHA256:${hash}` === SFTP_HOST_KEY_SHA256
    },
  }
}

async function directRequest(site, operation) {
  const config = await directConfig()
  const directory = await locationDirectory(site)
  const client = new SftpClient()
  let timer
  let timedOut = false
  let connected = false
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true
      reject(new ShiftSftpError(504, 'Shift SFTP request timed out'))
    }, timeoutMs)
  })

  try {
    const response = (async () => {
      await client.connect(config)
      if (timedOut) return
      connected = true
      return operation(client, directory)
    })()
    return await Promise.race([response, expired])
  } catch (error) {
    if (error instanceof ShiftSftpError) throw error
    if (error.code === 'ETIMEDOUT') throw new ShiftSftpError(504, 'Shift SFTP request timed out')
    throw new ShiftSftpError(502, 'Failed to reach the shift SFTP server')
  } finally {
    clearTimeout(timer)
    // The wrapper only closes initialized SFTP sessions. Interrupt an
    // incomplete handshake or timed-out command on the underlying SSH client.
    if (timedOut || !connected) client.client.destroy()
    else void client.end().catch(() => client.client.destroy())
  }
}

async function bridgeRequest(endpoint, site, type) {
  const url = new URL(`/api/sftp/${endpoint}`, process.env.OFFICE_SFTP_API_BASE || defaultBridge)
  url.searchParams.set('site', site || '')
  if (type) url.searchParams.set('type', type)
  const signal = AbortSignal.timeout(timeoutMs)
  try {
    const response = await fetch(url, { signal })
    if (!response.ok) {
      throw new ShiftSftpError(response.status, response.status === 404
        ? 'Shift file not found'
        : 'Office SFTP API request failed')
    }
    return await response.json()
  } catch (error) {
    if (error instanceof ShiftSftpError) throw error
    if (signal.aborted) throw new ShiftSftpError(504, 'Shift SFTP request timed out')
    throw new ShiftSftpError(502, 'Failed to reach office SFTP API')
  }
}

function request(site, endpoint, type, operation) {
  switch (process.env.SHIFT_SFTP_MODE || 'bridge') {
    case 'bridge': return bridgeRequest(endpoint, site, type)
    case 'direct': return directRequest(site, operation)
    default: throw new ShiftSftpError(503, 'Unknown shift SFTP mode')
  }
}

async function matchingFiles(client, directory, type) {
  const files = await client.list(directory)
  return files.filter((file) => file.type === '-' && typeof file.name === 'string' &&
    !/[/\\]/.test(file.name) && file.name.toLowerCase().endsWith(`.${type}`))
}

function matchingShift(files, shift, type) {
  const pattern = new RegExp(`\\b${shift}\\.${type}$`, 'i')
  return files.find((file) => pattern.test(file.name))
}

function shiftId(shift) {
  const id = String(shift ?? '')
  if (!/^\d+$/.test(id)) throw new ShiftSftpError(400, 'Invalid shift')
  return id
}

async function listShiftFiles(site, type = 'sft') {
  const fileType = normalizeType(type)
  return request(site, 'receive', fileType, async (client, directory) => {
    const files = await matchingFiles(client, directory, fileType)
    files.sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true, sensitivity: 'base' }))
    return { files: files.map(({ name, size, modifyTime, accessTime, type }) => ({
      name, size, modifyTime, accessTime, type, path: `${directory}/${name}`,
    })) }
  })
}

async function readShiftFile(site, shift, type = 'sft') {
  const id = shiftId(shift)
  const fileType = normalizeType(type)
  return request(site, `receive/${id}`, fileType, async (client, directory) => {
    const file = matchingShift(await matchingFiles(client, directory, fileType), id, fileType)
    if (!file) throw new ShiftSftpError(404, 'Shift file not found')
    const content = await client.get(`${directory}/${file.name}`)
    return { shift: id, name: file.name, content: content.toString('utf8'), type: fileType }
  })
}

async function checkShiftFile(site, shift) {
  const id = shiftId(shift)
  return request(site, `check/${id}`, undefined, async (client, directory) => ({
    valid: Boolean(matchingShift(await matchingFiles(client, directory, 'sft'), id, 'sft')),
  }))
}

module.exports = { listShiftFiles, readShiftFile, checkShiftFile }
