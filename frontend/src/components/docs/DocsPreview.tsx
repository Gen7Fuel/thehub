import { useMemo } from 'react'
import { EditorContent, useEditor, type JSONContent } from '@tiptap/react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { docsRichText } from './docsRichText'
import { documentPermission, orderedSections, useDocsList, type Section } from './documentation'

export interface PreviewSection {
  title: string
  number: string
  bodyJson: JSONContent
  imageUploadPath: string
}

function hideUploadPlaceholders(node: JSONContent): JSONContent[] {
  if (node.type === 'documentationImageUpload') return []
  return [node.content ? { ...node, content: node.content.flatMap(hideUploadPlaceholders) } : node]
}

function PreviewPaper({ title, sections, imagePermission }: { title?: string; sections: PreviewSection[]; imagePermission?: string }) {
  const extensions = useMemo(() => {
    const images = new Map<string, string>()
    for (const { bodyJson, imageUploadPath } of sections) {
      const pending = [bodyJson]
      while (pending.length) {
        const item = pending.pop()!
        if (item.type === 'documentationImage' && typeof item.attrs?.imageId === 'string') {
          images.set(item.attrs.imageId, `${imageUploadPath}/${encodeURIComponent(item.attrs.imageId)}`)
        }
        if (item.content) pending.push(...item.content)
      }
    }
    return docsRichText((id) => images.get(id), imagePermission)
  }, [sections, imagePermission])
  const content = useMemo<JSONContent>(() => {
    const blocks: JSONContent[] = []
    for (const section of sections) {
      const number = section.number
      blocks.push({
        type: 'heading',
        attrs: { level: Math.min(number ? number.split('.').length + 1 : 2, 6) },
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

  return (
    <article className="mx-auto min-h-[min(11in,75vh)] w-full max-w-[8.5in] bg-white px-[min(7vw,0.85in)] py-14 text-[11pt] leading-relaxed text-slate-900 shadow-sm ring-1 ring-slate-200 [font-family:Calibri,'Segoe_UI',sans-serif]">
      {title && <h1 className="mb-8 border-b border-slate-200 pb-4 text-3xl font-semibold leading-tight">{title}</h1>}
      {!sections.length
        ? <p className="text-slate-500">There are no active sections to preview.</p>
        : <EditorContent editor={editor} />}
    </article>
  )
}

function PreviewDialog({ title, onClose, children }: {
  title: string
  onClose: () => void
  children: React.ReactNode
}) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="flex h-[92dvh] min-h-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(96vw,980px)]">
        <DialogHeader className="shrink-0 border-b px-6 py-4 pr-12">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>Read-only draft preview</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-auto bg-slate-100 px-6 py-6">
          {children}
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function DocumentPreview({ title, path, onClose }: { title: string; path: string; onClose: () => void }) {
  const previewPath = path.replace(/\/sections$/, '/preview')
  const permission = `${documentPermission}.preview`
  const sections = useDocsList<Section>(previewPath, true, permission)
  const activeSections = useMemo(() => orderedSections(sections.data ?? []).filter((section) => !section.readOnly)
    .map((section) => ({ ...section, imageUploadPath: `${previewPath}/images/${section._id}` })), [sections.data, previewPath])
  return (
    <PreviewDialog title="Document preview" onClose={onClose}>
      {sections.isLoading && <p role="status" className="p-6 text-center text-sm">Loading preview…</p>}
      {sections.isError && <p role="alert" className="p-6 text-center text-sm text-destructive">{sections.error.message}</p>}
      {sections.isSuccess && <PreviewPaper title={title} sections={activeSections} imagePermission={permission} />}
    </PreviewDialog>
  )
}

export function SectionPreview({ sections, onClose }: { sections: PreviewSection[]; onClose: () => void }) {
  return <PreviewDialog title="Section preview" onClose={onClose}><PreviewPaper sections={sections} /></PreviewDialog>
}
