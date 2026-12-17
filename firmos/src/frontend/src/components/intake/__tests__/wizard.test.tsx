import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Quote } from '@firmos/domain'

import { flattenScreens, visibleChapters, type WizardAnswers } from '../registry'

/**
 * Wizard mechanics: autosave debounce, the J4 no-auto-advance rule, the live
 * quote rendering server numbers only, review edit-jump, and the duplicate
 * warning flow. Server actions are mocked; the registry is the real thing.
 */

const QUOTE: Quote = {
  billingCycle: 1,
  lines: [
    {
      service_key: 'bank_feed_management',
      product_name: 'Bank Feed Management',
      unit_price: 100,
      quantity: 1,
      amount: 100,
      bucket: 'monthly',
      unpriced: false,
    },
    {
      service_key: 'process_payroll',
      product_name: 'Process Payroll',
      unit_price: null,
      quantity: 1,
      amount: null,
      bucket: 'payroll_monthly',
      unpriced: true,
    },
  ],
  totals: {
    totalMonthly: 100,
    totalQuarterly: 0,
    annualExcludingFebruaryBilled: 0,
    totalPayrollMonthly: 0,
    totalFebruaryBilledAnnual: 0,
    totalOneTime: 0,
    effectiveMonthly: 425,
  },
}

const saveIntake = vi.fn(async (_input: unknown) => ({ ok: true as const, data: { intake: {}, cascaded: false } }))
const getQuote = vi.fn(async (_answers: unknown) => ({ ok: true as const, data: QUOTE }))
const checkDuplicates = vi.fn(async (_input: unknown) => ({ ok: true as const, data: [] as unknown[] }))
const submitIntakeForReview = vi.fn(async (_id: unknown) => ({ ok: true as const, data: {} }))
const convertIntake = vi.fn(async (_id: unknown, _staff: unknown) => ({ ok: true as const, data: { clientId: 42 } }))

vi.mock('@/server/actions/intake', () => ({
  saveIntake: (input: unknown) => saveIntake(input),
  getQuote: (answers: unknown) => getQuote(answers),
  checkDuplicates: (input: unknown) => checkDuplicates(input),
  submitIntakeForReview: (id: unknown) => submitIntakeForReview(id),
  convertIntake: (id: unknown, staff: unknown) => convertIntake(id, staff),
  acceptIntakeEstimate: vi.fn(async () => ({ ok: true as const, data: { status: 'accepted' } })),
}))

// The review screen's "Email proposal" button (correspondence hub) - mocked
// so the wizard suite never loads the server DB layer.
vi.mock('@/server/actions/correspondence', () => ({
  sendIntakeQuoteEmailAction: vi.fn(async () => ({ ok: true, data: { correspondenceId: 1, to: 'a@b.c' } })),
}))

// I3: the institution list + add-new actions behind the account mini-form
// bank dropdowns - mocked with a small seeded list.
const addInstitutionAction = vi.fn(async (name: string) => ({
  ok: true as const,
  data: { id: 99, name },
}))
vi.mock('@/server/actions/institutions', () => ({
  listInstitutionsAction: vi.fn(async () => ({
    ok: true as const,
    data: [
      { id: 1, name: 'Chase' },
      { id: 2, name: 'Columbia' },
    ],
  })),
  addInstitutionAction: (name: unknown) => addInstitutionAction(name as string),
}))

// J1 (DB1): the payroll-provider and merchant-processor lists behind the
// provider dropdown / processor item fields - mocked like the bank list.
vi.mock('@/server/actions/payroll-providers', () => ({
  listPayrollProvidersAction: vi.fn(async () => ({
    ok: true as const,
    data: [
      { id: 1, name: 'ADP' },
      { id: 2, name: 'Gusto' },
    ],
  })),
  addPayrollProviderAction: vi.fn(async (name: string) => ({ ok: true as const, data: { id: 98, name } })),
}))
vi.mock('@/server/actions/merchant-processors', () => ({
  listMerchantProcessorsAction: vi.fn(async () => ({
    ok: true as const,
    data: [
      { id: 1, name: 'Square' },
      { id: 2, name: 'Stripe' },
    ],
  })),
  addMerchantProcessorAction: vi.fn(async (name: string) => ({ ok: true as const, data: { id: 97, name } })),
}))

// K3 (DB1): the universal option lists - mocked with one prior custom so
// list-backed questions have something to merge.
vi.mock('@/server/actions/option-lists', () => ({
  listOptionValuesBulkAction: vi.fn(async () => ({
    ok: true as const,
    data: {
      referral_sources: [{ id: 50, listKey: 'referral_sources', name: 'Chamber of Commerce', meta: null, isActive: true }],
    },
  })),
  addOptionValueAction: vi.fn(async (_key: string, name: string) => ({
    ok: true as const,
    data: { id: 98, listKey: _key, name, meta: null, isActive: true },
  })),
}))

// K3 (J16): the services catalog - undefined means the registry statics
// render (the fallback path).
vi.mock('@/server/actions/services-catalog', () => ({
  listServicesCatalogAction: vi.fn(async () => ({ ok: false as const, error: 'no catalog in tests' })),
}))

// K6 (D2): industry suggestions - none in tests.
vi.mock('@/server/actions/industry-suggestions', () => ({
  listIndustrySuggestionsAction: vi.fn(async () => ({ ok: true as const, data: [] })),
}))

// J1 (C5/C6/C7): the contact pickers' server read - mocked with one
// existing contact and one existing client.
vi.mock('@/server/actions/contacts', () => ({
  searchContactsAction: vi.fn(async (query: string) => ({
    ok: true as const,
    data: {
      contacts:
        query.toLowerCase().includes('wren') || query.toLowerCase().includes('cascade')
          ? [
              {
                kind: 'contact' as const,
                id: 55,
                name: 'Wren Okafor',
                firstName: 'Wren',
                lastName: 'Okafor',
                entityName: null,
                email: 'wren@existing.example',
                phone: '5035550182',
              },
              {
                kind: 'contact' as const,
                id: 56,
                name: 'Cascade Tax Group',
                firstName: null,
                lastName: null,
                entityName: 'Cascade Tax Group',
                email: 'team@cascadetax.example',
                phone: null,
              },
            ]
          : [],
      clients: query.toLowerCase().includes('harbor')
        ? [{ kind: 'client' as const, id: 77, name: 'Harborline Marine Supply' }]
        : [],
    },
  })),
}))

import { IntakeWizard, SAVE_DEBOUNCE_MS, QUOTE_DEBOUNCE_MS } from '../wizard'

const noop = () => {}

function renderWizard(answers: WizardAnswers, initialScreenIndex?: number) {
  return render(
    <IntakeWizard
      intakeId={7}
      status="in_progress"
      initialAnswers={answers}
      initialScreenIndex={initialScreenIndex}
      canConvert
      managers={[{ id: 1, name: 'Dana Whitfield' }]}
      bookkeepers={[{ id: 2, name: 'Jorge Medina' }]}
      clientId={null}
    />,
  )
}

const completeAnswers: WizardAnswers = {
  legalName: 'Test Co',
  industry: 'Real Estate',
  contacts: [{ firstName: 'Wren', lastName: 'Okafor', isPrimary: true, relationshipType: 'primary_contact' }],
  taxStructure: 'LLC',
  llcSubclass: 'llc_sml',
  hasCpa: false,
  isExistingClient: false,
  engagementType: 'bookkeeping',
  quickbooksStatus: 'existing',
  qboUserCount: 2,
  bookkeepingStartDate: '2026-01-01',
  serviceKeys: ['bank_feed_management'],
  isRealEstateClient: false,
  hasPayroll: false,
  personalCardForBusiness: false,
  recordDeposits: false,
  depositsNonBusiness: false,
  businessIncomeToPersonal: false,
  personalOnBusiness: false,
  bookkeepingFrequency: 'monthly',
  monthlyCloseTier: '10',
  accountingMethod: 'cash',
  recordBills: false,
  sendPreliminaryReports: false,
  // L5 (J3): a complete bookkeeping intake answers the equity setup.
  equitySetup: 'grouped',
}

beforeEach(() => {
  saveIntake.mockClear()
  getQuote.mockClear()
  getQuote.mockImplementation(async () => ({ ok: true as const, data: QUOTE }))
  checkDuplicates.mockClear()
  submitIntakeForReview.mockClear()
  checkDuplicates.mockResolvedValue({ ok: true, data: [] })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('autosave', () => {
  it('debounces answer patches into one saveIntake call', async () => {
    vi.useFakeTimers()
    renderWizard({})
    const input = screen.getByLabelText('Legal name')
    fireEvent.change(input, { target: { value: 'Fern' } })
    fireEvent.change(input, { target: { value: 'Fern & Feather' } })
    expect(saveIntake).not.toHaveBeenCalled()

    await act(async () => {
      vi.advanceTimersByTime(SAVE_DEBOUNCE_MS + 50)
    })
    expect(saveIntake).toHaveBeenCalledTimes(1)
    const call = saveIntake.mock.calls[0]?.[0] as { intakeId: number; patch: { legalName?: string } }
    expect(call.intakeId).toBe(7)
    expect(call.patch.legalName).toBe('Fern & Feather')
  })
})

describe('J4 harness: no_auto_advance_on_any_card (meeting 09_30)', () => {
  it('a pick applies in place and ONLY Continue moves forward', async () => {
    vi.useFakeTimers()
    renderWizard({ legalName: 'Test Co', contacts: [{ firstName: 'Wren', isPrimary: true }] })
    // Resumes at tax-structure (legal name and main contact are answered).
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'tax-structure')

    fireEvent.click(screen.getByRole('combobox', { name: 'How is the business registered?' }))
    fireEvent.click(screen.getByTestId('option-LLC'))
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'tax-structure')

    // Not now, not later: no timer ever moves the walk ("we can just click
    // the continue" - 09_30 00:12:36).
    await act(async () => {
      vi.advanceTimersByTime(10_000)
    })
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'tax-structure')

    // The LLC classification stays inline and is required before advancing.
    fireEvent.click(screen.getByTestId('continue'))
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'tax-structure')
    expect(screen.getByTestId('inline-followup-llc-subclass')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('combobox', { name: 'How is the LLC taxed?' }))
    fireEvent.click(screen.getByTestId('option-llc_sml'))
    await act(async () => {
      vi.advanceTimersByTime(10_000)
    })
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'tax-structure')
    fireEvent.click(screen.getByTestId('continue'))
    await act(async () => { await Promise.resolve() })
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'dba-industry')
  })
})

describe('custom "Other" option cards (I1)', () => {
  it('picking Other opens the inline input and waits; Continue moves on', async () => {
    vi.useFakeTimers()
    renderWizard({ legalName: 'Test Co', contacts: [{ firstName: 'Wren', isPrimary: true }] })
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'tax-structure')

    fireEvent.click(screen.getByRole('combobox', { name: 'How is the business registered?' }))
    fireEvent.click(screen.getByTestId('option-Other'))
    // The typed answer replaces any advance: still on tax-structure.
    await act(async () => {
      vi.advanceTimersByTime(10_000)
    })
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'tax-structure')
    const input = screen.getByTestId('custom-input-tax-structure')
    fireEvent.change(input, { target: { value: 'Series LLC taxed as a trust' } })

    fireEvent.click(screen.getByTestId('continue'))
    // Continue persists the custom to its option list (a mocked microtask),
    // then advances.
    await act(async () => {})
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'dba-industry')

    // Autosave carried the canonical Other value plus the verbatim text.
    await act(async () => {
      vi.advanceTimersByTime(SAVE_DEBOUNCE_MS + 50)
    })
    const last = saveIntake.mock.calls.at(-1)?.[0] as {
      patch: { taxStructure?: string | null; formData?: { customAnswers?: Record<string, string> } }
    }
    expect(last.patch.taxStructure).toBe('Other')
    expect(last.patch.formData?.customAnswers?.['tax-structure']).toBe('Series LLC taxed as a trust')
  })

  it('re-picking a listed option clears the typed custom text', async () => {
    vi.useFakeTimers()
    const answers: WizardAnswers = {
      legalName: 'Test Co',
      contacts: [{ firstName: 'Wren', isPrimary: true }],
      taxStructure: 'Other',
      customAnswers: { 'tax-structure': 'Something exotic' },
    }
    // taxStructure is already answered, so resume would skip ahead - pin the
    // screen directly.
    const idx = flattenScreens(answers).findIndex(
      (s) => s.kind === 'question' && s.questionId === 'tax-structure',
    )
    renderWizard(answers, idx)
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'tax-structure')
    expect(screen.getByTestId('custom-input-tax-structure')).toHaveValue('Something exotic')

    fireEvent.click(screen.getByRole('combobox', { name: 'How is the business registered?' }))
    fireEvent.click(screen.getByTestId('option-LLC'))
    await act(async () => {
      vi.advanceTimersByTime(1_000)
    })
    // The LLC subclass is inline; the old custom text is cleared.
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'tax-structure')
    expect(screen.getByTestId('inline-followup-llc-subclass')).toBeInTheDocument()
    await act(async () => {
      vi.advanceTimersByTime(SAVE_DEBOUNCE_MS + 50)
    })
    const last = saveIntake.mock.calls.at(-1)?.[0] as {
      patch: { taxStructure?: string | null; formData?: { customAnswers?: Record<string, string> } }
    }
    expect(last.patch.taxStructure).toBe('LLC')
    expect(last.patch.formData?.customAnswers?.['tax-structure']).toBeUndefined()
  })
})

describe('final estimate on review', () => {
  it('renders server-returned figures only, with unpriced lines labeled and no live sidebar', async () => {
    renderWizard(completeAnswers)
    await waitFor(() => expect(screen.getByTestId('review-quote')).toBeInTheDocument(), { timeout: 3000 })
    expect(screen.getAllByText('Process Payroll').length).toBeGreaterThan(0)
    expect(screen.getAllByText('quoted at review').length).toBeGreaterThan(0)
    expect(screen.queryByTestId('live-quote')).toBeNull()
    expect(screen.queryByTestId('quote-amount')).toBeNull()
    expect(screen.queryByText('$0')).not.toBeInTheDocument()
  })

  it('posts the derived service keys to the server for pricing', async () => {
    renderWizard(completeAnswers)
    await waitFor(() => expect(getQuote).toHaveBeenCalled(), { timeout: 3000 })
    const sent = getQuote.mock.calls[0]?.[0] as { serviceKeys: string[] }
    expect(sent.serviceKeys).toContain('bank_feed_management')
    expect(sent.serviceKeys).toContain('monthly_reporting_10') // derived from close tier
  })

  it('requests a new server quote when a reconciliation account is excluded', async () => {
    const reconQuote: Quote = {
      ...QUOTE,
      lines: [{
        service_key: 'account_reconciliations',
        product_name: 'Account Reconciliations',
        unit_price: 25,
        quantity: 1,
        amount: 25,
        bucket: 'monthly',
        unpriced: false,
      }],
      totals: { ...QUOTE.totals, totalMonthly: 25, effectiveMonthly: 25 },
    }
    getQuote.mockImplementation(async () => ({ ok: true as const, data: reconQuote }))
    const answers: WizardAnswers = {
      ...completeAnswers,
      serviceKeys: ['account_reconciliations'],
      checkingAccounts: [{
        name: 'Chase Checking · 4411',
        accountType: 'checking',
        proofCategory: 'statement',
        institution: 'Chase',
        last4: '4411',
      }],
    }
    renderWizard(answers, flattenScreens(answers).length - 1)
    const toggle = await screen.findByTestId('breakdown-toggle-account_reconciliations', undefined, { timeout: 3000 })
    fireEvent.click(toggle)
    fireEvent.click(screen.getByTestId('factor-toggle-Chase Checking · 4411'))
    await waitFor(() => {
      expect(getQuote.mock.calls.some((call) =>
        ((call[0] as WizardAnswers).reconExcludedAccounts ?? []).includes('Chase Checking · 4411'),
      )).toBe(true)
    }, { timeout: 3000 })
  })

  it('requests a new server quote when a cleanup service is excluded', async () => {
    const retroQuote: Quote = {
      ...QUOTE,
      retroactive: {
        months: 7,
        startMonth: { year: 2026, month: 1 },
        perMonthRate: 190,
        baseTotal: 1330,
        discountPercent: null,
        total: 1330,
        components: [
          { serviceKey: 'bank_feed_management', productName: 'Bank Feed Management', bucket: 'monthly', quantity: 1, unitPrice: 100, cycleNet: 100, monthlyRate: 100 },
          { serviceKey: 'quickbooks_plus', productName: 'QuickBooks Plus (pass-through)', bucket: 'monthly', quantity: 1, unitPrice: 90, cycleNet: 90, monthlyRate: 90 },
        ],
      },
    }
    getQuote.mockImplementation(async () => ({ ok: true as const, data: retroQuote }))
    const answers: WizardAnswers = {
      ...completeAnswers,
      serviceKeys: ['bank_feed_management', 'quickbooks_plus', 'retroactive_bookkeeping'],
    }
    renderWizard(answers, flattenScreens(answers).length - 1)
    fireEvent.click(await screen.findByTestId('retro-services-toggle', undefined, { timeout: 3000 }))
    fireEvent.click(screen.getByTestId('retro-service-quickbooks_plus'))
    await waitFor(() => {
      expect(getQuote.mock.calls.some((call) =>
        ((call[0] as WizardAnswers).retroExcludedServiceKeys ?? []).includes('quickbooks_plus'),
      )).toBe(true)
    }, { timeout: 3000 })
  })
})

describe('quote panel: QBO recommendation and priced retroactive', () => {
  const QUOTE_WITH_EXTRAS: Quote = {
    billingCycle: 1,
    lines: [
      {
        service_key: 'bank_feed_management',
        product_name: 'Bank Feed Management',
        unit_price: 100,
        quantity: 1,
        amount: 100,
        bucket: 'monthly',
        unpriced: false,
      },
      {
        service_key: 'quickbooks_essentials',
        product_name: 'QuickBooks Essentials (pass-through)',
        unit_price: 60,
        quantity: 1,
        amount: 60,
        bucket: 'monthly',
        unpriced: false,
      },
      {
        service_key: 'retroactive_bookkeeping',
        product_name: 'Retroactive Bookkeeping',
        unit_price: 160,
        quantity: 7,
        amount: 1120,
        bucket: 'one_time',
        unpriced: false,
      },
    ],
    totals: {
      totalMonthly: 160,
      totalQuarterly: 0,
      annualExcludingFebruaryBilled: 0,
      totalPayrollMonthly: 0,
      totalFebruaryBilledAnnual: 0,
      totalOneTime: 1120,
      effectiveMonthly: 160,
    },
    qbo: { tier: 'essentials', serviceKey: 'quickbooks_essentials', recommended: true },
    retroactive: { months: 7, startMonth: { year: 2026, month: 1 }, perMonthRate: 160, baseTotal: 1120, discountPercent: null, total: 1120 },
  }

  it('names the recommended QBO tier and breaks retroactive out as one-time', async () => {
    getQuote.mockImplementation(async () => ({ ok: true as const, data: QUOTE_WITH_EXTRAS }))
    renderWizard(completeAnswers)
    await waitFor(() => expect(screen.getByTestId('review-quote')).toBeInTheDocument(), { timeout: 3000 })
    expect(screen.queryByTestId('live-quote')).toBeNull()

    // The pass-through line renders as the tier name, flagged recommended.
    expect(screen.getAllByText('QuickBooks Essentials (recommended)').length).toBeGreaterThan(0)
    // Retroactive gets its own one-time block, and the priced line itself
    // leaves the regular line list.
    const retro = screen.getByTestId('estimate-retro')
    expect(retro).toHaveTextContent('$1,120')
    expect(retro).toHaveTextContent('Retroactive cleanup')
    expect(screen.getByTestId('one-time-math-retroactive_bookkeeping_2026')).toHaveTextContent('7 months × $160/mo')
    expect(screen.getByTestId('estimate-recurring')).not.toHaveTextContent('Retroactive Bookkeeping')
  })

  it('the review screen carries the recommended tier and the retroactive one-time block (V7)', async () => {
    getQuote.mockImplementation(async () => ({ ok: true as const, data: QUOTE_WITH_EXTRAS }))
    const reviewIndex = flattenScreens(completeAnswers).length - 1
    renderWizard(completeAnswers, reviewIndex)
    await waitFor(() => expect(screen.getByTestId('review-quote')).toBeInTheDocument(), { timeout: 3000 })

    // K6 (F1): default-open; K6 (D5/D7): the retro block is its own bottom
    // block now - one-time fees up top hold QBO-type fees.
    expect(screen.getAllByText('QuickBooks Essentials (recommended)').length).toBeGreaterThan(0)
    const retro = screen.getByTestId('estimate-retro')
    expect(retro).toHaveTextContent('$1,120')
    expect(retro).toHaveTextContent('Retroactive cleanup')
    // L4 (G5, 10_06 01:15:27): the cleanup compartmentalizes per year - one
    // priced line per period (all 7 months land in 2026 here).
    const retro2026 = screen.getByTestId('retro-retroactive_bookkeeping_2026')
    expect(retro2026).toHaveTextContent('2026 cleanup')
    expect(screen.getByTestId('one-time-math-retroactive_bookkeeping_2026')).toHaveTextContent(
      '7 months × $160/mo',
    )
    // Not double-rendered in the recurring buckets.
    expect(screen.getByTestId('estimate-recurring')).not.toHaveTextContent('Retroactive Bookkeeping')
  })
})

describe('running notes rail', () => {
  it('appends timestamped notes and persists them through autosave', async () => {
    vi.useFakeTimers()
    renderWizard({ legalName: 'Test Co' })

    const input = screen.getByTestId('running-note-input')
    fireEvent.change(input, { target: { value: 'Owner also runs a second LLC' } })
    fireEvent.click(screen.getByTestId('running-note-add'))

    // The note lists immediately and the composer clears.
    expect(screen.getAllByTestId('running-note')).toHaveLength(1)
    expect(screen.getByText('Owner also runs a second LLC')).toBeInTheDocument()
    expect(input).toHaveValue('')

    // Autosave carries the notes array into form_data.runningNotes.
    await act(async () => {
      vi.advanceTimersByTime(SAVE_DEBOUNCE_MS + 50)
    })
    expect(saveIntake).toHaveBeenCalled()
    const last = saveIntake.mock.calls.at(-1)?.[0] as {
      patch: { formData?: { runningNotes?: { text: string; at: string }[] } }
    }
    expect(last.patch.formData?.runningNotes).toHaveLength(1)
    expect(last.patch.formData?.runningNotes?.[0]?.text).toBe('Owner also runs a second LLC')
    expect(typeof last.patch.formData?.runningNotes?.[0]?.at).toBe('string')
  })

  it('seeds the rail from prior answers (resume) and shows notes on the review screen', async () => {
    const reviewIndex = flattenScreens(completeAnswers).length - 1
    render(
      <IntakeWizard
        intakeId={7}
        status="in_progress"
        initialAnswers={{
          ...completeAnswers,
          runningNotes: [
            { text: 'Wants weekly deposits reviewed', at: '2026-09-22T17:30:00.000Z' },
          ],
        }}
        initialScreenIndex={reviewIndex}
        canConvert
        managers={[{ id: 1, name: 'Dana Whitfield' }]}
        bookkeepers={[{ id: 2, name: 'Jorge Medina' }]}
        clientId={null}
      />,
    )
    // Rail lists the seeded note while editing…
    expect(screen.getAllByTestId('running-note').length).toBeGreaterThan(0)
    // …and the review screen carries the same note (K6: default open).
    const section = screen.getByTestId('review-running-notes')
    expect(section).toHaveTextContent('Wants weekly deposits reviewed')
  })
})

describe('review screen', () => {
  const reviewIndex = flattenScreens(completeAnswers).length - 1

  // J4 (V1, meeting #3 00:58:28-00:59:29): clicking Edit on the review page
  // used to dump Jason back into the wizard mid-flow ("that's crazy"). Now
  // the question's hero card opens in a modal overlay; the wizard behind
  // never moves, and saving updates the review in place.
  it('edit_overlay_never_navigates', async () => {
    renderWizard(completeAnswers, reviewIndex)
    expect(screen.getByTestId('review-screen')).toBeInTheDocument()

    // A row-level edit opens THAT question in the overlay - the review stays
    // mounted and no question screen ever renders.
    fireEvent.click(screen.getByTestId('edit-row-main-contact'))
    const overlay = await screen.findByTestId('edit-overlay')
    expect(overlay).toHaveAttribute('data-question', 'main-contact')
    expect(overlay).toHaveTextContent('Who is the main contact?')
    expect(screen.queryByTestId('question-screen')).toBeNull()
    expect(screen.getByTestId('review-screen')).toBeInTheDocument()

    // Edit in place and save (Continue): the overlay closes, the wizard
    // never navigated, and the review row updated.
    const nameInput = within(overlay).getByLabelText('Full name')
    fireEvent.change(nameInput, { target: { value: 'Wren Changed' } })
    fireEvent.click(within(overlay).getByTestId('continue'))
    await waitFor(() => expect(screen.queryByTestId('edit-overlay')).toBeNull())
    expect(screen.queryByTestId('question-screen')).toBeNull()
    expect(screen.getByTestId('review-screen')).toBeInTheDocument()
    // The first section (contact) is open by default - the row reads fresh.
    expect(screen.getByText('Wren Changed')).toBeInTheDocument()

    // The save rode the same apply/autosave path as any wizard edit.
    await waitFor(() => expect(saveIntake).toHaveBeenCalled())
    const last = saveIntake.mock.calls.at(-1)?.[0] as {
      patch: { formData?: { contacts?: Array<{ firstName?: string; lastName?: string }> } }
    }
    expect(last.patch.formData?.contacts?.[0]).toMatchObject({ firstName: 'Wren', lastName: 'Changed' })
  })

  it('a select pick inside the overlay applies and closes immediately', async () => {
    renderWizard(completeAnswers, reviewIndex)
    fireEvent.click(screen.getByTestId('edit-engagement'))
    const overlay = await screen.findByTestId('edit-overlay')
    expect(overlay).toHaveAttribute('data-question', 'engagement')
    fireEvent.click(within(overlay).getByRole('combobox'))
    fireEvent.click(screen.getByTestId('option-project'))
    await waitFor(() => expect(screen.queryByTestId('edit-overlay')).toBeNull())
    expect(screen.queryByTestId('question-screen')).toBeNull()
    // The engagement row re-reads from the new answer (and the scope
    // chapters vanish - the review re-derives in place).
    expect(screen.getByText('One-time project')).toBeInTheDocument()
  })

  it('duplicate matches render a warning with the reason, then submit anyway works', async () => {
    checkDuplicates.mockResolvedValue({
      ok: true,
      data: [{ id: 5, legalName: 'Test Co', dbaName: null, matchedOn: 'tax_id' }],
    })
    renderWizard(completeAnswers, reviewIndex)
    fireEvent.click(screen.getByTestId('submit-intake'))

    await waitFor(() => expect(screen.getByTestId('duplicate-warning')).toBeInTheDocument())
    // Scoped: the chapter rail's hover menu also renders question titles.
    expect(within(screen.getByTestId('duplicate-warning')).getByText(/tax ID \(EIN\)/)).toBeInTheDocument()
    expect(submitIntakeForReview).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('submit-anyway'))
    await waitFor(() => expect(screen.getByTestId('submitted-success')).toBeInTheDocument())
    expect(submitIntakeForReview).toHaveBeenCalledWith(7)
  })

  it('submits straight through when no duplicates match', async () => {
    renderWizard(completeAnswers, reviewIndex)
    fireEvent.click(screen.getByTestId('submit-intake'))
    await waitFor(() => expect(screen.getByTestId('submitted-success')).toBeInTheDocument())
    expect(submitIntakeForReview).toHaveBeenCalledWith(7)
  })
})

describe('running notes rail without a live estimate', () => {
  it('the rail is one sticky unit containing notes and no pricing surface', () => {
    const reviewIndex = flattenScreens(completeAnswers).length - 1
    renderWizard(completeAnswers, reviewIndex)
    const rail = screen.getByTestId('wizard-rail')
    expect(rail.className).toContain('lg:sticky')
    expect(rail.className).toContain('lg:top-6')
    expect(rail.className).toContain('lg:max-h-')
    expect(rail.className).toContain('lg:overflow-y-auto')
    expect(within(rail).getByTestId('running-notes')).toBeInTheDocument()
    expect(within(rail).queryByTestId('live-quote')).toBeNull()
    expect(within(rail).queryByTestId('quote-hidden')).toBeNull()
  })
})


describe('I2 corporate payroll auto-flag (00:48:07-00:49:44)', () => {  // S-corp answers with payroll never touched: the flag is derived, not stored.
  const scorpAnswers: WizardAnswers = {
    ...completeAnswers,
    taxStructure: 'S-corp',
    llcSubclass: null,
    hasPayroll: undefined,
    owners: [{ name: 'Wren Okafor' }],
  }
  const screenIndex = (a: WizardAnswers, questionId: string) =>
    flattenScreens(a).findIndex((s) => s.kind === 'question' && s.questionId === questionId)

  it('the payroll screen pre-selects Yes, locks No, and shows the officer callout', () => {
    renderWizard(scorpAnswers, screenIndex(scorpAnswers, 'payroll'))
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'payroll')
    expect(screen.getByTestId('question-callout')).toHaveTextContent(
      'Corporate officers must be paid through payroll — we\'ve pre-selected payroll.',
    )
    expect(screen.getByTestId('option-yes')).toHaveAttribute('data-selected', 'true')
    expect(screen.getByTestId('option-no')).toHaveAttribute('aria-disabled', 'true')
  })

  it('the payroll group preserves the payroll-services recommendation badge', () => {
    const withSchedule: WizardAnswers = { ...scorpAnswers, payrollProvider: 'Gusto', payrollFrequency: 'weekly', payrollPayWeekday: 5 }
    renderWizard(withSchedule, screenIndex(withSchedule, 'payroll'))
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'payroll')
    expect(screen.getByTestId('recommendation-badge')).toHaveTextContent(
      'Recommended - corporate officers must be on payroll',
    )
  })

  it('no badge or callout for a plain LLC', () => {
    renderWizard(completeAnswers, screenIndex(completeAnswers, 'payroll'))
    expect(screen.queryByTestId('question-callout')).toBeNull()
    expect(screen.getByTestId('option-no')).not.toHaveAttribute('aria-disabled')
  })

  it('the review screen shows the auto-flagged payroll row', () => {
    renderWizard(scorpAnswers, flattenScreens(scorpAnswers).length - 1)
    expect(screen.getByTestId('review-screen')).toBeInTheDocument()
    // K6 (F1): sections default open - no toggling to reach the rows.
    expect(screen.getByText('S-corp')).toBeInTheDocument()
    expect(screen.getByText('Yes · officers must be on payroll')).toBeInTheDocument()
  })
})

describe('live estimate removed (October 28)', () => {
  const screenIndex = (a: WizardAnswers, questionId: string) =>
    flattenScreens(a).findIndex((s) => s.kind === 'question' && s.questionId === questionId)

  it('mid-wizard has no live estimate, peek control, or hidden-pricing stub', async () => {
    renderWizard({ legalName: 'Test Co', contacts: [{ firstName: 'Wren', isPrimary: true }] })
    await waitFor(() => expect(getQuote).toHaveBeenCalled(), { timeout: 3000 })
    expect(screen.queryByTestId('live-quote')).toBeNull()
    expect(screen.queryByTestId('quote-amount')).toBeNull()
    expect(screen.queryByTestId('quote-hidden')).toBeNull()
    expect(screen.queryByTestId('quote-peek-toggle')).toBeNull()
    expect(document.body.textContent).not.toMatch(/\$\d/)
  })

  it('review shows the authoritative estimate without any live-estimate panel', async () => {
    const reviewIndex = flattenScreens(completeAnswers).length - 1
    renderWizard(completeAnswers, reviewIndex)
    await waitFor(() => expect(screen.getByTestId('review-quote')).toBeInTheDocument(), { timeout: 3000 })
    expect(screen.queryByTestId('live-quote')).toBeNull()
    expect(screen.queryByTestId('quote-amount')).toBeNull()
    expect(screen.queryByTestId('quote-hide-toggle')).toBeNull()
  })

  it('no price text renders on non-review intake cards', async () => {
    const withReports: WizardAnswers = {
      ...completeAnswers,
      reportDefinitions: [
        { name: 'Oregon Special Report', frequency: 'annual', dataSource: null, estimatedHours: null, flatPrice: 200, missedFilings: 18 },
        { name: 'City lodging tax', frequency: 'monthly', dataSource: null, estimatedHours: 3, flatPrice: null, missedFilings: null },
      ],
    }
    const index = screenIndex(withReports, 'reports')
    const { container } = renderWizard(withReports, index)
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'reports')
    await waitFor(() => expect(getQuote).toHaveBeenCalled(), { timeout: 3000 })
    expect(screen.getByText(/flat price set/)).toBeInTheDocument()
    expect(screen.getByText(/3h estimated/)).toBeInTheDocument()
    expect(container.textContent).not.toMatch(/\$\d/)
    expect(screen.queryByTestId('live-quote')).toBeNull()
  })
})

describe('J2/B1 spacebar regression (meeting #3, 00:04:23)', () => {
  it('spacebar_never_saves_a_text_field', async () => {
    // Pre-fix, the main-contact name round-tripped through splitFullName on
    // every keystroke: a trailing space was trimmed by the re-derived value,
    // the controlled input snapped back, and the apply fired the autosave -
    // "I can't push space... space bar saves it." The typing buffer keeps the
    // field's text exactly as typed.
    vi.useFakeTimers()
    renderWizard({ legalName: 'Test Co' })
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'main-contact')

    const input = screen.getByLabelText('Full name')
    // The typing path, character by character - the space must land.
    fireEvent.change(input, { target: { value: 'Wren' } })
    fireEvent.change(input, { target: { value: 'Wren ' } })
    expect(input).toHaveValue('Wren ')
    fireEvent.change(input, { target: { value: 'Wren Okafor' } })
    expect(input).toHaveValue('Wren Okafor')

    // No submit, no advance: the wizard is still parked on main-contact.
    expect(submitIntakeForReview).not.toHaveBeenCalled()
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'main-contact')

    // And the committed answer carries the full name (split on commit).
    await act(async () => {
      vi.advanceTimersByTime(SAVE_DEBOUNCE_MS + 50)
    })
    expect(saveIntake).toHaveBeenCalled()
    const last = saveIntake.mock.calls.at(-1)?.[0] as {
      patch: { formData?: { contacts?: Array<{ firstName?: string; lastName?: string }> } }
    }
    expect(last.patch.formData?.contacts?.[0]).toMatchObject({ firstName: 'Wren', lastName: 'Okafor' })
  })
})

describe('J2 mandatory behavior-note overlay (E1-E3)', () => {
  // Answers complete through the income chapter's payment methods, so the
  // wizard resumes exactly at the deposits-non-business card.
  // L5 (J3): the balance chapter's required equity-setup card answers too -
  // it sits before income and would otherwise become the resume point.
  const beforeBehavior: WizardAnswers = {
    legalName: 'Test Co',
    contacts: [{ firstName: 'Wren', isPrimary: true }],
    taxStructure: 'LLC',
    llcSubclass: 'llc_sml',
    hasCpa: false,
    engagementType: 'bookkeeping',
    quickbooksStatus: 'existing',
    qboUserCount: 2,
    serviceKeys: ['bank_feed_management'],
    isExistingClient: false,
    bookkeepingStartDate: '2026-01-01',
    isRealEstateClient: false,
    equitySetup: 'grouped',
    paymentMethods: ['check'],
    businessIncomeToPersonal: false,
  }

  it('yes_answer_requires_explanation_note', async () => {
    renderWizard(beforeBehavior)
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'deposits-non-business')

    // L1 (C2, 10_06 00:12:26): picking yes applies it and opens the IN-CARD
    // note panel (drop-down tied to the hero card), never a blocking overlay.
    fireEvent.click(screen.getByTestId('option-yes'))
    expect(screen.getByTestId('note-panel-deposits-non-business')).toBeInTheDocument()
    expect(screen.queryByTestId('behavior-note-dialog')).toBeNull()
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'deposits-non-business')

    // The J2 mandatory rule: Continue refuses while the note is empty.
    fireEvent.click(screen.getByTestId('continue'))
    expect(screen.getByTestId('note-required-deposits-non-business')).toBeInTheDocument()
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'deposits-non-business')

    // Typing + blur commits the note to the card; Continue advances (J4).
    fireEvent.change(screen.getByTestId('note-input-deposits-non-business'), {
      target: { value: 'Owner covers a bill from his personal account some months' },
    })
    fireEvent.blur(screen.getByTestId('note-input-deposits-non-business'))
    fireEvent.click(screen.getByTestId('continue'))
    await act(async () => { await Promise.resolve() })
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'business-income-personal')
    fireEvent.click(screen.getByTestId('option-no'))
    fireEvent.click(screen.getByTestId('continue'))
    await act(async () => { await Promise.resolve() })
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'personal-on-business')

    // The note persists into form_data.behaviorNotes with the answer.
    await waitFor(() => expect(saveIntake).toHaveBeenCalled())
    const last = saveIntake.mock.calls.at(-1)?.[0] as {
      patch: { formData?: { depositsNonBusiness?: boolean; behaviorNotes?: Record<string, string> } }
    }
    expect(last.patch.formData?.depositsNonBusiness).toBe(true)
    expect(last.patch.formData?.behaviorNotes?.['deposits-non-business']).toBe(
      'Owner covers a bill from his personal account some months',
    )
  })

  it('toggle_off_hides_never_deletes_the_note (C1); a later no advances cleanly', async () => {
    vi.useFakeTimers()
    renderWizard(beforeBehavior)
    fireEvent.click(screen.getByTestId('option-yes'))
    fireEvent.change(screen.getByTestId('note-input-deposits-non-business'), {
      target: { value: 'Owner covers a bill from his personal account some months' },
    })
    fireEvent.blur(screen.getByTestId('note-input-deposits-non-business'))

    // L1 (C1, 10_06 00:13:55): toggling no HIDES the panel - the note stays
    // stored; toggling back to yes restores every word.
    fireEvent.click(screen.getByTestId('option-no'))
    expect(screen.queryByTestId('note-panel-deposits-non-business')).toBeNull()
    fireEvent.click(screen.getByTestId('option-yes'))
    expect(screen.getByTestId('note-panel-deposits-non-business')).toBeInTheDocument()
    expect(screen.getByTestId('note-input-deposits-non-business')).toHaveValue(
      'Owner covers a bill from his personal account some months',
    )

    // A final no applies in place and Continue advances without the gate.
    fireEvent.click(screen.getByTestId('option-no'))
    await act(async () => {
      vi.advanceTimersByTime(1_000)
    })
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'deposits-non-business')
    fireEvent.click(screen.getByTestId('continue'))
    await act(async () => { await Promise.resolve() })
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'business-income-personal')
    fireEvent.click(screen.getByTestId('option-no'))
    fireEvent.click(screen.getByTestId('continue'))
    await act(async () => { await Promise.resolve() })
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'personal-on-business')
    await act(async () => {
      vi.advanceTimersByTime(SAVE_DEBOUNCE_MS + 50)
    })
    expect(saveIntake).toHaveBeenCalled()
    const last = saveIntake.mock.calls.at(-1)?.[0] as {
      patch: { formData?: { depositsNonBusiness?: boolean; behaviorNotes?: Record<string, string> } }
    }
    expect(last.patch.formData?.depositsNonBusiness).toBe(false)
    // C1: the note stays stored (hidden) after the final no - never deleted.
    expect(last.patch.formData?.behaviorNotes?.['deposits-non-business']).toBe(
      'Owner covers a bill from his personal account some months',
    )
  })
})


describe('N3 chapter rail navigation (meeting #3)', () => {
  // completeAnswers reaches chapter 5 (balance) cleanly: resume pinned at
  // the balance chapter's first question seeds the rail with chapters 1-5.
  it('chapter_rail_jumps_without_data_loss', async () => {
    const balanceAt = flattenScreens(completeAnswers).findIndex(
      (s) => s.kind === 'question' && s.chapterId === 'balance',
    )
    renderWizard(completeAnswers, balanceAt)
    await waitFor(() => expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'checking-accounts'))

    // The rail is a labeled nav landmark; the resume seed made chapters 1-5
    // jumpable (current chapter carries aria-current), later chapters stay
    // disabled until the walk reaches them.
    screen.getByRole('navigation', { name: 'Intake sections' })
    for (const id of ['contact', 'entity', 'engagement', 'starting', 'balance']) {
      expect(screen.getByTestId(`chapter-jump-${id}`)).toBeEnabled()
    }
    expect(screen.getByTestId('chapter-jump-balance')).toHaveAttribute('aria-current', 'step')
    expect(screen.getByTestId('chapter-jump-balance')).toHaveAttribute('aria-label', 'Balance sheet (current)')
    expect(screen.getByTestId('chapter-jump-contact')).toHaveAttribute('aria-label', 'Contact basics (completed)')
    expect(screen.getByTestId('chapter-jump-income')).toBeDisabled()
    expect(screen.getByTestId('chapter-jump-recurring')).toBeDisabled()

    // Jump to chapter 1: lands on its FIRST question, aria-current moves.
    fireEvent.click(screen.getByTestId('chapter-jump-contact'))
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'legal-name')
    expect(screen.getByTestId('chapter-jump-contact')).toHaveAttribute('aria-current', 'step')
    expect(screen.getByTestId('progress-label')).toHaveTextContent('Contact basics, 1 of 3')

    // Answer on chapter 1 (fields commit on every keystroke - B1)...
    fireEvent.change(screen.getByLabelText('Legal name'), { target: { value: 'Test Co Renamed' } })

    // ...jump to chapter 5, answer there too (account edits commit at once).
    fireEvent.click(screen.getByTestId('chapter-jump-balance'))
    await waitFor(() => expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'checking-accounts'))
    fireEvent.click(screen.getByTestId('add-account'))
    fireEvent.click(screen.getByTestId('bank-select-0'))
    fireEvent.click(await screen.findByRole('option', { name: 'Chase' }))
    fireEvent.change(screen.getByTestId('last4-0'), { target: { value: '4411' } })
    expect(screen.getByTestId('account-label-0')).toHaveTextContent('Chase Checking · 4411')

    // Jump back to chapter 1 - the rename persists...
    fireEvent.click(screen.getByTestId('chapter-jump-contact'))
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'legal-name')
    expect(screen.getByLabelText('Legal name')).toHaveValue('Test Co Renamed')

    // ...and back to chapter 5 - the committed account persists too.
    fireEvent.click(screen.getByTestId('chapter-jump-balance'))
    expect(screen.getByTestId('last4-0')).toHaveValue('4411')
    expect(screen.getByTestId('account-label-0')).toHaveTextContent('Chase Checking · 4411')

    // Previous uses the actual predecessor after a cross-category jump.
    fireEvent.click(screen.getByTestId('back-link'))
    await waitFor(() => expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'biz-established'))
    fireEvent.click(screen.getByTestId('continue'))
    await waitFor(() => expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'checking-accounts'))

    // The flushed autosave carried both answers into form_data (the resume
    // point can never rewind past them).
    await waitFor(() => expect(saveIntake).toHaveBeenCalled())
    const last = saveIntake.mock.calls.at(-1)?.[0] as {
      patch: { legalName?: string; formData?: { checkingAccounts?: Array<{ last4?: string }> } }
    }
    expect(last.patch.legalName).toBe('Test Co Renamed')
    expect(last.patch.formData?.checkingAccounts?.[0]?.last4).toBe('4411')
  })

  it('a chapter unlocks only once the walk lands on it (resume seed + unlock on landing)', async () => {
    const startAt = flattenScreens(completeAnswers).findIndex(
      (s) => s.kind === 'question' && s.questionId === 'bk-start',
    )
    renderWizard(completeAnswers, startAt)
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'bk-start')

    // Seeded up to the resume point (chapters 1-4); balance is not reached yet.
    expect(screen.getByTestId('chapter-jump-starting')).toHaveAttribute('aria-current', 'step')
    expect(screen.getByTestId('chapter-jump-contact')).toBeEnabled()
    expect(screen.getByTestId('chapter-jump-balance')).toBeDisabled()
    expect(screen.getByTestId('chapter-jump-income')).toBeDisabled()

    // Walking forward unlocks each chapter as the walk lands on it.
    fireEvent.click(screen.getByTestId('continue'))
    await waitFor(() => expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'biz-established'))
    fireEvent.click(screen.getByTestId('continue'))
    await waitFor(() => expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'checking-accounts'))
    expect(screen.getByTestId('chapter-jump-balance')).toBeEnabled()
    expect(screen.getByTestId('chapter-jump-balance')).toHaveAttribute('aria-label', 'Balance sheet (current)')
    // And a rail jump back to the seeded chapters still works from here.
    fireEvent.click(screen.getByTestId('chapter-jump-engagement'))
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'engagement')
  })

  it('reaching the review screen unlocks every chapter (the walk passed them all)', () => {
    const screens = flattenScreens(completeAnswers)
    renderWizard(completeAnswers, screens.length - 1)
    expect(screen.getByTestId('review-screen')).toBeInTheDocument()

    // Every chapter reads completed and jumps; nothing is current on review.
    for (const c of visibleChapters(completeAnswers)) {
      const btn = screen.getByTestId(`chapter-jump-${c.id}`)
      expect(btn).toBeEnabled()
      expect(btn).toHaveAttribute('data-state', 'done')
    }
    expect(screen.getByTestId('chapter-rail').querySelector('[aria-current]')).toBeNull()

    // A rail jump from review lands on the chapter's first question.
    fireEvent.click(screen.getByTestId('chapter-jump-reporting'))
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'bk-frequency')
  })
})

describe('K1 rail hover menu (A4/A2 - 09_30 00:29:54, 00:01:02)', () => {
  it('hover_reveals_card_title: reached chapters list their slides for a direct jump', async () => {
    const balanceAt = flattenScreens(completeAnswers).findIndex(
      (s) => s.kind === 'question' && s.chapterId === 'balance',
    )
    renderWizard(completeAnswers, balanceAt)

    // Reached chapters carry a hover menu naming the chapter and every slide
    // in it ("Every card should be an option if there's a name for the card").
    const entityMenu = screen.getByTestId('chapter-menu-entity')
    expect(entityMenu).toHaveTextContent('Entity & ownership')
    expect(within(entityMenu).getByTestId('chapter-menu-item-entity-tax-structure')).toHaveTextContent(
      'How is the business registered?',
    )
    expect(within(entityMenu).getByTestId('chapter-menu-item-entity-owners')).toHaveTextContent(
      'Who owns the business?',
    )
    // Unreached chapters have no menu.
    expect(screen.queryByTestId('chapter-menu-income')).toBeNull()

    // Clicking a slide jumps straight to it - not just the chapter's first.
    fireEvent.click(within(entityMenu).getByTestId('chapter-menu-item-entity-owners'))
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'owners')
    expect(screen.getByTestId('chapter-jump-entity')).toHaveAttribute('aria-current', 'step')

    // Previous and Continue use that card's neighbors, even within one category.
    fireEvent.click(screen.getByTestId('back-link'))
    await waitFor(() => expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'dba-industry'))
    fireEvent.click(screen.getByTestId('continue'))
    await waitFor(() => expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 'owners'))
  })
})

describe('per-property intake', () => {
  it('resumes the parent card when Yes has no complete property', () => {
    const view = renderWizard({ ...completeAnswers, isRealEstateClient: true, realEstateProperties: [] })
    expect(screen.getByTestId('question-screen')).toHaveAttribute('data-question', 're-yes')
    expect(screen.getByTestId('property-setup')).toBeInTheDocument()
    expect(screen.getByTestId('add-property')).toBeInTheDocument()
    expect(screen.queryByTestId('inline-followup-re-count')).toBeNull()
    view.unmount()
  })

  it('keeps property summaries in review and edits them through the parent card', () => {
    const answers: WizardAnswers = {
      ...completeAnswers,
      isRealEstateClient: true,
      realEstateProperties: [{
        name: 'Lake House',
        propertyType: 'single_family',
        assetBreakdown: ['building_value', 'depreciation'],
      }],
    }
    const view = renderWizard(answers, flattenScreens(answers).length - 1)
    expect(screen.getByTestId('review-screen')).toBeInTheDocument()
    expect(screen.getByTestId('review-screen')).toHaveTextContent('Lake House')
    fireEvent.click(screen.getByTestId('edit-row-re-yes'))
    expect(screen.getByTestId('edit-overlay')).toHaveAttribute('data-question', 're-yes')
    expect(screen.getByTestId('property-setup')).toBeInTheDocument()
    expect(screen.getByTestId('property-name-0')).toHaveValue('Lake House')
    view.unmount()
  })
})
