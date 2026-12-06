import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { ClientContactsPanel } from '../client-contacts-panel'

const refresh = vi.fn()
const searchContactsAction = vi.fn()
const assignContactAction = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))
vi.mock('@/server/actions/contacts', () => ({ searchContactsAction: (...args: unknown[]) => searchContactsAction(...args) }))
vi.mock('@/server/actions/contact-management', () => ({
  assignContactAction: (...args: unknown[]) => assignContactAction(...args),
  updateContactRoleAction: vi.fn(),
}))

describe('client to contact assignment', () => {
  it('links an existing canonical person using the selected role', async () => {
    searchContactsAction.mockResolvedValue({
      ok: true,
      data: {
        contacts: [{ kind: 'contact', id: 5, name: 'Wren Okafor', firstName: 'Wren', lastName: 'Okafor', entityName: null, email: 'wren@example.com', phone: null }],
        clients: [],
      },
    })
    assignContactAction.mockResolvedValue({ ok: true, data: { linkId: 9, contactId: 5, clientId: 10, relationshipType: 'cpa', created: true } })
    render(<ClientContactsPanel clientId={10} contacts={[]} />)
    fireEvent.change(screen.getByLabelText('Role for new contact link'), { target: { value: 'cpa' } })
    fireEvent.change(screen.getByTestId('client-contact-picker-input'), { target: { value: 'wren' } })
    fireEvent.click(await screen.findByTestId('client-contact-picker-option-contact-5', undefined, { timeout: 2000 }))
    await waitFor(() => expect(assignContactAction).toHaveBeenCalledWith(5, 10, 'cpa'))
    expect(refresh).toHaveBeenCalled()
  })
})
