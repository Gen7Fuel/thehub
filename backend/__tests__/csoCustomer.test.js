import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRequire } from 'module'
import express from 'express'

const require = createRequire(import.meta.url)
const {
  createCsoCustomer,
  normalizeCustomerInput,
  pickStateValue,
  CsoCustomerError,
} = require('../utils/csoCustomerCreate.js')
const { serviceKeyAuth } = require('../middleware/serviceKeyAuth.js')
const ArCustomer = require('../models/ArCustomer.js')
const { createCsoCustomerRouter } = require('../routes/csoCustomerRoutes.js')

const valid = {
  customerNumber: '408',
  name: 'Three Fires Trucking',
  phone: '705-555-0100',
  address: '12 Main St',
  province: 'Ontario',
  email: 'ap@example.com',
}

describe('normalizeCustomerInput', () => {
  it('accepts a complete request and trims values', () => {
    expect(normalizeCustomerInput({ ...valid, name: '  Three Fires Trucking ' }).name).toBe('Three Fires Trucking')
  })
  it.each([
    ['customerNumber', '0'],
    ['customerNumber', 'C408'],
    ['customerNumber', ''],
    ['name', ''],
    ['address', ' '],
    ['province', ''],
    ['email', 'not-an-email'],
  ])('rejects bad %s=%j', (field, bad) => {
    expect(() => normalizeCustomerInput({ ...valid, [field]: bad })).toThrow(CsoCustomerError)
  })
  it('allows an empty phone', () => {
    expect(normalizeCustomerInput({ ...valid, phone: '' }).phone).toBe('')
  })
})

describe('pickStateValue', () => {
  const options = [
    { value: '0', text: 'Select state' },
    { value: '75', text: 'Canada / Ontario' },
    { value: '102', text: 'Ontario' },
    { value: '2377', text: 'Ontario' },
    { value: '108', text: 'Quebec' },
  ]
  it('takes the first exact (case-insensitive) match, never a partial one', () => {
    expect(pickStateValue(options, 'ontario')).toBe('102')
    expect(pickStateValue(options, 'Quebec')).toBe('108')
  })
  it('returns null when nothing matches', () => {
    expect(pickStateValue(options, 'Atlantis')).toBeNull()
    expect(pickStateValue(options, '')).toBeNull()
  })
})

function fakeBrowser({ stateOptions, stillOnForm = false, failAt } = {}) {
  const calls = []
  const visible = { '#username': true, 'input[name="in[name]"]': true, '#sm_email': true }
  const page = {
    calls,
    isClosed: () => false,
    goto: async (url) => { calls.push(['goto', url]) },
    waitForSelector: async (sel) => {
      if (failAt === sel) throw new Error('timeout')
      calls.push(['wait', sel])
    },
    fill: async (sel, v) => { calls.push(['fill', sel, v]) },
    click: async (sel) => { calls.push(['click', sel]) },
    selectOption: async (sel, v) => { calls.push(['select', sel, v]) },
    waitForLoadState: async () => {},
    waitForTimeout: async () => {},
    $$eval: async () => stateOptions || [{ value: '102', text: 'Ontario' }],
    screenshot: async () => Buffer.from('png'),
    locator: (sel) => ({
      waitFor: async () => {
        if (failAt === sel) throw new Error('timeout')
      },
      fill: async (v) => { calls.push(['fill', sel, v]) },
      isVisible: async () => (sel === 'input[name="in[name]"]' ? stillOnForm : !!visible[sel]),
    }),
  }
  const browser = {
    closed: false,
    newContext: async () => ({ newPage: async () => page }),
    close: async () => { browser.closed = true },
  }
  return { browser, page }
}

const env = { PETROSOFT_USERNAME: 'u', PETROSOFT_PASSWORD: 'p' }

describe('createCsoCustomer', () => {
  it('logs in, fills the form fields and clicks Save&Close', async () => {
    const { browser, page } = fakeBrowser()
    const result = await createCsoCustomer(valid, { launch: async () => browser, env })
    expect(result).toEqual({ customerNumber: '408' })
    const has = (...c) => page.calls.some((x) => JSON.stringify(x) === JSON.stringify(c))
    expect(has('fill', 'input[name="in[Address]"]', '12 Main St')).toBe(true)
    expect(has('fill', 'input[name="in[Phone]"]', '705-555-0100')).toBe(true)
    expect(has('fill', 'input[name="in[glaccnumber]"]', '408')).toBe(true)
    expect(has('select', 'select[name="in[State]"]', '102')).toBe(true)
    expect(has('select', 'select[name="in[preferred_send_method_id]"]', { label: 'E-mail' })).toBe(true)
    expect(has('fill', '#sm_email', 'ap@example.com')).toBe(true)
    expect(has('click', 'button:has-text("Save&Close")')).toBe(true)
    expect(browser.closed).toBe(true)
  })

  it('does not touch the browser when the input is invalid', async () => {
    const launch = vi.fn()
    await expect(createCsoCustomer({ ...valid, email: 'x' }, { launch, env })).rejects.toMatchObject({ code: 'invalid_input' })
    expect(launch).not.toHaveBeenCalled()
  })

  it('refuses when CSO credentials are missing', async () => {
    await expect(createCsoCustomer(valid, { launch: vi.fn(), env: {} })).rejects.toMatchObject({ code: 'not_configured' })
  })

  it('stops before saving when the province is unknown', async () => {
    const { browser, page } = fakeBrowser()
    await expect(createCsoCustomer({ ...valid, province: 'Atlantis' }, { launch: async () => browser, env })).rejects.toMatchObject({
      code: 'unknown_province',
    })
    expect(page.calls.some((c) => c[0] === 'click' && String(c[1]).includes('Save'))).toBe(false)
    expect(browser.closed).toBe(true)
  })

  it('reports not_saved when the add form is still showing, and attaches a screenshot', async () => {
    const { browser } = fakeBrowser({ stillOnForm: true })
    const uploadScreenshot = vi.fn().mockResolvedValue('https://cdn/x.png')
    await expect(createCsoCustomer(valid, { launch: async () => browser, env, uploadScreenshot })).rejects.toMatchObject({
      code: 'not_saved',
      screenshotUrl: 'https://cdn/x.png',
    })
  })

  it('maps a failed login page to login_failed and still closes the browser', async () => {
    const { browser } = fakeBrowser({ failAt: '#username' })
    await expect(createCsoCustomer(valid, { launch: async () => browser, env })).rejects.toMatchObject({ code: 'login_failed' })
    expect(browser.closed).toBe(true)
  })

  it('runs one browser session at a time', async () => {
    let active = 0
    let peak = 0
    const launch = async () => {
      active += 1
      peak = Math.max(peak, active)
      const { browser } = fakeBrowser()
      const close = browser.close
      browser.close = async () => { active -= 1; await close() }
      return browser
    }
    await Promise.all([
      createCsoCustomer(valid, { launch, env }),
      createCsoCustomer({ ...valid, customerNumber: '409' }, { launch, env }),
    ])
    expect(peak).toBe(1)
  })
})

describe('serviceKeyAuth', () => {
  afterEach(() => { delete process.env.TEST_SERVICE_KEY })
  const run = (header) => {
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() }
    const next = vi.fn()
    serviceKeyAuth('TEST_SERVICE_KEY')({ get: () => header }, res, next)
    return { res, next }
  }
  it('fails closed with 503 when no key is configured', () => {
    const { res, next } = run('anything')
    expect(res.status).toHaveBeenCalledWith(503)
    expect(next).not.toHaveBeenCalled()
  })
  it('rejects a wrong or missing key', () => {
    process.env.TEST_SERVICE_KEY = 'secret'
    expect(run('wrong').res.status).toHaveBeenCalledWith(401)
    expect(run(undefined).res.status).toHaveBeenCalledWith(401)
  })
  it('lets the right key through', () => {
    process.env.TEST_SERVICE_KEY = 'secret'
    expect(run('secret').next).toHaveBeenCalled()
  })
})

describe('POST /api/cso-customers', () => {
  let server
  let base
  const create = vi.fn()

  beforeEach(async () => {
    process.env.DESK_SERVICE_KEY = 'k'
    create.mockReset()
    vi.spyOn(ArCustomer, 'findOne').mockReturnValue({ select: () => ({ lean: async () => null }) })
    vi.spyOn(ArCustomer, 'updateOne').mockResolvedValue({})
    const app = express()
    app.use(express.json())
    app.use('/api/cso-customers', createCsoCustomerRouter({ createCsoCustomer: create, uploadScreenshot: vi.fn() }))
    await new Promise((r) => { server = app.listen(0, r) })
    base = `http://127.0.0.1:${server.address().port}/api/cso-customers`
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    delete process.env.DESK_SERVICE_KEY
    await new Promise((r) => server.close(r))
  })

  const post = (body, key = 'k') =>
    fetch(base, { method: 'POST', headers: { 'content-type': 'application/json', ...(key ? { 'x-service-key': key } : {}) }, body: JSON.stringify(body) })

  it('requires the service key', async () => {
    expect((await post(valid, null)).status).toBe(401)
    expect(create).not.toHaveBeenCalled()
  })

  it('creates the customer and remembers it in the AR list', async () => {
    create.mockResolvedValue({ customerNumber: '408' })
    const res = await post(valid)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, customerNumber: '408', alreadyExists: false })
    expect(ArCustomer.updateOne).toHaveBeenCalledWith(
      { customerId: '408' },
      expect.objectContaining({ $set: { name: 'Three Fires Trucking' } }),
      { upsert: true },
    )
  })

  it('does not create a second customer when the number is already known', async () => {
    ArCustomer.findOne.mockReturnValue({ select: () => ({ lean: async () => ({ _id: 'x' }) }) })
    const res = await post(valid)
    expect(await res.json()).toEqual({ ok: true, customerNumber: '408', alreadyExists: true })
    expect(create).not.toHaveBeenCalled()
  })

  it('returns 400 for bad input without opening a browser', async () => {
    const res = await post({ ...valid, address: '' })
    expect(res.status).toBe(400)
    expect(create).not.toHaveBeenCalled()
  })

  it('returns the automation error code and screenshot', async () => {
    const err = new CsoCustomerError('not_saved', 'did not save')
    err.screenshotUrl = 'https://cdn/s.png'
    create.mockRejectedValue(err)
    const res = await post(valid)
    expect(res.status).toBe(502)
    expect(await res.json()).toMatchObject({ code: 'not_saved', screenshotUrl: 'https://cdn/s.png' })
    expect(ArCustomer.updateOne).not.toHaveBeenCalled()
  })

  it('returns 422 for an unknown province', async () => {
    create.mockRejectedValue(new CsoCustomerError('unknown_province', 'no such state'))
    expect((await post(valid)).status).toBe(422)
  })
})
