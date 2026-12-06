'use client'

import { useEffect, useRef, useState } from 'react'

import { SearchSelect } from '@/components/ui/search-select'
import { contactChannelBusinesses } from '@/shared/lib/contact-channels'
import type {
  ClientLookupHit,
  ContactLookupHit,
  ContactLookupResults,
} from '@/server/contact-lookup'

export type ContactPickerHit = ContactLookupHit | ClientLookupHit

export const CONTACT_SEARCH_DEBOUNCE_MS = 250

const contactNameKey = (name: string) => name
  .replace(/ \((?:this form's main contact|owner on this form|CPA on this form)\)$/, '')
  .trim()
  .replace(/\s+/g, ' ')
  .toLocaleLowerCase()

export function ContactPicker({
  search,
  onPick,
  onCreateNew,
  onOpenChange,
  createLabel = (name) => `Add "${name}" as new`,
  placeholder = 'Start typing a name…',
  ariaLabel = 'Search existing contacts and clients',
  excludeContactIds = [],
  currentContacts = [],
  includeContacts = true,
  includeClients = true,
  testidPrefix = 'contact-picker',
}: {
  search: (query: string) => Promise<ContactLookupResults | null>
  onPick: (hit: ContactPickerHit) => void
  onCreateNew?: (name: string) => void | Promise<void>
  onOpenChange?: (open: boolean) => void
  createLabel?: (name: string) => string
  placeholder?: string
  ariaLabel?: string
  excludeContactIds?: number[]
  currentContacts?: Array<{ id?: number | null; name: string }>
  includeContacts?: boolean
  includeClients?: boolean
  testidPrefix?: string
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [results, setResults] = useState<ContactLookupResults>({ contacts: [], clients: [] })
  const requestId = useRef(0)

  useEffect(() => {
    if (!open) return
    const request = ++requestId.current
    setBusy(true)
    const timer = setTimeout(() => {
      void search(query)
        .then((res) => {
          if (request !== requestId.current) return
          setBusy(false)
          if (res) setResults(res)
        })
        .catch(() => {
          if (request !== requestId.current) return
          setBusy(false)
          setResults({ contacts: [], clients: [] })
        })
    }, CONTACT_SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [open, query, search])

  const contactHits = includeContacts ? results.contacts.filter((hit) => !excludeContactIds.includes(hit.id)) : []
  const clientHits = includeClients ? results.clients : []
  const options = [...contactHits, ...clientHits].map((hit) => {
    const alreadyAdded = hit.kind === 'contact' && currentContacts.some((current) =>
      (current.id != null && current.id > 0 && current.id === hit.id) ||
      ((current.id == null || hit.id <= 0) && current.name.trim() !== '' && contactNameKey(current.name) === contactNameKey(hit.name)),
    )
    const channels = hit.kind === 'contact'
      ? (hit.channels ?? []).map((channel) => {
          const businesses = contactChannelBusinesses(channel).map((business) => business.name)
          return `${channel.value}${businesses.length > 0 ? ` (${businesses.join(', ')})` : ''}`
        })
      : []
    const details = [...new Set([
      hit.kind === 'contact' ? hit.email : null,
      hit.kind === 'contact' ? hit.phone : null,
      ...(hit.kind === 'contact' ? hit.emails ?? [] : []),
      ...(hit.kind === 'contact' ? hit.phones ?? [] : []),
      ...channels,
    ].filter((value): value is string => Boolean(value)))]
    return {
      id: `${hit.kind}-${hit.id}`,
      label: hit.name,
      description: [
        alreadyAdded ? 'Already added to this intake' : null,
        hit.kind === 'contact' ? details.join(' · ') || 'Existing contact' : 'Client',
      ].filter(Boolean).join(' · '),
      keywords: hit.kind === 'contact' ? details : [],
      disabled: alreadyAdded,
      testid: `${hit.kind}-${hit.id}`,
      data: hit,
    }
  })

  return (
    <SearchSelect
      ariaLabel={ariaLabel}
      optionOrder="alphabetical"
      options={options}
      value={null}
      onChange={(_id, option) => onPick(option.data)}
      onSearch={setQuery}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) {
          requestId.current += 1
          setQuery('')
          setBusy(false)
          setResults({ contacts: [], clients: [] })
        }
        onOpenChange?.(next)
      }}
      onAdd={onCreateNew ? async (name) => onCreateNew(name) : undefined}
      addLabel={createLabel}
      addWhenEmpty={true}
      loading={busy}
      placeholder={placeholder}
      emptyMessage="No existing records match."
      testidPrefix={testidPrefix}
      inputTestid={`${testidPrefix}-input`}
    />
  )
}
