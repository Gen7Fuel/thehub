import { useState } from 'react'
import { EditorContent, useEditor, type JSONContent } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { Color, TextStyle } from '@tiptap/extension-text-style'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

export interface SectionDraft {
  title: string
  sortOrder: number
  bodyJson: JSONContent
}

export function SectionEditor({ initial, number, busy, onDirty, onSave }: {
  initial: SectionDraft
  number: string
  busy: boolean
  onDirty: (dirty: boolean) => void
  onSave: (draft: SectionDraft) => Promise<boolean>
}) {
  const [title, setTitle] = useState(initial.title)
  const [sortOrder, setSortOrder] = useState(String(initial.sortOrder))
  const editor = useEditor({
    extensions: [StarterKit.configure({ link: { openOnClick: false } }), TextStyle, Color],
    content: initial.bodyJson,
    editorProps: {
      attributes: {
        'aria-label': 'Section content',
        class: 'min-h-64 px-4 py-3 outline-none [&_ul]:list-disc [&_ol]:list-decimal [&_li]:ml-6 [&_h2]:text-xl [&_h2]:font-semibold [&_p]:my-2 [&_blockquote]:border-l-2 [&_blockquote]:pl-3',
      },
    },
    onUpdate: () => onDirty(true),
  })

  if (!editor) return null

  const tools = [
    { label: 'Bold', action: () => editor.chain().focus().toggleBold().run() },
    { label: 'Italic', action: () => editor.chain().focus().toggleItalic().run() },
    { label: 'Heading', action: () => editor.chain().focus().toggleHeading({ level: 2 }).run() },
    { label: 'Bullets', action: () => editor.chain().focus().toggleBulletList().run() },
    { label: 'Numbered list', action: () => editor.chain().focus().toggleOrderedList().run() },
  ]

  return (
    <form className="space-y-4" onSubmit={async (event) => {
      event.preventDefault()
      editor.setEditable(false)
      try {
        if (await onSave({ title: title.trim(), sortOrder: Number(sortOrder), bodyJson: editor.getJSON() })) {
          onDirty(false)
        }
      } finally {
        editor.setEditable(true)
      }
    }}>
      <fieldset disabled={busy} className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="grid min-w-48 flex-1 gap-1 text-sm font-medium">
            {number ? `Section ${number} title` : 'Section title'}
            <Input value={title} maxLength={200} required onChange={(event) => {
              setTitle(event.target.value)
              onDirty(true)
            }} />
          </label>
          <label className="grid w-24 gap-1 text-sm font-medium">
            Sort order
            <Input type="number" value={sortOrder} min={0} max={Number.MAX_SAFE_INTEGER} step={1} required
              onChange={(event) => {
                setSortOrder(event.target.value)
                onDirty(true)
              }} />
          </label>
        </div>
        <div className="rounded-md border bg-background">
          <div className="flex flex-wrap items-center gap-1 border-b bg-muted/40 p-2">
            {tools.map(({ label, action }) => (
              <Button key={label} type="button" variant="ghost" size="sm" onClick={action}>{label}</Button>
            ))}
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
          <EditorContent editor={editor} />
        </div>
        <Button type="submit" disabled={busy || !title.trim()}>{busy ? 'Saving…' : 'Save section'}</Button>
      </fieldset>
    </form>
  )
}
