import { afterEach, describe, expect, it, vi } from 'vitest'

const {
  getArchiveCutoff,
  normalizeTypes,
  runLogArchive,
  utcDatePath,
} = await import('../cron_jobs/logArchiveService.js')

describe('log archive host restriction', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it.each([undefined, 'LOCAL', 'vps'])('skips when HOST is %s before checking Azure or MongoDB', async (host) => {
    vi.stubEnv('HOST', host)
    vi.stubEnv('AZURE_STORAGE_CONNECTION_STRING', undefined)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await expect(runLogArchive()).resolves.toEqual({ skipped: 'not-vps', results: [] })
    expect(log).toHaveBeenCalledWith('Skipping log archival because HOST is not VPS.')
  })

  it('runs the existing configuration checks when HOST is VPS', async () => {
    vi.stubEnv('HOST', 'VPS')
    vi.stubEnv('AZURE_STORAGE_CONNECTION_STRING', undefined)

    await expect(runLogArchive()).rejects.toThrow('Missing AZURE_STORAGE_CONNECTION_STRING or AZURE_CONTAINER')
  })
})

describe('log archive UTC retention boundaries', () => {
  it('keeps October 25 and 26 when the job runs October 27 with two safe days', () => {
    expect(getArchiveCutoff(new Date('2026-10-27T01:00:00.000Z'), 2).toISOString())
      .toBe('2026-10-25T00:00:00.000Z')
  })

  it('keeps October 24 through 26 when configured with three safe days', () => {
    expect(getArchiveCutoff(new Date('2026-10-27T01:00:00.000Z'), 3).toISOString())
      .toBe('2026-10-24T00:00:00.000Z')
  })

  it('builds storage dates exclusively from UTC values', () => {
    expect(utcDatePath(new Date('2026-10-24T23:59:59.999Z'))).toEqual({
      year: '2026',
      month: '10',
      day: '24',
      label: '2026-10-24',
    })
  })

  it('defaults to both collections and rejects unknown collection types', () => {
    expect(normalizeTypes()).toEqual(['access', 'change'])
    expect(normalizeTypes(['change', 'change'])).toEqual(['change'])
    expect(() => normalizeTypes(['action'])).toThrow('Unknown log archive type: action')
  })
})
