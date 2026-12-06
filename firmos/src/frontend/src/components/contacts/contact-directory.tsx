'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { NativeSelect } from '@/components/ui/native-select'
import { SearchSelect } from '@/components/ui/search-select'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { assignContactAction, updateContactAction, updateContactRoleAction } from '@/server/actions/contact-management'
import type { ContactAssignmentOption, ContactRelationshipType } from '@/server/contact-management'
import type { ContactListRow } from '@/server/clients'

const fieldCls = 'h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring'
const ROLE_OPTIONS: { value: ContactRelationshipType; label: string }[] = [
  { value: 'related', label: 'Related contact' },
  { value: 'primary_contact', label: 'Primary contact' },
  { value: 'cpa', label: 'CPA' },
  { value: 'owner', label: 'Owner' },
]
const roleLabel = (value: string) => ROLE_OPTIONS.find((option) => option.value === value)?.label ?? value

export function ContactEditor({
  contact,
  clients,
  onUpdated,
  showHistoryLink = true,
}: {
  contact: ContactListRow
  clients: ContactAssignmentOption[]
  onUpdated?: (contact: ContactListRow) => void
  showHistoryLink?: boolean
}) {
  const router = useRouter()
  const [current, setCurrent] = useState(contact)
  const [draft, setDraft] = useState(contact)
  const [selectedClient, setSelectedClient] = useState<string | null>(null)
  const [newRole, setNewRole] = useState<ContactRelationshipType>('related')
  const [pending, setPending] = useState<'details' | 'assign' | number | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setCurrent(contact)
    setDraft(contact)
  }, [contact])

  const publish = (next: ContactListRow) => {
    setCurrent(next)
    setDraft(next)
    onUpdated?.(next)
  }

  const saveDetails = async () => {
    setPending('details')
    setError(null)
    const result = await updateContactAction(current.id, {
      type: current.type === 'entity' ? 'entity' : 'individual',
      firstName: draft.firstName,
      lastName: draft.lastName,
      entityName: draft.entityName,
      email: draft.email,
      phone: draft.phone,
    })
    setPending(null)
    if (!result.ok) {
      setError(result.error)
      return
    }
    const name = current.type === 'entity'
      ? draft.entityName?.trim() || current.name
      : [draft.firstName, draft.lastName].filter(Boolean).join(' ').trim() || current.name
    publish({ ...current, ...draft, name })
    toast.success('Contact details saved.')
    router.refresh()
  }

  const changeRole = async (linkId: number, relationshipType: ContactRelationshipType) => {
    setPending(linkId)
    setError(null)
    const result = await updateContactRoleAction(linkId, relationshipType)
    setPending(null)
    if (!result.ok) {
      setError(result.error)
      return
    }
    publish({
      ...current,
      clients: current.clients.map((link) => link.linkId === linkId ? { ...link, relationshipType } : link),
    })
    router.refresh()
  }

  const assign = async () => {
    if (!selectedClient) return
    setPending('assign')
    setError(null)
    const clientId = Number(selectedClient)
    const result = await assignContactAction(current.id, clientId, newRole)
    setPending(null)
    if (!result.ok) {
      setError(result.error)
      return
    }
    const client = clients.find((option) => option.id === clientId)
    if (client) {
      publish({
        ...current,
        clients: [...current.clients, {
          linkId: result.data.linkId,
          clientId,
          clientName: client.name,
          relationshipType: newRole,
          roleLabel: null,
        }].sort((a, b) => a.clientName.localeCompare(b.clientName)),
      })
    }
    setSelectedClient(null)
    toast.success(result.data.created ? 'Business linked.' : 'That business was already linked.')
    router.refresh()
  }

  const availableClients = clients.filter((client) => !current.clients.some((link) => link.clientId === client.id))
  return (
    <div className="space-y-6" data-testid="contact-editor">
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault()
          void saveDetails()
        }}
      >
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-foreground">Contact details</h2>
          {showHistoryLink && <Link href={`/contacts/${current.id}`} className="text-xs font-medium text-primary hover:underline">Full history</Link>}
        </div>
        {current.type === 'entity' ? (
          <label className="block text-xs font-medium text-muted-foreground">
            Entity name
            <input className={`${fieldCls} mt-1`} value={draft.entityName ?? ''} onChange={(event) => setDraft({ ...draft, entityName: event.target.value })} required />
          </label>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs font-medium text-muted-foreground">
              First name
              <input className={`${fieldCls} mt-1`} aria-label="First name" value={draft.firstName ?? ''} onChange={(event) => setDraft({ ...draft, firstName: event.target.value })} />
            </label>
            <label className="block text-xs font-medium text-muted-foreground">
              Last name
              <input className={`${fieldCls} mt-1`} aria-label="Last name" value={draft.lastName ?? ''} onChange={(event) => setDraft({ ...draft, lastName: event.target.value })} />
            </label>
          </div>
        )}
        <label className="block text-xs font-medium text-muted-foreground">
          Email
          <input className={`${fieldCls} mt-1`} aria-label="Email" type="email" value={draft.email ?? ''} onChange={(event) => setDraft({ ...draft, email: event.target.value })} />
        </label>
        <label className="block text-xs font-medium text-muted-foreground">
          Phone
          <input className={`${fieldCls} mt-1`} aria-label="Phone" type="tel" value={draft.phone ?? ''} onChange={(event) => setDraft({ ...draft, phone: event.target.value })} />
        </label>
        <Button type="submit" disabled={pending != null} data-testid="save-contact-details">
          {pending === 'details' ? 'Saving…' : 'Save contact details'}
        </Button>
      </form>

      <section className="space-y-3" aria-labelledby="contact-businesses-title">
        <div>
          <h2 id="contact-businesses-title" className="text-sm font-semibold text-foreground">Businesses and roles</h2>
          <p className="mt-1 text-xs text-muted-foreground">One canonical person, linked to each business they work with.</p>
        </div>
        {current.clients.length > 0 && (
          <ul className="space-y-3" data-testid="contact-business-links">
            {current.clients.map((link) => (
              <li key={link.linkId} className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_180px] sm:items-center">
                <div className="min-w-0">
                  <Link href={`/clients/${link.clientId}`} className="break-words text-sm font-medium text-primary hover:underline">{link.clientName}</Link>
                  {link.roleLabel && <p className="text-xs text-muted-foreground">{link.roleLabel}</p>}
                </div>
                <NativeSelect
                  aria-label={`Role for ${current.name} at ${link.clientName}`}
                  value={link.relationshipType}
                  disabled={pending != null}
                  onChange={(event) => void changeRole(link.linkId, event.target.value as ContactRelationshipType)}
                >
                  {ROLE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </NativeSelect>
              </li>
            ))}
          </ul>
        )}
        {availableClients.length > 0 && (
          <div className="space-y-3 border-t border-border pt-4">
            <SearchSelect
              ariaLabel="Business to link"
              options={availableClients.map((client) => ({ id: String(client.id), label: client.name, data: client }))}
              value={selectedClient}
              onChange={setSelectedClient}
              placeholder="Search businesses…"
              testidPrefix="contact-business-picker"
            />
            <div className="flex flex-wrap items-center gap-2">
              <NativeSelect aria-label="Role for new business link" value={newRole} onChange={(event) => setNewRole(event.target.value as ContactRelationshipType)}>
                {ROLE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </NativeSelect>
              <Button type="button" variant="outline" disabled={!selectedClient || pending != null} onClick={() => void assign()} data-testid="assign-contact-business">
                {pending === 'assign' ? 'Linking…' : 'Link business'}
              </Button>
            </div>
          </div>
        )}
      </section>
      {error && <p className="text-sm font-medium text-status-overdue" role="alert">{error}</p>}
    </div>
  )
}

export function ContactDirectory({ rows: initialRows, clients }: { rows: ContactListRow[]; clients: ContactAssignmentOption[] }) {
  const [rows, setRows] = useState(initialRows)
  const [query, setQuery] = useState('')
  const [business, setBusiness] = useState('all')
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  useEffect(() => setRows(initialRows), [initialRows])
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLocaleLowerCase() === 'k') {
        event.preventDefault()
        event.stopPropagation()
        searchRef.current?.focus()
      }
    }
    document.addEventListener('keydown', listener, true)
    return () => document.removeEventListener('keydown', listener, true)
  }, [])

  const folded = query.trim().toLocaleLowerCase()
  const phoneQuery = query.replace(/\D/g, '')
  const filtered = rows.filter((row) => {
    if (business !== 'all' && !row.clients.some((client) => String(client.clientId) === business)) return false
    const text = [row.name, row.email, row.phone, ...row.emails, ...row.phones, ...row.clients.map((client) => client.clientName)]
      .filter(Boolean).join(' ').toLocaleLowerCase()
    if (folded && !text.includes(folded)) {
      if (phoneQuery.length < 3 || ![row.phone, ...row.phones].filter(Boolean).some((phone) => phone!.replace(/\D/g, '').includes(phoneQuery))) return false
    }
    return true
  })
  const selected = rows.find((row) => row.id === selectedId) ?? null
  const updateRow = (updated: ContactListRow) => setRows((current) => current.map((row) => row.id === updated.id ? updated : row))

  return (
    <div className="space-y-4">
      <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_260px]">
        <label className="text-xs font-medium text-muted-foreground">
          Search contacts
          <input
            ref={searchRef}
            className={`${fieldCls} mt-1`}
            aria-label="Search person, email, phone, or business"
            data-testid="contact-directory-search"
            placeholder="Person, email, phone, or business"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <label className="text-xs font-medium text-muted-foreground">
          Business
          <NativeSelect className="mt-1" aria-label="Filter contacts by business" value={business} onChange={(event) => setBusiness(event.target.value)}>
            <option value="all">All businesses</option>
            {clients.map((client) => <option key={client.id} value={String(client.id)}>{client.name}</option>)}
          </NativeSelect>
        </label>
      </div>
      <p className="tnum text-xs text-muted-foreground" data-testid="contact-filter-count">{filtered.length} of {rows.length} contacts</p>
      {filtered.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border px-6 py-12 text-center">
          <p className="text-sm font-medium text-foreground">No contacts match these filters</p>
          <p className="mt-1 text-xs text-muted-foreground">Try another name, phone number, or business.</p>
          <Button className="mt-4" variant="outline" size="sm" onClick={() => { setQuery(''); setBusiness('all') }}>Clear filters</Button>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="px-4">Name</TableHead>
                <TableHead className="hidden lg:table-cell">Email</TableHead>
                <TableHead className="hidden md:table-cell">Phone</TableHead>
                <TableHead>Businesses</TableHead>
                <TableHead className="w-24"><span className="sr-only">Actions</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((row) => (
                <TableRow key={row.id} data-testid="contact-row" className="h-12">
                  <TableCell className="px-4">
                    <Link href={`/contacts/${row.id}`} className="text-sm font-medium text-foreground hover:underline">{row.name}</Link>
                    {row.type === 'entity' && <span className="ml-2 text-xs text-muted-foreground">Entity</span>}
                  </TableCell>
                  <TableCell className="hidden text-xs text-muted-foreground lg:table-cell">{row.email ?? '—'}</TableCell>
                  <TableCell className="hidden whitespace-nowrap text-xs text-muted-foreground md:table-cell">{row.phone ?? '—'}</TableCell>
                  <TableCell className="max-w-72 text-xs">
                    {row.clients.length === 0 ? <span className="text-muted-foreground">Not linked</span> : (
                      <div className="space-y-0.5">
                        {row.clients.slice(0, 2).map((client) => <div key={client.linkId} className="truncate">{client.clientName} · {client.roleLabel ?? roleLabel(client.relationshipType)}</div>)}
                        {row.clients.length > 2 && <div className="text-muted-foreground">{row.clients.length - 2} more businesses</div>}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="pr-4 text-right">
                    <Button type="button" size="sm" variant="ghost" onClick={() => setSelectedId(row.id)} data-testid={`manage-contact-${row.id}`}>Manage</Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <Sheet open={selected != null} onOpenChange={(open) => { if (!open) setSelectedId(null) }}>
        <SheetContent className="overflow-y-auto p-6 sm:max-w-[50vw]" data-testid="contact-inspector">
          {selected && (
            <>
              <SheetHeader className="mb-6 pr-8">
                <SheetTitle>{selected.name}</SheetTitle>
                <SheetDescription>Edit the canonical record and its business relationships.</SheetDescription>
              </SheetHeader>
              <ContactEditor contact={selected} clients={clients} onUpdated={updateRow} showHistoryLink={false} />
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  )
}
