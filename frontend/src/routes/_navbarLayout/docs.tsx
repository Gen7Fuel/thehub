import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, useBlocker } from '@tanstack/react-router'
import { apiClient } from '@/api/core/clients'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { SectionEditor, type SectionDraft } from '@/components/docs/SectionEditor'
import { useAuth } from '@/context/AuthContext'

export const Route = createFileRoute('/_navbarLayout/docs')({ component: DocsPage })

interface Collection { _id: string; name: string; slug: string }
interface Document { _id: string; title: string; slug: string }
interface Section extends SectionDraft { _id: string; parentSectionId: string | null }
type ItemType = 'collection' | 'document' | 'section'

interface ItemForm {
  type: ItemType
  path: string
  id?: string
  name: string
  slug: string
  parentSectionId?: string
  sortOrder?: number
}

const collectionsPath = '/documentation/collections'
const listKey = (path: string) => ['docs', path]
const slugFromName = (name: string) => name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 120).replace(/-$/, '')

function orderedSections(sections: Section[]) {
  const counters = new Map<string | null, number>()
  const labels = new Map<string, string>()
  return sections.map((section) => {
    const parent = section.parentSectionId
    const index = (counters.get(parent) ?? 0) + 1
    counters.set(parent, index)
    const number = parent ? `${labels.get(parent)}.${index}` : String(index)
    labels.set(section._id, number)
    return { ...section, number }
  })
}

function DocsPage() {
  const { user } = useAuth()
  return user?.access?.docManager?.value === true
    ? <DocsWorkspace />
    : <p className="mx-auto max-w-6xl p-6">Doc Manager access is required.</p>
}

function DocsWorkspace() {
  const cache = useQueryClient()
  const [collectionId, setCollectionId] = useState('')
  const [documentId, setDocumentId] = useState('')
  const [sectionId, setSectionId] = useState('')
  const [form, setForm] = useState<ItemForm | null>(null)
  const [dirty, setDirty] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const documentsPath = `${collectionsPath}/${collectionId}/documents`
  const sectionsPath = `${documentsPath}/${documentId}/sections`

  const collections = useQuery({
    queryKey: listKey(collectionsPath),
    queryFn: async ({ signal }) => (await apiClient.get<Collection[]>(collectionsPath, { signal })).data,
  })
  const collection = collections.data?.find((item) => item._id === collectionId)
  const documents = useQuery({
    queryKey: listKey(documentsPath),
    enabled: Boolean(collection),
    queryFn: async ({ signal }) => (await apiClient.get<Document[]>(documentsPath, { signal })).data,
  })
  const document = documents.data?.find((item) => item._id === documentId)
  const sections = useQuery({
    queryKey: listKey(sectionsPath),
    enabled: Boolean(document),
    queryFn: async ({ signal }) => (await apiClient.get<Section[]>(sectionsPath, { signal })).data,
  })
  const outline = orderedSections(sections.data ?? [])
  const section = outline.find((item) => item._id === sectionId)
  const write = useMutation({
    mutationFn: async ({ method, path, id, data }: {
      method: 'post' | 'patch' | 'delete'
      path: string
      id?: string
      data?: object
    }) => (await apiClient.request<{ _id: string }>({
      method,
      url: id ? `${path}/${id}` : path,
      data,
    })).data,
    onSuccess: async (_, { path }) => {
      await cache.invalidateQueries({ queryKey: listKey(path), exact: true })
    },
  })

  useBlocker({
    shouldBlockFn: () => write.isPending || (dirty && !window.confirm('Discard unsaved section changes?')),
    enableBeforeUnload: dirty || write.isPending,
  })

  const queryError = collections.error || documents.error || sections.error
  const canChangeSelection = () => !dirty || window.confirm('Discard unsaved section changes?')
  function selectItem(type: ItemType, id: string) {
    if (type === 'collection') {
      setCollectionId(id)
      setDocumentId('')
    }
    if (type === 'document') setDocumentId(id)
    setSectionId(type === 'section' ? id : '')
    setDirty(false)
  }

  async function saveItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!form || !form.name.trim()) return
    if (!form.id && !canChangeSelection()) return
    setError('')
    setNotice('')
    const name = form.name.trim()
    const data = form.type === 'section'
      ? { title: name, parentSectionId: form.parentSectionId ?? null, sortOrder: form.sortOrder }
      : { [form.type === 'collection' ? 'name' : 'title']: name, slug: form.slug }
    try {
      const item = await write.mutateAsync({ method: form.id ? 'patch' : 'post', path: form.path, id: form.id, data })
      if (!form.id) selectItem(form.type, item._id)
      setForm(null)
      setNotice(form.id ? 'Changes saved.' : `New ${form.type} created.`)
    } catch (cause) {
      setError((cause as Error).message)
    }
  }

  async function archive(type: ItemType, path: string, id: string) {
    if (!window.confirm(`Archive this ${type} and hide its contents? Unsaved changes will be discarded.`)) return
    setError('')
    setNotice('')
    try {
      await write.mutateAsync({ method: 'delete', path, id })
      selectItem(type, '')
      setNotice(`The ${type} was archived.`)
    } catch (cause) {
      setError((cause as Error).message)
    }
  }

  function newSection(parentSectionId?: string) {
    const siblings = outline.filter((item) => item.parentSectionId === (parentSectionId ?? null))
    const lastOrder = siblings.at(-1)?.sortOrder ?? -1
    setError('')
    setForm({ type: 'section', path: sectionsPath, name: '', slug: '', parentSectionId, sortOrder: Math.min(lastOrder + 1, Number.MAX_SAFE_INTEGER) })
  }

  return (
    <main className="mx-auto max-w-7xl space-y-5 px-4 py-6 sm:px-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Doc Manager</h1>
        <p className="mt-1 text-sm text-muted-foreground">Manage documentation drafts.</p>
      </header>
      {(queryError || (error && !form)) && (
        <div role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">
          {queryError?.message || error}
          {queryError && <Button className="ml-2" variant="outline" size="sm" onClick={() => {
            void cache.refetchQueries({ queryKey: ['docs'], type: 'active' })
          }}>Retry</Button>}
        </div>
      )}
      {notice && <p role="status" className="text-sm text-muted-foreground">{notice}</p>}

      <fieldset disabled={write.isPending} className="grid min-w-0 gap-4 rounded-lg border bg-card p-4 sm:grid-cols-2">
        <div className="min-w-0 space-y-2">
          <label htmlFor="docs-collection" className="text-sm font-medium">Collection</label>
          <select id="docs-collection" className="w-full rounded-md border bg-background p-2 text-sm" value={collectionId}
            onChange={(event) => { if (canChangeSelection()) selectItem('collection', event.target.value) }}>
            <option value="">{collections.isLoading ? 'Loading collections…' : 'Select a collection'}</option>
            {collections.data?.map((item) => <option key={item._id} value={item._id}>{item.name}</option>)}
          </select>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => {
              setError('')
              setForm({ type: 'collection', path: collectionsPath, name: '', slug: '' })
            }}>New collection</Button>
            {collection && <>
              <Button variant="ghost" size="sm" onClick={() => {
                setError('')
                setForm({ type: 'collection', path: collectionsPath, id: collection._id, name: collection.name, slug: collection.slug })
              }}>Edit collection</Button>
              <Button variant="ghost" size="sm" onClick={() => void archive('collection', collectionsPath, collection._id)}>Archive collection</Button>
            </>}
          </div>
        </div>
        <div className="min-w-0 space-y-2">
          <label htmlFor="docs-document" className="text-sm font-medium">Document</label>
          <select id="docs-document" className="w-full rounded-md border bg-background p-2 text-sm disabled:opacity-60" value={documentId} disabled={!collection}
            onChange={(event) => { if (canChangeSelection()) selectItem('document', event.target.value) }}>
            <option value="">{documents.isLoading ? 'Loading documents…' : 'Select a document'}</option>
            {documents.data?.map((item) => <option key={item._id} value={item._id}>{item.title}</option>)}
          </select>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={!collection} onClick={() => {
              setError('')
              setForm({ type: 'document', path: documentsPath, name: '', slug: '' })
            }}>New document</Button>
            {document && <>
              <Button variant="ghost" size="sm" onClick={() => {
                setError('')
                setForm({ type: 'document', path: documentsPath, id: document._id, name: document.title, slug: document.slug })
              }}>Edit document</Button>
              <Button variant="ghost" size="sm" onClick={() => void archive('document', documentsPath, document._id)}>Archive document</Button>
            </>}
          </div>
        </div>
      </fieldset>

      {document && <div className="grid gap-4 lg:grid-cols-[17rem_minmax(0,1fr)]">
        <aside className="min-w-0 rounded-lg border bg-card p-4" aria-label="Document outline">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="font-semibold">Sections</h2>
            <Button type="button" variant="outline" size="sm" disabled={write.isPending || !sections.isSuccess}
              onClick={() => newSection()}>New section</Button>
          </div>
          <ul className="space-y-1">
            {outline.map((item) => (
              <li key={item._id} style={{ paddingInlineStart: Math.min(item.number.split('.').length - 1, 8) * 10 }}>
                <button type="button" disabled={write.isPending} aria-current={sectionId === item._id ? 'true' : undefined}
                  className="flex w-full gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-muted aria-current:bg-accent"
                  onClick={() => {
                    if (sectionId !== item._id && canChangeSelection()) selectItem('section', item._id)
                  }}>
                  <span className="shrink-0 text-muted-foreground">{item.number}</span>
                  <span className="min-w-0 break-words">{item.title}</span>
                </button>
              </li>
            ))}
          </ul>
          {sections.isLoading && <p className="text-sm text-muted-foreground">Loading sections…</p>}
          {sections.isSuccess && !outline.length && <p className="text-sm text-muted-foreground">No sections yet.</p>}
        </aside>

        <section className="min-w-0 rounded-lg border bg-card p-4">
          {section ? <>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <h2 className="min-w-0 break-words font-semibold">{document.title}</h2>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" disabled={write.isPending} onClick={() => newSection(section._id)}>Add subsection</Button>
                <Button variant="ghost" size="sm" disabled={write.isPending}
                  onClick={() => void archive('section', sectionsPath, section._id)}>Archive section</Button>
              </div>
            </div>
            <SectionEditor key={section._id} initial={section} number={section.number} busy={write.isPending}
              onDirty={setDirty} onSave={async (data) => {
                setError('')
                setNotice('')
                try {
                  await write.mutateAsync({ method: 'patch', path: sectionsPath, id: section._id, data })
                  setNotice('Section saved.')
                  return true
                } catch (cause) {
                  setError((cause as Error).message)
                  return false
                }
              }} />
          </> : <p className="text-sm text-muted-foreground">Select a section to edit its content.</p>}
        </section>
      </div>}

      <Dialog open={form !== null} onOpenChange={(open) => {
        if (!open && !write.isPending) { setForm(null); setError('') }
      }}>
        {form && <DialogContent>
          <DialogHeader>
            <DialogTitle>{form.id ? 'Edit' : 'New'} {form.parentSectionId ? 'subsection' : form.type}</DialogTitle>
            <DialogDescription>
              {form.parentSectionId ? `Add a subsection under ${section?.title ?? 'the selected section'}.` : 'Enter the details for this draft.'}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={saveItem} className="space-y-4">
            <label className="grid gap-1 text-sm font-medium">
              {form.type === 'collection' ? 'Name' : 'Title'}
              <Input required maxLength={200} disabled={write.isPending} value={form.name} onChange={(event) => {
                const name = event.target.value
                setForm({ ...form, name, slug: form.slug === slugFromName(form.name) && !form.id ? slugFromName(name) : form.slug })
              }} />
            </label>
            {form.type !== 'section' && <label className="grid gap-1 text-sm font-medium">
              Slug
              <Input required pattern="[a-z0-9]+(-[a-z0-9]+)*" maxLength={120} value={form.slug} disabled={write.isPending}
                onChange={(event) => setForm({ ...form, slug: event.target.value })} />
            </label>}
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <Button type="submit" disabled={write.isPending || !form.name.trim()}>{write.isPending ? 'Saving…' : 'Save'}</Button>
          </form>
        </DialogContent>}
      </Dialog>
    </main>
  )
}
