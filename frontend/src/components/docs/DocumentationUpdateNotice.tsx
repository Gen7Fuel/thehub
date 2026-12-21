import { useCallback, useEffect, useLayoutEffect, useMemo, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { documentationUpdateWindow, type GuideSummary } from './publishedGuideReader'

const maxWidth = 320
const gutter = 12

function readAcknowledgments(key: string): Record<string, number> {
  try {
    const entries = JSON.parse(window.localStorage.getItem(key) ?? '{}')
    const cutoff = Date.now() - documentationUpdateWindow
    return Object.fromEntries(Object.entries(entries ?? {}).filter(([, time]) => (
      typeof time === 'number' && time > cutoff
    ))) as Record<string, number>
  } catch {
    return {}
  }
}

export function DocumentationUpdateNotice({ anchor, navbar, guides, userId, pageUrl, paused, reading, onRead }: {
  anchor: RefObject<HTMLButtonElement | null>
  navbar: RefObject<HTMLDivElement | null>
  guides: GuideSummary[]
  userId: string
  pageUrl: string
  paused: boolean
  reading: boolean
  onRead: () => void
}) {
  const storageKey = `hub:documentation-acknowledged:${userId}`
  const [acknowledged, setAcknowledged] = useState(() => readAcknowledgments(storageKey))
  const updates = useMemo(() => guides.flatMap((guide) => {
    const key = JSON.stringify([pageUrl, guide.id])
    return guide.hasUpdates && guide.latestUpdateAt > (acknowledged[key] ?? 0)
      ? [{ key, time: guide.latestUpdateAt }] : []
  }), [acknowledged, guides, pageUrl])
  const open = updates.length > 0 && !paused && !reading
  const [position, setPosition] = useState<{ left: number; top: number; width: number; arrow?: number }>()

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === storageKey) setAcknowledged(readAcknowledgments(storageKey))
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [storageKey])

  const acknowledge = useCallback(() => {
    if (!updates.length) return
    const next = readAcknowledgments(storageKey)
    const cutoff = Date.now() - documentationUpdateWindow
    for (const [key, time] of Object.entries(acknowledged)) {
      if (time > cutoff) next[key] = Math.max(next[key] ?? 0, time)
    }
    for (const { key, time } of updates) next[key] = Math.max(next[key] ?? 0, time)
    setAcknowledged(next)
    try { window.localStorage.setItem(storageKey, JSON.stringify(next)) } catch { /* Keep the acknowledgment in memory. */ }
  }, [acknowledged, storageKey, updates])

  useEffect(() => {
    if (reading) acknowledge()
  }, [acknowledge, reading])

  useLayoutEffect(() => {
    if (!open) return
    const placeNotice = () => {
      const button = anchor.current?.getBoundingClientRect()
      const bar = navbar.current?.getBoundingClientRect()
      const width = Math.min(maxWidth, window.innerWidth - gutter * 2)
      const right = window.innerWidth - width - gutter
      if (!button?.width) {
        setPosition({ left: right, top: (bar?.bottom ?? 0) + gutter, width })
        return
      }
      const center = button.left + button.width / 2
      const left = Math.max(gutter, Math.min(center - width / 2, right))
      setPosition({ left, top: button.bottom + gutter, width, arrow: center - left })
    }
    placeNotice()
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(placeNotice) : undefined
    if (navbar.current) observer?.observe(navbar.current)
    window.addEventListener('resize', placeNotice)
    window.addEventListener('scroll', placeNotice, true)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', placeNotice)
      window.removeEventListener('scroll', placeNotice, true)
    }
  }, [anchor, navbar, open])

  if (!open || !position) return null
  const { arrow, ...style } = position
  return createPortal(
    <aside aria-label="Documentation update" className="fixed z-[60] rounded-xl bg-amber-300 p-4 text-amber-950 shadow-xl" style={style}>
      {arrow !== undefined && <span aria-hidden="true"
        className="absolute -top-3 h-3 w-6 -translate-x-1/2 bg-amber-300 [clip-path:polygon(50%_0,0_100%,100%_100%)]"
        style={{ left: arrow }} />}
      <button type="button" aria-label="Dismiss documentation update" onClick={acknowledge}
        className="absolute right-2 top-2 rounded-md p-1 hover:bg-amber-400 focus-visible:outline-2">
        <X className="size-4" />
      </button>
      <div role="status" className="pr-7">
        <p className="font-semibold">Documentation updated</p>
        <p className="mt-1 text-sm">There’s new guidance for this page.</p>
      </div>
      <Button size="sm" className="mt-3" onClick={() => { acknowledge(); onRead() }}>
        View updates
      </Button>
    </aside>,
    document.body,
  )
}
