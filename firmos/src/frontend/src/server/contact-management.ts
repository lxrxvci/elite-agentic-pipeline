import { and, asc, eq } from 'drizzle-orm'

import { db } from '@/db'
import { clients, contactClientLinks, contacts } from '@/db/schema'
import { logEvent } from '@/server/audit'
import { requireStaff } from '@/server/auth/guards'

export const CONTACT_RELATIONSHIP_TYPES = ['related', 'primary_contact', 'cpa', 'owner'] as const
export type ContactRelationshipType = (typeof CONTACT_RELATIONSHIP_TYPES)[number]

export interface ContactDetailsInput {
  type: 'individual' | 'entity'
  firstName?: string | null
  lastName?: string | null
  entityName?: string | null
  email?: string | null
  phone?: string | null
}

export interface ContactAssignmentOption {
  id: number
  name: string
}

export interface ContactLinkMutationResult {
  linkId: number
  contactId: number
  clientId: number
  relationshipType: ContactRelationshipType
  created: boolean
}

const trim = (value: string | null | undefined) => value?.trim() ?? ''
const nullable = (value: string | null | undefined) => trim(value) || null
const validId = (value: number) => Number.isInteger(value) && value > 0
const isRelationship = (value: string): value is ContactRelationshipType =>
  CONTACT_RELATIONSHIP_TYPES.includes(value as ContactRelationshipType)

export async function listContactAssignmentOptions(): Promise<ContactAssignmentOption[]> {
  await requireStaff()
  const rows = await db
    .select({ id: clients.id, legalName: clients.legalName, dbaName: clients.dbaName })
    .from(clients)
    .orderBy(asc(clients.legalName))
  return rows.map((row) => ({ id: row.id, name: row.dbaName ?? row.legalName }))
}

export async function updateCanonicalContact(userId: number, contactId: number, input: ContactDetailsInput) {
  if (!validId(contactId)) throw new Error('Contact not found.')
  const firstName = nullable(input.firstName)
  const lastName = nullable(input.lastName)
  const entityName = nullable(input.entityName)
  if (input.type === 'entity' ? !entityName : !firstName && !lastName) {
    throw new Error('Enter the contact name.')
  }
  const email = nullable(input.email)
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid email address.')
  const phone = nullable(input.phone)
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(contacts).where(eq(contacts.id, contactId)).for('update')
    if (!current) throw new Error('Contact not found.')
    const extraEmails = (current.emails ?? []).filter((value) => value !== current.email && value !== email)
    const extraPhones = (current.phones ?? []).filter((value) => value !== current.phone && value !== phone)
    await tx.update(contacts).set({
      type: input.type,
      firstName: input.type === 'individual' ? firstName : null,
      lastName: input.type === 'individual' ? lastName : null,
      entityName: input.type === 'entity' ? entityName : null,
      email,
      phone,
      emails: email ? [email, ...extraEmails] : extraEmails,
      phones: phone ? [phone, ...extraPhones] : extraPhones,
      updatedAt: new Date(),
    }).where(eq(contacts.id, contactId))
    await logEvent({
      userId,
      action: 'contact.updated',
      entityType: 'contact',
      entityId: contactId,
      metadata: { fields: ['name', 'email', 'phone'] },
    }, tx)
    return { contactId }
  })
}

export async function assignContactToClient(
  userId: number,
  contactId: number,
  clientId: number,
  relationshipType: ContactRelationshipType,
): Promise<ContactLinkMutationResult> {
  if (!validId(contactId) || !validId(clientId)) throw new Error('Choose a valid contact and business.')
  if (!isRelationship(relationshipType)) throw new Error('Choose a valid relationship.')
  return db.transaction(async (tx) => {
    const [contact] = await tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, contactId))
    const [client] = await tx.select().from(clients).where(eq(clients.id, clientId)).for('update')
    if (!contact || !client) throw new Error('Contact or business not found.')
    const inserted = await tx.insert(contactClientLinks).values({
      contactId,
      clientId,
      relationshipType,
    }).onConflictDoNothing().returning()
    const created = inserted.length > 0
    const [link] = inserted.length > 0
      ? inserted
      : await tx.select().from(contactClientLinks).where(and(
          eq(contactClientLinks.contactId, contactId),
          eq(contactClientLinks.clientId, clientId),
          eq(contactClientLinks.relationshipType, relationshipType),
        )).limit(1)
    if (!link) throw new Error('Could not link the contact.')
    if (created) {
      if (relationshipType === 'primary_contact' && client.primaryContactId !== contactId) {
        await tx.update(clients).set({ primaryContactId: contactId, updatedAt: new Date() }).where(eq(clients.id, clientId))
      }
      if (relationshipType === 'cpa' && client.cpaContactId !== contactId) {
        await tx.update(clients).set({ cpaContactId: contactId, updatedAt: new Date() }).where(eq(clients.id, clientId))
      }
      await logEvent({
        userId,
        action: 'contact.client_linked',
        entityType: 'contact',
        entityId: contactId,
        metadata: { clientId, relationshipType },
      }, tx)
    }
    return { linkId: link.id, contactId, clientId, relationshipType, created }
  })
}

export async function updateContactClientRole(
  userId: number,
  linkId: number,
  relationshipType: ContactRelationshipType,
): Promise<ContactLinkMutationResult> {
  if (!validId(linkId) || !isRelationship(relationshipType)) throw new Error('Choose a valid relationship.')
  return db.transaction(async (tx) => {
    const [link] = await tx.select().from(contactClientLinks).where(eq(contactClientLinks.id, linkId)).for('update')
    if (!link) throw new Error('Contact relationship not found.')
    if (!isRelationship(link.relationshipType)) throw new Error('The existing relationship is not editable.')
    if (link.relationshipType === relationshipType) {
      return { linkId, contactId: link.contactId, clientId: link.clientId, relationshipType, created: false }
    }
    const [duplicate] = await tx.select({ id: contactClientLinks.id }).from(contactClientLinks).where(and(
      eq(contactClientLinks.contactId, link.contactId),
      eq(contactClientLinks.clientId, link.clientId),
      eq(contactClientLinks.relationshipType, relationshipType),
    )).limit(1)
    if (duplicate) throw new Error('This contact already has that role for the business.')
    const [client] = await tx.select().from(clients).where(eq(clients.id, link.clientId)).for('update')
    if (!client) throw new Error('Business not found.')
    await tx.update(contactClientLinks).set({
      relationshipType,
      roleLabel: relationshipType === 'related' ? link.roleLabel : null,
    }).where(eq(contactClientLinks.id, linkId))
    const pointerPatch: { primaryContactId?: number | null; cpaContactId?: number | null; updatedAt: Date } = { updatedAt: new Date() }
    if (link.relationshipType === 'primary_contact' && client.primaryContactId === link.contactId && relationshipType !== 'primary_contact') {
      pointerPatch.primaryContactId = null
    }
    if (link.relationshipType === 'cpa' && client.cpaContactId === link.contactId && relationshipType !== 'cpa') {
      pointerPatch.cpaContactId = null
    }
    if (relationshipType === 'primary_contact') pointerPatch.primaryContactId = link.contactId
    if (relationshipType === 'cpa') pointerPatch.cpaContactId = link.contactId
    await tx.update(clients).set(pointerPatch).where(eq(clients.id, link.clientId))
    await logEvent({
      userId,
      action: 'contact.client_role_updated',
      entityType: 'contact',
      entityId: link.contactId,
      metadata: { clientId: link.clientId, previousRole: link.relationshipType, relationshipType },
    }, tx)
    return { linkId, contactId: link.contactId, clientId: link.clientId, relationshipType, created: false }
  })
}
