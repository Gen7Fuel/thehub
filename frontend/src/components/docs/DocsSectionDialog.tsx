import { createContext, useContext, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { CopySectionPicker } from './CopySectionPicker'
import type { Collection, Document, OutlineSection } from './documentation'

interface DocumentWorkspace {
  collection: Collection
  document: Document
  collections: Collection[]
  outline: OutlineSection[]
  sectionsPath: string
  readOnly: boolean
}

export const DocsDocumentContext = createContext<DocumentWorkspace | null>(null)
export function useDocsDocument() {
  const value = useContext(DocsDocumentContext)
  if (!value) throw new Error('A document must be selected.')
  return value
}

export function CreateSectionDialog({ parent, busy, onClose, onCreate }: {
  parent?: OutlineSection
  busy: boolean
  onClose: () => void
  onCreate: (draft: { title: string; parentSectionId: string | null; copyFromSectionId?: string }) => Promise<void>
}) {
  const { document, collections, outline } = useDocsDocument()
  const [step, setStep] = useState<'choose' | 'new' | 'copy'>(parent ? 'choose' : 'new')
  const [title, setTitle] = useState('')
  const [error, setError] = useState('')

  async function save(name: string, copyFromSectionId?: string) {
    if (!name.trim() || busy) return
    setError('')
    try {
      await onCreate({ title: name.trim(), parentSectionId: parent?._id ?? null, copyFromSectionId })
    } catch (cause) {
      setError((cause as Error).message)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void save(title)
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{step === 'copy' ? 'Copy a section' : step === 'choose' ? 'Add subsection' : parent ? 'New subsection' : 'New section'}</DialogTitle>
          <DialogDescription>{parent ? `Add a subsection under ${parent.title}.` : 'Enter the title for the new section.'}</DialogDescription>
        </DialogHeader>
        {step === 'choose' ? (
          <div className="grid grid-cols-2 gap-3">
            <Button variant="outline" className="h-auto min-h-20 whitespace-normal" onClick={() => setStep('new')}>Add new</Button>
            <Button variant="outline" className="h-auto min-h-20 whitespace-normal" onClick={() => setStep('copy')}>Copy from another section</Button>
          </div>
        ) : step === 'copy' ? (
          <CopySectionPicker collections={collections} currentDocument={document} currentOutline={outline}
            busy={busy} error={error} onCopy={(source) => save(source.title, source._id)}
            onBack={() => { setError(''); setStep('choose') }} />
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <label className="grid gap-1 text-sm font-medium">
              Title
              <Input required maxLength={200} disabled={busy} value={title} onChange={(event) => setTitle(event.target.value)} />
            </label>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <Button type="submit" disabled={busy || !title.trim()}>Save</Button>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
