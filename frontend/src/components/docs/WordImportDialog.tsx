import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { toast } from 'sonner'
import { apiClient } from '@/api/core/clients'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { docsHeaders, sectionPermission } from './documentation'

interface WordPreview {
  sections: { title: string; number: string; depth: number; excerpt: string }[]
  warnings: string[]
}

export function WordImportDialog({ path, onClose, onImported }: {
  path: string; onClose: () => void; onImported: (firstSectionId: string) => Promise<void>
}) {
  const [source, setSource] = useState<{ file: File; importId: string } | null>(null)
  const preview = useMutation({
    mutationFn: async (source: File) => {
      const body = new FormData()
      body.append('document', source)
      return (await apiClient.post<WordPreview>(`${path}/word-preview`, body, {
        headers: docsHeaders(`${sectionPermission}.add`),
      })).data
    },
  })
  const importing = useMutation({
    mutationFn: async ({ file, importId }: { file: File; importId: string }) => {
      const body = new FormData()
      body.append('document', file)
      return (await apiClient.post<{ firstSectionId: string; count: number; warnings: string[] }>(`${path}/word-import`, body, {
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

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Preview Word import</DialogTitle>
          <DialogDescription>Preview a .docx outline, then append its sections to the current draft.</DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={(event) => {
          event.preventDefault()
          if (source && !busy) preview.mutate(source.file)
        }}>
          <label className="grid gap-1 text-sm font-medium">
            Word file
            <Input type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              disabled={busy} onChange={(event) => {
                const file = event.target.files?.[0]
                setSource(file ? { file, importId: crypto.randomUUID() } : null)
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
              {preview.data.sections.map((section) => (
                <li key={section.number} className="py-2 pr-3 text-sm"
                  style={{ paddingInlineStart: 12 + section.depth * 16 }}>
                  <p className="break-words font-medium"><span className="mr-2 text-muted-foreground">{section.number}</span>{section.title}</p>
                  {section.excerpt && <p className="mt-1 break-words text-xs text-muted-foreground">{section.excerpt}</p>}
                </li>
              ))}
            </ol>
          </div>
          {preview.data.warnings.length > 0 && <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
            {preview.data.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
          </ul>}
          <div className="flex justify-end border-t pt-3">
            <Button type="button" disabled={!source || busy} onClick={() => { if (source) importing.mutate(source) }}>
              {importing.isPending ? 'Importing…' : 'Import sections'}
            </Button>
          </div>
        </>}
      </DialogContent>
    </Dialog>
  )
}
