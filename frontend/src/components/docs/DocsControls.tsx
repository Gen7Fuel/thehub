import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { GripVertical } from 'lucide-react'
import { Input } from '@/components/ui/input'
import type { Collection, Document, OutlineSection } from './documentation'

export function DraftBadge() {
  return (
    <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-950">
      Draft
    </span>
  )
}

export function PageLinkInput({ value, disabled, onChange }: {
  value: string
  disabled: boolean
  onChange: (value: string) => void
}) {
  return (
    <label className="grid gap-1 text-sm font-medium">
      Page link (optional)
      <Input type="url" value={value} disabled={disabled} maxLength={2048} placeholder="https://example.com/page"
        onChange={(event) => onChange(event.target.value)} />
    </label>
  )
}

export function ManagedOrder({ items, busy }: { items: Array<Collection | Document>; busy: boolean }) {
  const active = items.filter((item) => !item.archivedAt)
  const archived = items.filter((item) => item.archivedAt)
  if (!items.length) return <p className="text-sm text-muted-foreground">No items to manage.</p>

  return (
    <ul className="max-h-80 space-y-1 overflow-auto p-1">
      <SortableContext items={active.map((item) => item._id)} strategy={verticalListSortingStrategy}>
        {active.map((item) => (
          <ManagedOrderRow key={item._id} id={item._id} label={'name' in item ? item.name : item.title} busy={busy} />
        ))}
      </SortableContext>
      {archived.map((item) => (
        <li key={item._id} className="flex items-center justify-between gap-2 rounded-md border p-2 text-sm text-muted-foreground">
          <span className="min-w-0 break-words">{'name' in item ? item.name : item.title}</span>
          <span className="shrink-0 text-xs">Archived</span>
        </li>
      ))}
    </ul>
  )
}

function ManagedOrderRow({ id, label, busy }: { id: string; label: string; busy: boolean }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id, disabled: busy,
  })
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }}
      className={`relative flex items-center gap-2 rounded-md border bg-card p-2 text-sm ${isDragging ? 'z-20 shadow-md' : ''}`}>
      <button ref={setActivatorNodeRef} type="button" disabled={busy}
        className="shrink-0 touch-none cursor-grab rounded p-1 text-muted-foreground hover:bg-muted active:cursor-grabbing"
        {...attributes} {...listeners} aria-label={`Reorder ${label}`}>
        <GripVertical className="size-4" aria-hidden="true" />
      </button>
      <span className="min-w-0 break-words">{label}</span>
    </li>
  )
}

interface OutlineProps {
  siblingsByParent: Map<string | null, OutlineSection[]>
  parentId: string | null
  selectedId: string
  busy: boolean
  canReorder: boolean
  onSelect: (id: string) => void
}

export function SectionOutline({ siblingsByParent, parentId, ...props }: OutlineProps) {
  const siblings = siblingsByParent.get(parentId)
  if (!siblings?.length) return null

  return (
    <SortableContext items={siblings.filter((item) => !item.readOnly).map((item) => item._id)}
      strategy={verticalListSortingStrategy}>
      <ul className={parentId ? 'ml-3 space-y-1 border-l pl-1' : 'space-y-1'}>
        {siblings.map((item) => (
          <SortableOutlineRow key={item._id} item={item} siblingsByParent={siblingsByParent}
            parentId={parentId} {...props} />
        ))}
      </ul>
    </SortableContext>
  )
}

function SortableOutlineRow({ item, parentId, selectedId, busy, canReorder, onSelect, siblingsByParent }: OutlineProps & {
  item: OutlineSection
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: item._id,
    disabled: busy || item.readOnly || !canReorder,
    data: { parentId },
  })

  return (
    <li ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }}
      className={isDragging ? 'relative z-20 rounded-md bg-card opacity-90 shadow-md' : undefined}>
      <div className={'flex items-center ' + (item.readOnly ? 'opacity-55' : '')}>
        {!item.readOnly && canReorder && (
          <button ref={setActivatorNodeRef} type="button" disabled={busy}
            className="shrink-0 touch-none cursor-grab rounded p-1 text-muted-foreground hover:bg-muted active:cursor-grabbing"
            {...attributes} {...listeners} aria-label={'Reorder ' + item.title}>
            <GripVertical className="size-4" aria-hidden="true" />
          </button>
        )}
        <button type="button" disabled={busy} aria-current={selectedId === item._id ? 'true' : undefined}
          className="flex min-w-0 flex-1 gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-muted aria-[current=true]:bg-primary/10 aria-[current=true]:font-semibold aria-[current=true]:text-primary"
          onClick={() => onSelect(item._id)}>
          {item.number && <span className="shrink-0 text-muted-foreground">{item.number}</span>}
          <span className="min-w-0 break-words">{item.title}</span>
          {item.number && item.hasDraft && <span className="ml-auto"><DraftBadge /></span>}
          {!item.number && <span className="ml-auto text-xs">Archived</span>}
        </button>
      </div>
      <SectionOutline siblingsByParent={siblingsByParent} parentId={item._id}
        selectedId={selectedId} busy={busy} canReorder={canReorder} onSelect={onSelect} />
    </li>
  )
}

