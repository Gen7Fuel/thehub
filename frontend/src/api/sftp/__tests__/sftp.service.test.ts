import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}))

vi.mock('@/api/core/clients', () => ({ apiClient: mocks }))

import { sftpService } from '../sftp.service'

describe('sftpService request metadata', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.get.mockResolvedValue({ data: { files: [] } })
  })

  it('annotates file listing and file content reads with their purpose', async () => {
    await sftpService.listFiles('Rankin', 'sft')
    await sftpService.getFile('21678', 'Rankin', 'sft')

    expect(mocks.get).toHaveBeenNthCalledWith(1, '/sftp/receive', expect.objectContaining({
      params: { site: 'Rankin', type: 'sft' },
      headers: expect.objectContaining({
        'X-Action-Type': 'read',
        'X-Action-Source': 'sftp.files',
        'X-Action-Resource': 'sftp-file',
      }),
    }))
    expect(mocks.get).toHaveBeenNthCalledWith(2, '/sftp/receive/21678', expect.objectContaining({
      params: { site: 'Rankin', type: 'sft' },
      headers: expect.objectContaining({
        'X-Action-Source': 'sftp.file-viewer',
        'X-Action-Message': 'SFTP SFT shift 21678 viewed for Rankin',
      }),
    }))
  })

  it('annotates the multi-site shift summary read', async () => {
    await sftpService.getShiftSummary()

    expect(mocks.get).toHaveBeenCalledWith('/sftp/shift-summary', expect.objectContaining({
      headers: expect.objectContaining({
        'X-Action-Source': 'sftp.shift-summary',
        'X-Action-Resource': 'sftp-shift-summary',
      }),
    }))
  })

  it('sends the SFT text and confirmation with the manual import permission', async () => {
    const upload = {
      site: 'Rankin',
      filename: 'SFT 202612090030 00000000000 0000021678.sft',
      content: 'Total Sales 125.50',
      confirmedId: '507f1f77bcf86cd799439011',
    }
    const summary = { status: 'updated', site: 'Rankin', shiftNumber: '0000021678', businessDate: '2026-12-09', totalSales: 125.5 }
    mocks.post.mockResolvedValueOnce({ data: summary })

    await expect(sftpService.addManualShift(upload)).resolves.toEqual(summary)
    expect(mocks.post).toHaveBeenCalledWith('/sftp/manual-shift', upload, expect.objectContaining({
      headers: expect.objectContaining({
        'X-Required-Permission': 'accounting.sftp.addManual',
        'X-Action-Type': 'update',
      }),
    }))
  })
})
