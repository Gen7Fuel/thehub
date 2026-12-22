import { useEffect, useState } from 'react'
import { Node, NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react'
import { documentationService } from '@/api/documentation/documentation.service'
import { docsHeaders } from './documentation'

function DocumentationImageView({ node, editor, updateAttributes, extension }: NodeViewProps) {
  const imageId = node.attrs.imageId as string
  const alt = node.attrs.alt as string
  const widthPercent = node.attrs.widthPercent as number | null
  const alignment = node.attrs.alignment ?? 'left'
  const imagePath = extension.options.imagePath(imageId) as string | undefined
  const imagePermission = extension.options.imagePermission as string
  const [src, setSrc] = useState('')
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    let objectUrl: string | undefined
    setSrc('')
    setFailed(false)
    if (!imagePath) {
      setFailed(true)
      return
    }
    documentationService.readImage(imagePath, {
      signal: controller.signal, headers: imagePermission ? docsHeaders(imagePermission) : undefined,
    }).then(({ data }) => {
      if (controller.signal.aborted) return
      objectUrl = URL.createObjectURL(data)
      setSrc(objectUrl)
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true)
    })

    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [imagePath, imagePermission])

  return (
    <NodeViewWrapper className="my-3" contentEditable={false}>
      {src ? (
        <div className={`flex ${alignment === 'center' ? 'justify-center' : alignment === 'right' ? 'justify-end' : 'justify-start'}`}>
          <img className="h-auto max-w-full rounded-md border" src={src} alt={alt}
            style={widthPercent == null ? undefined : { width: `${widthPercent}%` }} />
        </div>
      ) : (
        <p role="status" className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">
          {failed ? `Image unavailable (${alt || 'reference image'})` : 'Loading image…'}
        </p>
      )}
      {editor.isEditable && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <label className="flex items-center gap-2">
            Image width
            <input type="range" min={10} max={100} step={5} value={widthPercent ?? 100}
              onChange={(event) => updateAttributes({ widthPercent: event.currentTarget.valueAsNumber })} />
          </label>
          <span>{widthPercent == null ? 'Original' : `${widthPercent}%`}</span>
          <button type="button" className="underline disabled:opacity-50" disabled={widthPercent == null}
            onClick={() => updateAttributes({ widthPercent: null })}>Reset width</button>
          <label className="flex items-center gap-2">
            Alignment
            <select className="rounded border bg-background px-2 py-1" value={alignment}
              onChange={(event) => updateAttributes({ alignment: event.currentTarget.value })}>
              <option value="left">Left</option>
              <option value="center">Center</option>
              <option value="right">Right</option>
            </select>
          </label>
        </div>
      )}
    </NodeViewWrapper>
  )
}

function ImageUploadView({ node, deleteNode }: NodeViewProps) {
  const error = node.attrs.error as string | null
  return (
    <NodeViewWrapper className="my-3 rounded-md border border-dashed p-3 text-sm" contentEditable={false}>
      <div className="flex flex-wrap items-center gap-2">
        <span role={error ? 'alert' : 'status'}>{error || `Uploading ${node.attrs.alt || 'image'}…`}</span>
        {error && <button type="button" className="underline" onClick={deleteNode}>Remove placeholder</button>}
      </div>
    </NodeViewWrapper>
  )
}

export const DocumentationImage = Node.create<{ imagePath: (id: string) => string | undefined; imagePermission: string }>({
  name: 'documentationImage',
  group: 'block',
  atom: true,
  draggable: true,
  addOptions: () => ({ imagePath: () => undefined, imagePermission: '' }),
  addAttributes: () => ({
    imageId: { default: null }, alt: { default: '' }, widthPercent: { default: null }, alignment: { default: 'left' },
  }),
  renderHTML: ({ node }) => ['span', { 'data-documentation-image': node.attrs.imageId }, node.attrs.alt],
  addNodeView() {
    return ReactNodeViewRenderer(DocumentationImageView)
  },
})

export const DocumentationImageUpload = Node.create({
  name: 'documentationImageUpload',
  group: 'block',
  atom: true,
  addAttributes: () => ({ uploadId: { default: null }, alt: { default: '' }, error: { default: null } }),
  renderHTML: () => ['span', {}, 'Image upload'],
  addNodeView() {
    return ReactNodeViewRenderer(ImageUploadView)
  },
})
