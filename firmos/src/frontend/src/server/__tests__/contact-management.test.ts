import { and, eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'

import { db } from '@/db'
import { auditEvents, clients, contactClientLinks, contacts } from '@/db/schema'
import { assignContactToClient, updateCanonicalContact, updateContactClientRole } from '@/server/contact-management'
import { seedDatabase } from '@/server/seed'
import { dbReachable, TEST_TODAY } from './helpers'

const reachable = await dbReachable()

describe.skipIf(!reachable)('canonical contact management', () => {
  beforeAll(async () => { await seedDatabase(TEST_TODAY) })

  it('edits the canonical person while preserving additional channels and writing an audit event', async () => {
    const [contact] = await db.insert(contacts).values({
      firstName: 'Original',
      lastName: 'Person',
      email: 'original@example.com',
      phone: '5035550000',
      emails: ['original@example.com', 'extra@example.com'],
      phones: ['5035550000', '5035559999'],
    }).returning()
    await updateCanonicalContact(1, contact.id, {
      type: 'individual',
      firstName: 'Updated',
      lastName: 'Person',
      email: 'updated@example.com',
      phone: '5035551111',
    })
    const [saved] = await db.select().from(contacts).where(eq(contacts.id, contact.id))
    expect(saved).toMatchObject({ firstName: 'Updated', lastName: 'Person', email: 'updated@example.com', phone: '5035551111' })
    expect(saved.emails).toEqual(['updated@example.com', 'extra@example.com'])
    expect(saved.phones).toEqual(['5035551111', '5035559999'])
    const events = await db.select().from(auditEvents).where(and(eq(auditEvents.action, 'contact.updated'), eq(auditEvents.entityId, contact.id)))
    expect(events).toHaveLength(1)
  })

  it('links a contact in both directions without duplicating an exact role and synchronizes the CPA pointer', async () => {
    const [client] = await db.select().from(clients).orderBy(clients.id).limit(1)
    const [contact] = await db.insert(contacts).values({ firstName: 'Link', lastName: 'Test' }).returning()
    const related = await assignContactToClient(1, contact.id, client.id, 'related')
    const duplicate = await assignContactToClient(1, contact.id, client.id, 'related')
    expect(related.created).toBe(true)
    expect(duplicate).toMatchObject({ created: false, linkId: related.linkId })
    const cpa = await assignContactToClient(1, contact.id, client.id, 'cpa')
    expect(cpa.created).toBe(true)
    expect(cpa.linkId).not.toBe(related.linkId)
    const links = await db.select().from(contactClientLinks).where(and(eq(contactClientLinks.contactId, contact.id), eq(contactClientLinks.clientId, client.id)))
    expect(links).toHaveLength(2)
    const [savedClient] = await db.select().from(clients).where(eq(clients.id, client.id))
    expect(savedClient.cpaContactId).toBe(contact.id)
    const events = await db.select().from(auditEvents).where(and(eq(auditEvents.action, 'contact.client_linked'), eq(auditEvents.entityId, contact.id)))
    expect(events).toHaveLength(2)
  })

  it('changes roles transactionally, updates pointers, and prevents a duplicate target role', async () => {
    const [client] = await db.select().from(clients).orderBy(clients.id).limit(1)
    const [contact] = await db.insert(contacts).values({ firstName: 'Role', lastName: 'Test' }).returning()
    const related = await assignContactToClient(1, contact.id, client.id, 'related')
    await db.update(contactClientLinks).set({ roleLabel: 'Office manager' }).where(eq(contactClientLinks.id, related.linkId))
    const primary = await updateContactClientRole(1, related.linkId, 'primary_contact')
    expect(primary.relationshipType).toBe('primary_contact')
    let [savedClient] = await db.select().from(clients).where(eq(clients.id, client.id))
    expect(savedClient.primaryContactId).toBe(contact.id)
    let [savedLink] = await db.select().from(contactClientLinks).where(eq(contactClientLinks.id, related.linkId))
    expect(savedLink.roleLabel).toBeNull()

    await updateContactClientRole(1, related.linkId, 'related')
    savedClient = (await db.select().from(clients).where(eq(clients.id, client.id)))[0]
    expect(savedClient.primaryContactId).toBeNull()
    await assignContactToClient(1, contact.id, client.id, 'owner')
    await expect(updateContactClientRole(1, related.linkId, 'owner')).rejects.toThrow('already has that role')
    savedLink = (await db.select().from(contactClientLinks).where(eq(contactClientLinks.id, related.linkId)))[0]
    expect(savedLink.relationshipType).toBe('related')
  })
})
