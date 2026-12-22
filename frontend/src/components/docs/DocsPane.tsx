import { useState, type FormEvent, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors } from '@dnd-kit/core'
import { arrayMove, sortableKeyboardCoordinates } from '@dnd-kit/sortable'
import { Archive, ArchiveRestore, ArrowDownUp, ChevronRight, Eye, FileText, Folder, Pencil, Plus, Search, type LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DraftBadge, ManagedOrder, PageLinkInput } from './DocsControls'
import { VisibilityPicker, visibilityFields } from './VisibilityPicker'
import { archiveDeletionDate, collectionPermission, documentPermission, documentVisibility, editablePageLink, listKey,
  useDocsPermissions, useDocsWrite, type Collection, type Document, type VisibilityMode, type VisibilityRestriction } from './documentation'

export function DocsAction({ label, icon: Icon, disabled, onClick }: {
  label: string; icon: LucideIcon; disabled?: boolean; onClick: () => void
}) {
  return (
    <Button type="button" variant="ghost" size="icon" className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
      title={label} aria-label={label} disabled={disabled} onClick={onClick}>
      <Icon className="size-4" aria-hidden="true" />
    </Button>
  )
}

export function DocsPane({ title, query, onQuery, actions, children }: {
  title: string; query: string; onQuery: (value: string) => void; actions?: ReactNode; children: ReactNode
}) {
  return (
    <aside className="flex h-full w-52 shrink-0 flex-col border-r bg-card xl:w-60">
      <div className="shrink-0 space-y-3 border-b bg-muted/30 p-3">
        <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-1">
          <h2 className="text-sm font-semibold tracking-tight">{title}</h2>
          <div className="flex items-center">{actions}</div>
        </div>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" aria-hidden="true" />
          <Input type="search" aria-label={`Search ${title.toLowerCase()}`} placeholder={`Search ${title.toLowerCase()}…`}
            className="h-9 bg-background pl-8 text-sm" value={query} onChange={(event) => onQuery(event.target.value)} />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">{children}</div>
    </aside>
  )
}

export function DocsEmpty({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-w-0 flex-1 place-items-center bg-muted/20 p-8">
      <div className="flex max-w-sm flex-col items-center gap-3 text-center text-sm text-muted-foreground">
        <FileText className="size-7 opacity-60" aria-hidden="true" />
        <p>{children}</p>
      </div>
    </div>
  )
}

type ListItem = Collection | Document
const itemLabel = (item: ListItem) => 'name' in item ? item.name : item.title

export function DocsItemPane({ kind, path, items, selectedId, loading, loadError, readOnly = false, hubGuide = false, parentArchivedAt, onOpen, onPreview }: {
  kind: 'collection' | 'document'
  path: string
  items: ListItem[]
  selectedId?: string
  loading: boolean
  loadError?: string
  readOnly?: boolean
  hubGuide?: boolean
  parentArchivedAt?: string | null
  onOpen: (id: string) => void
  onPreview?: (id: string) => void
}) {
  const [search, setSearch] = useState('')
  const [manage, setManage] = useState(false)
  const [form, setForm] = useState<{ id?: string; name: string; link: string; visibility: VisibilityRestriction; isHubGuide?: boolean } | null>(null)
  const [error, setError] = useState('')
  const cache = useQueryClient()
  const write = useDocsWrite(path)
  const can = useDocsPermissions()
  const permission = kind === 'collection' ? collectionPermission : documentPermission
  const canAdd = !readOnly && can(`${permission}.add`)
  const canEdit = !readOnly && can(`${permission}.edit`)
  const canArchive = !readOnly && can(`${permission}.archive`)
  const canEditVisibility = kind === 'document' && !readOnly && can(documentVisibility)
  const mode: VisibilityMode = hubGuide ? 'hubPermissions' : 'rolesAndUsers'
  const selected = items.find((item) => item._id === selectedId)
  const otherHubGuide = kind === 'collection' && items.some((item) => 'name' in item && item._id !== form?.id && item.isHubGuide)
  const visible = items.filter((item) => itemLabel(item).toLowerCase().includes(search.trim().toLowerCase()))
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const Icon = kind === 'collection' ? Folder : FileText

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!form || !form.name.trim() || write.isPending || (form.id ? !canEdit : !canAdd)) return
    setError('')
    try {
      const previous = items.find((item): item is Document => item._id === form.id && 'title' in item)
      const oldMode = previous?.visibilityMode ?? 'rolesAndUsers'
      const rules = visibilityFields(mode, form.visibility)
      const visibilityChanged = canEditVisibility && previous !== undefined && (mode !== oldMode
        || JSON.stringify(rules) !== JSON.stringify(visibilityFields(oldMode, previous)))
      const previousCollection = items.find((item): item is Collection => item._id === form.id && 'name' in item)
      const defaultAudience = form.visibility.audienceRestriction ?? {}
      const audienceChanged = kind === 'collection' && Boolean(form.id) && !form.isHubGuide
        && JSON.stringify(defaultAudience) !== JSON.stringify(previousCollection?.defaultAudience ?? {})
      const data = kind === 'collection' ? { name: form.name.trim(), ...(form.id ? { isHubGuide: Boolean(form.isHubGuide) } : {}),
        ...(audienceChanged ? { defaultAudience } : {}) }
        : { title: form.name.trim(), applicablePageLink: form.link, ...(visibilityChanged ? { visibilityMode: mode, ...rules } : {}) }
      const result = await write.mutateAsync({ method: form.id ? 'patch' : 'post', id: form.id, data,
        permission: visibilityChanged && form.id ? documentVisibility : undefined })
      setForm(null)
      if (!form.id) onOpen(result._id)
      toast.success(form.id ? 'Changes saved.' : `New ${kind} created.`)
    } catch (cause) {
      setError((cause as Error).message)
    }
  }

  async function toggleArchive() {
    if (!selected || !canArchive || write.isPending) return
    if (!selected.archivedAt && !window.confirm(`Archive this ${kind}? Its contents will become read-only and unsaved section edits will be discarded.`)) return
    try {
      await write.mutateAsync(selected.archivedAt
        ? { method: 'post', id: selected._id + '/restore' }
        : { method: 'delete', id: selected._id })
      toast.success(selected.archivedAt ? `${kind === 'collection' ? 'Collection' : 'Document'} restored.` : 'Archived.')
    } catch (cause) {
      toast.error((cause as Error).message)
    }
  }

  async function reorder(sourceId: string, targetId: string) {
    if (!canEdit || write.isPending || sourceId === targetId) return
    const active = items.filter((item) => !item.archivedAt)
    const from = active.findIndex((item) => item._id === sourceId)
    const to = active.findIndex((item) => item._id === targetId)
    if (from < 0 || to < 0) return
    setError('')
    const key = listKey(path)
    await cache.cancelQueries({ queryKey: key, exact: true })
    cache.setQueryData(key, [...arrayMove(active, from, to), ...items.filter((item) => item.archivedAt)])
    try {
      await write.mutateAsync({ method: 'patch', id: 'order', data: { sourceId, targetId } })
    } catch (cause) {
      cache.setQueryData(key, items)
      void cache.invalidateQueries({ queryKey: key, exact: true })
      setError((cause as Error).message)
    }
  }

  return (
    <>
      <DocsPane title={kind === 'collection' ? 'Collections' : 'Documents'} query={search} onQuery={setSearch} actions={
        <>
          {canAdd && <DocsAction label={`New ${kind}`} icon={Plus} disabled={write.isPending}
            onClick={() => { setError(''); setForm({ name: '', link: '', visibility: {} }) }} />}
          {selected && !selected.archivedAt && canEdit && (
            <DocsAction label={`Edit ${kind}`} icon={Pencil} disabled={write.isPending} onClick={() => {
              setError('')
              const document = 'title' in selected ? selected : undefined
              setForm({ id: selected._id, name: itemLabel(selected),
                isHubGuide: 'name' in selected ? selected.isHubGuide : undefined,
                link: editablePageLink(document?.applicablePageLink),
                visibility: { permissionIds: document?.permissionIds, permissionPaths: document?.permissionPaths,
                  audienceRestriction: 'name' in selected ? selected.defaultAudience : document?.audienceRestriction,
                  stationIds: document?.stationIds } })
            }} />
          )}
          {selected && canArchive && <DocsAction label={`${selected.archivedAt ? 'Unarchive' : 'Archive'} ${kind}`}
            icon={selected.archivedAt ? ArchiveRestore : Archive} disabled={write.isPending} onClick={() => void toggleArchive()} />}
          {selected && onPreview && can(`${documentPermission}.preview`) &&
            <DocsAction label="Preview document" icon={Eye} onClick={() => onPreview(selected._id)} />}
          {canEdit && <DocsAction label={`Manage ${kind}s`} icon={ArrowDownUp} disabled={loading || write.isPending}
            onClick={() => { setError(''); setManage(true) }} />}
        </>
      }>
        {loading && <p role="status" className="p-3 text-sm text-muted-foreground">Loading…</p>}
        {loadError && <p role="alert" className="p-3 text-sm text-destructive">{loadError}</p>}
        {!loading && !loadError && !visible.length && <p className="p-3 text-sm text-muted-foreground">No {kind}s found.</p>}
        <ul className="space-y-1">
          {visible.map((item) => (
            <li key={item._id}>
              <button type="button" disabled={write.isPending} aria-current={item._id === selectedId ? 'true' : undefined}
                onClick={() => { if (selectedId !== item._id) onOpen(item._id) }}
                className="group flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-muted aria-[current=true]:bg-primary/10 aria-[current=true]:font-semibold aria-[current=true]:text-primary">
                <Icon className="size-4 shrink-0 opacity-70" aria-hidden="true" />
                <span className="min-w-0 flex-1 break-words">
                  {itemLabel(item)}
                  {'name' in item && item.isHubGuide && <span className="block text-xs font-normal text-muted-foreground">Hub User Guide</span>}
                  {item.archivedAt && <span className="block text-xs font-normal text-muted-foreground">
                    Archived (Permanently deletes on {archiveDeletionDate(item.archivedAt, parentArchivedAt)})
                  </span>}
                </span>
                {'hasDraft' in item && item.hasDraft && <DraftBadge />}
                <ChevronRight className="size-3.5 shrink-0 opacity-0 group-aria-[current=true]:opacity-70" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      </DocsPane>

      <Dialog open={Boolean(form)} onOpenChange={(open) => { if (!open && !write.isPending) setForm(null) }}>
        {form && <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{form.id ? 'Edit' : 'New'} {kind}</DialogTitle>
            <DialogDescription>Enter the {kind} details.</DialogDescription>
          </DialogHeader>
          <form onSubmit={save} className="space-y-4">
            <label className="grid gap-1 text-sm font-medium">
              {kind === 'collection' ? 'Name' : 'Title'}
              <Input required maxLength={200} disabled={write.isPending} value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })} />
            </label>
            {kind === 'document' && <PageLinkInput value={form.link} disabled={write.isPending}
              onChange={(link) => setForm({ ...form, link })} />}
            {kind === 'collection' && form.id && <div className="space-y-1">
              <label className="flex items-center gap-2 text-sm font-medium">
                <input type="checkbox" checked={Boolean(form.isHubGuide)} disabled={write.isPending || otherHubGuide}
                  onChange={(event) => setForm({ ...form, isHubGuide: event.target.checked })} />
                Hub User Guide
              </label>
              <p className="text-xs text-muted-foreground">{otherHubGuide
                ? 'Clear this setting on the current Hub User Guide collection first.'
                : 'Documents in this collection must use Hub permissions.'}</p>
            </div>}
            {kind === 'collection' && form.id && !form.isHubGuide && (
              <VisibilityPicker permission={`${collectionPermission}.edit`} collectionId={form.id} mode="rolesAndUsers"
                value={form.visibility} onChange={(visibility) => setForm({ ...form, visibility })} />
            )}
            {form.id && canEditVisibility && <>
              <p className="text-sm font-medium">Visibility mode · {hubGuide ? 'Hub permissions' : 'Roles and users'}</p>
              <VisibilityPicker permission={documentVisibility} documentId={form.id} mode={mode} value={form.visibility}
                onChange={(visibility) => setForm({ ...form, visibility })} />
            </>}
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <Button type="submit" disabled={write.isPending || !form.name.trim()}>Save</Button>
          </form>
        </DialogContent>}
      </Dialog>
      <Dialog open={manage} onOpenChange={(open) => { if (!write.isPending) setManage(open) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Manage {kind}s</DialogTitle>
            <DialogDescription>Drag active items to reorder them. Changes save automatically.</DialogDescription>
          </DialogHeader>
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={({ active, over }) => {
            if (over) void reorder(String(active.id), String(over.id))
          }}>
            <ManagedOrder items={items} busy={write.isPending} />
          </DndContext>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </DialogContent>
      </Dialog>
    </>
  )
}
