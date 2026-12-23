import { useEffect, useMemo, useState } from 'react'
import { createFileRoute, Outlet, useNavigate, useParams } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors } from '@dnd-kit/core'
import { arrayMove, sortableKeyboardCoordinates } from '@dnd-kit/sortable'
import { FileUp, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { DocsAction, DocsEmpty, DocsPane } from '@/components/docs/DocsPane'
import { SectionOutline } from '@/components/docs/DocsControls'
import { CreateSectionDialog, DocsDocumentContext } from '@/components/docs/DocsSectionDialog'
import { WordImportDialog } from '@/components/docs/WordImportDialog'
import {
  collectionsPath, documentListPath, listKey, orderedSections, sectionListPath, sectionPermission, sectionRoute,
  useDocsList, useDocsPermissions, useDocsWrite, type Collection, type Document, type OutlineSection, type Section,
} from '@/components/docs/documentation'

export const Route = createFileRoute('/_navbarLayout/docs/$collectionId/$documentId')({
  component: DocumentWorkspace,
  remountDeps: ({ params }) => params.documentId,
})

function groupSections(sections: OutlineSection[]) {
  const byParent = new Map<string | null, OutlineSection[]>()
  for (const section of sections) {
    const siblings = byParent.get(section.parentSectionId) ?? []
    siblings.push(section)
    byParent.set(section.parentSectionId, siblings)
  }
  return byParent
}

function DocumentWorkspace() {
  const { collectionId, documentId } = Route.useParams()
  const sectionId = useParams({ from: '/_navbarLayout/docs/$collectionId/$documentId/$sectionId', shouldThrow: false })?.sectionId
  const navigate = useNavigate()
  const cache = useQueryClient()
  const [filter, setFilter] = useState('')
  const [creating, setCreating] = useState(false)
  const [branchOverrides, setBranchOverrides] = useState<{ selection?: string; branches: Map<string, boolean> }>(
    () => ({ branches: new Map() }),
  )
  const [importing, setImporting] = useState(false)
  const collections = useDocsList<Collection>(collectionsPath, false).data ?? []
  const collection = collections.find((item) => item._id === collectionId)
  const document = useDocsList<Document>(documentListPath(collectionId), false).data?.find((item) => item._id === documentId)
  const path = sectionListPath(collectionId, documentId)
  const can = useDocsPermissions()
  const canRead = can(sectionPermission)
  const canSort = can(`${sectionPermission}.edit`)
  const canAdd = can(`${sectionPermission}.add`)
  const sections = useDocsList<Section>(path, canRead)
  const write = useDocsWrite(path)
  const readOnly = Boolean(collection?.archivedAt || document?.archivedAt)
  const outline = useMemo(() => orderedSections(sections.data ?? [], readOnly), [sections.data, readOnly])
  const activePath = useMemo(() => {
    const byId = new Map(outline.map((section) => [section._id, section]))
    const path = new Set<string>()
    for (let item = sectionId ? byId.get(sectionId) : undefined; item && !path.has(item._id);
      item = item.parentSectionId ? byId.get(item.parentSectionId) : undefined) {
      path.add(item._id)
    }
    return path
  }, [outline, sectionId])
  const query = filter.trim().toLowerCase()
  useEffect(() => {
    setBranchOverrides((current) => current.selection === sectionId ? current : { selection: sectionId, branches: new Map() })
  }, [sectionId])
  const collapsed = new Set(outline.filter((item) => {
    const override = branchOverrides.selection === sectionId ? branchOverrides.branches.get(item._id) : undefined
    return !(override ?? (Boolean(query) || (item._id !== sectionId && activePath.has(item._id))))
  }).map((item) => item._id))
  const visible = useMemo(() => {
    if (!query) return groupSections(outline)
    const matches = new Set<string>()
    for (let i = outline.length - 1; i >= 0; i--) {
      const item = outline[i]
      if (matches.has(item._id) || `${item.number} ${item.title}`.toLowerCase().includes(query)) {
        matches.add(item._id)
        if (item.parentSectionId) matches.add(item.parentSectionId)
      }
    }
    return groupSections(outline.filter((item) => matches.has(item._id)))
  }, [outline, query])
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  function openSection(id: string) {
    if (id !== sectionId) void navigate({ to: sectionRoute, params: { collectionId, documentId, sectionId: id } })
  }

  async function reorder(sourceId: string, targetId: string) {
    if (!canSort || sourceId === targetId || query || write.isPending || readOnly) return
    const source = outline.find((item) => item._id === sourceId)
    if (!source || source.readOnly) return
    const siblings = visible.get(source.parentSectionId) ?? []
    const active = siblings.filter((item) => !item.readOnly)
    const from = active.findIndex((item) => item._id === sourceId)
    const to = active.findIndex((item) => item._id === targetId)
    if (from < 0 || to < 0) return

    const groups = new Map(visible)
    groups.set(source.parentSectionId, [...arrayMove(active, from, to), ...siblings.filter((item) => item.readOnly)])
    const pending = [...(groups.get(null) ?? [])].reverse()
    const next: Section[] = []
    while (pending.length) {
      const section = pending.pop()!
      next.push(section)
      pending.push(...[...(groups.get(section._id) ?? [])].reverse())
    }
    const key = listKey(path)
    await cache.cancelQueries({ queryKey: key, exact: true })
    cache.setQueryData(key, next)
    try {
      await write.mutateAsync({ method: 'patch', id: 'order', data: { sectionId: sourceId, targetId } })
    } catch (error) {
      cache.setQueryData(key, sections.data)
      void cache.invalidateQueries({ queryKey: key, exact: true })
      toast.error((error as Error).message)
    }
  }

  if (!collection || !document) return <DocsEmpty>Document not found.</DocsEmpty>
  if (!canRead) return <DocsEmpty>You need section access to read this draft.</DocsEmpty>
  const selected = outline.some((item) => item._id === sectionId)
  return (
    <DocsDocumentContext.Provider value={{ collection, document, collections, outline, sectionsPath: path, readOnly }}>
      <DocsPane key={documentId} title="Sections" query={filter} onQuery={setFilter} actions={
        canAdd && <>
          <DocsAction label="New section" icon={Plus} disabled={readOnly || !sections.isSuccess || write.isPending}
            onClick={() => setCreating(true)} />
          <DocsAction label="Import Word" icon={FileUp} disabled={readOnly || !sections.isSuccess || write.isPending}
            onClick={() => setImporting(true)} />
        </>
      }>
        {readOnly && <p className="px-2 py-1.5 text-xs text-muted-foreground">Archived workspace · read-only</p>}
        {sections.isLoading && <p role="status" className="p-3 text-sm text-muted-foreground">Loading…</p>}
        {sections.error && <p role="alert" className="p-3 text-sm text-destructive">{sections.error.message}</p>}
        {sections.isSuccess && !visible.size && <p className="p-3 text-sm text-muted-foreground">No sections found.</p>}
        <DndContext sensors={sensors} collisionDetection={(args) => closestCenter({
          ...args,
          droppableContainers: args.droppableContainers.filter(
            (container) => container.data.current?.parentId === args.active.data.current?.parentId,
          ),
        })} onDragEnd={({ active, over }) => { if (over) void reorder(String(active.id), String(over.id)) }}>
          <SectionOutline siblingsByParent={visible} parentId={null} selectedId={sectionId ?? ''}
            activePath={activePath} collapsed={collapsed} onToggle={(id) => setBranchOverrides((previous) => {
              const branches = new Map(previous.selection === sectionId ? previous.branches : undefined)
              branches.set(id, collapsed.has(id))
              return { selection: sectionId, branches }
            })}
            busy={write.isPending} canReorder={canSort && !query} onSelect={openSection} />
        </DndContext>
      </DocsPane>
      {selected ? <Outlet /> : <DocsEmpty>{sectionId && sections.isSuccess ? 'Section not found.' : 'Select a section to open the editor.'}</DocsEmpty>}
      {importing && canAdd && !readOnly && <WordImportDialog path={path} onClose={() => setImporting(false)}
        onImported={async (id) => {
          await Promise.all([
            cache.invalidateQueries({ queryKey: listKey(path), exact: true }),
            cache.invalidateQueries({ queryKey: listKey(path.replace(/\/sections$/, '/preview')), exact: true }),
            cache.invalidateQueries({ queryKey: listKey(documentListPath(collectionId)), exact: true }),
            cache.invalidateQueries({ queryKey: ['docs', 'section-versions'] }),
            cache.invalidateQueries({ queryKey: ['docs', 'copy-sources'] }),
          ])
          setImporting(false)
          setFilter('')
          openSection(id)
        }} />}
      {creating && <CreateSectionDialog busy={write.isPending} onClose={() => setCreating(false)} onCreate={async (data) => {
        const result = await write.mutateAsync({ method: 'post', data })
        setCreating(false)
        setFilter('')
        openSection(result._id)
      }} />}
    </DocsDocumentContext.Provider>
  )
}
