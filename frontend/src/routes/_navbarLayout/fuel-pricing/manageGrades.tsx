import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, Link, Navigate } from '@tanstack/react-router'
import { ArrowLeft, Plus } from 'lucide-react'
import {
  fuelPricingGradesApi,
  type PricingGrade,
  type PricingGradeInput,
} from '@/api/fuel-pricing/fuel-pricing-grades.api'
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
const blankGrade = { name: '', shortName: '', color: '#64748b', active: true, dashboardVisibility: true, sortOrder: 999 }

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
  const grades = useQuery({ queryKey: gradesKey, queryFn: fuelPricingGradesApi.list })
  const storeQueryKey = [...storesKey, user?.id]
  const stores = useQuery({ queryKey: storeQueryKey, queryFn: fuelPricingGradesApi.stores, enabled: tab === 'manage' })
  const activeGrades = (grades.data ?? []).filter(grade => grade.active)
  const selectedGrade = activeGrades.find(grade => grade.gradeId === selectedGradeId) ?? activeGrades[0]
  const save = useMutation({
    mutationFn: ({ gradeId, fields }: { gradeId?: string; fields: PricingGradeInput }) =>
      gradeId ? fuelPricingGradesApi.update(gradeId, fields) : fuelPricingGradesApi.create(fields),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: gradesKey }),
        queryClient.invalidateQueries({ queryKey: storesKey }),
      ])
      setEditor(null)
    },
  })
  const assignment = useMutation({
    mutationFn: ({ storeId, gradeId, linked }: { storeId: string; gradeId: string; linked: boolean }) =>
      fuelPricingGradesApi.setAssignment(storeId, gradeId, linked),
    onSuccess: (store) => {
      queryClient.setQueryData<typeof stores.data>(storeQueryKey, current =>
        current?.map(item => item._id === store._id ? store : item))
    },
  })

  function openEditor(grade?: PricingGrade) {
    save.reset()
    setEditor({ grade })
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
              <Button onClick={() => openEditor()}><Plus className="size-4" /> Add grade</Button>
            </div>
            {grades.data?.length === 0 && <p className="rounded-lg border bg-white p-4 text-sm text-slate-600">No pricing grades yet.</p>}
            {grades.data?.map(grade => (
              <div key={grade.gradeId} className="flex items-start justify-between gap-3 rounded-lg border bg-white p-4">
                <div className="min-w-0 space-y-1">
                  <p className="flex items-center gap-2 font-medium text-slate-900">
                    <span className="size-3 shrink-0 rounded-full border" style={{ backgroundColor: grade.color }} aria-hidden="true" />
                    <span className="break-words">{grade.name}</span>
                  </p>
                  <p className="break-words text-sm text-slate-600">{grade.shortName}</p>
                  <p className="text-sm text-slate-600">{grade.active ? 'Active' : 'Inactive'} · {grade.dashboardVisibility ? 'Shown on dashboard' : 'Hidden from dashboard'}</p>
                </div>
                <Button variant="outline" size="sm" aria-label={`Edit ${grade.name}`} onClick={() => openEditor(grade)}>Edit</Button>
              </div>
            ))}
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
    const { name, shortName, color, active, dashboardVisibility, sortOrder } = draft
    onSave({ gradeId: grade?.gradeId, fields: { name, shortName, color, active, dashboardVisibility, sortOrder } })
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
      <label className="block space-y-1 text-sm font-medium">
        <span>Sort order</span>
        <Input type="number" required min={0} max={2147483647} step={1}
          value={Number.isNaN(draft.sortOrder) ? '' : draft.sortOrder}
          onChange={event => setDraft({ ...draft, sortOrder: event.target.valueAsNumber })} />
      </label>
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
