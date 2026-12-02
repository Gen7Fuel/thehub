import { useId, useState, type FormEvent } from 'react'
import type { CronManualAction, CronManualField, CronManualParameters } from '@/api/cron-jobs/cron-jobs.service'
import { Button } from '@/components/ui/button'
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

function checkValue(field: CronManualField, value: string): string | undefined {
  if (value === '') return field.required ? `${field.label} is required.` : undefined
  if (field.type === 'choice') {
    return field.choices.some((choice) => choice.value === value) ? undefined : 'Select an available option.'
  }
  if (field.type === 'date') {
    const parsed = new Date(`${value}T00:00:00Z`)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
      return 'Enter a valid date.'
    }
    if (field.min && value < field.min) return `Enter ${field.min} or a later date.`
    if (field.max && value > field.max) return `Enter ${field.max} or an earlier date.`
    return undefined
  }
  const integer = Number(value)
  if (!/^-?\d+$/.test(value) || !Number.isSafeInteger(integer)) return 'Enter a whole number.'
  if (field.min != null && integer < field.min) return `Enter ${field.min} or more.`
  if (field.max != null && integer > field.max) return `Enter ${field.max} or less.`
  return undefined
}

export function CronJobRunForm({ name, manual, pending, error, onCancel, onSubmit, onViewRun }: {
  name: string
  manual: CronManualAction
  pending: boolean
  error?: string
  onCancel: () => void
  onSubmit: (parameters: CronManualParameters) => void
  onViewRun?: () => void
}) {
  const formId = useId()
  const [values, setValues] = useState(() => Object.fromEntries(
    manual.fields.map((field) => [field.name, String(field.defaultValue ?? '')]),
  ))
  const [errors, setErrors] = useState<Record<string, string>>({})

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending || onViewRun) return
    const invalid = manual.fields.flatMap((field) => {
      const value = values[field.name] ?? ''
      const message = checkValue(field, value)
      return message ? [{ name: field.name, message }] : []
    })
    setErrors(Object.fromEntries(invalid.map(({ name, message }) => [name, message])))
    if (invalid.length > 0) {
      const firstField = event.currentTarget.elements.namedItem(invalid[0].name)
      if (firstField instanceof HTMLElement) firstField.focus()
      return
    }
    const parameters = Object.fromEntries(manual.fields.flatMap((field) => {
      const value = values[field.name] ?? ''
      if (value === '') return []
      return [[field.name, field.type === 'integer' ? Number(value) : value]]
    }))
    onSubmit(parameters)
  }

  function updateField(field: CronManualField, value: string) {
    setValues((previous) => ({ ...previous, [field.name]: value }))
    if (!errors[field.name]) return
    setErrors((previous) => ({ ...previous, [field.name]: checkValue(field, value) ?? '' }))
  }

  return (
    <>
      <DialogHeader className="pr-5 text-left">
        <DialogTitle>Run {name}</DialogTitle>
        <DialogDescription className="rounded-md border bg-muted/40 p-3 text-foreground">{manual.impact}</DialogDescription>
      </DialogHeader>
      <form className="space-y-5" onSubmit={submit} noValidate>
        {!!manual.fields.length && <fieldset disabled={pending} className="space-y-4">
          {manual.fields.map((field) => {
            const id = `${formId}-${field.name}`
            const feedback = errors[field.name]
            const control = {
              id,
              name: field.name,
              value: values[field.name] ?? '',
              required: field.required,
              'aria-invalid': Boolean(feedback),
              'aria-describedby': [field.description && `${id}-description`, feedback && `${id}-error`].filter(Boolean).join(' ') || undefined,
            }

            return (
              <div key={field.name} className="space-y-1.5">
                <Label htmlFor={id}>{field.label}</Label>
                {field.type === 'choice' ? (
                  <select {...control}
                    className="border-input focus-visible:border-ring focus-visible:ring-ring/50 h-9 w-full rounded-md border bg-background px-3 text-sm outline-none focus-visible:ring-[3px] disabled:opacity-50"
                    onChange={(event) => updateField(field, event.target.value)}>
                    <option value="">{field.required ? 'Select an option' : 'Use job default'}</option>
                    {field.choices.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                  </select>
                ) : (
                  <Input {...control} type={field.type === 'date' ? 'date' : 'number'} min={field.min} max={field.max}
                    step={field.type === 'integer' ? 1 : undefined}
                    onChange={(event) => updateField(field, event.target.value)} />
                )}
                {field.description && <p id={`${id}-description`} className="text-xs text-muted-foreground">{field.description}</p>}
                {feedback && <p id={`${id}-error`} role="alert" className="text-sm text-destructive">{feedback}</p>}
              </div>
            )
          })}
        </fieldset>}
        {error && <div className="space-y-2 rounded-md border p-3">
          <p role="alert" className="text-sm text-destructive">{error}</p>
          {onViewRun && <Button type="button" size="sm" variant="outline" onClick={onViewRun}>View run</Button>}
        </div>}
        {pending && <p role="status" className="sr-only">Submitting run request…</p>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>Cancel</Button>
          <Button type="submit" disabled={pending || Boolean(onViewRun)}>{pending ? 'Queuing…' : 'Confirm run'}</Button>
        </DialogFooter>
      </form>
    </>
  )
}
