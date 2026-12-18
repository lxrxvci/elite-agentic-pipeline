'use client'

import { useLayoutEffect, useRef, useState } from 'react'

import { cn } from '@/shared/lib/utils'

import { dateTextDigits, dateTextToIso, isoToDateText, maskDateText } from './date-text'

export const inputCls =
  'h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'

/**
 * I1 text-entry date (00:33:00): masked MM/DD/YYYY, keyboard-first, no
 * popup. Only complete real dates commit (as ISO); partial or impossible
 * dates commit null and show an inline hint once 8 digits are in.
 */
export function DateTextInput({
  label,
  value,
  onChange,
  placeholder,
  onValidityChange,
}: {
  label: string
  value: unknown
  onChange: (iso: string | null) => void
  placeholder?: string
  onValidityChange?: (valid: boolean) => void
}) {
  const [text, setText] = useState(() => isoToDateText(typeof value === 'string' ? value : null))
  const [invalid, setInvalid] = useState(false)
  const lastDigits = useRef(0)
  const expandedYear = useRef(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const caretToEnd = useRef(false)
  // Programmatic value changes (the year expansion and its step-aside) leave
  // the browser caret mid-string; typing must continue at the end.
  useLayoutEffect(() => {
    if (!caretToEnd.current) return
    caretToEnd.current = false
    const el = inputRef.current
    if (el) el.setSelectionRange(el.value.length, el.value.length)
  }, [text])
  return (
    <div>
      <input
        ref={inputRef}
        aria-label={label}
        aria-invalid={invalid}
        className={cn(inputCls, 'tnum')}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        placeholder={placeholder ?? 'MM/DD/YYYY'}
        value={text}
        onChange={(e) => {
          let masked = maskDateText(e.target.value)
          // Uncapped digits - dateTextDigits caps at 8, which would hide the
          // 9th keystroke that means "I'm typing a 4-digit year".
          const rawDigits = e.target.value.replace(/\D/g, '')
          const digits = dateTextDigits(e.target.value)
          // M5 (C4, 10_10 00:06:33 + 00:07:42): typing the 6th digit expands
          // the 2-digit year - "it needs to put the 20 in first… then from
          // there you could change it if you wanted to." Expands only while
          // typing forward (deleting back to 6 stays editable). When the
          // typist keeps going into a 4-digit year (the e2e flow types
          // "01012026"), the inserted "20" steps aside for the real digits.
          if (digits.length === 6 && lastDigits.current < 6) {
            masked = maskDateText(`${digits.slice(0, 4)}20${digits.slice(4)}`)
            expandedYear.current = true
            caretToEnd.current = true
          } else if (expandedYear.current && rawDigits.length > 8) {
            expandedYear.current = false
            caretToEnd.current = true
            masked = maskDateText(`${rawDigits.slice(0, 4)}${rawDigits.slice(6)}`)
          } else if (digits.length < 8) {
            expandedYear.current = false
          }
          lastDigits.current = dateTextDigits(masked).length
          setText(masked)
          if (dateTextDigits(masked).length < 8) {
            setInvalid(false)
            onChange(null)
            onValidityChange?.(masked.trim() === '')
            return
          }
          const iso = dateTextToIso(masked)
          setInvalid(iso == null)
          onChange(iso)
          onValidityChange?.(iso != null)
        }}
      />
      {invalid && (
        <p className="mt-1 text-xs font-medium text-status-overdue" role="alert">
          That date isn&apos;t real - use MM/DD/YYYY.
        </p>
      )}
    </div>
  )
}
