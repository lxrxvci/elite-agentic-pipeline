'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'

import { NativeSelect } from '@/components/ui/native-select'
import { ContactPicker, type ContactPickerHit } from '@/components/intake/contact-picker'
import type { ClientContactRow } from '@/server/clients'
import type { ContactRelationshipType } from '@/server/contact-management'

const ROLE_OPTIONS: { value: ContactRelationshipType; label: string }[] = [
  { value: 'related', label: 'Related contact' },
  { value: 'primary_contact', label: 'Primary contact' },
  { value: 'cpa', label: 'CPA' },
  { value: 'owner', label: 'Owner' },
]
const roleText = (value: string) => ROLE_OPTIONS.find((option) => option.value === value)?.label ?? value

export function ClientContactsPanel({
  clientId,
  contacts,
  canManage = true,
}: {
  clientId: number
  contacts: ClientContactRow[]
  canManage?: boolean
}) {
  const router = useRouter()
  const [newRole, setNewRole] = useState<ContactRelationshipType>('related')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const search = async (query: string) => {
    const { searchContactsAction } = await import('@/server/actions/contacts')
    const result = await searchContactsAction(query)
    return result.ok ? result.data : null
  }

  const assign = async (hit: ContactPickerHit) => {
    if (hit.kind !== 'contact' || pending) return
    setPending(true)
    setError(null)
    const { assignContactAction } = await import('@/server/actions/contact-management')
    const result = await assignContactAction(hit.id, clientId, newRole)
    setPending(false)
    if (!result.ok) {
      setError(result.error)
      return
    }
    router.refresh()
  }

  const changeRole = async (linkId: number, relationshipType: ContactRelationshipType) => {
    setPending(true)
    setError(null)
    const { updateContactRoleAction } = await import('@/server/actions/contact-management')
    const result = await updateContactRoleAction(linkId, relationshipType)
    setPending(false)
    if (!result.ok) {
      setError(result.error)
      return
    }
    router.refresh()
  }

  return (
    <section aria-label="Contacts" className="rounded-xl border border-border bg-card p-4">
      <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-muted-foreground">
        Contacts
        <span className="tnum ml-2 font-semibold">{contacts.length}</span>
      </h3>
      {canManage && (
        <div className="mb-4 space-y-2 border-b border-border pb-4">
          <NativeSelect aria-label="Role for new contact link" value={newRole} onChange={(event) => setNewRole(event.target.value as ContactRelationshipType)}>
            {ROLE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </NativeSelect>
          {pending ? <p className="text-xs text-muted-foreground" role="status">Saving contact relationship…</p> : (
            <ContactPicker
              search={search}
              includeClients={false}
              excludeContactIds={contacts.map((contact) => contact.contactId)}
              ariaLabel={`Search contacts to link to this business`}
              placeholder="Search people to link…"
              onPick={(hit) => void assign(hit)}
              testidPrefix="client-contact-picker"
            />
          )}
          <p className="text-xs text-muted-foreground">Link an existing person without creating another contact record.</p>
        </div>
      )}
      {error && <p className="mb-3 text-sm font-medium text-status-overdue" role="alert">{error}</p>}
      {contacts.length === 0 ? (
        <p className="text-xs text-muted-foreground">No linked contacts yet. Search above or convert an intake.</p>
      ) : (
        <ul className="divide-y divide-border">
          {contacts.map((contact) => (
            <li key={contact.linkId} className="flex min-h-11 flex-wrap items-center gap-3 py-2" data-testid="contact-row">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-foreground">
                  <Link href={`/contacts/${contact.contactId}`} className="hover:underline">{contact.name}</Link>
                  {contact.isPrimary && <span className="ml-2 text-xs font-normal text-muted-foreground">Primary</span>}
                  {contact.isCpa && <span className="ml-2 text-xs font-normal text-muted-foreground">CPA</span>}
                  {contact.relationshipType === 'owner' && contact.receivesReports && <span className="ml-2 text-xs font-normal text-muted-foreground">Reports</span>}
                </p>
                {contact.email && <p className="truncate text-xs text-muted-foreground">{contact.email}</p>}
              </div>
              {contact.ownershipPercent != null && <span className="tnum w-12 shrink-0 text-right text-xs font-medium text-foreground">{Number(contact.ownershipPercent)}%</span>}
              {canManage ? (
                <NativeSelect
                  aria-label={`Role for ${contact.name}`}
                  data-testid={`contact-role-${contact.linkId}`}
                  value={contact.relationshipType}
                  disabled={pending}
                  onChange={(event) => void changeRole(contact.linkId, event.target.value as ContactRelationshipType)}
                  className="text-xs"
                >
                  {ROLE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </NativeSelect>
              ) : <span className="shrink-0 text-xs text-muted-foreground">{roleText(contact.relationshipType)}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
