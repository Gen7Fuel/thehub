import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const sourceUrl = new URL('../routes/sftpRoutes.js', import.meta.url)
const requireRoute = createRequire(sourceUrl)
const source = readFileSync(sourceUrl, 'utf8')

function setup() {
  const get = new Map()
  const transport = {
    listShiftFiles: vi.fn(),
    readShiftFile: vi.fn(),
    checkShiftFile: vi.fn(),
  }
  const module = { exports: {} }
  runInNewContext(source, {
    module,
    require(name) {
      if (name === 'express') return { Router: () => ({ get: get.set.bind(get), post: vi.fn() }) }
      if (name === '../services/shiftSftp') return transport
      if (name === '../services/bullochShiftImport' || name === '../models/Location') return {}
      if (name === '../utils/requirePermission') return { requirePermission: vi.fn() }
      return requireRoute(name)
    },
  })
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn() }
  return { get, transport, res }
}

describe('shift SFTP routes', () => {
  it('returns the existing report list, read and check response shapes', async () => {
    const { get, transport, res } = setup()
    const report = { shift: '0021', name: 'Report 0021.sft', type: 'sft', content: 'Synthetic report' }
    const query = { site: 'Fixture Store', type: 'sft' }
    const req = { query, params: { shift: report.shift } }
    const list = { files: [{ name: report.name }] }
    transport.listShiftFiles.mockResolvedValue(list)
    transport.readShiftFile.mockResolvedValue(report)
    transport.checkShiftFile.mockResolvedValue({ valid: true })

    await get.get('/receive')(req, res)
    await get.get('/receive/:shift')(req, res)
    await get.get('/check/:shift')(req, res)

    expect(transport.listShiftFiles).toHaveBeenCalledWith(query.site, query.type)
    expect(transport.readShiftFile).toHaveBeenCalledWith(query.site, report.shift, query.type)
    expect(transport.checkShiftFile).toHaveBeenCalledWith(query.site, report.shift)
    expect(res.json.mock.calls).toEqual([[list], [report], [{ valid: true }]])
  })

  it('rejects malformed shift numbers and forwards a safe upstream timeout', async () => {
    const { get, transport, res } = setup()
    const query = { site: 'Fixture Store' }
    const check = get.get('/check/:shift')
    await check({ query, params: { shift: 'oops' } }, res)
    expect(transport.checkShiftFile).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenLastCalledWith(400)
    expect(res.json).toHaveBeenLastCalledWith({ valid: false, error: 'Invalid shift' })

    transport.checkShiftFile.mockRejectedValue(Object.assign(new Error('SFTP connection timed out'), { status: 504 }))
    await check({ query, params: { shift: '0021' } }, res)
    expect(res.status).toHaveBeenLastCalledWith(504)
    expect(res.json).toHaveBeenLastCalledWith({ valid: false, error: 'SFTP connection timed out' })
  })
})
