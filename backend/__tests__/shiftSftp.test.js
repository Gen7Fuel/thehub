import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const require = createRequire(import.meta.url)
const Location = require('../models/Location')
const SftpClient = require('ssh2-sftp-client')
const underlyingClientPrototype = require('ssh2').Client.prototype
const fs = require('node:fs/promises')
const keyBlob = Buffer.from('synthetic host key blob')
const fingerprint = `SHA256:${createHash('sha256').update(keyBlob).digest('base64').replace(/=+$/, '')}`
let transport
let keyFile

beforeAll(() => {
  keyFile = vi.spyOn(fs, 'readFile')
  transport = require('../services/shiftSftp')
  keyFile.mockRestore()
})

beforeEach(() => {
  vi.stubEnv('SHIFT_SFTP_MODE', 'direct')
  vi.stubEnv('SFTP_HOST', 'sftp.example.test')
  vi.stubEnv('SFTP_PORT', '24')
  vi.stubEnv('SFTP_USERNAME', 'synthetic')
  vi.stubEnv('SFTP_PRIVATE_KEY_FILE', '/fixture/shift-key')
  vi.stubEnv('SFTP_HOST_KEY_SHA256', fingerprint)
  keyFile.mockResolvedValue(Buffer.from('synthetic client key'))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

function locations(rows) {
  return vi.spyOn(Location, 'find').mockReturnValue({
    maxTimeMS: () => ({ lean: async () => rows }),
  })
}

function mockDirect() {
  locations([{ site: 'Example Alias', stationName: 'Example Store', INDNumber: 'IND001' }])
  return {
    connect: vi.spyOn(SftpClient.prototype, 'connect').mockResolvedValue(),
    list: vi.spyOn(SftpClient.prototype, 'list').mockResolvedValue([
      { type: '-', name: 'report 001.sft', size: 50 },
      { type: '-', name: 'report 012.SFT', size: 75 },
      { type: '-', name: 'report 012.br', size: 25 },
      { type: 'l', name: 'link 012.sft' },
      { type: '-', name: '../other 012.sft' },
    ]),
    get: vi.spyOn(SftpClient.prototype, 'get').mockResolvedValue(Buffer.from('shift text')),
    end: vi.spyOn(SftpClient.prototype, 'end').mockResolvedValue(),
    destroy: vi.spyOn(underlyingClientPrototype, 'destroy').mockImplementation(() => {}),
  }
}

describe('shift report transport', () => {
  it('pins the provider key and lists, reads and checks only matching files', async () => {
    const sftp = mockDirect()
    const list = await transport.listShiftFiles(' example_alias ')
    expect(list.files.map(({ name, path }) => ({ name, path }))).toEqual([
      { name: 'report 012.SFT', path: '/backoffice/IND001/report 012.SFT' },
      { name: 'report 001.sft', path: '/backoffice/IND001/report 001.sft' },
    ])
    const config = sftp.connect.mock.calls[0][0]
    expect(config).toMatchObject({ host: 'sftp.example.test', port: 24, username: 'synthetic' })
    expect(config.hostVerifier(keyBlob)).toBe(true)
    expect(config.hostVerifier(Buffer.from('a different host key'))).toBe(false)
    await expect(transport.readShiftFile('Example Store', '012')).resolves.toEqual({
      shift: '012', name: 'report 012.SFT', content: 'shift text', type: 'sft',
    })
    expect(sftp.get).toHaveBeenCalledWith('/backoffice/IND001/report 012.SFT')
    await expect(transport.checkShiftFile('Example Store', '12')).resolves.toEqual({ valid: false })
    expect(sftp.end).toHaveBeenCalledTimes(3)
  })

  it('rejects missing pins, invalid locations, and malformed shift IDs before connecting', async () => {
    const sftp = mockDirect()
    locations([{ site: 'Example Store', INDNumber: '../outside' }])
    await expect(transport.listShiftFiles('Example Store')).rejects.toMatchObject({ status: 400 })
    await expect(transport.readShiftFile('Example Store', '1/2')).rejects.toMatchObject({ status: 400 })
    vi.stubEnv('SFTP_HOST_KEY_SHA256', '')
    await expect(transport.listShiftFiles('Example Store')).rejects.toMatchObject({ status: 503 })
    expect(sftp.connect).not.toHaveBeenCalled()
  })

  it('aborts a stalled connection without falling back to the bridge', async () => {
    vi.useFakeTimers()
    const sftp = mockDirect()
    sftp.connect.mockReturnValue(new Promise(() => {}))
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const outcome = expect(transport.listShiftFiles('Example Store')).rejects.toMatchObject({ status: 504 })
    await vi.advanceTimersByTimeAsync(15000)
    await outcome
    expect(sftp.destroy).toHaveBeenCalledOnce()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('uses the Office Bridge by default and preserves its failure status', async () => {
    vi.stubEnv('SHIFT_SFTP_MODE', undefined)
    vi.stubEnv('OFFICE_SFTP_API_BASE', 'http://bridge.example.test')
    const fetch = vi.fn().mockResolvedValue(new Response('{}', { status: 404 }))
    vi.stubGlobal('fetch', fetch)
    await expect(transport.readShiftFile('Example Store', '012', 'br')).rejects.toMatchObject({ status: 404 })
    expect(String(fetch.mock.calls[0][0])).toBe('http://bridge.example.test/api/sftp/receive/012?site=Example+Store&type=br')
  })
})
