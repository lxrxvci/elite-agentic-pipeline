import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { ContactListRow } from '@/server/clients'
import { ContactDirectory } from '../contact-directory'

const refresh = vi.fn()
const updateContactAction = vi.fn()
const assignContactAction = vi.fn()
const updateContactRoleAction = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/server/actions/contact-management', () => ({
  updateContactAction: (...args: unknown[]) => updateContactAction(...args),
  assignContactAction: (...args: unknown[]) => assignContactAction(...args),
  updateContactRoleAction: (...args: unknown[]) => updateContactRoleAction(...args),
}))

const clients = [
  { id: 10, name: 'Blue Ledger Books' },
  { id: 20, name: 'Cascade Tax Group' },
]
const rows: ContactListRow[] = [
  {
    id: 1,
    name: 'Wren Okafor',
    type: 'individual',
    firstName: 'Wren',
    lastName: 'Okafor',
    entityName: null,
    email: 'wren@example.com',
    phone: '5035550000',
    emails: ['wren@example.com'],
    phones: ['5035550000', '5035559999'],
    clients: [{ linkId: 11, clientId: 10, clientName: 'Blue Ledger Books', relationshipType: 'related', roleLabel: null }],
  },
  {
    id: 2,
    name: 'Carlos Reyes',
    type: 'individual',
    firstName: 'Carlos',
    lastName: 'Reyes',
    entityName: null,
    email: 'carlos@example.com',
    phone: '5035552222',
    emails: ['carlos@example.com'],
    phones: ['5035552222'],
    clients: [{ linkId: 22, clientId: 20, clientName: 'Cascade Tax Group', relationshipType: 'cpa', roleLabel: null }],
  },
]

beforeEach(() => {
  refresh.mockClear()
  updateContactAction.mockReset()
  assignContactAction.mockReset()
  updateContactRoleAction.mockReset()
  updateContactAction.mockResolvedValue({ ok: true, data: { contactId: 1 } })
  assignContactAction.mockResolvedValue({ ok: true, data: { linkId: 33, contactId: 1, clientId: 20, relationshipType: 'cpa', created: true } })
  updateContactRoleAction.mockResolvedValue({ ok: true, data: { linkId: 11, contactId: 1, clientId: 10, relationshipType: 'cpa', created: false } })
})

describe('contact assignment workbench', () => {
  it('filters across extra phone channels and business assignments', () => {
    render(<ContactDirectory rows={rows} clients={clients} />)
    fireEvent.change(screen.getByTestId('contact-directory-search'), { target: { value: '9999' } })
    expect(screen.getAllByTestId('contact-row')).toHaveLength(1)
    expect(screen.getByTestId('contact-row')).toHaveTextContent('Wren Okafor')
    expect(screen.getByTestId('contact-filter-count')).toHaveTextContent('1 of 2 contacts')

    fireEvent.change(screen.getByTestId('contact-directory-search'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('Filter contacts by business'), { target: { value: '20' } })
    expect(screen.getAllByTestId('contact-row')).toHaveLength(1)
    expect(screen.getByTestId('contact-row')).toHaveTextContent('Carlos Reyes')
  })

  it('edits the canonical contact from the row inspector', async () => {
    render(<ContactDirectory rows={rows} clients={clients} />)
    fireEvent.click(screen.getByTestId('manage-contact-1'))
    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Wren Updated' } })
    fireEvent.click(screen.getByTestId('save-contact-details'))
    await waitFor(() => expect(updateContactAction).toHaveBeenCalledWith(1, expect.objectContaining({ firstName: 'Wren Updated', lastName: 'Okafor' })))
    expect(refresh).toHaveBeenCalled()
  })

  it('links another business and edits an existing relationship role', async () => {
    render(<ContactDirectory rows={rows} clients={clients} />)
    fireEvent.click(screen.getByTestId('manage-contact-1'))
    fireEvent.click(screen.getByTestId('contact-business-picker-input'))
    fireEvent.click(screen.getByTestId('contact-business-picker-option-20'))
    fireEvent.change(screen.getByLabelText('Role for new business link'), { target: { value: 'cpa' } })
    fireEvent.click(screen.getByTestId('assign-contact-business'))
    await waitFor(() => expect(assignContactAction).toHaveBeenCalledWith(1, 20, 'cpa'))
    expect(screen.getByTestId('contact-business-links')).toHaveTextContent('Cascade Tax Group')

    fireEvent.change(screen.getByLabelText('Role for Wren Okafor at Blue Ledger Books'), { target: { value: 'cpa' } })
    await waitFor(() => expect(updateContactRoleAction).toHaveBeenCalledWith(11, 'cpa'))
  })
})
