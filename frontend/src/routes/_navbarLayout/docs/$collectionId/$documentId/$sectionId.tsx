import { useEffect, useState, type FormEvent } from 'react'
import { createFileRoute, useBlocker, useNavigate } from '@tanstack/react-router'
import { Archive, ArchiveRestore, Link2, Plus, Shield } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DraftBadge, PageLinkInput } from '@/components/docs/DocsControls'
import { SectionPreview, type PreviewSection } from '@/components/docs/DocsPreview'
import { CreateSectionDialog, useDocsDocument } from '@/components/docs/DocsSectionDialog'
import { SectionEditor, type SectionDraft } from '@/components/docs/SectionEditor'
import { VisibilityPicker, visibilityFields } from '@/components/docs/VisibilityPicker'
import { archiveDeletionDate, editablePageLink, inheritedStationIds, sectionLink, sectionPermission, sectionRoute, sectionVisibility,
  useDocsPermissions, useDocsWrite, type OutlineSection, type VisibilityRestriction } from '@/components/docs/documentation'

export const Route = createFileRoute('/_navbarLayout/docs/$collectionId/$documentId/$sectionId')({ component: SectionPage })

function SectionPage() {
  const { sectionId } = Route.useParams()
  const { outline } = useDocsDocument()
  const section = outline.find((item) => item._id === sectionId)
  return section ? <SectionWorkspace key={sectionId} section={section} /> : null
}

function SectionWorkspace({ section }: { section: OutlineSection }) {
  const { collectionId, documentId } = Route.useParams()
  const { collection, document, sectionsPath, readOnly, outline } = useDocsDocument()
  const navigate = useNavigate()
  const write = useDocsWrite(sectionsPath)
  const [dirty, setDirty] = useState(false)
  const [adding, setAdding] = useState(false)
  const [link, setLink] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<PreviewSection[] | null>(null)
  const [visibility, setVisibility] = useState<VisibilityRestriction | null>(null)
  const mode = document.visibilityMode ?? 'rolesAndUsers'
  const can = useDocsPermissions()
  const canEdit = !section.readOnly && can(`${sectionPermission}.edit`)
  const canAdd = !section.readOnly && can(`${sectionPermission}.add`)
  const canArchive = !section.readOnly && can(`${sectionPermission}.archive`)
  const canLink = !section.readOnly && can(sectionLink)
  const canSetVisibility = !section.readOnly && can(sectionVisibility)
  const previewPermission = `${sectionPermission}.preview`
  const canPreview = can(previewPermission)
  const [saveButtonContainer, setSaveButtonContainer] = useState<HTMLDivElement | null>(null)
  const parent = outline.find((item) => item._id === section.parentSectionId)
  const archiveDates = [collection.archivedAt, document.archivedAt, section.archivedAt]
  for (let ancestor = parent; ancestor; ancestor = outline.find((item) => item._id === ancestor?.parentSectionId)) {
    archiveDates.push(ancestor.archivedAt)
  }
  const deletionDate = archiveDeletionDate(...archiveDates)
  const canRestore = Boolean(section.archivedAt && !readOnly && !parent?.readOnly && can(`${sectionPermission}.archive`))
  const draftGeneration = `${document.draftRestoreGeneration ?? 0}:${section.draftRestoreGeneration ?? 0}`
  useEffect(() => {
    if (!canEdit) setDirty(false)
  }, [canEdit])
  useEffect(() => setDirty(false), [draftGeneration])

  useBlocker({
    shouldBlockFn: () => write.isPending || (dirty && !window.confirm('Discard unsaved section changes?')),
    enableBeforeUnload: dirty || write.isPending,
  })

  async function toggleArchive() {
    if (!canArchive && !canRestore) return
    if (!canRestore && !window.confirm('Archive this section and its contents? Unsaved changes will be discarded.')) return
    try {
      await write.mutateAsync(canRestore
        ? { method: 'post', id: section._id + '/restore' }
        : { method: 'delete', id: section._id })
      setDirty(false)
      toast.success(canRestore ? 'Section restored at the end of its group.' : 'Section archived.')
    } catch (cause) {
      toast.error((cause as Error).message)
    }
  }

  async function saveLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canLink || link === null || write.isPending) return
    setError('')
    try {
      await write.mutateAsync({ method: 'patch', id: section._id, data: { applicablePageLink: link }, permission: sectionLink })
      setLink(null)
      toast.success('Page link saved.')
    } catch (cause) {
      setError((cause as Error).message)
    }
  }

  function previewSection(draft: SectionDraft) {
    if (!canPreview) return
    const descendants = new Set([section._id])
    const previewSections: PreviewSection[] = [{
      ...draft, number: section.number, imageUploadPath: `${sectionsPath}/${section._id}/images`,
    }]
    for (const item of outline) {
      if (!item.parentSectionId || !descendants.has(item.parentSectionId) || item.archivedAt) continue
      descendants.add(item._id)
      previewSections.push({ ...item, imageUploadPath: `${sectionsPath}/${item._id}/images` })
    }
    setPreview(previewSections)
  }

  async function saveVisibility(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canSetVisibility || !visibility || write.isPending) return
    setError('')
    try {
      await write.mutateAsync({ method: 'patch', id: section._id, data: visibilityFields(mode, visibility), permission: sectionVisibility })
      setVisibility(null)
      toast.success('Visibility saved.')
    } catch (cause) {
      setError((cause as Error).message)
    }
  }

  return (
    <article className="flex h-full min-w-0 flex-1 flex-col bg-background">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b px-5 py-3">
        <div className="min-w-0 flex-1 basis-44">
          <p className="truncate text-xs text-muted-foreground">{collection.name} / {document.title}</p>
          <div className="flex items-center gap-2">
            <h2 className="min-w-0 truncate text-base font-semibold">{section.number ? `${section.number} ` : ''}{section.title}</h2>
            {section.hasDraft && <DraftBadge />}
          </div>
          {deletionDate && <p className="mt-1 text-xs text-muted-foreground">Permanently deletes on {deletionDate}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {canAdd && <Button type="button" size="sm" variant="ghost" disabled={write.isPending} onClick={() => setAdding(true)}>
              <Plus aria-hidden="true" /> Add subsection
            </Button>}
          {canLink && <Button type="button" size="sm" variant="ghost" disabled={write.isPending}
              onClick={() => { setError(''); setLink(editablePageLink(section.applicablePageLink)) }}>
              <Link2 aria-hidden="true" /> {section.applicablePageLink ? 'View/edit link' : 'Link a page'}
            </Button>}
          {canSetVisibility && <Button type="button" size="sm" variant="ghost" disabled={write.isPending}
              onClick={() => { setError(''); setVisibility({
                permissionIds: section.permissionIds, permissionPaths: section.permissionPaths, audienceRestriction: section.audienceRestriction,
                stationIds: section.stationIds,
              }) }}>
              <Shield aria-hidden="true" /> Visibility
            </Button>}
          {canArchive && <Button type="button" size="sm" variant="ghost" disabled={write.isPending} onClick={() => void toggleArchive()}>
              <Archive aria-hidden="true" /> Archive section
            </Button>}
          {canRestore && <Button type="button" size="sm" variant="ghost" disabled={write.isPending} onClick={() => void toggleArchive()}>
            <ArchiveRestore aria-hidden="true" /> Unarchive section
          </Button>}
          <div className="flex items-center gap-1.5" ref={setSaveButtonContainer} />
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <SectionEditor key={`${canEdit}:${draftGeneration}`} initial={section} number={section.number} busy={write.isPending}
          readOnly={!canEdit} readOnlyLabel={section.readOnly ? undefined : 'Read-only · section edit permission required'}
          imageUploadPath={`${sectionsPath}/${section._id}/images`} saveButtonContainer={saveButtonContainer}
          onDirty={setDirty} onPreview={canPreview ? (draft) => void previewSection(draft) : undefined} onSave={async (data) => {
            try {
              await write.mutateAsync({ method: 'patch', id: section._id, data })
              toast.success('Section saved.')
              return true
            } catch (cause) {
              toast.error((cause as Error).message)
              return false
            }
          }} />
      </div>

      {preview && canPreview && <SectionPreview sections={preview} path={`${sectionsPath}/${section._id}/preview`} archived={section.readOnly}
        unsaved={dirty} onClose={() => setPreview(null)} />}
      {adding && canAdd && <CreateSectionDialog parent={section} busy={write.isPending} onClose={() => setAdding(false)} onCreate={async (data) => {
        if (dirty && !window.confirm('Discard unsaved section changes?')) return
        const result = await write.mutateAsync({ method: 'post', data })
        setAdding(false)
        setDirty(false)
        toast.success(data.copyFromSectionId ? 'Subsection copied.' : 'Subsection created.')
        await navigate({ to: sectionRoute, params: { collectionId, documentId, sectionId: result._id }, ignoreBlocker: true })
      }} />}
      <Dialog open={canSetVisibility && visibility !== null} onOpenChange={(open) => { if (!open && !write.isPending) setVisibility(null) }}>
        {visibility && <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Section visibility</DialogTitle>
            <DialogDescription>Uses the document’s {mode === 'hubPermissions' ? 'Hub permissions' : 'roles and users'} mode.</DialogDescription>
          </DialogHeader>
          <form className="space-y-4" onSubmit={saveVisibility}>
            <VisibilityPicker permission={sectionVisibility} mode={mode} value={visibility} onChange={setVisibility} sectionId={section._id}
              parentStationIds={inheritedStationIds(document, outline, section.parentSectionId)} />
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <Button type="submit" disabled={write.isPending}>Save visibility</Button>
          </form>
        </DialogContent>}
      </Dialog>
      <Dialog open={canLink && link !== null} onOpenChange={(open) => { if (!open && !write.isPending) setLink(null) }}>
        {link !== null && <DialogContent>
          <DialogHeader>
            <DialogTitle>Section page link</DialogTitle>
            <DialogDescription>Enter the full URL of the page this section applies to.</DialogDescription>
          </DialogHeader>
          <form className="space-y-4" onSubmit={saveLink}>
            <PageLinkInput value={link} disabled={write.isPending} onChange={setLink} />
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <Button type="submit" disabled={write.isPending}>Save link</Button>
          </form>
        </DialogContent>}
      </Dialog>
    </article>
  )
}
