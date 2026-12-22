import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { EditorContent, useEditor, type Editor, type JSONContent } from '@tiptap/react'
import { Eye } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { documentationService } from '@/api/documentation/documentation.service'
import { DocumentationImageUpload } from './DocumentationImage'
import { docsRichText } from './docsRichText'
import { docsHeaders, sectionPermission } from './documentation'

const imageTypes = ['image/png', 'image/jpeg', 'image/webp']
const imageLimit = 20 * 1024 * 1024
type UploadResult = { imageId: string } | { error: string }

export interface SectionDraft {
  title: string
  bodyJson: JSONContent
}

export function SectionEditor({ initial, number, busy, readOnly, readOnlyLabel, imageUploadPath, saveButtonContainer, onDirty, onSave, onPreview }: {
  initial: SectionDraft
  number: string
  busy: boolean
  readOnly: boolean
  readOnlyLabel?: string
  imageUploadPath: string
  saveButtonContainer: HTMLElement | null
  onDirty: (dirty: boolean) => void
  onSave: (draft: SectionDraft) => Promise<boolean>
  onPreview?: (draft: SectionDraft) => void
}) {
  const formId = useId()
  const [title, setTitle] = useState(initial.title)
  const [imageError, setImageError] = useState('')
  const [unfinishedImages, setUnfinishedImages] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const editorRef = useRef<Editor | null>(null)
  const controllers = useRef(new Set<AbortController>())
  const uploadResults = useRef(new Map<string, UploadResult>())
  const savedDraft = useRef<{ title: string; doc: Editor['state']['doc'] } | null>(null)
  const extensions = useMemo(() => docsRichText((id) => `${imageUploadPath}/${encodeURIComponent(id)}`), [imageUploadPath])

  useEffect(() => {
    const uploads = controllers.current
    return () => { for (const controller of uploads) controller.abort() }
  }, [])

  function applyUploadResults(editor: Editor) {
    if (!uploadResults.current.size) return
    const { tr, schema } = editor.state
    tr.doc.descendants((node, pos) => {
      if (node.type.name !== DocumentationImageUpload.name) return
      const result = uploadResults.current.get(node.attrs.uploadId)
      if (!result) return
      if ('imageId' in result) {
        tr.replaceWith(pos, pos + node.nodeSize, schema.nodes.documentationImage.create({
          imageId: result.imageId, alt: node.attrs.alt,
        }))
      } else if (node.attrs.error !== result.error) {
        tr.setNodeMarkup(pos, undefined, { ...node.attrs, error: result.error })
      }
    })
    if (tr.docChanged) editor.view.dispatch(tr.setMeta('addToHistory', false))
  }

  async function insertImage(editor: Editor, file: File) {
    if (!editor.isEditable || busy) return
    setImageError('')
    if (!imageTypes.includes(file.type) || !file.size || file.size > imageLimit) {
      setImageError('Select a PNG, JPEG, or WebP image up to 20 MiB.')
      return
    }

    const uploadId = crypto.randomUUID()
    const alt = file.name.slice(0, 200)
    const { $head } = editor.state.selection
    let position = $head.pos
    if ($head.parentOffset === 0) {
      // Keep the first paragraph of a list item ahead of its image block.
      for (let depth = $head.depth - 1; depth > 0; depth--) {
        if ($head.node(depth).type.name === 'listItem') {
          position = $head.after(depth + 1)
          break
        }
      }
    }
    editor.chain().focus(undefined, { scrollIntoView: false }).insertContentAt(position, {
      type: DocumentationImageUpload.name, attrs: { uploadId, alt },
    }).run()
    let placed = false
    editor.state.doc.descendants((node) => {
      if (node.type.name === DocumentationImageUpload.name && node.attrs.uploadId === uploadId) placed = true
    })
    if (!placed) {
      setImageError('Place the cursor in a text paragraph to insert an image.')
      return
    }

    const controller = new AbortController()
    controllers.current.add(controller)
    const body = new FormData()
    body.append('image', file)
    try {
      const { data } = await documentationService.uploadImage(imageUploadPath, body, {
        signal: controller.signal, headers: docsHeaders(`${sectionPermission}.edit`),
      })
      uploadResults.current.set(uploadId, { imageId: data.imageId })
    } catch (error) {
      if (controller.signal.aborted) return
      uploadResults.current.set(uploadId, { error: (error as Error).message || 'Image upload failed. Remove it and try again.' })
    } finally {
      controllers.current.delete(controller)
    }
    if (!editor.isDestroyed && !controller.signal.aborted) applyUploadResults(editor)
  }

  function checkDirty(editor: Editor, nextTitle: string) {
    const saved = savedDraft.current
    if (!saved) return
    onDirty(
      nextTitle.trim() !== saved.title ||
      !editor.state.doc.eq(saved.doc),
    )
  }

  const editor: Editor | null = useEditor({
    extensions,
    content: initial.bodyJson,
    editable: !readOnly,
    editorProps: {
      handlePaste: (_view, event): boolean => {
        const file = Array.from(event.clipboardData?.files ?? []).find((item) => imageTypes.includes(item.type))
        const currentEditor = editorRef.current
        if (!file || !currentEditor?.isEditable) return false
        void insertImage(currentEditor, file)
        return true
      },
      attributes: {
        'aria-label': 'Section content',
        class: 'min-h-64 px-4 py-3 outline-none [&_ul]:list-disc [&_ol]:list-decimal [&_li]:ml-6 [&_h2]:text-xl [&_h2]:font-semibold [&_p]:my-2 [&_blockquote]:border-l-2 [&_blockquote]:pl-3',
      },
    },
    onUpdate: ({ editor }) => {
      applyUploadResults(editor)
      let unfinished = false
      editor.state.doc.descendants((node) => {
        if (node.type.name === DocumentationImageUpload.name) unfinished = true
      })
      setUnfinishedImages(unfinished)
      checkDirty(editor, title)
    },
  })

  editorRef.current = editor
  if (!editor) return null
  savedDraft.current ??= { title: initial.title, doc: editor.state.doc }

  const headerActions = saveButtonContainer && createPortal(
    <>
      {onPreview && <Button variant="outline" size="sm" type="button" disabled={busy}
        onClick={() => onPreview({ title: title.trim() || initial.title, bodyJson: editor.getJSON() })}>
        <Eye aria-hidden="true" /> Preview
      </Button>}
      {!readOnly && (
        <Button size="sm" type="submit" form={formId} disabled={busy || unfinishedImages || !title.trim()}>
          {busy ? 'Saving…' : 'Save section'}
        </Button>
      )}
    </>,
    saveButtonContainer,
  )

  if (readOnly) return <div className="space-y-3">
    <p className="text-sm text-muted-foreground">{readOnlyLabel ?? 'Archived · read-only'}</p>
    <h3 className="font-medium">{number} {initial.title}</h3>
    <EditorContent editor={editor} />
    {headerActions}
  </div>

  const tools = [
    { label: 'Bold', action: () => editor.chain().focus().toggleBold().run() },
    { label: 'Italic', action: () => editor.chain().focus().toggleItalic().run() },
    { label: 'Heading', action: () => editor.chain().focus().toggleHeading({ level: 2 }).run() },
    { label: 'Bullets', action: () => editor.chain().focus().toggleBulletList().run() },
    { label: 'Numbered list', action: () => editor.chain().focus().toggleOrderedList().run() },
  ]

  return (
    <form id={formId} className="flex min-h-full flex-col" onSubmit={async (event) => {
      event.preventDefault()
      if (unfinishedImages) return
      const doc = editor.state.doc
      const draft = { title: title.trim(), bodyJson: editor.getJSON() }
      editor.setEditable(false, false)
      try {
        if (await onSave(draft)) {
          savedDraft.current = { title: draft.title, doc }
          onDirty(false)
        }
      } finally {
        editor.setEditable(true, false)
      }
    }}>
      <fieldset disabled={busy} className="flex min-w-0 flex-1 flex-col gap-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="grid min-w-48 flex-1 gap-1 text-sm font-medium">
            {number ? `Section ${number} title` : 'Section title'}
            <Input value={title} maxLength={200} required onChange={(event) => {
              setTitle(event.target.value)
              checkDirty(editor, event.target.value)
            }} />
          </label>
        </div>
        <div className="flex flex-1 flex-col rounded-md border bg-background">
          <div className="flex flex-wrap items-center gap-1 border-b bg-muted/40 p-2">
            {tools.map(({ label, action }) => (
              <Button key={label} type="button" variant="ghost" size="sm" onClick={action}>{label}</Button>
            ))}
            <Button type="button" variant="ghost" size="sm" onMouseDown={(event) => event.preventDefault()}
              onClick={() => fileInput.current?.click()}>Add image</Button>
            <input ref={fileInput} type="file" accept={imageTypes.join(',')} hidden onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) void insertImage(editor, file)
            }} />
            <label className="ml-1 flex items-center gap-1 text-sm">
              Text color
              <select className="rounded border bg-background px-2 py-1" value="" onChange={(event) => {
                const chain = editor.chain().focus()
                const color = event.target.value
                if (color === 'default') chain.unsetColor().run()
                else chain.setColor(color).run()
              }}>
                <option value="" disabled>Choose</option>
                <option value="default">Default</option>
                <option value="#1d4ed8">Blue</option>
                <option value="#047857">Green</option>
                <option value="#b91c1c">Red</option>
              </select>
            </label>
          </div>
          <EditorContent editor={editor} className="flex flex-1 flex-col [&_.tiptap]:flex-1" />
        </div>
        {imageError && <p role="alert" className="text-sm text-destructive">{imageError}</p>}
        {unfinishedImages && <p className="text-sm text-muted-foreground">Wait for uploads to finish or remove failed images before saving.</p>}
      </fieldset>
      {headerActions}
    </form>
  )
}
