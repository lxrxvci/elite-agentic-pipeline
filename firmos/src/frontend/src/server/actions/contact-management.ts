'use server'

import { revalidatePath } from 'next/cache'

import { requireStaff } from '@/server/auth/guards'
import {
  assignContactToClient,
  updateCanonicalContact,
  updateContactClientRole,
  type ContactDetailsInput,
  type ContactLinkMutationResult,
  type ContactRelationshipType,
} from '@/server/contact-management'

export type ContactManagementActionResult<T> = { ok: true; data: T } | { ok: false; error: string }

async function staffUser() {
  try {
    return await requireStaff()
  } catch {
    return null
  }
}

export async function updateContactAction(
  contactId: number,
  input: ContactDetailsInput,
): Promise<ContactManagementActionResult<{ contactId: number }>> {
  const user = await staffUser()
  if (!user) return { ok: false, error: 'Staff access required.' }
  try {
    const result = await updateCanonicalContact(user.id, contactId, input)
    revalidatePath('/contacts')
    revalidatePath(`/contacts/${contactId}`)
    revalidatePath('/clients', 'layout')
    return { ok: true, data: result }
  } catch {
    return { ok: false, error: 'Could not save the contact. Check the details and try again.' }
  }
}

export async function assignContactAction(
  contactId: number,
  clientId: number,
  relationshipType: ContactRelationshipType,
): Promise<ContactManagementActionResult<ContactLinkMutationResult>> {
  const user = await staffUser()
  if (!user) return { ok: false, error: 'Staff access required.' }
  try {
    const result = await assignContactToClient(user.id, contactId, clientId, relationshipType)
    revalidatePath('/contacts')
    revalidatePath(`/contacts/${contactId}`)
    revalidatePath(`/clients/${clientId}`)
    return { ok: true, data: result }
  } catch {
    return { ok: false, error: 'Could not link the contact to that business.' }
  }
}

export async function updateContactRoleAction(
  linkId: number,
  relationshipType: ContactRelationshipType,
): Promise<ContactManagementActionResult<ContactLinkMutationResult>> {
  const user = await staffUser()
  if (!user) return { ok: false, error: 'Staff access required.' }
  try {
    const result = await updateContactClientRole(user.id, linkId, relationshipType)
    revalidatePath('/contacts')
    revalidatePath(`/contacts/${result.contactId}`)
    revalidatePath(`/clients/${result.clientId}`)
    return { ok: true, data: result }
  } catch {
    return { ok: false, error: 'Could not change that relationship. It may already exist.' }
  }
}
