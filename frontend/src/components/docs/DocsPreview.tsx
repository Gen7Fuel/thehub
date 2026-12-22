import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { EditorContent, Extension, useEditor, type JSONContent } from '@tiptap/react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { docsRichText } from './docsRichText'
import { documentationService } from '@/api/documentation/documentation.service'
import { Button } from '@/components/ui/button'
import { toast } from 'sonner'
import { docsHeaders, documentHistory, documentPermission, documentPublish, listKey, sectionHistory,
  sectionPermission, useDocsPermissions } from './documentation'

interface Version {
  id: string
  label: string
  status: 'Draft' | 'Live' | 'Previous'
  publishedAt?: string
  revisionNote?: string
}

interface SavedPreview {
  title: string
  sections: { _id: string; number: string; title: string; bodyJson: JSONContent; versionLabel?: string; draftSectionVersion?: boolean }[]
  changes?: SectionChange[]
  titleChanged?: boolean
}

interface SectionChange { sectionId: string; title: string; number: string; kinds: string[] }

interface Review extends SavedPreview {
  token: string
  label: string
  titleChanged: boolean
  changes: SectionChange[]
}

export interface PreviewSection {
  _id?: string
  title: string
  number: string
  bodyJson: JSONContent
  imageUploadPath: string
  imageQuery?: string
}

const previewAnchors = Extension.create({
  name: 'documentationPreviewAnchors',
  addGlobalAttributes() {
    return [{
      types: ['heading'],
      attributes: {
        sectionAnchor: {
          default: null,
          renderHTML: (attributes) => attributes.sectionAnchor ? { 'data-section-anchor': attributes.sectionAnchor } : {},
        },
      },
    }]
  },
})

function hideUploadPlaceholders(node: JSONContent): JSONContent[] {
  if (node.type === 'documentationImageUpload') return []
  return [node.content ? { ...node, content: node.content.flatMap(hideUploadPlaceholders) } : node]
}

export function PreviewPaper({ title, sections, imagePermission, scrollTarget }: {
  title?: string
  sections: PreviewSection[]
  imagePermission?: string
  scrollTarget?: { id: string; smooth: boolean } | null
}) {
  const paper = useRef<HTMLElement>(null)
  const extensions = useMemo(() => {
    const images = new Map<string, string>()
    for (const { bodyJson, imageUploadPath, imageQuery } of sections) {
      const pending = [bodyJson]
      while (pending.length) {
        const item = pending.pop()!
        if (item.type === 'documentationImage' && typeof item.attrs?.imageId === 'string') {
          images.set(item.attrs.imageId, `${imageUploadPath}/${encodeURIComponent(item.attrs.imageId)}${imageQuery ?? ''}`)
        }
        if (item.content) pending.push(...item.content)
      }
    }
    return [...docsRichText((id) => images.get(id), imagePermission), previewAnchors]
  }, [sections, imagePermission])
  const content = useMemo<JSONContent>(() => {
    const blocks: JSONContent[] = []
    for (const section of sections) {
      const number = section.number
      blocks.push({
        type: 'heading',
        attrs: { level: Math.min(number ? number.split('.').length + 1 : 2, 6), sectionAnchor: section._id },
        content: [{ type: 'text', text: number ? `${number}  ${section.title}` : section.title }],
      })
      blocks.push(...(section.bodyJson.content ?? []).flatMap(hideUploadPlaceholders))
    }
    return { type: 'doc', content: blocks.length ? blocks : [{ type: 'paragraph' }] }
  }, [sections])

  const editor = useEditor({
    extensions,
    content,
    editable: false,
    editorProps: {
      attributes: {
        class: 'outline-none [overflow-wrap:anywhere] [&_p]:mb-3 [&_ul]:mb-3 [&_ul]:list-disc [&_ol]:mb-3 [&_ol]:list-decimal [&_li]:ml-6 [&_li_p]:mb-1 [&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:pl-4 [&_pre]:whitespace-pre-wrap [&_hr]:my-4 [&_a]:underline [&_h1]:mt-6 [&_h1]:mb-3 [&_h1]:text-2xl [&_h1]:font-semibold [&_h2]:mt-6 [&_h2]:mb-2 [&_h2]:text-xl [&_h2]:font-semibold [&_h3]:mt-4 [&_h3]:mb-2 [&_h3]:text-lg [&_h3]:font-semibold [&_h4]:mt-4 [&_h4]:font-semibold [&_h5]:mt-3 [&_h5]:font-semibold [&_h6]:mt-3 [&_h6]:font-semibold',
      },
    },
  }, [content])

  useEffect(() => {
    if (!editor || !scrollTarget) return
    let highlighted: Element | undefined
    const frame = requestAnimationFrame(() => {
      const root = paper.current
      const target = Array.from(root?.querySelectorAll('[data-section-anchor]') ?? [])
        .find((element) => element.getAttribute('data-section-anchor') === scrollTarget.id)
      const viewport = root?.closest('[data-guide-scroll]')
      if (target && viewport) {
        highlighted = target
        target.setAttribute('data-guide-highlight', '')
        viewport.scrollTo?.({
          top: viewport.scrollTop + target.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 16,
          behavior: scrollTarget.smooth ? 'smooth' : 'instant',
        })
      }
    })
    return () => {
      cancelAnimationFrame(frame)
      highlighted?.removeAttribute('data-guide-highlight')
    }
  }, [editor, scrollTarget])

  return (
    <article ref={paper} className="mx-auto min-h-[min(11in,75vh)] w-full max-w-[8.5in] bg-white px-[min(7vw,0.85in)] py-14 text-[11pt] leading-relaxed text-slate-900 shadow-sm ring-1 ring-slate-200 [font-family:Calibri,'Segoe_UI',sans-serif] [&_[data-guide-highlight]]:rounded [&_[data-guide-highlight]]:bg-amber-100 [&_[data-guide-highlight]]:ring-4 [&_[data-guide-highlight]]:ring-amber-100">
      {title && <h1 className="mb-8 border-b border-slate-200 pb-4 text-3xl font-semibold leading-tight">{title}</h1>}
      {!sections.length
        ? <p className="text-slate-500">There are no active sections to preview.</p>
        : <EditorContent editor={editor} />}
    </article>
  )
}

function PreviewDialog({ title, onClose, toolbar, children }: {
  title: string
  onClose: () => void
  toolbar?: ReactNode
  children: ReactNode
}) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="flex h-[92dvh] min-h-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(96vw,980px)]">
        <DialogHeader className="shrink-0 border-b px-6 py-4 pr-12">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>Read-only documentation preview</DialogDescription>
        </DialogHeader>
        {toolbar && <div className="shrink-0 border-b px-6 py-3">{toolbar}</div>}
        <div className="min-h-0 flex-1 overflow-auto bg-slate-100 px-6 py-6">
          {children}
        </div>
      </DialogContent>
    </Dialog>
  )
}

function VersionPicker({ versions, current, onChange, disabled }: {
  versions: Version[]
  current?: Version
  onChange: (id: string) => void
  disabled?: boolean
}) {
  if (!current) return null
  return (
    <label className="flex items-center gap-2 text-sm font-medium">
      Version
      <select value={current.id} disabled={disabled} onChange={(event) => onChange(event.target.value)}
        className="rounded-md border bg-background px-3 py-1.5">
        {versions.map((item) => <option key={item.id} value={item.id}>{item.label} ({item.status})</option>)}
      </select>
    </label>
  )
}

function VersionNote({ version }: { version?: Version }) {
  if (!version?.publishedAt) return null
  return <p className="break-words text-sm text-muted-foreground">
    Published {new Date(version.publishedAt).toLocaleString()}{version.revisionNote && ` · ${version.revisionNote}`}
  </p>
}

function useSavedPreview(path: string, current: Version | undefined, permission: string, historyPermission: string) {
  const id = current?.id
  return useQuery({
    queryKey: listKey(`${path}/revisions/${id ?? ''}`),
    enabled: Boolean(id && id !== 'draft'),
    queryFn: async ({ signal }) => (await documentationService.preview<SavedPreview>(`${path}/revisions/${id}`, {
      signal, headers: docsHeaders(current?.status === 'Previous' ? historyPermission : permission),
    })).data,
  })
}

function PreviewFeedback({ loading, error }: { loading: boolean; error: Error | null }) {
  if (error) return <p role="alert" className="p-6 text-center text-sm text-destructive">{error.message}</p>
  if (loading) return <p role="status" className="p-6 text-center text-sm">Loading preview…</p>
  return null
}

function ChangeList({ changes, titleChanged }: { changes: SectionChange[]; titleChanged?: boolean }) {
  return (
    <ul className="max-h-28 space-y-1 overflow-y-auto text-sm">
      {titleChanged && <li>Document title updated</li>}
      {changes.map((change) => <li key={change.sectionId}>
        {change.number} {change.title} <span className="text-muted-foreground">· {change.kinds.map(
          (kind) => kind === 'added' ? 'New' : kind[0].toUpperCase() + kind.slice(1),
        ).join(', ')}</span>
      </li>)}
    </ul>
  )
}

function useRestoreDraft(path: string, historyPermission: string, previewPermission: string, onRestored: (version: Version) => void) {
  const cache = useQueryClient()
  const write = useMutation({
    mutationFn: async (version: Version) => {
      const discard = version.status === 'Live'
      await documentationService.changeVersion(
        discard ? `${path}/discard` : `${path}/revisions/${version.id}/restore`,
        discard ? { confirmed: true, liveRevisionId: version.id } : { confirmed: true },
        { headers: docsHeaders(discard ? previewPermission : historyPermission) },
      )
    },
    onSuccess: async (_, version) => {
      await cache.invalidateQueries({ queryKey: ['docs'] })
      onRestored(version)
      toast.success(version.status === 'Live' ? 'Draft changes discarded.' : 'Previous version restored to the draft.')
    },
  })
  return {
    ...write,
    confirm: (version: Version) => {
      const message = version.status === 'Live'
        ? `Discard all draft changes and return to ${version.label} (Live)? This discards shared draft edits for everyone.`
        : `Restore ${version.label} to the draft? Current draft edits will be discarded. The live version stays in place until you publish again.`
      if (window.confirm(message)) {
        write.mutate(version)
      }
    },
  }
}

export function DocumentPreview({ path, archived, onClose }: { path: string; archived: boolean; onClose: () => void }) {
  const [sectionVersionsOpen, setSectionVersionsOpen] = useState(false)
  const previewPath = path.replace(/\/sections$/, '/preview')
  const permission = `${documentPermission}.preview`
  const can = useDocsPermissions()
  const cache = useQueryClient()
  const [selectedId, setSelectedId] = useState('')
  const [review, setReview] = useState<Review | null>(null)
  const [note, setNote] = useState('')
  const draft = useQuery({
    queryKey: listKey(previewPath),
    queryFn: async ({ signal }) => (await documentationService.preview<SavedPreview & { versions: Version[] }>(previewPath, {
      signal, headers: docsHeaders(permission),
    })).data,
  })
  const versions = (draft.data?.versions ?? []).filter((item) => item.status !== 'Previous' || can(documentHistory))
  const current = versions.find((item) => item.id === selectedId) ?? versions[0]
  const historical = useSavedPreview(previewPath, current, permission, documentHistory)
  const reviewing = useMutation({
    mutationFn: async () => (await documentationService.changeVersion<Review>(`${previewPath}/review`, undefined, {
      headers: docsHeaders(documentPublish),
    })).data,
    onSuccess: (value) => { setReview(value); setNote('') },
  })
  const publishing = useMutation({
    mutationFn: async ({ token, revisionNote }: { token: string; revisionNote: string }) =>
      (await documentationService.changeVersion<Version>(`${previewPath}/publish`, { token, revisionNote }, {
        headers: docsHeaders(documentPublish),
      })).data,
    onSuccess: async (value) => {
      await Promise.all([
        cache.invalidateQueries({ queryKey: listKey(previewPath), exact: true }),
        cache.invalidateQueries({ queryKey: listKey(path), exact: true }),
        cache.invalidateQueries({ queryKey: listKey(path.replace(/\/[^/]+\/sections$/, '')), exact: true }),
        cache.invalidateQueries({ queryKey: ['docs', 'section-versions'] }),
      ])
      setReview(null)
      setSelectedId(value.id)
      toast.success(`${value.label} published.`)
    },
  })
  const restoring = useRestoreDraft(previewPath, documentHistory, permission, (version) => {
    setReview(null)
    setSelectedId(version.status === 'Live' ? version.id : 'draft')
  })
  const isDraft = current?.id === 'draft'
  const paper = isDraft ? review ?? draft.data : historical.data
  const imageRoot = isDraft ? previewPath : `${previewPath}/revisions/${current?.id}`
  const rows = useMemo(() => (paper?.sections ?? []).map((section) => ({
    ...section, imageUploadPath: `${imageRoot}/images/${section._id}`,
  })), [paper, imageRoot])
  const showReview = Boolean(review && isDraft && can(documentPublish) && !archived)
  const canEditDraft = !archived && can(`${documentPermission}.edit`) && can(`${sectionPermission}.edit`)
  const canRestore = current?.status === 'Previous' && canEditDraft && can(documentHistory)
  const live = versions.find((item) => item.status === 'Live')
  const canDiscard = canEditDraft && live && versions.some((item) => item.status === 'Draft')
  const busy = publishing.isPending || restoring.isPending

  return (
    <PreviewDialog title="Document preview" onClose={() => { if (!busy) onClose() }} toolbar={<div className="space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <VersionPicker versions={versions} current={current} disabled={busy} onChange={(id) => {
          setSectionVersionsOpen(false)
          setSelectedId(id)
          setReview(null)
          reviewing.reset()
          publishing.reset()
          restoring.reset()
        }} />
        {isDraft && can(documentPublish) && !archived && !showReview &&
          <Button size="sm" onClick={() => reviewing.mutate()} disabled={busy || reviewing.isPending}>
            {reviewing.isPending ? 'Preparing review…' : 'Review & publish'}
          </Button>}
        {canRestore && current && <Button size="sm" variant="outline" disabled={busy} onClick={() => restoring.confirm(current)}>
          {restoring.isPending ? 'Restoring…' : 'Restore to draft'}
        </Button>}
        {canDiscard && <Button size="sm" variant="outline" disabled={busy || reviewing.isPending}
          onClick={() => restoring.confirm(live)}>
          Discard all draft changes
        </Button>}
        <Button size="sm" variant="outline" className="ml-auto" disabled={busy || !current || !paper}
          onClick={() => setSectionVersionsOpen(true)}>
          View section versions
        </Button>
      </div>
      <VersionNote version={current} />
      {!isDraft && (Boolean(historical.data?.changes?.length) || historical.data?.titleChanged) && (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">Section changes</summary>
          <div className="pt-2"><ChangeList changes={historical.data?.changes ?? []} titleChanged={historical.data?.titleChanged} /></div>
        </details>
      )}
      {(reviewing.error || publishing.error || restoring.error) && <p role="alert" className="text-sm text-destructive">
        {(reviewing.error ?? publishing.error ?? restoring.error)?.message}
      </p>}
      {showReview && review && (
        <form className="space-y-2 rounded-md border bg-muted/30 p-3" onSubmit={(event) => {
          event.preventDefault()
          publishing.mutate({ token: review.token, revisionNote: note.trim() })
        }}>
          <p className="text-sm font-semibold">Review {review.label}</p>
          <ChangeList changes={review.changes} titleChanged={review.titleChanged} />
          <label className="grid gap-1 text-sm font-medium">
            Revision note
            <textarea required maxLength={1000} rows={2} value={note} disabled={publishing.isPending}
              className="rounded-md border bg-background px-2 py-1" onChange={(event) => setNote(event.target.value)} />
          </label>
          <div className="flex flex-wrap gap-2">
          <Button type="submit" size="sm" disabled={busy || !note.trim()}>
              {publishing.isPending ? 'Publishing…' : `Publish ${review.label}`}
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={publishing.isPending} onClick={() => {
              setReview(null)
              publishing.reset()
              void draft.refetch()
            }}>Back to preview</Button>
          </div>
        </form>
      )}
    </div>}>
      <PreviewFeedback loading={draft.isLoading || historical.isLoading} error={draft.error ?? historical.error} />
      {paper && <PreviewPaper key={current?.id} title={paper.title} sections={rows}
        imagePermission={current?.status === 'Previous' ? documentHistory : permission} />}
      <Dialog open={sectionVersionsOpen && Boolean(current && paper)} onOpenChange={setSectionVersionsOpen}>
        <DialogContent className="max-h-[80dvh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Section versions</DialogTitle>
            <DialogDescription>{current?.label} ({current?.status})</DialogDescription>
          </DialogHeader>
          {paper?.sections.length ? (
            <table className="w-full text-sm">
              <thead className="border-b text-left text-muted-foreground">
                <tr><th scope="col" className="pb-2">Section</th><th scope="col" className="pb-2 text-right">Version</th></tr>
              </thead>
              <tbody className="divide-y">
                {paper.sections.map((section) => (
                  <tr key={section._id}>
                    <td className="break-words py-2 pr-3"><span className="mr-2 text-muted-foreground">{section.number}</span>{section.title}</td>
                    <td className="whitespace-nowrap py-2 text-right">
                      {section.versionLabel ?? 'Unavailable'}{section.draftSectionVersion && <span className="ml-1 text-muted-foreground">(Draft)</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p className="text-sm text-muted-foreground">This version has no sections.</p>}
        </DialogContent>
      </Dialog>
    </PreviewDialog>
  )
}

export function SectionPreview({ sections, path, unsaved, archived, onClose }: {
  sections: PreviewSection[]; path: string; unsaved: boolean; archived: boolean; onClose: () => void
}) {
  const [selectedId, setSelectedId] = useState('')
  const can = useDocsPermissions()
  const permission = `${sectionPermission}.preview`
  const metadata = useQuery({
    queryKey: ['docs', 'section-versions', path],
    queryFn: async ({ signal }) => (await documentationService.versionHistory<{ versions: Version[]; draftLabel: string }>(path, {
      signal, headers: docsHeaders(permission),
    })).data,
  })
  const versions = (metadata.data?.versions ?? []).filter((item) => item.status !== 'Previous' || can(sectionHistory))
  if (metadata.data && unsaved && !versions.some((item) => item.id === 'draft')) {
    versions.unshift({ id: 'draft', label: metadata.data.draftLabel, status: 'Draft' })
  }
  const current = versions.find((item) => item.id === selectedId) ?? versions[0]
  const historic = useSavedPreview(path, current, permission, sectionHistory)
  const restoring = useRestoreDraft(path, sectionHistory, permission, (version) => {
    if (version.status === 'Live') setSelectedId(version.id)
    else onClose()
  })
  const canEditDraft = !archived && can(`${sectionPermission}.edit`)
  const canRestore = current?.status === 'Previous' && canEditDraft && can(sectionHistory)
  const live = versions.find((item) => item.status === 'Live')
  const canDiscard = canEditDraft && live && versions.some((item) => item.status === 'Draft')
  const rows = useMemo(() => (historic.data?.sections ?? []).map((section) => ({
    ...section, imageUploadPath: `${path}/revisions/${current?.id}/images/${section._id}`,
  })), [historic.data, path, current?.id])
  return (
    <PreviewDialog title="Section preview" onClose={() => { if (!restoring.isPending) onClose() }} toolbar={<div className="space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <VersionPicker versions={versions} current={current} disabled={restoring.isPending} onChange={(id) => {
          setSelectedId(id)
          restoring.reset()
        }} />
        {canRestore && current && <Button size="sm" variant="outline" disabled={restoring.isPending}
          onClick={() => restoring.confirm(current)}>
          {restoring.isPending ? 'Restoring…' : 'Restore to draft'}
        </Button>}
        {canDiscard && <Button size="sm" variant="outline" disabled={restoring.isPending}
          onClick={() => restoring.confirm(live)}>
          Discard all draft changes
        </Button>}
      </div>
      <VersionNote version={current} />
      {restoring.error && <p role="alert" className="text-sm text-destructive">{restoring.error.message}</p>}
    </div>}>
      <PreviewFeedback loading={metadata.isLoading || historic.isLoading} error={metadata.error ?? historic.error} />
      {current?.id === 'draft' && <PreviewPaper key="draft" sections={sections} />}
      {current && current.id !== 'draft' && historic.data && <PreviewPaper key={current.id} sections={rows}
        imagePermission={current.status === 'Previous' ? sectionHistory : permission} />}
    </PreviewDialog>
  )
}
