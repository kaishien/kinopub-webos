import { setFocus, useFocusable } from '@noriginmedia/norigin-spatial-navigation'
import { useEffect, useRef, type HTMLInputTypeAttribute } from 'react'
import { cx } from '@/shared/lib/cx'
import styles from './text-input.module.css'

export interface TextInputProps {
  focusKey: string
  placeholder?: string
  label?: string
  type?: HTMLInputTypeAttribute
  inputMode?: 'text' | 'numeric'
  value?: string
  onChange?: (value: string) => void
  revealOnFocus?: boolean
  /** Enter with a non-empty value; the field blurs first so the TV keyboard closes. */
  onSubmit?: (value: string) => void
  /** Focus the field and open the TV keyboard as soon as it appears. */
  autoFocus?: boolean
}

/** A native input: focusing it opens the webOS keyboard, whose mic button dictates. Enter on the wrapper opens it too. */
export function TextInput({
  focusKey,
  placeholder,
  label,
  type,
  inputMode,
  value,
  onChange,
  revealOnFocus,
  onSubmit,
  autoFocus,
}: TextInputProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const { ref, focused } = useFocusable<object, HTMLDivElement>({
    focusKey,
    onEnterPress: () => inputRef.current?.focus(),
    onFocus: revealOnFocus ? ({ node }) => node?.scrollIntoView({ block: 'nearest' }) : undefined,
  })

  useEffect(() => {
    if (!autoFocus) return

    // Focusables register asynchronously; the keyboard opens once the element itself has focus.
    const frame = requestAnimationFrame(() => {
      setFocus(focusKey)
      inputRef.current?.focus()
    })

    return () => cancelAnimationFrame(frame)
  }, [autoFocus, focusKey])

  return (
    <div ref={ref} className={cx(styles.wrap, focused && 'is-focused')}>
      <input
        ref={inputRef}
        className={styles.input}
        placeholder={placeholder}
        aria-label={label}
        type={type}
        inputMode={inputMode}
        value={value}
        onChange={onChange ? (event) => onChange(event.currentTarget.value) : undefined}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return

          // Norigin's Enter handler opens this field; do not let the same key reopen it after blur.
          event.preventDefault()
          event.stopPropagation()
          const submittedValue = event.currentTarget.value.trim()

          event.currentTarget.blur()
          if (submittedValue) onSubmit?.(submittedValue)
        }}
      />
    </div>
  )
}
