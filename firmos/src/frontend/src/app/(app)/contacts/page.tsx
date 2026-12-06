import type { Metadata } from 'next'

import { ContactDirectory } from '@/components/contacts/contact-directory'
import { listContacts } from '@/server/clients'
import { listContactAssignmentOptions } from '@/server/contact-management'

export const metadata: Metadata = { title: 'FirmOS - Contacts' }
export const dynamic = 'force-dynamic'

export default async function ContactsPage() {
  const [{ rows }, clients] = await Promise.all([
    listContacts(),
    listContactAssignmentOptions(),
  ])

  return (
    <div className="space-y-5 pb-10">
      <div>
        <h1 className="font-display text-xl font-semibold text-foreground">Contacts</h1>
        <p className="mt-1 text-xs text-muted-foreground">Find a person, update their canonical record, and link them to each business they work with.</p>
      </div>
      <ContactDirectory rows={rows} clients={clients} />
    </div>
  )
}
