import { describe, it, expect } from 'vitest'
import { collectAllPages, parsePager, extractRows } from '../utils/gvmCardsScraper.js'

// A stand-in for a Playwright page: a paged table with a size control and a "Next page" button.
function fakePage(total, { size = 50, sizeControlWorks = true, stuck = false, staleReads = 0 } = {}) {
  const state = { size, start: 0, clicks: 0, previousStart: 0, staleRemaining: 0 }
  const rows = (start = state.start) => Array.from({ length: Math.min(state.size, total - start) }, (_, i) => ({
    cardNumber: String(7776890000000000n + BigInt(start + i)), accountName: 'A', fullName: 'B', type: 'Single', status: 'Active',
  }))
  const caption = () => `${state.start + 1}-${state.start + rows().length} of ${total}`
  const control = (action) => ({ first: () => control(action), filter: () => control(action), click: async () => action(), isDisabled: async () => state.start + state.size >= total })
  return {
    state,
    evaluate: async (evaluateInPage) => {
      if (evaluateInPage !== extractRows) return []
      if (state.staleRemaining <= 0) return rows()
      state.staleRemaining -= 1
      return rows(state.previousStart)
    },
    waitForTimeout: async () => {},
    locator: (selector) => {
      if (selector === 'body') return { innerText: async () => `Cards ... 50 ${caption()}` }
      if (selector.includes('Next page')) return control(() => {
        state.clicks += 1
        state.previousStart = state.start
        state.staleRemaining = staleReads
        if (!stuck) state.start += state.size
      })
      if (selector.includes('list-item')) return control(() => { state.size = 500; state.start = 0 })
      return control(() => { if (!sizeControlWorks) throw new Error('control not found') })
    },
  }
}

describe('parsePager', () => {
  it('reads the caption', () => {
    expect(parsePager('rows 50 1-50 of 463')).toEqual({ start: 1, end: 50, total: 463 })
    expect(parsePager('1,201–1,400 of 1,463')).toEqual({ start: 1201, end: 1400, total: 1463 })
    expect(parsePager('no pager')).toBeNull()
  })
})

describe('collectAllPages', () => {
  it('selects 500 rows and follows Next page to the last card', async () => {
    const page = fakePage(1063)
    const result = await collectAllPages(page)
    expect(result).toMatchObject({ total: 1063, pages: 3 })
    expect(new Set(result.cards.map((c) => c.cardNumber)).size).toBe(1063)
    expect(page.state.clicks).toBe(2)
  })

  it('still reads everything when the page size cannot be changed', async () => {
    const result = await collectAllPages(fakePage(463, { sizeControlWorks: false }))
    expect(result).toMatchObject({ total: 463, pages: 10 })
    expect(result.cards).toHaveLength(463)
  })

  it('can verify membership using the default page size', async () => {
    const result = await collectAllPages(fakePage(463), { keepPageSize: true })
    expect(result).toMatchObject({ total: 463, pages: 10 })
    expect(new Set(result.cards.map((card) => card.cardNumber)).size).toBe(463)
  })

  it('waits for the rows to change after a same-size page caption advances', async () => {
    const result = await collectAllPages(fakePage(1063, { staleReads: 2 }))
    expect(result).toMatchObject({ total: 1063, pages: 3 })
    expect(new Set(result.cards.map((card) => card.cardNumber)).size).toBe(1063)
  })

  it('rejects a new caption over a full page of repeated cards', async () => {
    const realNow = Date.now
    let now = realNow()
    Date.now = () => (now += 5000)
    try {
      await expect(collectAllPages(fakePage(1063, { staleReads: 100 }))).rejects.toThrow(/repeated: 500/)
    } finally { Date.now = realNow }
  })

  it('does not click Next when one page holds everything', async () => {
    const page = fakePage(30)
    expect((await collectAllPages(page)).cards).toHaveLength(30)
    expect(page.state.clicks).toBe(0)
  })

  it('fails rather than return a partial list when paging stops moving', async () => {
    const realNow = Date.now
    let now = realNow()
    Date.now = () => (now += 5000)
    try {
      await expect(collectAllPages(fakePage(1063, { stuck: true }))).rejects.toThrow(/timed out/)
    } finally { Date.now = realNow }
  })
})

describe('extractRows', () => {
  it('is a self-contained function that can run inside the page', () => {
    const cell = (text, title) => ({ textContent: ` ${text} `, getAttribute: () => title ?? null, querySelector: () => null })
    const row = (cells) => ({ querySelectorAll: () => cells })
    // evaluate the function source in isolation, as Playwright does
    const run = new Function('document', `return (${extractRows.toString()})()`)
    const rows = run({ querySelectorAll: () => [
      row([cell('Account'), cell('Card No'), cell('Full Name'), cell('Type'), cell('Status')]),
      row([cell('2675003 Ontario I...', '2675003 Ontario Inc'), cell('7776890000000832'), cell('Chad Sullivan'), cell('Single'), cell('Active')]),
    ] })
    expect(rows).toEqual([{ accountName: '2675003 Ontario Inc', cardNumber: '7776890000000832', fullName: 'Chad Sullivan', type: 'Single', status: 'Active' }])
  })

  it('counts a row with an unusual card number so the page still adds up, but not headers or filters', () => {
    const cell = (text) => ({ textContent: text, getAttribute: () => null, querySelector: () => null })
    const row = (values) => ({ querySelectorAll: () => values.map(cell) })
    const run = new Function('document', `return (${extractRows.toString()})()`)
    const rows = run({ querySelectorAll: () => [
      row(['Account', 'Card No', 'Full Name', 'Type', 'Status']),
      row(['', '', '', '', '']),
      row(['Acme', '77768900000008', 'Short Number', 'Single', 'Not Active']),
      row(['Acme', '', 'No Number', 'Single', 'Active']),
      row(['Acme', '7776890000000832', 'Pat', 'Single', 'Active']),
    ] })
    expect(rows.map((r) => r.cardNumber)).toEqual(['77768900000008', '', '7776890000000832'])
  })

  it('says what it saw when a page never settles', async () => {
    const realNow = Date.now
    let now = realNow()
    Date.now = () => (now += 5000)
    try {
      await expect(collectAllPages(fakePage(1063, { stuck: true }))).rejects.toThrow(/Caption: 1-500 of 1063/)
    } finally { Date.now = realNow }
  })
})
