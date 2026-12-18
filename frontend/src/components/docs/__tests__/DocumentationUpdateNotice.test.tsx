import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { DocumentationUpdateNotice } from '../DocumentationUpdateNotice'

describe('DocumentationUpdateNotice', () => {
  it('anchors to the navbar button and remembers dismissal per user and page until a new update', () => {
    localStorage.clear()
    const publishedAt = Date.now() - 100
    const button = document.createElement('button')
    button.getBoundingClientRect = () => new DOMRect(600, 5, 40, 36)
    const navbar = { current: document.createElement('div') }
    const anchor = { current: button }
    const notice = (latestUpdateAt: number, key: string, pageUrl = 'https://hub.example.test/po', userId = 'test-user', reading = false) => (
      <DocumentationUpdateNotice key={key} anchor={anchor} navbar={navbar} paused={false} onRead={() => {}}
        userId={userId} pageUrl={pageUrl} reading={reading}
        guides={[{ id: 'guide', title: 'Guide', hasUpdates: true, latestUpdateAt }]} />
    )
    const { rerender } = render(notice(publishedAt, 'initial'))
    expect(screen.getByRole('complementary')).toHaveStyle({ top: '53px' })
    fireEvent.click(screen.getByRole('button', { name: /dismiss documentation/i }))
    rerender(notice(publishedAt, 'return-visit'))
    expect(screen.queryByRole('complementary')).toBeNull()
    rerender(notice(publishedAt, 'other-page', 'https://hub.example.test/po/list'))
    expect(screen.getByRole('complementary')).toBeInTheDocument()
    rerender(notice(publishedAt, 'other-user', undefined, 'another-user'))
    expect(screen.getByRole('complementary')).toBeInTheDocument()
    rerender(notice(publishedAt + 1, 'new-publication'))
    expect(screen.getByRole('complementary')).toBeInTheDocument()
    rerender(notice(publishedAt + 1, 'new-publication', undefined, undefined, true))
    rerender(notice(publishedAt + 1, 'after-reading'))
    expect(screen.queryByRole('complementary')).toBeNull()
  })
})
