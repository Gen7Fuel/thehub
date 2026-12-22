import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { documentationService } from '@/api/documentation/documentation.service'
import { Button } from '@/components/ui/button'
import { collectionsPath, docsHeaders, documentPermission, listKey, orderedSections, sectionPermission,
  type Collection, type Document, type Section, type OutlineSection } from './documentation'

export function CopySectionPicker({ collections, currentDocument, currentOutline, busy, error, onCopy, onBack }: {
  collections: Collection[]
  currentDocument: Document
  currentOutline: OutlineSection[]
  busy: boolean
  error: string
  onCopy: (source: OutlineSection) => Promise<void>
  onBack: () => void
}) {
  const [browse, setBrowse] = useState(false)
  const [sourcePath, setSourcePath] = useState('')
  const [selectedId, setSelectedId] = useState('')
  const otherDocuments = useQuery({
    queryKey: ['docs', 'copy-sources', currentDocument._id, collections.map(({ _id }) => _id)],
    enabled: browse,
    staleTime: 0,
    queryFn: async ({ signal }) => {
      const groups = await Promise.all(collections.filter((collection) => !collection.archivedAt).map(async (collection) => {
        const path = `${collectionsPath}/${collection._id}/documents`
        const { data } = await documentationService.listDrafts<Document[]>(path, { signal, headers: docsHeaders(documentPermission) })
        return data.filter((item) => item._id !== currentDocument._id && !item.archivedAt).map((item) => ({
          ...item, collectionName: collection.name, sectionsPath: `${path}/${item._id}/sections`,
        }))
      }))
      return groups.flat()
    },
  })
  const sourceDocument = otherDocuments.data?.find((item) => item.sectionsPath === sourcePath)
  const sourceSections = useQuery({
    queryKey: listKey(sourcePath),
    enabled: Boolean(browse && sourceDocument),
    queryFn: async ({ signal }) => (await documentationService.listDrafts<Section[]>(sourcePath, { signal, headers: docsHeaders(sectionPermission) })).data,
  })
  const options = (browse ? orderedSections(sourceSections.data ?? []) : currentOutline).filter((item) => !item.readOnly)
  const selected = options.find((item) => item._id === selectedId)
  const queryError = browse ? otherDocuments.error || sourceSections.error : null
  const loading = browse && (otherDocuments.isLoading || sourceSections.isLoading)

  return (
    <fieldset disabled={busy} className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="break-words text-sm font-semibold">{browse ? 'Other documents' : currentDocument.title}</h3>
        <Button type="button" size="sm" variant="outline" onClick={() => {
          setBrowse(!browse)
          setSourcePath('')
          setSelectedId('')
        }}>{browse ? 'Use current document' : 'Copy from another document'}</Button>
      </div>
      {browse && <label className="grid gap-1 text-sm font-medium">
        Source document
        <select className="w-full rounded-md border bg-background p-2" value={sourcePath}
          onChange={(event) => { setSourcePath(event.target.value); setSelectedId('') }}>
          <option value="">Select a document</option>
          {otherDocuments.data?.map((item) => (
            <option key={item._id} value={item.sectionsPath}>{item.collectionName} / {item.title}</option>
          ))}
        </select>
      </label>}
      {loading && <p role="status" className="text-sm text-muted-foreground">Loading…</p>}
      {queryError && <p role="alert" className="text-sm text-destructive">{queryError.message}</p>}
      {browse && otherDocuments.isSuccess && !otherDocuments.data.length && (
        <p className="text-sm text-muted-foreground">No other active documents.</p>
      )}
      {(!browse || sourceDocument) && !loading && !queryError && (
        <div className="max-h-60 space-y-1 overflow-auto rounded-md border p-2" role="group" aria-label="Source sections">
          {!options.length && <p className="p-2 text-sm text-muted-foreground">No active sections in this document.</p>}
          {options.map((item) => (
            <label key={item._id} className="flex cursor-pointer items-start gap-2 rounded p-2 text-sm hover:bg-muted"
              style={{ paddingInlineStart: 8 + Math.min(item.number.split('.').length - 1, 8) * 12 }}>
              <input type="radio" name="source-section" className="mt-1" checked={selectedId === item._id}
                onChange={() => setSelectedId(item._id)} />
              <span className="break-words">{item.number} {item.title}</span>
            </label>
          ))}
        </div>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onBack}>Back</Button>
        <Button type="button" disabled={!selected || Boolean(queryError) || loading || busy}
          onClick={() => { if (selected) void onCopy(selected) }}>{busy ? 'Copying…' : 'Copy subsection'}</Button>
      </div>
    </fieldset>
  )
}


