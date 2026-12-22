import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight, FileText } from 'lucide-react'
import type { JSONContent } from '@tiptap/react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { documentationService } from '@/api/documentation/documentation.service'
import { PreviewPaper } from './DocsPreview'
import type { GuideContext } from './publishedGuideReader'

interface CatalogGuide {
  id: string
  title: string
  matchScore: number
}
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
    badge?: 'New' | 'Updated'
  }[]
}

export default function PublishedGuideDialog({ context, sessionKey, onClose }: {
  context: GuideContext
  sessionKey: string
  onClose: () => void
}) {
  const [selected, setSelected] = useState<string | null>()
  const [scrollTarget, setScrollTarget] = useState<{ id: string; smooth: boolean } | null>(null)
  const catalog = useQuery({
    queryKey: ['published-guide-catalog', sessionKey],
    gcTime: 0,
    queryFn: async ({ signal }) => (await documentationService.guideCatalog<CatalogGuide[]>({ params: context, signal })).data,
    retry: false,
    refetchInterval: 60_000,
  })
  const guides = catalog.error ? undefined : catalog.data
  const match = guides?.reduce<CatalogGuide | undefined>((best, item) => (
    item.matchScore > (best?.matchScore ?? 0) ? item : best
  ), undefined)
  const guideId = selected === undefined ? match?.id : guides?.find((item) => item.id === selected)?.id
  const path = `/documentation-reader/guides/${guideId}`
  const guide = useQuery({
    queryKey: ['published-guide', sessionKey, guideId],
    gcTime: 0,
    enabled: Boolean(guideId),
    queryFn: async ({ signal }) => (await documentationService.readPublished<PublishedGuide>(path, { params: context, signal })).data,
    retry: false,
    refetchInterval: 60_000,
  })
  const imageQuery = '?' + new URLSearchParams({
    url: context.url,
  }).toString()
  const sections = useMemo(() => (guide.data?.sections ?? []).map((section) => ({
    ...section, imageUploadPath: `${path}/sections/${section._id}/images`, imageQuery,
  })), [guide.data, path, imageQuery])
  const initialSectionId = guide.data?.startSectionId
  const initial = useMemo(() => initialSectionId
    ? { id: initialSectionId, smooth: false } : null, [initialSectionId, guideId])
  const activeSection = scrollTarget ?? initial

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="flex h-[90dvh] min-h-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(96vw,1170px)]">
        <DialogHeader className="shrink-0 border-b px-5 py-4 pr-12">
          <DialogTitle>Hub User Guide</DialogTitle>
          <DialogDescription>Choose a guide or jump to one of its sections.</DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-1">
          <aside aria-label="Guide outline" className="w-36 shrink-0 overflow-y-auto border-r bg-muted/25 p-2 sm:w-64 sm:p-3">
            {catalog.isLoading && <p role="status" className="p-2 text-sm">Loading guides…</p>}
            {catalog.error && <p role="alert" className="p-2 text-sm text-destructive">{catalog.error.message}</p>}
            {guides?.length === 0 && <p className="p-2 text-sm text-muted-foreground">No published guides are available.</p>}
            <ul className="space-y-1">
              {guides?.map((item) => {
                const expanded = item.id === guideId
                return (
                  <li key={item.id}>
                    <button type="button" aria-expanded={expanded}
                      className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm font-medium hover:bg-muted aria-expanded:bg-primary/10"
                      onClick={() => { setSelected(expanded ? null : item.id); setScrollTarget(null) }}>
                      <ChevronRight className={`size-4 shrink-0 ${expanded ? 'rotate-90' : ''}`} aria-hidden="true" />
                      <span className="min-w-0 break-words">{item.title}</span>
                    </button>
                    {expanded && !guide.error && <ul className="my-1 space-y-0.5 pl-2">
                      {sections.map((section) => (
                        <li key={section._id}>
                          <button type="button" aria-current={activeSection?.id === section._id ? 'location' : undefined}
                            className="flex w-full flex-wrap items-baseline gap-x-1.5 gap-y-1 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted aria-[current=location]:bg-primary/15 aria-[current=location]:font-semibold"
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
                    </ul>}
                  </li>
                )
              })}
            </ul>
          </aside>
          <div key={guideId} data-guide-scroll className="min-w-0 flex-1 overflow-y-auto bg-slate-100 p-2 sm:p-6">
            {!guideId && !catalog.isLoading && !catalog.error && guides?.length ? (
              <div className="grid h-full place-content-center justify-items-center gap-2 text-sm text-muted-foreground">
                <FileText className="size-6" aria-hidden="true" />
                Select a guide to start reading.
              </div>
            ) : null}
            {guideId && guide.isLoading && <p role="status" className="p-5 text-sm">Loading published guide…</p>}
            {guide.error && <p role="alert" className="p-5 text-sm text-destructive">{guide.error.message}</p>}
            {guideId && guide.data && !guide.error && (
              <>
                {guide.data.titleUpdated && <p className="mb-2 text-xs text-muted-foreground">Guide title updated</p>}
                <PreviewPaper title={guide.data.title} sections={sections} imagePermission="" scrollTarget={activeSection} />
              </>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
