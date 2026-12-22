import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRequire } from 'module'
import express from 'express'

const require = createRequire(import.meta.url)
const { createGvmFleetRouter } = require('../routes/gvmFleetRoutes.js')
const { sameAccount } = require('../utils/gvmFleetCard.js')

const CARD = { accountName: 'Example Haulage', cardNumber: '7776890000001901', driverName: 'Driver #1' }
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

beforeEach(() => {
  vi.stubEnv('DESK_SERVICE_KEY', 'secret')
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  server?.close()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('/api/gvm-fleet', () => {
  it('refuses a wrong key without touching GVM', async () => {
    const ensureFleetCard = vi.fn()
    const call = await start({ ensureFleetCard })
    expect((await call('/cards', { body: CARD, key: 'nope' })).status).toBe(401)
    expect(ensureFleetCard).not.toHaveBeenCalled()
  })

  it('answers 503 while no key is configured', async () => {
    vi.stubEnv('DESK_SERVICE_KEY', '')
    const call = await start({ listGvmAccounts: vi.fn() })
    expect((await call('/accounts')).status).toBe(503)
  })

  it('lists the accounts', async () => {
    const call = await start({ listGvmAccounts: vi.fn().mockResolvedValue(['A', 'B']) })
    expect(await (await call('/accounts')).json()).toEqual({ ok: true, accounts: ['A', 'B'] })
  })

  it('checks several cards without changing anything', async () => {
    const checkFleetCards = vi.fn().mockResolvedValue([{ cardNumber: '7776890000009000', exists: false }])
    const call = await start({ checkFleetCards })
    expect(await (await call('/cards/check', { body: { cardNumbers: ['7776890000009000'] } })).json()).toEqual({ ok: true, cards: [{ cardNumber: '7776890000009000', exists: false }] })
    expect(checkFleetCards).toHaveBeenCalledWith(['7776890000009000'])
  })

  it('refuses card checks that are not 16-digit, different numbers', async () => {
    const checkFleetCards = vi.fn()
    const call = await start({ checkFleetCards })
    for (const cardNumbers of [[], ['123'], ['7776890000009000', '7776890000009000'], 'x']) {
      expect((await call('/cards/check', { body: { cardNumbers } })).status).toBe(400)
    }
    expect(checkFleetCards).not.toHaveBeenCalled()
  })

  it('creates an account with the name and code sent', async () => {
    const ensureGvmAccount = vi.fn().mockResolvedValue({ created: true })
    const call = await start({ ensureGvmAccount })
    expect(await (await call('/accounts', { body: { name: ' New Haulage ', code: '411' } })).json()).toEqual({ ok: true, created: true })
    expect(ensureGvmAccount).toHaveBeenCalledWith({ name: 'New Haulage', code: '411', numbered: false })
  })

  it('numbers a new account when asked and says which name it used', async () => {
    const ensureGvmAccount = vi.fn().mockResolvedValue({ created: true, name: 'New Haulage 2' })
    const call = await start({ ensureGvmAccount })
    expect(await (await call('/accounts', { body: { name: 'New Haulage', code: '411', numbered: true } })).json()).toEqual({ ok: true, created: true, name: 'New Haulage 2' })
    expect(ensureGvmAccount).toHaveBeenCalledWith({ name: 'New Haulage', code: '411', numbered: true })
  })

  it('refuses an account with no name or a non-numeric code', async () => {
    const ensureGvmAccount = vi.fn()
    const call = await start({ ensureGvmAccount })
    expect((await call('/accounts', { body: { name: '' } })).status).toBe(400)
    expect((await call('/accounts', { body: { name: 'A', code: 'x1' } })).status).toBe(400)
    expect(ensureGvmAccount).not.toHaveBeenCalled()
  })

  it('creates a card with what was sent', async () => {
    const ensureFleetCard = vi.fn().mockResolvedValue({ alreadyExisted: false })
    const call = await start({ ensureFleetCard })
    expect(await (await call('/cards', { body: CARD })).json()).toEqual({ ok: true, alreadyExisted: false })
    expect(ensureFleetCard).toHaveBeenCalledWith(CARD)
  })

  it('rejects incomplete input', async () => {
    const ensureFleetCard = vi.fn()
    const call = await start({ ensureFleetCard })
    for (const body of [{ ...CARD, cardNumber: '123' }, { ...CARD, accountName: ' ' }, { ...CARD, driverName: '' }]) {
      expect((await call('/cards', { body })).status).toBe(400)
    }
    expect(ensureFleetCard).not.toHaveBeenCalled()
  })

  it('explains a GVM problem', async () => {
    const call = await start({ ensureFleetCard: vi.fn().mockRejectedValue(Object.assign(new Error('x'), { code: 'GVM_ACCOUNT_NOT_FOUND' })) })
    const res = await call('/cards', { body: CARD })
    expect(res.status).toBe(502)
    expect((await res.json()).error).toMatch(/Create the account in GVM first/)
  })

  it('passes on the reason when GVM refuses to create the card', async () => {
    const refused = Object.assign(new Error('x'), { code: 'GVM_CARD_REFUSED', gvmMessage: 'Create Failed, 7776890000009000 Exists Deleted' })
    const call = await start({ ensureFleetCard: vi.fn().mockRejectedValue(refused) })
    const res = await call('/cards', { body: CARD })
    expect(res.status).toBe(502)
    expect((await res.json()).error).toBe('GVM refused to create the card: Create Failed, 7776890000009000 Exists Deleted')
  })

  it('works on one card at a time, even after a failure', async () => {
    let running = 0
    let most = 0
    const ensureFleetCard = vi.fn(async () => {
      most = Math.max(most, ++running)
      await new Promise((r) => setTimeout(r, 20))
      running -= 1
      if (ensureFleetCard.mock.calls.length === 1) throw new Error('first fails')
      return {}
    })
    const call = await start({ ensureFleetCard })
    const results = await Promise.all([1, 2, 3].map(() => call('/cards', { body: CARD })))
    expect(most).toBe(1)
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 502])
  })
})

describe('sameAccount', () => {
  it('matches a cut-off list entry but not a different account', () => {
    expect(sameAccount('Example Haulage', 'example haulage')).toBe(true)
    expect(sameAccount('Example Haul...', 'Example Haulage')).toBe(true)
    expect(sameAccount('Example', 'Example Haulage')).toBe(false)
  })
})
