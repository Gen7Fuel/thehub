import { useEffect, useState } from 'react'
import { apiClient } from '@/api/core/clients'

export interface GuideSummary {
  id: string
  title: string
  hasUpdates: boolean
  latestUpdateAt: number
}

export interface GuideContext {
  url: string
  site?: string
}

export function useGuideIndex(pathname: string, userId: string | undefined, selectedSite?: string) {
  const path = pathname.replace(/\/+$/, '')
  const url = userId ? `${window.location.origin}${path || '/'}` : ''
  const site = selectedSite || undefined
  const key = url ? JSON.stringify([userId, url, site]) : ''
  const [result, setResult] = useState<{ key: string; guides: GuideSummary[] }>()
  useEffect(() => {
    if (!key) return
    let active: AbortController | undefined
    const refresh = () => {
      active?.abort()
      const controller = new AbortController()
      active = controller
      void apiClient.get<GuideSummary[]>('/documentation-reader/guides', {
        params: { url, site }, signal: controller.signal,
      }).then(({ data }) => {
        if (!controller.signal.aborted) setResult({ key, guides: data })
      }).catch(() => {
        if (!controller.signal.aborted) setResult({ key, guides: [] })
      })
    }
    refresh()
    const timer = window.setInterval(refresh, 60_000)
    window.addEventListener('focus', refresh)
    return () => {
      active?.abort()
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [key, url, site])

  return { key, context: { url, site }, guides: result?.key === key ? result.guides : [] }
}
