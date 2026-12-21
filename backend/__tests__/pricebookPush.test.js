import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRequire } from 'module'
import express from 'express'

const require = createRequire(import.meta.url)
const { createGvmFleetRouter } = require('../routes/gvmFleetRoutes.js')
const { createPricebookJobs } = require('../utils/pricebookJobs.js')
const { normalizeCsoCode, pushPricebook } = require('../utils/csoPricebookPush.js')

let server

async function start(deps) {
  const app = express()
  app.use(express.json())
  app.use('/api/gvm-fleet', createGvmFleetRouter(deps))
  server = app.listen(0)
  await new Promise((resolve) => server.once('listening', resolve))
  return (path, { body, key = 'secret' } = {}) =>
    fetch(`http://127.0.0.1:${server.address().port}/api/gvm-fleet${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', 'x-service-key': key },
      body: body && JSON.stringify(body),
    })
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 10))

beforeEach(() => {
  vi.stubEnv('DESK_SERVICE_KEY', 'secret')
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  server?.close()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('pricebook jobs', () => {
  it('runs the push in the background and records that it finished', async () => {
    let finish
    const push = vi.fn(() => new Promise((resolve) => (finish = resolve)))
    const jobs = createPricebookJobs({ push })
    const job = jobs.start('30900')
    expect(jobs.view(job).state).toBe('running')
    await settle()
    finish({ warned: true })
    await settle()
    expect(jobs.view(jobs.get(job.id))).toMatchObject({ state: 'done', warned: true, csoCode: '30900' })
  })

  it('does not start a second push for a site that is already running', () => {
    const jobs = createPricebookJobs({ push: vi.fn(() => new Promise(() => {})) })
    const first = jobs.start('30900')
    expect(jobs.start('30900').id).toBe(first.id)
    expect(jobs.start('30901').id).not.toBe(first.id)
  })

  it('records only the error code when the push fails', async () => {
    const jobs = createPricebookJobs({ push: vi.fn().mockRejectedValue(Object.assign(new Error('secret page text'), { code: 'login_failed' })) })
    const job = jobs.start('30900')
    await settle()
    expect(jobs.view(job)).toMatchObject({ state: 'failed', error: 'login_failed' })
    expect(JSON.stringify(jobs.view(job))).not.toContain('secret page text')
  })

  it('allows a new push once the last one has finished', async () => {
    const jobs = createPricebookJobs({ push: vi.fn().mockResolvedValue({}) })
    const first = jobs.start('30900')
    await settle()
    expect(jobs.start('30900').id).not.toBe(first.id)
  })
})

describe('csoCode', () => {
  it('accepts a numeric code and refuses anything else', () => {
    expect(normalizeCsoCode(' 30900 ')).toBe('30900')
    for (const bad of ['', 'abc', '309/00', '30900&x=1', '12', undefined]) expect(() => normalizeCsoCode(bad)).toThrow()
  })

  it('asks for credentials before opening a browser', async () => {
    const launch = vi.fn()
    await expect(pushPricebook({ csoCode: '30900' }, { env: {}, launch })).rejects.toMatchObject({ code: 'not_configured' })
    expect(launch).not.toHaveBeenCalled()
  })
})

describe('/api/gvm-fleet pricebook and stations', () => {
  it('lists the stations', async () => {
    const listStations = vi.fn().mockResolvedValue([{ stationName: 'Rankin', csoCode: '30900' }])
    const call = await start({ listStations })
    expect(await (await call('/stations')).json()).toEqual({ ok: true, stations: [{ stationName: 'Rankin', csoCode: '30900' }] })
  })

  it('needs the service key', async () => {
    const call = await start({ listStations: vi.fn(), pricebookJobs: { start: vi.fn() } })
    expect((await call('/stations', { key: 'nope' })).status).toBe(401)
    expect((await call('/pricebook', { body: { csoCode: '30900' }, key: 'nope' })).status).toBe(401)
  })

  it('starts a push and answers at once', async () => {
    const job = { id: 'a1', csoCode: '30900', state: 'running', warned: false, error: '', startedAt: 1, finishedAt: null }
    const pricebookJobs = { start: vi.fn().mockReturnValue(job), view: (j) => j, get: vi.fn() }
    const call = await start({ pricebookJobs })
    const res = await call('/pricebook', { body: { csoCode: '30900' } })
    expect(res.status).toBe(202)
    expect((await res.json()).job.id).toBe('a1')
    expect(pricebookJobs.start).toHaveBeenCalledWith('30900')
  })

  it('refuses a code that is not a number, without starting anything', async () => {
    const pricebookJobs = { start: vi.fn(), view: vi.fn(), get: vi.fn() }
    const call = await start({ pricebookJobs })
    expect((await call('/pricebook', { body: { csoCode: '30900/../x' } })).status).toBe(400)
    expect(pricebookJobs.start).not.toHaveBeenCalled()
  })

  it('reports a push, and says when it is unknown', async () => {
    const pricebookJobs = {
      get: (id) => (id === 'a1' ? { id: 'a1', state: 'done' } : null),
      view: (j) => j,
      start: vi.fn(),
    }
    const call = await start({ pricebookJobs })
    expect((await (await call('/pricebook/a1')).json()).job.state).toBe('done')
    expect((await call('/pricebook/zzz')).status).toBe(404)
  })
})

// ---- the page flow, with a fake page --------------------------------------------------------

const { waitForPush, readStatus } = require('../utils/csoPricebookPush.js')

const URL = 'https://example.test/plu?Station=30900'
const body = (last, current, extra = '') => `Cash Register Updates Manager Status of the process Last Status: ${last} Current Status: ${current} DC Log Report ${extra}`

// A page whose text changes on each reload.
function pageShowing(texts) {
  let i = -1
  return {
    goto: vi.fn(async () => { i = Math.min(i + 1, texts.length - 1) }),
    locator: () => ({ waitFor: vi.fn().mockResolvedValue(undefined) }),
    innerText: vi.fn(async () => texts[Math.max(i, 0)]),
  }
}
const fast = (over = {}) => ({ wait: vi.fn().mockResolvedValue(undefined), now: (() => { let t = 0; return () => (t += 1000) })(), ...over })

describe('readStatus', () => {
  it('reads the last and current status and the in-progress banner', async () => {
    const page = { innerText: async () => body('Update ok 12/21/26 11:15 AM (Local Time 12/21/26 11:15 AM)', 'Idle', 'CR update is in progress') }
    expect(await readStatus(page)).toEqual({ last: 'Update ok 12/21/26 11:15 AM (Local Time 12/21/26 11:15 AM)', current: 'Idle', inProgress: true })
  })
})

describe('waitForPush', () => {
  it('tries a page load again when it is cut off', async () => {
    const page = pageShowing([body('Update ok 12/21/26 11:15 AM', 'Idle')])
    const load = page.goto
    page.goto = vi.fn().mockRejectedValueOnce(new Error('net::ERR_ABORTED')).mockImplementation(load)
    await expect(waitForPush(page, { url: URL, before: { last: 'N/A' }, ...fast() })).resolves.toMatchObject({ current: 'Idle' })
    expect(page.goto).toHaveBeenCalledTimes(2)
  })

  it('stops with a plain code when the page can never be read', async () => {
    const page = pageShowing([''])
    page.goto = vi.fn().mockRejectedValue(new Error('net::ERR_ABORTED'))
    await expect(waitForPush(page, { url: URL, before: { last: '' }, ...fast() })).rejects.toMatchObject({ code: 'page_unreadable' })
  })

  it('waits while the update runs and succeeds on "Update ok"', async () => {
    const page = pageShowing([
      body('Update started 12/21/26 11:11 AM', 'started', 'CR update is in progress'),
      body('Update started 12/21/26 11:11 AM', 'started', 'CR update is in progress'),
      body('Update ok 12/21/26 11:15 AM', 'Idle'),
    ])
    const status = await waitForPush(page, { url: URL, before: { last: 'N/A' }, ...fast() })
    expect(status.last).toMatch(/^Update ok/)
    expect(page.goto).toHaveBeenCalledTimes(3)
  })

  it('does not take an older "Update ok" for this push', async () => {
    const old = body('Update ok 12/20/26 9:00 AM', 'Idle')
    const page = pageShowing([old, old, old, old, old, old, old, old, old, old, old, old, old, old, old])
    await expect(waitForPush(page, { url: URL, before: { last: 'Update ok 12/20/26 9:00 AM' }, ...fast({ wait: vi.fn() }) })).rejects.toMatchObject({ code: 'not_started' })
  })

  it('accepts a result that appeared while nothing was seen running', async () => {
    const page = pageShowing([body('Update ok 12/21/26 11:15 AM', 'Idle')])
    await expect(waitForPush(page, { url: URL, before: { last: 'N/A' }, ...fast() })).resolves.toMatchObject({ current: 'Idle' })
  })

  it('fails when CStoreOffice does not report ok', async () => {
    const page = pageShowing([body('Update started 12/21/26 11:11 AM', 'started'), body('Update failed 12/21/26 11:13 AM', 'Idle')])
    await expect(waitForPush(page, { url: URL, before: { last: 'N/A' }, ...fast() })).rejects.toMatchObject({ code: 'push_not_ok' })
  })

  it('gives up when it never finishes', async () => {
    const running = body('Update started 12/21/26 11:11 AM', 'started', 'CR update is in progress')
    const page = pageShowing([running])
    await expect(waitForPush(page, { url: URL, before: { last: 'N/A' }, maxMs: 5000, ...fast() })).rejects.toMatchObject({ code: 'timeout' })
  })
})

describe('pushPricebook clicks', () => {
  // Buttons appear one after another, like the real page.
  function fakeBrowser(buttons, { pending = true } = {}) {
    const clicks = []
    let shown = 0
    const page = {
      setDefaultTimeout: vi.fn(),
      goto: vi.fn().mockResolvedValue(undefined),
      waitForSelector: vi.fn().mockResolvedValue(undefined),
      fill: vi.fn().mockResolvedValue(undefined),
      click: vi.fn(async (sel) => { clicks.push(sel); if (sel === '#acceptBtn' && pending) shown = 0 }),
      waitForLoadState: vi.fn().mockResolvedValue(undefined),
      waitForTimeout: vi.fn().mockResolvedValue(undefined),
      innerText: vi.fn().mockResolvedValue(body('N/A', 'Unknown')),
      locator: () => ({ waitFor: vi.fn().mockResolvedValue(undefined), click: async () => clicks.push('#acceptBtn') }),
      getByRole: () => ({
        first: () => ({
          waitFor: async () => { if (!pending || shown >= buttons.length) throw new Error('none') },
          innerText: async () => buttons[shown],
          click: async () => { clicks.push(buttons[shown]); shown += 1 },
        }),
      }),
    }
    const browser = { newContext: async () => ({ newPage: async () => page }), close: vi.fn().mockResolvedValue(undefined) }
    return { launch: async () => browser, clicks, browser }
  }
  const env = { PETROSOFT_USERNAME: 'u', PETROSOFT_PASSWORD: 'p' }

  it('clicks Accept Changes, then Continue, then Done, and waits for the result', async () => {
    const b = fakeBrowser(['Continue', 'Done'])
    const waitDone = vi.fn().mockResolvedValue(undefined)
    const result = await pushPricebook({ csoCode: '30900' }, { launch: b.launch, env, waitDone })
    expect(result).toEqual({ warned: true, pushed: true })
    expect(b.clicks.filter((c) => c !== '#kc-login')).toEqual(['#acceptBtn', 'Continue', 'Done'])
    expect(waitDone).toHaveBeenCalledOnce()
    expect(b.browser.close).toHaveBeenCalled()
  })

  it('works when there is no promotion warning', async () => {
    const b = fakeBrowser(['Done'])
    const result = await pushPricebook({ csoCode: '30900' }, { launch: b.launch, env, waitDone: vi.fn() })
    expect(result).toEqual({ warned: false, pushed: true })
  })

  it('does not wait when nothing was pending to push', async () => {
    const b = fakeBrowser([], { pending: false })
    const waitDone = vi.fn()
    expect(await pushPricebook({ csoCode: '30900' }, { launch: b.launch, env, waitDone })).toEqual({ warned: false, pushed: false })
    expect(waitDone).not.toHaveBeenCalled()
  })
})
