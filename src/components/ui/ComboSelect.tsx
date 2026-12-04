'use client'
import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Loader2, Plus, Search } from 'lucide-react'
import { cn } from '@/lib/cn'
import { Field } from './Field'

export interface ComboOption { value: string; label: string }

export interface ComboSelectProps {
  name: string
  label?: string
  hint?: React.ReactNode
  error?: string
  required?: boolean
  className?: string
  placeholder?: string
  options: ComboOption[]
  value: string
  onChange: (value: string) => void
  /**
   * Called when the user asks to create the typed value. Returning the new
   * option adds it to the list and selects it. Omit to disable creation.
   */
  onCreate?: (label: string) => Promise<ComboOption | null>
  createLabel?: string
  /**
   * Shown instead of "No matches." — so a picker that cannot create in place
   * can still say where to go, rather than leaving a dead end.
   */
  emptyMessage?: React.ReactNode
}

/**
 * Searchable select that can create a missing option in place.
 *
 * Reference data like brands and suppliers is discovered while entering
 * stock — being sent to another page to add "Patek Philippe" mid-form, and
 * losing everything typed so far, is the fastest way to make people avoid the
 * system. The value is mirrored into a hidden input so the surrounding form
 * still submits normally.
 */
export function ComboSelect({
  name, label, hint, error, required, className, placeholder = 'Choose…',
  options, value, onChange, onCreate, createLabel = 'Add', emptyMessage,
}: ComboSelectProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState(false)
  const [localOptions, setLocalOptions] = useState(options)
  /*
   * What was just added, held apart from the list it was added to.
   *
   * Alex, having typed a name and pressed "Use this name": "this feature
   * doesn't work." It looked like nothing happened, and in the box
   * nothing had: the option went into `localOptions`, the create handler
   * called `setValues` on the form, the form re-rendered, `options`
   * arrived as a freshly mapped array, and the effect below replaced
   * `localOptions` with it — taking the new option with it before the
   * person had let go of the mouse. The box fell back to its
   * placeholder, so the name they typed was gone from the screen while
   * being perfectly well recorded on the form underneath.
   *
   * Kept in its own state, it survives whatever the parent does to
   * `options`, which is the point. It also covers the slower case: a
   * supplier created on the server shows immediately rather than
   * blinking out until the page revalidates and the list catches up.
   */
  const [created, setCreated] = useState<ComboOption | null>(null)
  const container = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => setLocalOptions(options), [options])

  useEffect(() => {
    if (!open) { setQuery(''); return }
    requestAnimationFrame(() => input.current?.focus())
    const onPointerDown = (event: MouseEvent) => {
      if (!container.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  /*
   * A real option first, then the one just added.
   *
   * In that order because the parent's list is the authority once it has
   * caught up — and because a created option can carry an empty value,
   * which is how this form says "no customer yet, file them by name".
   * An empty value matches nothing in a list of real ids, so without the
   * second half the box would show a placeholder for a choice that had
   * plainly been made.
   */
  const selected = localOptions.find((option) => option.value === value)
    ?? (created && created.value === value ? created : undefined)
  const term = query.trim().toLowerCase()
  const filtered = term
    ? localOptions.filter((option) => option.label.toLowerCase().includes(term))
    : localOptions
  const exactMatch = localOptions.some((option) => option.label.toLowerCase() === term)
  const canCreate = Boolean(onCreate) && term.length > 0 && !exactMatch

  const create = async () => {
    if (!onCreate) return
    setCreating(true)
    const added = await onCreate(query.trim())
    setCreating(false)
    if (added) {
      setLocalOptions((current) => (
        current.some((option) => option.value === added.value && option.label === added.label)
          ? current
          : [...current, added].sort((a, b) => a.label.localeCompare(b.label))
      ))
      setCreated(added)
      onChange(added.value)
      setOpen(false)
    }
  }

  /**
   * Choosing from the list, which ends whatever was typed before it.
   *
   * Without this, picking somebody real after typing a name would leave
   * the typed one standing by as a fallback — and it would reappear the
   * moment the real choice stopped matching anything, which is the sort
   * of thing that happens once and is never reproduced.
   */
  const choose = (next: string) => {
    setCreated(null)
    onChange(next)
    setOpen(false)
  }

  return (
    <Field label={label} hint={hint} error={error} required={required} className={className}>
      {({ id, describedBy, invalid }) => (
        <div ref={container} className="relative">
          <input type="hidden" name={name} value={value} />
          <button
            type="button"
            id={id}
            onClick={() => setOpen((v) => !v)}
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-invalid={invalid || undefined}
            aria-describedby={describedBy}
            className={cn(
              'flex h-11 w-full items-center justify-between gap-2 rounded-md border bg-surface-raised px-3.5 text-left text-body transition-colors',
              invalid ? 'border-state-danger' : 'border-line-subtle hover:border-line-strong',
              selected ? 'text-content-primary' : 'text-content-secondary',
            )}
          >
            <span className="truncate">{selected?.label ?? placeholder}</span>
            <ChevronDown className={cn('h-4 w-4 shrink-0 text-content-secondary transition-transform', open && 'rotate-180')} aria-hidden />
          </button>

          {open && (
            <div className="absolute z-30 mt-1 w-full overflow-hidden rounded-md border border-line-subtle bg-surface-raised shadow-raised">
              <div className="flex items-center gap-2 border-b border-line-subtle px-3">
                <Search className="h-4 w-4 shrink-0 text-content-secondary" aria-hidden />
                <input
                  ref={input}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => { if (event.key === 'Enter' && canCreate) { event.preventDefault(); void create() } }}
                  placeholder={onCreate ? 'Search, or type to add new…' : 'Search…'}
                  aria-label="Search options"
                  className="w-full bg-transparent py-2.5 text-body text-content-primary outline-none placeholder:text-content-muted"
                />
              </div>

              <ul role="listbox" className="max-h-56 overflow-y-auto py-1">
                {filtered.map((option) => (
                  <li key={option.value} role="option" aria-selected={option.value === value}>
                    <button
                      type="button"
                      onClick={() => choose(option.value)}
                      className="flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-body text-content-primary hover:bg-surface-subtle"
                    >
                      <span className="truncate">{option.label}</span>
                      {option.value === value && <Check className="h-4 w-4 shrink-0 text-content-accent" aria-hidden />}
                    </button>
                  </li>
                ))}
                {filtered.length === 0 && !canCreate && (
                  <li className="px-3.5 py-3 text-small text-content-secondary">
                    {emptyMessage ?? (onCreate
                      ? 'Nothing here yet — type a name to add one.'
                      : 'No matches.')}
                  </li>
                )}
              </ul>

              {canCreate && (
                <button
                  type="button"
                  onClick={create}
                  disabled={creating}
                  className="flex w-full items-center gap-2 border-t border-line-subtle px-3.5 py-2.5 text-left text-body font-bold text-content-accent hover:bg-surface-subtle disabled:opacity-60"
                >
                  {creating
                    ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden />
                    : <Plus className="h-4 w-4 shrink-0" aria-hidden />}
                  <span className="truncate">{createLabel} &ldquo;{query.trim()}&rdquo;</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </Field>
  )
}
