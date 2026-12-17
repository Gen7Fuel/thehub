import { describe, expect, it, vi } from 'vitest';
import scraper from '../utils/gvmCardStatusScraper';

function pageAt(url, { passwordVisible = false } = {}) {
  const reachedList = new Error('reached the card list');
  return {
    reachedList,
    goto: vi.fn(async () => {}),
    url: () => url,
    locator: (selector) => selector.startsWith('input[type="password"]')
      ? { isVisible: async () => passwordVisible }
      : { getByRole: () => { throw reachedList; } },
    getByRole: () => ({ waitFor: async () => {} }),
  };
}

describe('GVM session expiry detection', () => {
  it.each([
    ['a redirect to the site root', 'https://live.gvmunifi.com/', {}],
    ['a redirect to the root without a slash', 'https://live.gvmunifi.com', {}],
    ['a login URL', 'https://live.gvmunifi.com/Login?returnUrl=cards', {}],
    ['a password form', 'https://live.gvmunifi.com/cards', { passwordVisible: true }],
  ])('recognises %s', async (_name, url, options) => {
    const page = pageAt(url, options);
    await expect(scraper.readStatusOnPage(page, '1234567812345678'))
      .rejects.toMatchObject({ code: 'GVM_AUTHENTICATION_EXPIRED' });
  });

  it('waits for the page to settle and continues on the cards page', async () => {
    const page = pageAt('https://live.gvmunifi.com/cards');
    await expect(scraper.readStatusOnPage(page, '1234567812345678')).rejects.toBe(page.reachedList);
    expect(page.goto).toHaveBeenCalledWith('https://live.gvmunifi.com/cards',
      expect.objectContaining({ waitUntil: 'networkidle' }));
  });
});
