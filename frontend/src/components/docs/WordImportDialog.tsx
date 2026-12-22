import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { toast } from 'sonner'
import { documentationService } from '@/api/documentation/documentation.service'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { docsHeaders, sectionPermission } from './documentation'

interface WordPreview {
  sections: {
    title: string; number: string; depth: number; level: number; excerpt: string
    sourceIndex: number | null; suggested: boolean; paragraphs: { index: number; text: string }[]
  }[]
  warnings: string[]
}

type HeadingOverrides = Record<number, number>

function wordUpload(file: File, overrides: HeadingOverrides) {
  const body = new FormData()
  body.append('document', file)
  body.append('headingOverrides', JSON.stringify(overrides))
  return body
}

export function WordImportDialog({ path, onClose, onImported }: {
  path: string; onClose: () => void; onImported: (firstSectionId: string) => Promise<void>
}) {
  const [source, setSource] = useState<{ file: File; importId: string } | null>(null)
  const preview = useMutation({
    mutationFn: async ({ file, overrides }: { file: File; overrides: HeadingOverrides }) => {
      return (await documentationService.previewWord<WordPreview>(path, wordUpload(file, overrides), {
        headers: docsHeaders(`${sectionPermission}.add`),
      })).data
    },
  })
  const importing = useMutation({
    mutationFn: async ({ file, importId, overrides }: { file: File; importId: string; overrides: HeadingOverrides }) => {
      return (await documentationService.importWord<{ firstSectionId: string; count: number; warnings: string[] }>(path, wordUpload(file, overrides), {
        params: { importId }, headers: docsHeaders(`${sectionPermission}.add`),
      })).data
    },
    onSuccess: async ({ firstSectionId, count, warnings }) => {
      toast.success(`Imported ${count} ${count === 1 ? 'section' : 'sections'} into the draft.`)
      if (warnings.length) toast.warning(warnings.join(' '))
      await onImported(firstSectionId)
    },
  })
  const busy = preview.isPending || importing.isPending
  const [overrides, setOverrides] = useState<HeadingOverrides>({})

  function changeHeading(index: number, level: number) {
    if (!source || busy) return
    const next = { ...overrides, [index]: level }
    preview.mutate({ file: source.file, overrides: next }, { onSuccess: () => setOverrides(next) })
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Preview Word import</DialogTitle>
          <DialogDescription>Preview a .docx outline, then append its sections to the current draft.</DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={(event) => {
          event.preventDefault()
          if (source && !busy) preview.mutate({ file: source.file, overrides })
        }}>
          <label className="grid gap-1 text-sm font-medium">
            Word file
            <Input type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              disabled={busy} onChange={(event) => {
                const file = event.target.files?.[0]
                setSource(file ? { file, importId: crypto.randomUUID() } : null)
                setOverrides({})
                preview.reset()
                importing.reset()
              }} />
          </label>
          <Button type="submit" disabled={!source || busy}>
            {preview.isPending ? 'Reading Word file…' : 'Preview sections'}
          </Button>
        </form>
        {preview.error && <p role="alert" className="text-sm text-destructive">{preview.error.message}</p>}
        {importing.error && <p role="alert" className="text-sm text-destructive">{importing.error.message}</p>}
        {preview.data && <>
          <div>
            <h3 className="mb-2 text-sm font-semibold">Proposed sections</h3>
            <ol className="divide-y rounded-md border">
              {preview.data.sections.map((section, index) => (
                <li key={section.number} className="py-2 pr-3 text-sm"
                  style={{ paddingInlineStart: 12 + section.depth * 16 }}>
                  <p className="break-words font-medium"><span className="mr-2 text-muted-foreground">{section.number}</span>{section.title}
                    {section.suggested && <span className="ml-2 rounded bg-amber-100 px-1.5 text-xs text-amber-950">Suggested</span>}
                  </p>
                  {section.excerpt && <p className="mt-1 break-words text-xs text-muted-foreground">{section.excerpt}</p>}
                  {index > 0 && section.sourceIndex !== null && <Button type="button" variant="ghost" size="sm"
                    disabled={busy} onClick={() => changeHeading(section.sourceIndex!, 0)}>Merge with previous</Button>}
                  {section.depth > 0 && section.sourceIndex !== null && <Button type="button" variant="ghost" size="sm"
                    disabled={busy} onClick={() => changeHeading(section.sourceIndex!, Math.max(1, section.level - 1))}>Move up a level</Button>}
                  {section.paragraphs.length > 0 && <details className="mt-1 text-xs">
                    <summary className="cursor-pointer font-medium">Promote a paragraph to a heading</summary>
                    <ul className="mt-1 max-h-48 space-y-1 overflow-y-auto">
                      {section.paragraphs.map((paragraph) => (
                        <li key={paragraph.index} className="flex items-center justify-between gap-2 rounded border p-2">
                          <span className="min-w-0 break-words">{paragraph.text}</span>
                          <Button type="button" variant="outline" size="sm" disabled={busy}
                            onClick={() => changeHeading(paragraph.index, section.level)}>Promote</Button>
                        </li>
                      ))}
                    </ul>
                  </details>}
                </li>
              ))}
            </ol>
          </div>
          {preview.data.warnings.length > 0 && <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
            {preview.data.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
          </ul>}
          <div className="flex justify-end border-t pt-3">
            <Button type="button" disabled={!source || busy} onClick={() => { if (source) importing.mutate({ ...source, overrides }) }}>
              {importing.isPending ? 'Importing…' : 'Import sections'}
            </Button>
          </div>
        </>}
      </DialogContent>
    </Dialog>
  )
}
