import { useMemo, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import type { JSONContent } from '@tiptap/react'
import { ArrowLeft, BookOpen, Download, FileText, Folder, ListTree } from 'lucide-react'
import { toast } from 'sonner'
import { documentationService } from '@/api/documentation/documentation.service'
import { Button } from '@/components/ui/button'
import { PreviewPaper } from '@/components/docs/DocsPreview'
import { useAuth } from '@/context/AuthContext'
import { cn } from '@/lib/utils'

const libraryPath = '/documentation-reader/library'
type ActivityKind = 'New' | 'Updated'
interface Activity { kind: ActivityKind; at: number }

interface LibraryDocument {
  id: string
  title: string
  publishedAt: string
  activity?: Activity
}

interface LibraryCollection {
  id: string
  name: string
  isHubGuide: boolean
  documents: LibraryDocument[]
  activity?: Activity
}

interface PublishedDocument extends LibraryDocument {
  sections: { _id: string; title: string; number: string; bodyJson: JSONContent; badge?: ActivityKind }[]
}

export const Route = createFileRoute('/_navbarLayout/doc-reader')({ component: DocReaderRoute })

function DocReaderRoute() {
  const { user } = useAuth()
  if (user?.access?.docReader?.value !== true) return <p className="p-6">Doc Reader access is required.</p>
  const download = user.access.docReader.downloadDoc
  return <DocReader key={user.id} userId={user.id}
    canDownload={download === true || download?.value === true} />
}

function DocReader({ userId, canDownload }: { userId?: string; canDownload: boolean }) {
  const [collectionId, setCollectionId] = useState('')
  const [documentId, setDocumentId] = useState('')
  const library = useQuery({
    queryKey: ['doc-reader-library', userId],
    gcTime: 0,
    queryFn: async ({ signal }) => (await documentationService.libraryCatalog<LibraryCollection[]>(signal)).data,
    retry: false,
    refetchInterval: 60_000,
  })
  const collection = library.data?.find((item) => item.id === collectionId)
  const document = collection?.documents.find((item) => item.id === documentId)

  return (
    <main className="mx-auto w-full max-w-[96rem] space-y-4 px-3 py-4 sm:px-6 sm:py-6">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {collection && <Button type="button" variant="ghost" size="sm"
          onClick={() => { if (documentId) setDocumentId(''); else setCollectionId('') }}>
          <ArrowLeft className="size-4" /> {documentId ? collection.name : 'Collections'}
        </Button>}
        <h1 className="text-xl font-semibold sm:text-2xl">{document?.title ?? collection?.name ?? 'Doc Reader'}</h1>
      </header>
      {library.isLoading && <p role="status" className="text-sm text-muted-foreground">Loading collections…</p>}
      {library.error && <p role="alert" className="text-sm text-destructive">{library.error.message}</p>}
      {!library.error && library.data && (
        document ? (
          <ReaderDocument key={document.id} documentId={document.id} userId={userId} canDownload={canDownload} />
        ) : collection && !collection.documents.length ? (
          <p className="rounded-lg border bg-muted/30 p-5 text-sm text-muted-foreground">No published documents are available in this collection for your access.</p>
        ) : collection ? (
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {collection.documents.map((item) => (
              <li key={item.id}>
                <ReaderCard icon={FileText} title={item.title} detail={`Last updated on ${formatDate(item.publishedAt)}`} activity={item.activity?.kind}
                  onClick={() => setDocumentId(item.id)} />
              </li>
            ))}
          </ul>
        ) : library.data.length ? (
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {library.data.map((item) => (
              <li key={item.id}>
                <ReaderCard icon={item.isHubGuide ? BookOpen : Folder} title={item.name}
                  activity={item.activity?.kind}
                  detail={`${item.documents.length} ${item.documents.length === 1 ? 'document' : 'documents'}`}
                  onClick={() => { setCollectionId(item.id); setDocumentId('') }} />
              </li>
            ))}
          </ul>
        ) : <p className="rounded-lg border bg-muted/30 p-5 text-sm text-muted-foreground">No published documents are available for your access.</p>
      )}
    </main>
  )
}

function formatDate(date: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(date))
}

function ActivityBadge({ kind }: { kind: ActivityKind }) {
  return <span className={cn('ml-2 inline-block rounded-full px-2 py-0.5 text-xs font-medium',
    kind === 'New' ? 'bg-emerald-100 text-emerald-900' : 'bg-amber-100 text-amber-950')}>{kind}</span>
}

function ReaderCard({ icon: Icon, title, detail, activity, onClick }: {
  icon: typeof FileText; title: string; detail: string; activity?: ActivityKind; onClick: () => void
}) {
  return (
    <button type="button" onClick={onClick}
      className="flex h-full min-h-24 w-full items-start gap-3 rounded-xl border bg-card p-4 text-left shadow-sm transition-colors hover:border-primary/40 hover:bg-muted/30 focus-visible:outline-2 focus-visible:outline-primary">
      <Icon className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" />
      <span className="min-w-0">
        <span className="block break-words font-semibold">{title}{activity && <ActivityBadge kind={activity} />}</span>
        <span className="mt-1 block text-sm text-muted-foreground">{detail}</span>
      </span>
    </button>
  )
}

function ReaderDocument({ documentId, userId, canDownload }: {
  documentId: string; userId?: string; canDownload: boolean
}) {
  const [outlineOpen, setOutlineOpen] = useState(false)
  const [target, setTarget] = useState<{ id: string; smooth: boolean } | null>(null)
  const [exporting, setExporting] = useState(false)
  const path = `${libraryPath}/${documentId}`
  const preview = useQuery({
    queryKey: ['doc-reader-document', userId, documentId],
    gcTime: 0,
    queryFn: async ({ signal }) => (await documentationService.readPublished<PublishedDocument>(path, { signal })).data,
    retry: false,
    refetchInterval: 60_000,
  })
  const sections = useMemo(() => (preview.data?.sections ?? []).map((section) => ({
    ...section, imageUploadPath: `${path}/sections/${section._id}/images`,
  })), [preview.data, path])

  async function download() {
    const document = preview.data
    if (!document || !canDownload || exporting) return
    setExporting(true)
    try {
      const date = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Toronto' })
      const { data } = await documentationService.exportPdf(path)
      const url = URL.createObjectURL(data)
      const link = window.document.createElement('a')
      link.href = url
      const filename = document.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 120).trim() || 'Document'
      link.download = `${filename} - ${date}.pdf`
      window.document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not download this document.')
    } finally {
      setExporting(false)
    }
  }

  if (preview.isLoading) return <p role="status" className="text-sm text-muted-foreground">Loading document…</p>
  if (preview.error) return <p role="alert" className="text-sm text-destructive">{preview.error.message}</p>
  if (!preview.data) return null

  return (
    <section className="overflow-hidden rounded-xl border bg-card shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2 sm:px-4">
        <p className="text-sm text-muted-foreground">Last updated on {formatDate(preview.data.publishedAt)}</p>
        <div className="flex gap-2">
          <Button type="button" size="sm" variant="outline" className="md:hidden" aria-expanded={outlineOpen}
            aria-controls="doc-reader-outline" onClick={() => setOutlineOpen(!outlineOpen)}>
            <ListTree className="size-4" /> Sections
          </Button>
          {canDownload && <Button type="button" size="sm" variant="outline" disabled={exporting} onClick={() => void download()}>
            <Download className="size-4" /> {exporting ? 'Exporting…' : 'Export PDF'}
          </Button>}
        </div>
      </div>
      <div className="relative grid min-h-0 md:grid-cols-[14rem_minmax(0,1fr)] lg:grid-cols-[17rem_minmax(0,1fr)]">
        <aside id="doc-reader-outline" aria-label="Document sections" className={cn(
          'absolute inset-x-0 top-0 z-10 max-h-[45dvh] overflow-y-auto border-b bg-card p-2 shadow-lg md:static md:z-auto md:block md:max-h-[72dvh] md:border-b-0 md:border-r md:shadow-none',
          !outlineOpen && 'hidden',
        )}>
          <h2 className="px-2 py-1 text-sm font-semibold">Sections</h2>
          {!sections.length && <p className="px-2 py-2 text-sm text-muted-foreground">No visible sections.</p>}
          <ul>
            {sections.map((section) => (
              <li key={section._id}>
                <button type="button" aria-current={target?.id === section._id ? 'location' : undefined}
                  className="w-full break-words rounded-md px-2 py-2 text-left text-sm hover:bg-muted aria-[current=location]:bg-primary/10 aria-[current=location]:font-semibold"
                  style={{ paddingInlineStart: 8 + Math.min(section.number.split('.').length - 1, 5) * 9 }}
                  onClick={() => { setTarget({ id: section._id, smooth: true }); setOutlineOpen(false) }}>
                  <span className="mr-2 text-muted-foreground">{section.number}</span>{section.title}
                  {section.badge && <ActivityBadge kind={section.badge} />}
                </button>
              </li>
            ))}
          </ul>
        </aside>
        <div data-guide-scroll className="h-[65dvh] min-h-60 min-w-0 overflow-y-auto bg-muted/60 p-2 sm:p-5 md:h-[72dvh]">
          <PreviewPaper title={preview.data.title} sections={sections} imagePermission="" scrollTarget={target} />
        </div>
      </div>
    </section>
  )
}
