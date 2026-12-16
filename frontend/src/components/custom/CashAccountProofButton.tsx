import { useState } from 'react'
import { Image } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'

type Props = {
  file: string
  label: string
  className?: string
  comparison?: { before: string | null; after: string | null }
}

function ProofPhoto({ src, alt }: { src: string; alt: string }) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')

  return (
    <div className="relative h-[55dvh] rounded-md bg-muted" aria-busy={status === 'loading'}>
      {status !== 'ready' && (
        <p role="status" className="absolute inset-0 grid place-items-center p-4 text-center text-sm text-muted-foreground">
          {status === 'loading' ? 'Loading proof photo…' : 'Could not load the proof photo.'}
        </p>
      )}
      <img src={src} alt={alt} onLoad={() => setStatus('ready')} onError={() => setStatus('error')}
        className={cn('h-full w-full rounded-md object-contain', status !== 'ready' && 'invisible')} />
    </div>
  )
}

export function CashAccountProofButton({ file, label, className, comparison }: Props) {
  const changed = comparison && comparison.before !== comparison.after
  const photos = changed
    ? [{ label: 'Before', file: comparison.before }, { label: 'After', file: comparison.after }]
    : [{ label: 'Proof photo', file }]
  const photoUrl = (key: string) => `/cdn/download/${encodeURIComponent(key)}`

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button type="button" size="icon" variant="outline" aria-label={label} title={label}
          className={cn('border-blue-300 text-blue-600 hover:bg-blue-50 hover:text-blue-700 dark:border-blue-800 dark:text-blue-400 dark:hover:bg-blue-950 dark:hover:text-blue-300', className)}>
          <Image aria-hidden="true" />
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>{changed ? 'Proof Photo Comparison' : 'Proof Photo'}</DialogTitle>
          <DialogDescription className="sr-only">
            {changed ? 'Compare the proof before and after the edit.' : 'Preview the attached proof photo.'}
          </DialogDescription>
          {comparison && !changed && (
            <span className="w-fit rounded-full border px-2 py-0.5 text-xs font-medium text-muted-foreground">Image was not changed</span>
          )}
        </DialogHeader>
        <div className={changed ? 'grid grid-cols-2 gap-3' : 'grid'}>
          {photos.map(photo => (
            <figure key={photo.label} className="min-w-0 space-y-2">
              {changed && <figcaption className="text-sm font-medium">{photo.label}</figcaption>}
              {photo.file ? (
                <ProofPhoto key={photo.file} src={photoUrl(photo.file)}
                  alt={changed ? `${photo.label} proof photo` : photo.label} />
              ) : (
                <p className="rounded-md bg-muted p-4 text-sm text-muted-foreground">No proof attached</p>
              )}
            </figure>
          ))}
        </div>
        <DialogFooter>
          {photos.map(photo => photo.file && (
            <Button key={photo.label} asChild variant="outline">
              <a href={photoUrl(photo.file)} target="_blank" rel="noreferrer">
                {changed ? `Open ${photo.label.toLowerCase()} in new tab` : 'Open in new tab'}
              </a>
            </Button>
          ))}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
