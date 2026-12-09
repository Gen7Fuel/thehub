import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, Link, Navigate } from '@tanstack/react-router'
import { ArrowLeft, GripVertical, Plus } from 'lucide-react'
import { DndContext, KeyboardSensor, PointerSensor, TouchSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { fuelPricingGradesService } from '@/api/fuel-pricing/fuel-pricing-grades.service'
import type { PricingGrade, PricingGradeInput } from '@/api/fuel-pricing/fuel-pricing.types'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useAuth } from '@/context/AuthContext'

export const Route = createFileRoute('/_navbarLayout/fuel-pricing/manageGrades')({
  validateSearch: (search: Record<string, unknown>): { from?: 'mobile' } =>
    search.from === 'mobile' ? { from: 'mobile' } : {},
  component: ManageGradesRoute,
})

const gradesKey = ['fuel-pricing-grades']
const storesKey = ['fuel-pricing-grade-stores']
const blankGrade = { name: '', shortName: '', color: '#64748b', active: true, dashboardVisibility: true }

function ManageGradesRoute() {
  const { user } = useAuth()
  const { from } = Route.useSearch()
  if (!user?.access?.fuelPricing?.manageFuelGrade) return <Navigate to="/no-access" replace />
  return <ManageGradesPage backTo={from === 'mobile' ? '/fuel-pricing-mobile' : '/fuel-pricing/pricing'} />
}

function ManageGradesPage({ backTo }: { backTo: '/fuel-pricing-mobile' | '/fuel-pricing/pricing' }) {
  const { user } = useAuth()
  const queryClient = useQueryClient()
  const [tab, setTab] = useState('grades')
  const [selectedGradeId, setSelectedGradeId] = useState('')
  const [editor, setEditor] = useState<{ grade?: PricingGrade } | null>(null)
  const grades = useQuery({ queryKey: gradesKey, queryFn: fuelPricingGradesService.list })
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const reorder = useMutation({
    mutationFn: (orderedGrades: PricingGrade[]) => fuelPricingGradesService.reorder(orderedGrades.map(grade => grade.gradeId)),
    onSuccess: async (orderedGrades) => {
      queryClient.setQueryData(gradesKey, orderedGrades)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: gradesKey }),
        queryClient.invalidateQueries({ queryKey: ['fuel-pricing-matrix'] }),
      ])
    },
    onError: () => queryClient.invalidateQueries({ queryKey: gradesKey }),
  })
  const displayedGrades = reorder.isPending ? (reorder.variables ?? grades.data ?? []) : (grades.data ?? [])
  const storeQueryKey = [...storesKey, user?.id]
  const stores = useQuery({ queryKey: storeQueryKey, queryFn: fuelPricingGradesService.stores, enabled: tab === 'manage' })
  const activeGrades = (grades.data ?? []).filter(grade => grade.active)
  const selectedGrade = activeGrades.find(grade => grade.gradeId === selectedGradeId) ?? activeGrades[0]
  const save = useMutation({
    mutationFn: ({ gradeId, fields }: { gradeId?: string; fields: PricingGradeInput }) =>
      gradeId ? fuelPricingGradesService.update(gradeId, fields) : fuelPricingGradesService.create(fields),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: gradesKey }),
        queryClient.invalidateQueries({ queryKey: storesKey }),
        queryClient.invalidateQueries({ queryKey: ['location-by-name'] }),
      ])
      setEditor(null)
    },
  })
  const assignment = useMutation({
    mutationFn: ({ storeId, gradeId, linked }: { storeId: string; gradeId: string; linked: boolean }) =>
      fuelPricingGradesService.setAssignment(storeId, gradeId, linked),
    onSuccess: (store) => {
      queryClient.setQueryData<typeof stores.data>(storeQueryKey, current =>
        current?.map(item => item._id === store._id ? store : item))
      return queryClient.invalidateQueries({ queryKey: ['location-by-name'] })
    },
  })

  function openEditor(grade?: PricingGrade) {
    save.reset()
    setEditor({ grade })
  }

  function handleDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id || reorder.isPending) return
    const from = displayedGrades.findIndex(grade => grade.gradeId === active.id)
    const to = displayedGrades.findIndex(grade => grade.gradeId === over.id)
    if (from < 0 || to < 0) return
    reorder.mutate(arrayMove(displayedGrades, from, to))
  }

  return (
    <div className="h-full w-full overflow-y-auto bg-slate-50">
      <main className="mx-auto max-w-3xl space-y-5 px-4 py-5 sm:px-6">
        <Link to={backTo} className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 hover:text-slate-900">
          <ArrowLeft className="size-4" /> Fuel Pricing
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Manage Grades</h1>

        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="grid w-full grid-cols-2 sm:w-64">
            <TabsTrigger value="grades">Grades</TabsTrigger>
            <TabsTrigger value="manage">Manage</TabsTrigger>
          </TabsList>

          {grades.isPending && <p className="mt-4 text-sm text-slate-600">Loading grades…</p>}
          {grades.isError && <p className="mt-4 text-sm text-red-700" role="alert">{grades.error.message}</p>}

          <TabsContent value="grades" className="space-y-3">
            <div className="flex justify-end">
              <Button disabled={reorder.isPending} onClick={() => openEditor()}><Plus className="size-4" /> Add grade</Button>
            </div>
            {grades.data?.length === 0 && <p className="rounded-lg border bg-white p-4 text-sm text-slate-600">No pricing grades yet.</p>}
            {reorder.isError && <p className="text-sm text-red-700" role="alert">{reorder.error.message}</p>}
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
              <SortableContext items={displayedGrades.map(grade => grade.gradeId)} strategy={verticalListSortingStrategy}>
                {displayedGrades.map(grade => (
                  <SortableGradeCard key={grade.gradeId} grade={grade} disabled={reorder.isPending}
                    canReorder={displayedGrades.length > 1} onEdit={() => openEditor(grade)} />
                ))}
              </SortableContext>
            </DndContext>
          </TabsContent>

          <TabsContent value="manage" className="space-y-4 rounded-lg border bg-white p-4">
            <label className="block space-y-1 text-sm font-medium">
              <span>Grade to assign</span>
              <select
                className="block min-h-10 w-full rounded-md border bg-white px-3"
                value={selectedGrade?.gradeId ?? ''}
                disabled={!selectedGrade || assignment.isPending}
                onChange={event => setSelectedGradeId(event.target.value)}
              >
                {!selectedGrade && <option value="">No active grades</option>}
                {activeGrades.map(grade => <option key={grade.gradeId} value={grade.gradeId}>{grade.name}</option>)}
              </select>
            </label>
            {stores.isPending && <p className="text-sm text-slate-600">Loading stores…</p>}
            {stores.isError && <p className="text-sm text-red-700" role="alert">{stores.error.message}</p>}
            {assignment.isError && <p className="text-sm text-red-700" role="alert">{assignment.error.message}</p>}
            {stores.data?.length === 0 && <p className="text-sm text-slate-600">No stores in your site access.</p>}
            {selectedGrade && stores.data?.map(store => {
              const linked = store.availableGradeIds?.includes(selectedGrade.gradeId) ?? false
              return (
                <label key={store._id} className="flex min-h-11 items-center gap-3 rounded-md border p-3 text-sm">
                  <input
                    type="checkbox"
                    className="size-4"
                    checked={linked}
                    disabled={assignment.isPending}
                    onChange={event => assignment.mutate({
                      storeId: store._id, gradeId: selectedGrade.gradeId, linked: event.target.checked,
                    })}
                  />
                  {store.site || store.stationName}
                </label>
              )
            })}
          </TabsContent>
        </Tabs>

        <Dialog open={editor !== null} onOpenChange={open => { if (!open && !save.isPending) setEditor(null) }}>
          {editor && (
            <DialogContent className="max-h-[90dvh] overflow-y-auto">
              <DialogHeader>
                <DialogTitle>{editor.grade ? 'Edit grade' : 'Add grade'}</DialogTitle>
                <DialogDescription>Set how the grade is named and shown in Fuel Pricing.</DialogDescription>
              </DialogHeader>
              <GradeForm grade={editor.grade} pending={save.isPending} error={save.error?.message} onSave={save.mutate} />
            </DialogContent>
          )}
        </Dialog>
      </main>
    </div>
  )
}

function SortableGradeCard({ grade, disabled, canReorder, onEdit }: {
  grade: PricingGrade
  disabled: boolean
  canReorder: boolean
  onEdit: () => void
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: grade.gradeId, disabled: disabled || !canReorder })
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`relative flex items-start gap-3 rounded-lg border bg-white p-4 ${isDragging ? 'z-20 shadow-md' : ''}`}>
      {canReorder && (
        <button ref={setActivatorNodeRef} type="button"
          className="flex size-10 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 active:cursor-grabbing disabled:opacity-50" disabled={disabled}
          aria-label={`Reorder ${grade.name}`} {...attributes} {...listeners}>
          <GripVertical className="size-5" />
        </button>
      )}
      <div className="min-w-0 flex-1 space-y-1">
        <p className="flex items-center gap-2 font-medium text-slate-900">
          <span className="size-3 shrink-0 rounded-full border" style={{ backgroundColor: grade.color }} aria-hidden="true" />
          <span className="break-words">{grade.name}</span>
        </p>
        <p className="break-words text-sm text-slate-600">{grade.shortName}</p>
        <p className="text-sm text-slate-600">{grade.active ? 'Active' : 'Inactive'} · {grade.dashboardVisibility ? 'Shown on dashboard' : 'Hidden from dashboard'}</p>
      </div>
      <Button variant="outline" size="sm" disabled={disabled} aria-label={`Edit ${grade.name}`} onClick={onEdit}>Edit</Button>
    </div>
  )
}

function GradeForm({ grade, pending, error, onSave }: {
  grade?: PricingGrade
  pending: boolean
  error?: string
  onSave: (input: { gradeId?: string; fields: PricingGradeInput }) => void
}) {
  const [draft, setDraft] = useState(grade ?? blankGrade)
  const willDeactivate = grade?.active && !draft.active
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const { name, shortName, color, active, dashboardVisibility } = draft
    onSave({ gradeId: grade?.gradeId, fields: { name, shortName, color, active, dashboardVisibility } })
  }
  return (
    <form onSubmit={submit} className="space-y-4">
      <label className="block space-y-1 text-sm font-medium">
        <span>Name</span>
        <Input required maxLength={80} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} />
      </label>
      <div className="grid grid-cols-[1fr_auto] gap-3">
        <label className="block space-y-1 text-sm font-medium">
          <span>Short name</span>
          <Input required maxLength={16} value={draft.shortName} onChange={event => setDraft({ ...draft, shortName: event.target.value })} />
        </label>
        <label className="block space-y-1 text-sm font-medium">
          <span>Color</span>
          <Input className="w-16 p-1" type="color" value={draft.color} onChange={event => setDraft({ ...draft, color: event.target.value })} />
        </label>
      </div>
      <label className="flex items-center gap-2 text-sm font-medium">
        <input type="checkbox" checked={draft.active} onChange={event => setDraft({ ...draft, active: event.target.checked })} /> Active
      </label>
      <label className="flex items-center gap-2 text-sm font-medium">
        <input type="checkbox" checked={draft.dashboardVisibility} onChange={event => setDraft({ ...draft, dashboardVisibility: event.target.checked })} /> Show on dashboard
      </label>
      {willDeactivate && <p className="rounded-md bg-amber-50 p-2 text-sm text-amber-900">Deactivating this grade removes it from every linked store.</p>}
      {grade && <p className="text-xs text-slate-500">Created {new Date(grade.createdAt).toLocaleDateString()} · Updated {new Date(grade.updatedAt).toLocaleDateString()}</p>}
      {error && <p className="text-sm text-red-700" role="alert">{error}</p>}
      <Button type="submit" disabled={pending} className="w-full">{pending ? 'Saving…' : willDeactivate ? 'Deactivate grade' : 'Save grade'}</Button>
    </form>
  )
}
