'use server'

import { sql } from 'drizzle-orm'

import { db } from '@/db'
import { clients } from '@/db/schema'
import { requireStaff } from '@/server/auth/guards'
import {
  searchContactsAndClients,
  type ClientLookupHit,
  type ContactLookupResults,
} from '@/server/contact-lookup'

export type ContactLookupActionResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string }

export async function searchContactsAction(
  query: string,
  associationContactId?: number | null,
  role?: 'cpa',
): Promise<ContactLookupActionResult<ContactLookupResults>> {
  try {
    await requireStaff()
  } catch {
    return { ok: false, error: 'Your session expired - sign in again.' }
  }
  try {
    return { ok: true, data: await searchContactsAndClients(query, associationContactId, role) }
  } catch {
    return { ok: false, error: 'Something went wrong - try again.' }
  }
}

export async function createReferralClientAction(name: string): Promise<ContactLookupActionResult<ClientLookupHit>> {
  try {
    await requireStaff()
  } catch {
    return { ok: false, error: 'Your session expired - sign in again.' }
  }
  const legalName = name.trim().replace(/\s+/g, ' ')
  if (!legalName) return { ok: false, error: 'Enter the client name.' }
  if (legalName.length > 200) return { ok: false, error: 'Keep the client name under 200 characters.' }
  try {
    const folded = legalName.toLocaleLowerCase()
    const [existing] = await db
      .select({ id: clients.id, legalName: clients.legalName, dbaName: clients.dbaName })
      .from(clients)
      .where(sql`lower(btrim(${clients.legalName})) = ${folded} or lower(btrim(coalesce(${clients.dbaName}, ''))) = ${folded}`)
      .limit(1)
    const row = existing ?? (await db.insert(clients).values({ legalName }).returning({
      id: clients.id,
      legalName: clients.legalName,
      dbaName: clients.dbaName,
    }))[0]
    if (!row) return { ok: false, error: 'Could not add the client - try again.' }
    return { ok: true, data: { kind: 'client', id: row.id, name: row.dbaName ?? row.legalName } }
  } catch {
    return { ok: false, error: 'Could not add the client - try again.' }
  }
}
