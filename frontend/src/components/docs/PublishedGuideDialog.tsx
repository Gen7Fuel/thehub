import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { JSONContent } from '@tiptap/react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { apiClient } from '@/api/core/clients'
import { PreviewPaper } from './DocsPreview'
import type { GuideContext, GuideSummary } from './publishedGuideReader'

type Badge = 'New' | 'Updated'
interface PublishedGuide {
  id: string
  title: string
  titleUpdated: boolean
  startSectionId: string | null
  sections: {
    _id: string
    parentSectionId: string | null
    number: string
    title: string
    bodyJson: JSONContent
    badge?: Badge
  }[]
}

export default function PublishedGuideDialog({ guides, context, sessionKey, onClose }: {
  guides: GuideSummary[]
  context: GuideContext
  sessionKey: string
  onClose: () => void
}) {
  const [selected, setSelected] = useState('')
  const [scrollTarget, setScrollTarget] = useState<{ id: string; smooth: boolean } | null>(null)
  const guideId = guides.find((guide) => guide.id === selected)?.id ?? guides[0]?.id
  const path = `/documentation-reader/guides/${guideId}`
  const guide = useQuery({
    queryKey: ['published-po-guide', sessionKey, guideId],
    gcTime: 0,
    enabled: Boolean(guideId),
    queryFn: async ({ signal }) => (await apiClient.get<PublishedGuide>(path, { params: context, signal })).data,
    retry: false,
    refetchInterval: 60_000,
  })
  const imageQuery = '?' + new URLSearchParams({
    url: context.url, ...(context.site ? { site: context.site } : {}),
  }).toString()
  const sections = useMemo(() => (guide.data?.sections ?? []).map((section) => ({
    ...section, imageUploadPath: `${path}/sections/${section._id}/images`, imageQuery,
  })), [guide.data, path, imageQuery])
  const initial = useMemo(() => guide.data?.startSectionId
    ? { id: guide.data.startSectionId, smooth: false } : null, [guide.data?.startSectionId, guideId])

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="flex h-[90dvh] min-h-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(96vw,1170px)]">
        <DialogHeader className="shrink-0 border-b px-5 py-4 pr-12">
          <DialogTitle>Published documentation</DialogTitle>
          <DialogDescription>Choose a section to jump to its published instructions.</DialogDescription>
          {guides.length > 1 && <label className="flex items-center gap-2 text-sm">
            Guide
            <select className="min-w-0 rounded-md border bg-background px-2 py-1.5" value={guideId}
              onChange={(event) => { setSelected(event.target.value); setScrollTarget(null) }}>
              {guides.map((item) => <option key={item.id} value={item.id}>{item.title}{item.hasUpdates ? ' • Recent changes' : ''}</option>)}
            </select>
          </label>}
        </DialogHeader>
        {guide.isLoading && <p role="status" className="p-5 text-sm">Loading published guide…</p>}
        {guide.error && <p role="alert" className="p-5 text-sm text-destructive">{guide.error.message}</p>}
        {guide.data && !guide.error && (
          <div className="flex min-h-0 flex-1">
            <aside aria-label="Guide sections" className="w-36 shrink-0 overflow-y-auto border-r bg-muted/25 p-2 sm:w-64 sm:p-3">
              <p className="mb-2 text-sm font-semibold">Sections</p>
              {guide.data.titleUpdated && <p className="mb-2 text-xs text-muted-foreground">Guide title updated</p>}
              <ul className="space-y-1">
                {sections.map((section) => (
                  <li key={section._id}>
                    <button type="button" aria-current={(scrollTarget ?? initial)?.id === section._id ? 'location' : undefined}
                      className="flex w-full flex-wrap items-baseline gap-x-1.5 gap-y-1 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted aria-[current=location]:bg-primary/10"
                      style={{ paddingInlineStart: 8 + Math.min(section.number.split('.').length - 1, 5) * 8 }}
                      onClick={() => setScrollTarget({ id: section._id, smooth: true })}>
                      <span className="text-xs text-muted-foreground">{section.number}</span>
                      <span className={section.badge === 'New' ? 'font-semibold' : ''}>{section.title}</span>
                      {section.badge && <span className={section.badge === 'Updated'
                        ? 'rounded bg-amber-100 px-1.5 text-xs font-medium text-amber-950'
                        : 'rounded bg-emerald-100 px-1.5 text-xs font-semibold text-emerald-950'}>
                        {section.badge}
                      </span>}
                    </button>
                  </li>
                ))}
              </ul>
            </aside>
            <div data-guide-scroll className="min-w-0 flex-1 overflow-y-auto bg-slate-100 p-2 sm:p-6">
              <PreviewPaper key={guideId} title={guide.data.title} sections={sections} imagePermission=""
                scrollTarget={scrollTarget ?? initial} />
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
