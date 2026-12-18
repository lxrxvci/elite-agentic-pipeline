import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useState } from 'react'

import type { ContactLookupResults } from '@/server/contact-lookup'
import type { MerchantProcessorRow } from '@/server/merchant-processors'
import type { PayrollProviderRow } from '@/server/payroll-providers'

import { dateTextDigits, dateTextLabel, dateTextToIso, isoToDateText, maskDateText } from '../date-text'
import { formatPhone, phoneDigits } from '../format'
import { findQuestion, type QuestionDef, type WizardAnswers } from '../registry'
import { QuestionScreen } from '../screens'

/**
 * I1 interaction units: the masked date-text field, phone auto-formatting,
 * the "Other - type it" card on selects, and the owner prefill buttons on
 * the contacts repeatable. Rendered against the real registry questions.
 */

function Harness({
  q,
  initial,
  onAdvance,
  contactSearch,
  payrollProviders,
  onAddPayrollProvider,
  merchantProcessors,
  onAddMerchantProcessor,
}: {
  q: QuestionDef
  initial: WizardAnswers
  onAdvance?: () => void
  /** J1: picker/list data - the wizard's server actions, stubbed here. */
  contactSearch?: (query: string) => Promise<ContactLookupResults | null>
  payrollProviders?: PayrollProviderRow[]
  onAddPayrollProvider?: (name: string) => Promise<PayrollProviderRow | null>
  merchantProcessors?: MerchantProcessorRow[]
  onAddMerchantProcessor?: (name: string) => Promise<MerchantProcessorRow | null>
}) {
  const [answers, setAnswers] = useState<WizardAnswers>(initial)
  return (
    <div>
      <QuestionScreen
        q={q}
        answers={answers}
        onApply={(p) => setAnswers((a) => ({ ...a, ...p }))}
        onAdvance={onAdvance ?? (() => {})}
        onPickOption={(v) => setAnswers((a) => ({ ...a, ...q.apply(a, v) }))}
        contactSearch={contactSearch}
        payrollProviders={payrollProviders}
        onAddPayrollProvider={onAddPayrollProvider}
        merchantProcessors={merchantProcessors}
        onAddMerchantProcessor={onAddMerchantProcessor}
      />
      <pre data-testid="answers">{JSON.stringify(answers)}</pre>
    </div>
  )
}

const answersNow = (): WizardAnswers => JSON.parse(screen.getByTestId('answers').textContent ?? '{}')

describe('date-text field (I1, 00:33:00)', () => {
  it('masks digits into MM/DD/YYYY while typing', () => {
    expect(maskDateText('01052026')).toBe('01/05/2026')
    expect(maskDateText('1')).toBe('1')
    expect(maskDateText('121')).toBe('12/1')
    expect(maskDateText('12/05/2026')).toBe('12/05/2026')
    expect(dateTextDigits('(12) ab-05/2026!!')).toBe('12052026')
  })

  it('parses only real dates', () => {
    expect(dateTextToIso('01/05/2026')).toBe('2026-01-05')
    expect(dateTextToIso('02/29/2024')).toBe('2024-02-29') // leap day
    expect(dateTextToIso('02/29/2026')).toBeNull() // not a leap year
    expect(dateTextToIso('13/45/2026')).toBeNull() // impossible month and day
    expect(dateTextToIso('00/10/2026')).toBeNull()
    expect(dateTextToIso('12/31/1800')).toBeNull() // out of range
    // M5 (C4, 10_10 00:06:33): a 2-digit year is COMPLETE - it reads 20YY.
    expect(dateTextToIso('01/05/26')).toBe('2026-01-05')
    expect(dateTextToIso('1/05/2026')).toBeNull() // single-digit month stays incomplete
    expect(dateTextToIso('')).toBeNull()
  })

  it('round-trips ISO display and labels the review row', () => {
    expect(isoToDateText('2026-01-05')).toBe('01/05/2026')
    expect(isoToDateText(null)).toBe('')
    expect(dateTextLabel('2026-01-05')).toBe('Jan 5, 2026')
    expect(dateTextLabel('garbage')).toBeNull()
  })

  it('rejects 13/45/2026: nothing commits, the inline alert shows, Continue blocks', () => {
    const onAdvance = vi.fn()
    render(<Harness q={findQuestion('starting', 'bk-start')!} initial={{ engagementType: 'bookkeeping' }} onAdvance={onAdvance} />)
    const input = screen.getByLabelText('Bookkeeping start date')
    fireEvent.change(input, { target: { value: '13/45/2026' } })
    expect(input).toHaveValue('13/45/2026')
    expect(screen.getByRole('alert')).toHaveTextContent("That date isn't real")
    expect(answersNow().bookkeepingStartDate ?? null).toBeNull()

    fireEvent.click(screen.getByTestId('continue'))
    expect(onAdvance).not.toHaveBeenCalled()
    expect(screen.getByText("That date isn't real - use MM/DD/YYYY.")).toBeInTheDocument()
    expect(screen.getByText('Bookkeeping start date is required.')).toBeInTheDocument()
  })

  it('commits a valid typed date as ISO on the stable answer key', () => {
    const onAdvance = vi.fn()
    render(<Harness q={findQuestion('starting', 'bk-start')!} initial={{ engagementType: 'bookkeeping' }} onAdvance={onAdvance} />)
    const input = screen.getByLabelText('Bookkeeping start date')
    fireEvent.change(input, { target: { value: '01052026' } })
    expect(input).toHaveValue('01/05/2026')
    expect(answersNow().bookkeepingStartDate).toBe('2026-01-05')

    fireEvent.click(screen.getByTestId('continue'))
    expect(onAdvance).toHaveBeenCalled()
  })

  it('renders an existing ISO answer as masked text', () => {
    render(
      <Harness
        q={findQuestion('starting', 'bk-start')!}
        initial={{ engagementType: 'bookkeeping', bookkeepingStartDate: '2026-01-05' }}
      />,
    )
    expect(screen.getByLabelText('Bookkeeping start date')).toHaveValue('01/05/2026')
  })
})

describe('phone auto-format (I1, 00:30:14)', () => {
  it('formats progressively and stores digits only', () => {
    expect(formatPhone('5')).toBe('(5')
    expect(formatPhone('503')).toBe('(503')
    expect(formatPhone('5035')).toBe('(503) 5')
    expect(formatPhone('5035550')).toBe('(503) 555-0')
    expect(formatPhone('5035550182')).toBe('(503) 555-0182')
    expect(formatPhone('15035550182')).toBe('+1 (503) 555-0182')
    expect(phoneDigits('(503) 555-0182')).toBe('5035550182')
    expect(phoneDigits(null)).toBe('')
  })

  it('the main-contact phone field masks while typing and commits digits', () => {
    render(<Harness q={findQuestion('contact', 'main-contact')!} initial={{ legalName: 'Test Co' }} />)
    const phone = screen.getByLabelText('Phone')
    fireEvent.change(phone, { target: { value: '5035550182' } })
    expect(phone).toHaveValue('(503) 555-0182')
    expect(answersNow().contacts?.[0]?.phone).toBe('5035550182')
  })
})

describe('"Other - type it" on carded selects (I1, 00:15:53)', () => {
  it('appends the Other card on multi-option selects and opens the inline input when picked', () => {
    render(<Harness q={findQuestion('engagement', 'engagement')!} initial={{}} />)
    fireEvent.click(screen.getByRole('combobox', { name: 'What kind of engagement is this?' }))
    const other = screen.getByTestId('option-Other')
    expect(other).toHaveTextContent('Other — type it')
    fireEvent.click(other)
    const input = screen.getByTestId('custom-input-engagement')
    fireEvent.change(input, { target: { value: 'Fractional CFO retainer' } })
    const a = answersNow()
    expect(a.engagementType).toBe('Other')
    expect(a.customAnswers).toEqual({ engagement: 'Fractional CFO retainer' })
    // Continue appears alongside the open custom input.
    expect(screen.getByTestId('continue')).toBeInTheDocument()
  })

  it('reuses the existing Other option card when the question already has one', () => {
    render(<Harness q={findQuestion('entity', 'tax-structure')!} initial={{}} />)
    fireEvent.click(screen.getByRole('combobox', { name: 'How is the business registered?' }))
    expect(screen.getAllByTestId('option-Other')).toHaveLength(1)
    expect(screen.getByTestId('option-Other')).toHaveTextContent('Other / not sure')
  })

  it('never adds Other to yes/no cards', () => {
    render(<Harness q={findQuestion('entity', 'has-cpa')!} initial={{}} />)
    expect(screen.queryByTestId('option-Other')).toBeNull()
  })
})

describe('contacts owner prefill (I1, 00:29:05)', () => {
  it('fills the draft from the tapped owner', async () => {
    render(
      <Harness
        q={findQuestion('entity', 'contacts')!}
        initial={{ owners: [{ name: 'Wren Okafor', email: 'wren@fernfeather.shop', phone: '5035550182' }] }}
      />,
    )
    const prefill = screen.getByTestId('prefill-0')
    expect(prefill).toHaveTextContent('Same as Wren Okafor')
    fireEvent.click(prefill)
    expect(screen.getByLabelText('First name')).toHaveValue('Wren')
    expect(screen.getByLabelText('Last name')).toHaveValue('Okafor')
    expect(screen.getByLabelText('Email')).toHaveValue('wren@fernfeather.shop')
    expect(screen.getByLabelText('Phone')).toHaveValue('(503) 555-0182')

    fireEvent.click(screen.getByTestId('add-another'))
    await waitFor(() => expect(screen.getByText('Wren Okafor')).toBeInTheDocument())
  })

  it('offers no prefill buttons when there are no owners', () => {
    render(<Harness q={findQuestion('entity', 'contacts')!} initial={{}} />)
    expect(screen.queryByTestId('prefill-0')).toBeNull()
  })
})


describe('owner-count guards on the owners screen (I2, 00:26:10)', () => {
  const ownersQ = findQuestion('entity', 'owners')!

  it('sole prop: Continue with no owners blocks with the plain-language message', () => {
    const onAdvance = vi.fn()
    render(
      <Harness q={ownersQ} initial={{ taxStructure: 'Sole proprietorship' }} onAdvance={onAdvance} />,
    )
    // An unskippable minimum: the button reads Continue, not "Skip for now".
    expect(screen.getByTestId('continue')).toHaveTextContent('Continue')
    fireEvent.click(screen.getByTestId('continue'))
    expect(onAdvance).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('A sole proprietorship has exactly one owner.')
  })

  it('sole prop: one owner in, the add form swaps for the cap note', async () => {
    const onAdvance = vi.fn()
    render(
      <Harness q={ownersQ} initial={{ taxStructure: 'Sole proprietorship' }} onAdvance={onAdvance} />,
    )
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Wren Okafor' } })
    fireEvent.click(screen.getByTestId('add-another'))
    expect(await screen.findByTestId('entity-chip')).toHaveTextContent('Wren Okafor')
    // Capped at 1: the draft form is gone, replaced by the note.
    await waitFor(() => expect(screen.getByTestId('cap-note')).toHaveTextContent('One owner is the cap for a sole proprietorship.'))
    expect(screen.queryByTestId('add-another')).toBeNull()
    expect(screen.queryByLabelText('Full name')).toBeNull()

    fireEvent.click(screen.getByTestId('continue'))
    expect(onAdvance).toHaveBeenCalled()
  })

  it('single-member LLC caps at one owner the same way', () => {
    render(
      <Harness
        q={ownersQ}
        initial={{ taxStructure: 'LLC', llcSubclass: 'llc_sml', owners: [{ name: 'Wren Okafor' }] }}
      />,
    )
    expect(screen.getByTestId('cap-note')).toHaveTextContent('One owner is the cap for a single-member LLC.')
    expect(screen.queryByTestId('add-another')).toBeNull()
  })

  it('partnership_requires_two_owners: one owner blocks, two pass', async () => {
    const onAdvance = vi.fn()
    render(
      <Harness
        q={ownersQ}
        initial={{ taxStructure: 'LLC', llcSubclass: 'llc_partnership', owners: [{ name: 'Wren Okafor' }] }}
        onAdvance={onAdvance}
      />,
    )
    // One listed owner, empty draft: Continue blocks with the message.
    fireEvent.click(screen.getByTestId('continue'))
    expect(onAdvance).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('A partnership needs at least 2 owners.')

    // Add the second owner and Continue sails through. K1: the typed-but-
    // unadded draft asks first (the unsaved-work guardrail) - "Save and
    // continue" commits it.
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Sal Vega' } })
    fireEvent.click(screen.getByTestId('continue'))
    expect(onAdvance).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('unsaved-draft-save'))
    await waitFor(() => expect(onAdvance).toHaveBeenCalled())
    expect(answersNow().owners).toHaveLength(2)
  })

  it('partnership is uncapped: a third owner still fits', () => {
    render(
      <Harness
        q={ownersQ}
        initial={{
          taxStructure: 'Partnership',
          owners: [{ name: 'Wren Okafor' }, { name: 'Sal Vega' }],
        }}
      />,
    )
    expect(screen.queryByTestId('cap-note')).toBeNull()
    expect(screen.getByTestId('add-another')).toBeInTheDocument()
  })
})

describe('corporate payroll card (I2, 00:48:07)', () => {
  it('an S corp pre-selects Yes and locks the No card', () => {
    render(<Harness q={findQuestion('income', 'payroll')!} initial={{ taxStructure: 'S-corp' }} />)
    expect(screen.getByTestId('option-yes')).toHaveAttribute('data-selected', 'true')
    const no = screen.getByTestId('option-no')
    expect(no).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(no)
    // The locked card never applies: still Yes, still unanswered-stored.
    expect(answersNow().hasPayroll ?? null).toBeNull()
  })

  it('a pre-answered select still offers Continue (no dead end)', () => {
    // Live-verified 2026-09: with Yes pre-selected and No locked, the screen
    // rendered no affordance at all and the wizard stalled here.
    const onAdvance = vi.fn()
    render(
      <Harness
        q={findQuestion('income', 'payroll')!}
        initial={{
          taxStructure: 'S-corp',
          payrollProvider: 'Gusto',
          payrollFrequency: 'weekly',
          payrollPayWeekday: 5,
          payrollSelfProcessed: true,
        }}
        onAdvance={onAdvance}
      />,
    )
    fireEvent.click(screen.getByTestId('continue'))
    expect(onAdvance).toHaveBeenCalled()
  })

  it('an unanswered select disables Next while Previous stays available', () => {
    render(<Harness q={findQuestion('income', 'personal-card')!} initial={{}} />)
    expect(screen.getByTestId('continue')).toBeDisabled()
  })

  it('a sole prop gets the owner-never-on-payroll nuance and a live No card', () => {
    render(<Harness q={findQuestion('income', 'payroll')!} initial={{ taxStructure: 'Sole proprietorship' }} />)
    const no = screen.getByTestId('option-no')
    expect(no).not.toHaveAttribute('aria-disabled')
    fireEvent.click(no)
    expect(answersNow().hasPayroll).toBe(false)
  })
})

describe('I4 services screen (plan §1 screen 5, §3C)', () => {
  const servicesQ = findQuestion('services', 'services')!

  it('renders the three standards as a pre-selected, un-unselectable group', () => {
    render(<Harness q={servicesQ} initial={{}} />)
    const group = screen.getByTestId('services-standards')
    expect(group).toHaveTextContent('Included in every engagement')
    // The three standards, all checked: bank feed, reconciliation, reporting.
    expect(screen.getByTestId('standard-bank_feed_management')).toHaveAttribute('data-checked', 'true')
    expect(screen.getByTestId('standard-account_reconciliations')).toHaveAttribute('data-checked', 'true')
    expect(screen.getByTestId('standard-reporting')).toHaveAttribute('data-checked', 'true')
    // Standards are not buttons - there is nothing to unselect.
    expect(screen.queryByTestId('addon-bank_feed_management')).toBeNull()
    expect(screen.queryByRole('button', { name: /bank feed management/i })).toBeNull()
  })

  it('toggling add-ons writes the standards plus the picks on the stable key', () => {
    const onAdvance = vi.fn()
    render(<Harness q={servicesQ} initial={{}} onAdvance={onAdvance} />)
    fireEvent.click(screen.getByTestId('addon-invoicing'))
    fireEvent.click(screen.getByTestId('addon-class_tracking'))
    expect(answersNow().serviceKeys).toEqual(
      expect.arrayContaining(['bank_feed_management', 'account_reconciliations', 'invoicing', 'class_tracking']),
    )
    fireEvent.click(screen.getByTestId('addon-class_tracking')) // off again
    expect(answersNow().serviceKeys).toEqual(
      expect.arrayContaining(['bank_feed_management', 'account_reconciliations', 'invoicing']),
    )
    expect(answersNow().serviceKeys).not.toContain('class_tracking')
    fireEvent.click(screen.getByTestId('continue'))
    expect(onAdvance).toHaveBeenCalled()
  })

  it('Continue with no add-ons still commits the standards', () => {
    const onAdvance = vi.fn()
    render(<Harness q={servicesQ} initial={{}} onAdvance={onAdvance} />)
    fireEvent.click(screen.getByTestId('continue'))
    expect(onAdvance).toHaveBeenCalled()
    expect(answersNow().serviceKeys).toEqual(['bank_feed_management', 'account_reconciliations'])
  })

  it('legacy stored selections reconcile into the add-on toggles', () => {
    render(
      <Harness
        q={servicesQ}
        initial={{ serviceKeys: ['loans_and_liabilities', 'bank_feed_management', 'invoicing'] }}
      />,
    )
    // The legacy loans key has no row, but survives the next write.
    fireEvent.click(screen.getByTestId('addon-payment_processing'))
    expect(answersNow().serviceKeys).toEqual(
      expect.arrayContaining(['loans_and_liabilities', 'invoicing', 'payment_processing']),
    )
    // The stored add-on reads as toggled on.
    expect(screen.getByTestId('addon-invoicing')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('addon-payment_processing')).toHaveAttribute('aria-pressed', 'true')
  })

  it('lists the rule-1 add-ons, badging the ones the answers already qualified (N1)', () => {
    render(
      <Harness
        q={servicesQ}
        initial={{
          recordBills: true,
          serviceKeys: ['bank_feed_management', 'account_reconciliations', 'payroll_quarterly_filings'],
        }}
      />,
    )
    const later = screen.getByTestId('services-later-addons')
    for (const value of ['payroll', 'record_bills', '1099_collection', 'specialty_reports', 'merchant_account_reconciliation']) {
      expect(screen.getByTestId(`later-${value}`)).toBeInTheDocument()
    }
    // N1: the section names the answer-qualified scope; the payroll and bill
    // answers already qualified those two rows, the rest stay unbadged.
    expect(later).toHaveTextContent('From your answers')
    expect(screen.getByTestId('later-badge-payroll')).toHaveTextContent('Added from your answers')
    expect(screen.getByTestId('later-badge-record_bills')).toHaveTextContent('Added from your answers')
    expect(screen.queryByTestId('later-badge-1099_collection')).toBeNull()
    expect(screen.queryByTestId('later-badge-specialty_reports')).toBeNull()
    expect(screen.queryByTestId('later-badge-merchant_account_reconciliation')).toBeNull()
  })
})

// ── I3 account count cards (plan §1 screen 7) ─────────────────────────────

const BANKS = [
  { id: 7, name: 'Chase' },
  { id: 3, name: 'Columbia' },
]

function AccountsHarness({
  q,
  initial,
  onAdvance,
  onAddInstitution,
}: {
  q: QuestionDef
  initial: WizardAnswers
  onAdvance?: () => void
  onAddInstitution?: (name: string) => Promise<{ id: number; name: string } | null>
}) {
  const [answers, setAnswers] = useState<WizardAnswers>(initial)
  const [institutions, setInstitutions] = useState(BANKS)
  return (
    <div>
      <QuestionScreen
        q={q}
        answers={answers}
        onApply={(p) => setAnswers((a) => ({ ...a, ...p }))}
        onAdvance={onAdvance ?? (() => {})}
        onPickOption={() => {}}
        institutions={institutions}
        onAddInstitution={async (name) => {
          const row = (await onAddInstitution?.(name)) ?? { id: 99, name }
          setInstitutions((prev) => (prev.some((i) => i.id === row.id) ? prev : [...prev, row]))
          return row
        }}
      />
      <pre data-testid="answers">{JSON.stringify(answers)}</pre>
    </div>
  )
}

describe('I3 account count cards (plan §1 screen 7)', () => {
  const checking = findQuestion('balance', 'checking-accounts')!

  it('the add button appends one mini-form at a time, pre-stamped with locked statement proof (L2/B1: the stepper is gone)', () => {
    render(<AccountsHarness q={checking} initial={{}} />)
    expect(screen.queryByTestId('account-form-0')).toBeNull()
    // L2 (B1, 10_06 00:06:03): no stepper - one "Add {item}" button at the bottom.
    expect(screen.queryByTestId('count-input')).toBeNull()
    expect(screen.getByTestId('add-account')).toHaveTextContent('Add a checking account')
    fireEvent.click(screen.getByTestId('add-account'))
    fireEvent.click(screen.getByTestId('add-account'))
    expect(screen.getByTestId('account-form-0')).toBeInTheDocument()
    expect(screen.getByTestId('account-form-1')).toBeInTheDocument()
    expect(screen.queryByTestId('account-form-2')).toBeNull()
    const committed = answersNow().checkingAccounts ?? []
    expect(committed).toHaveLength(2)
    expect(committed[0]).toMatchObject({ accountType: 'checking', proofCategory: 'statement' })
    // Removing the second (confirmed first, L1/H4) truncates from the end.
    fireEvent.click(screen.getByTestId('remove-account-1'))
    fireEvent.click(screen.getByTestId('confirm-delete-confirm'))
    expect(screen.queryByTestId('account-form-1')).toBeNull()
  })

  it('bank pick + last-4 + the login-access checkbox commit per mini-form (the name derives - no nickname field, J1/D1)', () => {
    render(<AccountsHarness q={checking} initial={{}} />)
    fireEvent.click(screen.getByTestId('add-account'))
    // D1: the nickname field is gone.
    expect(screen.queryByLabelText(/nickname/i)).toBeNull()
    fireEvent.click(screen.getByTestId('bank-select-0'))
    fireEvent.click(screen.getByTestId('bank-option-7'))
    fireEvent.change(screen.getByTestId('last4-0'), { target: { value: '4411' } })
    fireEvent.click(screen.getByTestId('grant-access-0'))
    const committed = answersNow().checkingAccounts ?? []
    expect(committed[0]).toMatchObject({
      // D2: the derived label IS the account name.
      name: 'Chase Checking · 4411',
      institutionId: 7,
      institution: 'Chase',
      last4: '4411',
      grantLoginAccess: true,
    })
    // The mini-form header shows the derived label.
    expect(screen.getByTestId('account-label-0')).toHaveTextContent('Chase Checking · 4411')
  })

  it('money accounts accept optional opening and closing dates without allowing invalid ranges or partial input', () => {
    const onAdvance = vi.fn()
    render(<AccountsHarness q={checking} initial={{}} onAdvance={onAdvance} />)
    fireEvent.click(screen.getByTestId('add-account'))
    const opening = screen.getByLabelText('Opening date 1')
    const closing = screen.getByLabelText('Closing date 1')
    fireEvent.change(opening, { target: { value: '12/15/2025' } })
    fireEvent.change(closing, { target: { value: '02/10/2026' } })
    expect(answersNow().checkingAccounts?.[0]).toMatchObject({ openDate: '2025-12-15', closeDate: '2026-02-10' })
    fireEvent.click(screen.getByTestId('continue'))
    expect(onAdvance).toHaveBeenCalledTimes(1)

    fireEvent.change(closing, { target: { value: '01/01/2025' } })
    fireEvent.click(screen.getByTestId('continue'))
    expect(onAdvance).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('alert')).toHaveTextContent('Closing date for account 1 cannot be before its opening date.')

    fireEvent.change(opening, { target: { value: '12/15' } })
    fireEvent.click(screen.getByTestId('continue'))
    expect(onAdvance).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('alert')).toHaveTextContent('Use real opening and closing dates as MM/DD/YYYY, or leave them blank.')
  })

  it('does not add lifecycle date fields to reconciliation-ineligible loan forms', () => {
    render(<AccountsHarness q={findQuestion('balance', 'loans')!} initial={{}} />)
    fireEvent.click(screen.getByTestId('add-account'))
    expect(screen.queryByLabelText('Opening date 1')).toBeNull()
    expect(screen.queryByLabelText('Closing date 1')).toBeNull()
  })

  it('add a new bank persists through the handler and appears in the same session dropdown', async () => {
    const onAddInstitution = vi.fn(async (name: string) => ({ id: 42, name }))
    render(<AccountsHarness q={checking} initial={{}} onAddInstitution={onAddInstitution} />)
    fireEvent.click(screen.getByTestId('add-account'))
    fireEvent.click(screen.getByTestId('bank-select-0'))
    fireEvent.click(screen.getByTestId('bank-add-toggle-0'))
    fireEvent.change(screen.getByTestId('bank-add-input'), { target: { value: 'Umpqua' } })
    fireEvent.click(screen.getByTestId('bank-add-submit'))
    // The add round-trips through the (async) server action first.
    await waitFor(() => expect(onAddInstitution).toHaveBeenCalledWith('Umpqua'))
    // The new bank is selected on the mini-form...
    await waitFor(() =>
      expect((answersNow().checkingAccounts ?? [])[0]).toMatchObject({
        institutionId: 42,
        institution: 'Umpqua',
      }),
    )
    // ...and listed in the dropdown for the next account in this session.
    fireEvent.click(screen.getByTestId('bank-select-0'))
    expect(await screen.findByTestId('bank-option-42')).toHaveTextContent('Umpqua')
  })

  it('Continue allows missing identifiers at discovery with a soft note (K7/C1)', () => {
    const onAdvance = vi.fn()
    render(<AccountsHarness q={checking} initial={{}} onAdvance={onAdvance} />)
    fireEvent.click(screen.getByTestId('add-account'))
    fireEvent.click(screen.getByTestId('add-account'))
    fireEvent.click(screen.getByTestId('bank-select-0'))
    fireEvent.click(screen.getByTestId('bank-option-7'))
    fireEvent.change(screen.getByTestId('last4-0'), { target: { value: '4411' } })
    // Account #2 has nothing - no block, just the soft note, and Continue sails.
    expect(screen.getByTestId('account-optional-note-1')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('continue'))
    expect(onAdvance).toHaveBeenCalled()
  })

  it('the last-4 input is digits-only and rejects 3 or 5 digits (J1/D1)', () => {
    render(<AccountsHarness q={checking} initial={{}} />)
    fireEvent.click(screen.getByTestId('add-account'))
    const input = screen.getByTestId('last4-0')
    // Letters strip out; the field caps at 4 digits.
    fireEvent.change(input, { target: { value: 'ab44117' } })
    expect(input).toHaveValue('4411')
    expect((answersNow().checkingAccounts ?? [])[0]?.last4).toBe('4411')
    // Three digits: committed but flagged invalid inline.
    fireEvent.change(input, { target: { value: '441' } })
    expect(input).toHaveValue('441')
    expect(screen.getByRole('alert')).toHaveTextContent('Exactly 4 digits')
    expect(input).toHaveAttribute('aria-invalid', 'true')
  })

  it('money accounts show the locked proof note instead of a selector', () => {
    render(<AccountsHarness q={checking} initial={{}} />)
    fireEvent.click(screen.getByTestId('add-account'))
    expect(screen.getByTestId('proof-locked-0')).toHaveTextContent('Proof: bank statement')
    expect(screen.queryByTestId('proof-select-0')).toBeNull()
  })

  it('vehicles ask description, year, financed/paid-in-full, and bill-of-sale proof - no value, never an institution (J1/D3/D5)', () => {
    const vehicles = findQuestion('balance', 'vehicles')!
    render(<AccountsHarness q={vehicles} initial={{}} />)
    fireEvent.click(screen.getByTestId('add-account'))
    expect(screen.queryByTestId('bank-select-0')).toBeNull()
    expect(screen.getByLabelText('Vehicle year 1')).toBeInTheDocument()
    // D3: the value estimate is gone.
    expect(screen.queryByLabelText('Vehicle value 1')).toBeNull()
    // D5: the financed pick is required.
    expect(screen.getByTestId('financed-select-0')).toBeInTheDocument()
    const proof = screen.getByTestId('proof-select-0')
    expect(proof).toHaveAttribute('data-value', 'bill_of_sale')
    fireEvent.click(proof)
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['Bill of sale', 'Owner declared'])
    fireEvent.change(screen.getByLabelText('Description 1'), { target: { value: '2022 Ford Transit' } })
    const committed = answersNow().vehicleAssets ?? []
    expect(committed[0]).toMatchObject({ name: '2022 Ford Transit', accountType: 'vehicle' })
  })

  it('vehicles block Continue until the financed pick is made (D5)', () => {
    const onAdvance = vi.fn()
    render(<AccountsHarness q={findQuestion('balance', 'vehicles')!} initial={{}} onAdvance={onAdvance} />)
    fireEvent.click(screen.getByTestId('add-account'))
    fireEvent.change(screen.getByLabelText('Description 1'), { target: { value: 'Toyota Tundra' } })
    fireEvent.click(screen.getByTestId('continue'))
    expect(onAdvance).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('Is Toyota Tundra financed or paid in full?')
    fireEvent.change(screen.getByTestId('financed-select-0'), { target: { value: 'financed' } })
    fireEvent.click(screen.getByTestId('continue'))
    expect(onAdvance).toHaveBeenCalled()
  })

  it('loans carry a lender + proof - no balance (J1/D3); the lender is a bank dropdown on statement proof, a write-in on owner-declared (D6)', () => {
    const loans = findQuestion('balance', 'loans')!
    render(<AccountsHarness q={loans} initial={{}} />)
    fireEvent.click(screen.getByTestId('add-account'))
    expect(screen.queryByTestId('bank-select-0')).toBeNull()
    // D3: no balance field anywhere on the card.
    expect(screen.queryByLabelText(/balance/i)).toBeNull()
    const proof = screen.getByTestId('proof-select-0')
    expect(proof).toHaveAttribute('data-value', 'statement')
    // Statement proof: the lender is the institutions dropdown.
    expect(screen.getByTestId('lender-select-0')).toBeInTheDocument()
    expect(screen.queryByTestId('lender-writein-0')).toBeNull()
    fireEvent.change(screen.getByLabelText('Loan name 1'), { target: { value: 'Van loan' } })
    fireEvent.click(screen.getByTestId('lender-select-0'))
    fireEvent.click(screen.getByTestId('lender-option-7'))
    let committed = answersNow().loanAccounts ?? []
    expect(committed[0]).toMatchObject({
      name: 'Van loan',
      lender: 'Chase',
      lenderInstitutionId: 7,
      proofCategory: 'statement',
    })
    // Owner-declared: the dropdown swaps for a free-text write-in and the
    // institution link clears - the write-in never touches the bank list.
    fireEvent.change(proof, { target: { value: 'owner_declared' } })
    expect(screen.queryByTestId('lender-select-0')).toBeNull()
    fireEvent.change(screen.getByLabelText('Lender 1'), { target: { value: 'Wren' } })
    committed = answersNow().loanAccounts ?? []
    expect(committed[0]).toMatchObject({
      name: 'Van loan',
      lender: 'Wren',
      lenderInstitutionId: null,
      proofCategory: 'owner_declared',
    })
  })

  it('other assets carry the typed bucket and a proof pick', () => {
    const other = findQuestion('balance', 'other-assets')!
    render(<AccountsHarness q={other} initial={{}} />)
    fireEvent.click(screen.getByTestId('add-account'))
    fireEvent.change(screen.getByTestId('asset-type-0'), { target: { value: 'goodwill' } })
    const committed = answersNow().otherAssets ?? []
    expect(committed[0]).toMatchObject({ assetType: 'goodwill', proofCategory: 'owner_declared' })
  })
})

// ── J1 (meeting #3): contact dedup UI, database dropdowns, merchant flag ──

const WREN_HIT: ContactLookupResults = {
  contacts: [
    {
      kind: 'contact',
      id: 55,
      name: 'Wren Okafor',
      firstName: 'Wren',
      lastName: 'Okafor',
      entityName: null,
      email: 'wren@existing.example',
      phone: '5035550182',
    },
  ],
  clients: [],
}

const CPA_HIT: ContactLookupResults = {
  contacts: [
    {
      kind: 'contact',
      id: 56,
      name: 'Cascade Tax Group',
      firstName: null,
      lastName: null,
      entityName: 'Cascade Tax Group',
      email: 'team@cascadetax.example',
      phone: null,
    },
  ],
  clients: [],
}

describe('contact_picker_never_duplicates_a_person - UI half (J1, C5)', () => {
  it('picking an existing contact commits a LINKED item straight onto the contacts list', async () => {
    const search = vi.fn(async () => WREN_HIT)
    render(<Harness q={findQuestion('entity', 'contacts')!} initial={{}} contactSearch={search} />)
    const input = screen.getByTestId('contact-picker-input')
    fireEvent.change(input, { target: { value: 'wren' } })
    const option = await screen.findByTestId('contact-picker-option-contact-55', undefined, { timeout: 2000 })
    expect(option).toHaveTextContent('Wren Okafor')
    fireEvent.click(option)
    // Linked item: contactId set, snapshot fields filled, no draft involved.
    const committed = answersNow().contacts ?? []
    expect(committed).toHaveLength(1)
    expect(committed[0]).toMatchObject({
      contactId: 55,
      firstName: 'Wren',
      lastName: 'Okafor',
      email: 'wren@existing.example',
    })
    expect(screen.getByTestId('entity-chip')).toHaveTextContent('Wren Okafor')
    expect(screen.getByTestId('entity-chip')).toHaveTextContent('linked from the existing record')
    // Linking an existing person never opens the create-new form.
    expect(screen.queryByLabelText('First name')).not.toBeInTheDocument()
  })

  it('reveals the create form only from the pinned Add New Contact action', async () => {
    const search = vi.fn(async () => ({ contacts: [], clients: [] }))
    render(<Harness q={findQuestion('entity', 'contacts')!} initial={{}} contactSearch={search} />)
    expect(screen.queryByLabelText('First name')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('contact-picker-input'))
    const listbox = await screen.findByTestId('contact-picker-listbox')
    expect(listbox.firstElementChild).toHaveAttribute('data-testid', 'contact-picker-add-toggle')
    fireEvent.click(screen.getByTestId('contact-picker-add-toggle'))
    fireEvent.change(screen.getByTestId('contact-picker-add-input'), { target: { value: 'Wren Okafor' } })
    expect(screen.queryByLabelText('First name')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('contact-picker-add-submit'))
    expect(await screen.findByLabelText('First name')).toHaveValue('Wren')
    expect(screen.getByLabelText('Last name')).toHaveValue('Okafor')
    expect(answersNow().contacts ?? []).toHaveLength(0)

    fireEvent.click(screen.getByTestId('contact-picker-input'))
    expect(screen.queryByLabelText('First name')).not.toBeInTheDocument()
    fireEvent.keyDown(screen.getByTestId('contact-picker-input'), { key: 'Escape' })
    expect(screen.queryByLabelText('First name')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('contact-picker-input'))
    fireEvent.click(screen.getByTestId('contact-picker-add-toggle'))
    fireEvent.change(screen.getByTestId('contact-picker-add-input'), { target: { value: 'Matt Baker' } })
    fireEvent.click(screen.getByTestId('contact-picker-add-submit'))
    expect(await screen.findByLabelText('First name')).toHaveValue('Matt')
    expect(screen.getByLabelText('Last name')).toHaveValue('Baker')
  })

  it('requests a merge before creating a same-name contact', async () => {
    const search = vi.fn(async () => WREN_HIT)
    render(<Harness q={findQuestion('entity', 'contacts')!} initial={{}} contactSearch={search} />)
    fireEvent.click(screen.getByTestId('contact-picker-input'))
    fireEvent.click(await screen.findByTestId('contact-picker-add-toggle'))
    fireEvent.change(screen.getByTestId('contact-picker-add-input'), { target: { value: 'Wren Okafor' } })
    fireEvent.click(screen.getByTestId('contact-picker-add-submit'))
    fireEvent.click(await screen.findByTestId('add-another'))
    expect(await screen.findByTestId('duplicate-contact-choice')).toHaveTextContent('Wren Okafor')
    expect(answersNow().contacts ?? []).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Merge with existing contact' }))
    expect(answersNow().contacts).toHaveLength(1)
    expect(answersNow().contacts?.[0]).toMatchObject({ contactId: 55, firstName: 'Wren', lastName: 'Okafor' })
  })

  it('merges an exact-name match into the existing intake item instead of appending it twice', async () => {
    const search = vi.fn(async () => WREN_HIT)
    render(
      <Harness
        q={findQuestion('entity', 'contacts')!}
        initial={{ contacts: [{ contactId: 55, firstName: 'Wren', lastName: 'Okafor', email: 'wren@existing.example' }] }}
        contactSearch={search}
      />,
    )
    fireEvent.click(screen.getByTestId('contact-picker-input'))
    fireEvent.click(await screen.findByTestId('contact-picker-add-toggle'))
    fireEvent.change(screen.getByTestId('contact-picker-add-input'), { target: { value: 'Wren Okafor' } })
    fireEvent.click(screen.getByTestId('contact-picker-add-submit'))
    fireEvent.change(screen.getByLabelText('Phone'), { target: { value: '5035550182' } })
    fireEvent.click(await screen.findByTestId('add-another'))
    fireEvent.click(await screen.findByRole('button', { name: 'Merge with existing contact' }))
    expect(answersNow().contacts).toHaveLength(1)
    expect(answersNow().contacts?.[0]).toMatchObject({
      contactId: 55,
      firstName: 'Wren',
      lastName: 'Okafor',
      email: 'wren@existing.example',
      phone: '5035550182',
    })
  })

  it('an already-linked contact remains recommended but is greyed out and disabled', async () => {
    const search = vi.fn(async () => WREN_HIT)
    render(
      <Harness
        q={findQuestion('entity', 'contacts')!}
        initial={{ contacts: [{ contactId: 55, firstName: 'Wren', lastName: 'Okafor' }] }}
        contactSearch={search}
      />,
    )
    fireEvent.change(screen.getByTestId('contact-picker-input'), { target: { value: 'wren' } })
    const option = await screen.findByTestId('contact-picker-option-contact-55', undefined, { timeout: 2000 })
    expect(option).toHaveAttribute('aria-disabled', 'true')
    expect(option).toHaveClass('cursor-not-allowed', 'opacity-50')
    expect(option).toHaveTextContent('Already added to this intake')
    expect(screen.queryByTestId('contact-picker-empty')).toBeNull()
    fireEvent.click(option)
    expect(answersNow().contacts).toHaveLength(1)
  })

  it('keeps an already-added contact greyed out before its database ID arrives', async () => {
    const search = vi.fn(async () => ({
      contacts: [{ ...WREN_HIT.contacts[0], id: -1 }],
      clients: [],
    }))
    render(
      <Harness
        q={findQuestion('entity', 'contacts')!}
        initial={{ contacts: [{ contactId: null, firstName: 'Wren', lastName: 'Okafor' }] }}
        contactSearch={search}
      />,
    )
    fireEvent.change(screen.getByTestId('contact-picker-input'), { target: { value: 'Wren Okafor' } })
    const option = await screen.findByTestId('contact-picker-option-contact--1', undefined, { timeout: 2000 })
    expect(option).toHaveAttribute('aria-disabled', 'true')
    expect(option).toHaveTextContent('Already added to this intake')
    fireEvent.click(option)
    expect(answersNow().contacts).toHaveLength(1)
    expect(answersNow().contacts?.[0].contactId).toBeNull()
  })

  it('keeps a distinct same-name contact selectable without changing recommendation order', async () => {
    const search = vi.fn(async () => ({
      contacts: [
        WREN_HIT.contacts[0],
        { ...WREN_HIT.contacts[0], id: 56, email: 'wren@distinct.example' },
      ],
      clients: [],
    }))
    render(
      <Harness
        q={findQuestion('entity', 'contacts')!}
        initial={{ contacts: [{ contactId: 55, firstName: 'Wren', lastName: 'Okafor' }] }}
        contactSearch={search}
      />,
    )
    fireEvent.change(screen.getByTestId('contact-picker-input'), { target: { value: 'wren' } })
    const existing = await screen.findByTestId('contact-picker-option-contact-55', undefined, { timeout: 2000 })
    const distinct = screen.getByTestId('contact-picker-option-contact-56')
    expect(existing).toHaveAttribute('aria-disabled', 'true')
    expect(distinct).not.toHaveAttribute('aria-disabled')
    const options = within(screen.getByTestId('contact-picker-listbox')).getAllByRole('option')
    expect(options.slice(1)).toEqual([existing, distinct])
    fireEvent.click(distinct)
    expect(answersNow().contacts).toHaveLength(2)
    expect(answersNow().contacts?.[1].contactId).toBe(56)
  })

  it('alphabetizes contact recommendations by their visible names', async () => {
    const search = vi.fn(async () => ({
      contacts: [WREN_HIT.contacts[0], CPA_HIT.contacts[0]],
      clients: [],
    }))
    render(<Harness q={findQuestion('entity', 'contacts')!} initial={{}} contactSearch={search} />)
    fireEvent.click(screen.getByTestId('contact-picker-input'))
    await screen.findByTestId('contact-picker-option-contact-55', undefined, { timeout: 2000 })
    const options = within(screen.getByTestId('contact-picker-listbox')).getAllByRole('option')
    expect(options).toHaveLength(3)
    expect(options[1]).toHaveTextContent('Cascade Tax Group')
    expect(options[2]).toHaveTextContent('Wren Okafor')
  })
})

describe('CPA card is picker-first (J1, C6)', () => {
  it('picking an existing CPA writes the link and keeps it when the name is edited', async () => {
    const search = vi.fn(async () => CPA_HIT)
    render(
      <Harness q={findQuestion('entity', 'cpa-details')!} initial={{ hasCpa: true }} contactSearch={search} />,
    )
    fireEvent.change(screen.getByTestId('contact-picker-input'), { target: { value: 'cascade' } })
    const option = await screen.findByTestId('contact-picker-option-contact-56', undefined, { timeout: 2000 })
    fireEvent.click(option)
    let a = answersNow()
    expect(a.cpaName).toBe('Cascade Tax Group')
    expect(a.cpaEmail).toBe('team@cascadetax.example')
    expect(a.cpaContactId).toBe(56)
    expect(screen.getByTestId('picker-linked-badge')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('CPA name or firm'), { target: { value: 'Cascade Tax Group LLC' } })
    a = answersNow()
    expect(a.cpaName).toBe('Cascade Tax Group LLC')
    expect(a.cpaContactId).toBe(56)
    expect(screen.getByTestId('picker-linked-badge')).toBeInTheDocument()
  })

  it('the create-new option types a fresh CPA name without a link', async () => {
    const search = vi.fn(async () => ({ contacts: [], clients: [] }))
    render(
      <Harness q={findQuestion('entity', 'cpa-details')!} initial={{ hasCpa: true }} contactSearch={search} />,
    )
    fireEvent.change(screen.getByTestId('contact-picker-input'), { target: { value: 'Yes Taxes' } })
    await screen.findByTestId('contact-picker-empty', undefined, { timeout: 2000 })
    fireEvent.click(screen.getByTestId('contact-picker-add-toggle'))
    await act(async () => {
      fireEvent.click(screen.getByTestId('contact-picker-add-submit'))
      await Promise.resolve()
    })
    expect(answersNow().cpaName).toBe('Yes Taxes')
    expect(answersNow().cpaContactId).toBeNull()
    expect(screen.getByLabelText('CPA name or firm')).toHaveValue('Yes Taxes')
  })
})

describe('referral-who picker pulls contacts AND clients (J1, C7)', () => {
  it('picking a client writes the name plus the client link', async () => {
    const search = vi.fn(async () => ({
      contacts: [],
      clients: [{ kind: 'client' as const, id: 77, name: 'Harborline Marine Supply' }],
    }))
    render(
      <Harness
        q={findQuestion('entity', 'referral-who')!}
        initial={{ referralSource: 'Existing client' }}
        contactSearch={search}
      />,
    )
    fireEvent.change(screen.getByTestId('contact-picker-input'), { target: { value: 'harbor' } })
    const option = await screen.findByTestId('contact-picker-option-client-77', undefined, { timeout: 2000 })
    fireEvent.click(option)
    const a = answersNow()
    expect(a.referralWho).toBe('Harborline Marine Supply')
    expect(a.referralClientId).toBe(77)
    expect(a.referralContactId).toBeNull()
  })
})

describe('payroll provider database dropdown (J1, P2/DB1)', () => {
  const PROVIDERS: PayrollProviderRow[] = [
    { id: 1, name: 'ADP' },
    { id: 2, name: 'Gusto' },
  ]

  it('picks from the database list and stores the provider NAME on the stable key', () => {
    const onAdvance = vi.fn()
    render(
      <Harness
        q={findQuestion('income', 'payroll-provider')!}
        initial={{ hasPayroll: true }}
        payrollProviders={PROVIDERS}
        onAdvance={onAdvance}
      />,
    )
    fireEvent.click(screen.getByTestId('provider-select-0'))
    fireEvent.click(screen.getByTestId('provider-option-2'))
    expect(answersNow().payrollProvider).toBe('Gusto')
    fireEvent.click(screen.getByTestId('continue'))
    expect(onAdvance).toHaveBeenCalled()
  })

  it('add-new persists through the handler and selects the new provider in the same session', async () => {
    const onAdd = vi.fn(async (name: string) => ({ id: 42, name }))
    function ProvidersHarness() {
      const [rows, setRows] = useState(PROVIDERS)
      return (
        <Harness
          q={findQuestion('income', 'payroll-provider')!}
          initial={{ hasPayroll: true }}
          payrollProviders={rows}
          onAddPayrollProvider={async (name) => {
            const row = await onAdd(name)
            setRows((prev) => [...prev, row])
            return row
          }}
        />
      )
    }
    render(<ProvidersHarness />)
    fireEvent.click(screen.getByTestId('provider-select-0'))
    fireEvent.click(screen.getByTestId('provider-add-toggle'))
    fireEvent.change(screen.getByTestId('provider-add-input'), { target: { value: 'SurePayroll' } })
    fireEvent.click(screen.getByTestId('provider-add-submit'))
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith('SurePayroll'))
    // Selected immediately, on the stable answer key...
    await waitFor(() => expect(answersNow().payrollProvider).toBe('SurePayroll'))
    // ...and listed for the next pick in this session.
    fireEvent.click(screen.getByTestId('provider-select-0'))
    expect(await screen.findByTestId('provider-option-42')).toHaveTextContent('SurePayroll')
  })
})

describe('merchants processor dropdown + the E5 required flag (J1)', () => {
  const PROCESSORS: MerchantProcessorRow[] = [
    { id: 1, name: 'Square' },
    { id: 2, name: 'Stripe' },
  ]
  const merchantsQ = findQuestion('income', 'merchants')!

  it('the shared multi-select writes name + processorId with no name re-entry', () => {
    render(
      <Harness
        q={merchantsQ}
        initial={{ paymentMethods: ['card'] }}
        merchantProcessors={PROCESSORS}
      />,
    )
    fireEvent.click(screen.getByTestId('processor-input'))
    fireEvent.click(screen.getByTestId('processor-option-Stripe'))
    expect(answersNow().merchantAccounts).toEqual([{ name: 'Stripe', processor: 'Stripe', processorId: 2 }])
  })

  it('E5: the merchant question allows an explicit no-processor answer', () => {
    const onAdvance = vi.fn()
    render(<Harness q={merchantsQ} initial={{ paymentMethods: ['online'], includeMerchantReconciliation: false }} onAdvance={onAdvance} />)
    expect(screen.getByTestId('continue')).toHaveTextContent('Continue')
    fireEvent.click(screen.getByTestId('continue'))
    expect(onAdvance).toHaveBeenCalledTimes(1)
  })
})

describe('ownership_sum_never_exceeds_100 - UI half (J1, C3)', () => {
  const ownersQ = findQuestion('entity', 'owners')!
  const partnership: WizardAnswers = { taxStructure: 'Partnership' }

  it('105% blocks Continue with the plain-language error; backing off to 100% sails through', () => {
    const onAdvance = vi.fn()
    render(
      <Harness
        q={ownersQ}
        initial={{
          ...partnership,
          owners: [
            { name: 'Wren Okafor', ownershipPercent: 60 },
            { name: 'Sal Vega', ownershipPercent: 45 },
          ],
        }}
        onAdvance={onAdvance}
      />,
    )
    fireEvent.click(screen.getByTestId('continue'))
    expect(onAdvance).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent("Lower the percentages by 5% total to continue")
  })

  it('under 100% shows the soft note and never blocks', () => {
    const onAdvance = vi.fn()
    render(
      <Harness
        q={ownersQ}
        initial={{
          ...partnership,
          owners: [
            { name: 'Wren Okafor', ownershipPercent: 60 },
            { name: 'Sal Vega', ownershipPercent: 20 },
          ],
        }}
        onAdvance={onAdvance}
      />,
    )
    expect(screen.getByTestId('items-note')).toHaveTextContent("You're at 80% - the rest can stay unassigned")
    fireEvent.click(screen.getByTestId('continue'))
    expect(onAdvance).toHaveBeenCalled()
  })
})

describe('owners "Same as the primary contact" shortcut (J1, C1)', () => {
  it('one tap pulls the main contact into the owner draft', () => {
    render(
      <Harness
        q={findQuestion('entity', 'owners')!}
        initial={{
          taxStructure: 'Partnership',
          contacts: [
            { firstName: 'Wren', lastName: 'Okafor', email: 'wren@x.example', phone: '5035550182', isPrimary: true },
          ],
        }}
      />,
    )
    fireEvent.click(screen.getByTestId('prefill-0'))
    expect(screen.getByLabelText('Full name')).toHaveValue('Wren Okafor')
    expect(screen.getByLabelText('Email (optional)')).toHaveValue('wren@x.example')
    expect(screen.getByLabelText('Phone (optional)')).toHaveValue('(503) 555-0182')
  })
})

describe('financed vehicle routes to the loans card - UI half (J1, D5)', () => {
  it('committing a financed vehicle lands the linked entry on loanAccounts via the question apply', () => {
    render(<AccountsHarness q={findQuestion('balance', 'vehicles')!} initial={{}} />)
    fireEvent.click(screen.getByTestId('add-account'))
    fireEvent.change(screen.getByLabelText('Description 1'), { target: { value: 'Toyota Tundra' } })
    fireEvent.change(screen.getByTestId('financed-select-0'), { target: { value: 'financed' } })
    fireEvent.click(screen.getByTestId('continue'))
    const a = answersNow()
    expect(a.vehicleAssets?.[0]).toMatchObject({ name: 'Toyota Tundra', financed: 'financed' })
    expect(a.loanAccounts?.[0]).toMatchObject({
      name: 'Toyota Tundra (vehicle loan)',
      accountType: 'vehicle_loan',
      fromVehicle: 'Toyota Tundra',
    })
  })
})

describe('J2 missed-filings yes/no + last-filed date (R6)', () => {
  const reportsQ = findQuestion('reporting', 'reports')!

  it('missed_filings_yes_needs_last_filed_date', async () => {
    render(<Harness q={reportsQ} initial={{}} />)
    fireEvent.change(screen.getByLabelText('Report name'), { target: { value: 'Oregon Special Report' } })
    fireEvent.change(screen.getByLabelText('Frequency'), { target: { value: 'quarterly' } })
    fireEvent.click(screen.getByRole('combobox', { name: 'SOP' }))
    fireEvent.click(screen.getByRole('option', { name: 'Create new SOP' }))
    // Toggle the yes: the last-filed date becomes required.
    fireEvent.click(screen.getByLabelText('There are missed past filings'))
    fireEvent.click(screen.getByTestId('add-another'))
    expect(screen.getByRole('alert')).toHaveTextContent('Most recent filing is required.')
    expect(answersNow().reportDefinitions ?? []).toHaveLength(0)

    // A real date unblocks the add; the committed item carries both keys.
    fireEvent.change(screen.getByLabelText('Most recent filing'), { target: { value: '03312026' } })
    fireEvent.click(screen.getByTestId('add-another'))
    await waitFor(() => expect(answersNow().reportDefinitions).toHaveLength(1))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(answersNow().reportDefinitions?.[0]).toMatchObject({
      name: 'Oregon Special Report',
      frequency: 'quarterly',
      missedFilings: true,
      lastFiledDate: '2026-03-31',
    })
    expect(screen.getByText(/last filed Mar 31, 2026/)).toBeInTheDocument()
  })

  it('the date is optional while the toggle is off', async () => {
    render(<Harness q={reportsQ} initial={{}} />)
    fireEvent.change(screen.getByLabelText('Report name'), { target: { value: 'City lodging tax' } })
    fireEvent.change(screen.getByLabelText('Frequency'), { target: { value: 'monthly' } })
    fireEvent.click(screen.getByRole('combobox', { name: 'SOP' }))
    fireEvent.click(screen.getByRole('option', { name: 'I’m not sure' }))
    fireEvent.click(screen.getByTestId('add-another'))
    await waitFor(() => expect(answersNow().reportDefinitions).toHaveLength(1))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(answersNow().reportDefinitions?.[0]).toMatchObject({
      name: 'City lodging tax',
      missedFilings: null, // untouched toggle = not captured, never a count
      lastFiledDate: null,
    })
  })
})

describe('J2 payroll handling mandatory + self-processed (P1)', () => {
  const servicesQ = findQuestion('income', 'payroll-services')!

  it('payroll_handling_is_mandatory', () => {
    const onAdvance = vi.fn()
    render(<Harness q={servicesQ} initial={{ hasPayroll: true, serviceKeys: [] }} onAdvance={onAdvance} />)
    expect(servicesQ.required).toBe(true)
    // L2 (D1): the self-processed core exists in the two-pick stack.
    expect(screen.getByTestId('payroll-core-self_processed')).toHaveTextContent('They process their own payroll')

    // No core pick -> Continue explains instead of skipping.
    fireEvent.click(screen.getByTestId('continue'))
    expect(onAdvance).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('Pick who runs payroll first')

    // Self-processed is a valid answer and clears the message.
    fireEvent.click(screen.getByTestId('payroll-core-self_processed'))
    fireEvent.click(screen.getByTestId('continue'))
    expect(onAdvance).toHaveBeenCalled()
  })

  it('self_processed rides payrollSelfProcessed, never serviceKeys, and never mixes with us processing', () => {
    render(<Harness q={servicesQ} initial={{ hasPayroll: true, serviceKeys: [] }} />)
    fireEvent.click(screen.getByTestId('payroll-core-self_processed'))
    expect(answersNow().payrollSelfProcessed).toBe(true)
    expect(answersNow().serviceKeys ?? []).toHaveLength(0)

    // Picking "We process their payroll" after drops the self-processed flag.
    fireEvent.click(screen.getByTestId('payroll-core-process_payroll'))
    expect(answersNow().payrollSelfProcessed).toBe(false)
    expect(answersNow().serviceKeys).toContain('process_payroll')

    // And back: self-processed drops the process_payroll service key.
    fireEvent.click(screen.getByTestId('payroll-core-self_processed'))
    expect(answersNow().payrollSelfProcessed).toBe(true)
    expect(answersNow().serviceKeys ?? []).not.toContain('process_payroll')
  })
})

describe('J2 pay-bills screen (E6)', () => {
  const payBills = findQuestion('reporting', 'pay-bills')!

  it('yes reveals per-vendor payment fields; Continue commits; no clears the portal list', () => {
    const onAdvance = vi.fn()
    render(<Harness q={payBills} initial={{
      recordBills: true,
      vendorAssignments: [{ vendorId: 1, vendorName: 'PGE', frequency: 'monthly' }],
    }} onAdvance={onAdvance} />)
    expect(screen.queryByTestId('continue')).toBeNull()
    expect(screen.queryByTestId('yes-no-list-editor')).toBeNull()

    fireEvent.click(screen.getByTestId('option-yes'))
    expect(answersNow().recordBills).toBe(true)
    expect(answersNow().payBills).toBe(true)
    expect(screen.getByTestId('pay-vendor-list')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('combobox', { name: 'Payment method for PGE' }))
    fireEvent.click(screen.getByRole('option', { name: 'Vendor portal' }))
    fireEvent.change(screen.getByLabelText('Payment portal URL (optional)'), { target: { value: 'https://vendor.example.com/pay' } })
    fireEvent.blur(screen.getByLabelText('Payment portal URL (optional)'))
    expect(answersNow().billPayLocations).toEqual(['https://vendor.example.com/pay'])

    fireEvent.click(screen.getByTestId('option-no'))
    expect(answersNow().payBills).toBe(false)
    expect(answersNow().billPayLocations).toEqual([])
    expect(screen.queryByTestId('yes-no-list-editor')).toBeNull()

    fireEvent.click(screen.getByTestId('option-yes'))
    fireEvent.click(screen.getByTestId('continue'))
    expect(onAdvance).toHaveBeenCalled()
  })
})
