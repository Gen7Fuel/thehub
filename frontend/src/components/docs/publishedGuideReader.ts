import { useEffect, useState } from 'react'
import { documentationService } from '@/api/documentation/documentation.service'

export const documentationUpdateWindow = 7 * 24 * 60 * 60 * 1000

export interface GuideSummary {
  id: string
  title: string
  hasUpdates: boolean
  latestUpdateAt: number
}

export interface GuideContext {
  url: string
}

export function useGuideIndex(pathname: string, userId: string | undefined) {
  const path = pathname.replace(/\/+$/, '')
  const url = userId ? `${window.location.origin}${path || '/'}` : ''
  const key = url ? JSON.stringify([userId, url]) : ''
  const [result, setResult] = useState<{ key: string; guides: GuideSummary[] }>()
  useEffect(() => {
    if (!key) return
    let active: AbortController | undefined
    const refresh = () => {
      active?.abort()
      const controller = new AbortController()
      active = controller
      void documentationService.guideUpdates<GuideSummary[]>({
        params: { url }, signal: controller.signal,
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
  }, [key, url])

  return { key, context: { url }, guides: result?.key === key ? result.guides : [] }
}
