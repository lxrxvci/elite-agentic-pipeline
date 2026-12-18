import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { calculateQuote, type Quote } from '@firmos/domain'

import { ReviewScreen } from '../review-screen'
import { deriveRoutineTasks, type WizardAnswers } from '../registry'
import { averageMonthlyStars } from '../routine-calendar'
import type { AcceptedEstimateSnapshot, AgreementTemplate } from '@/shared/lib/engagement'

/**
 * J4 review & pricing rebuild (meeting #3, V1-V7, 00:58:28-01:06:58):
 * collapsible sections (one open at a time), per-section + per-row edit
 * buttons feeding the overlay (never navigation), the bucketed estimate with
 * account breakdowns + visible math, direct price editing (no discount
 * boxes), and one-time fees separated from recurring. Server actions are
 * mocked; the registry supplies the chapters.
 */

vi.mock('@/server/actions/intake', () => ({
  checkDuplicates: vi.fn(async () => ({ ok: true, data: [] })),
  submitIntakeForReview: vi.fn(async () => ({ ok: true, data: {} })),
  acceptIntakeEstimate: vi.fn(async () => ({ ok: true, data: { status: 'accepted' } })),
}))

// The quote section's "Email proposal" compose dialog (L4/K1): preview
// prefills the rendered default, send delivers the (possibly edited) copy.
const sendIntakeQuoteEmailAction = vi.fn(async (_id: unknown, _edits?: unknown) => ({
  ok: true as const,
  data: { correspondenceId: 5, to: 'wren@fernfeather.shop' },
}))
const previewIntakeQuoteEmailAction = vi.fn(async (_id: unknown) => ({
  ok: true as const,
  data: {
    to: 'wren@fernfeather.shop',
    subject: 'Your FirmOS proposal is ready',
    body: 'Hi Wren,\n\nYour proposal is ready.\n\nTalk soon,\nThe FirmOS team',
  },
}))
vi.mock('@/server/actions/correspondence', () => ({
  sendIntakeQuoteEmailAction: (id: unknown, edits?: unknown) => sendIntakeQuoteEmailAction(id, edits),
  previewIntakeQuoteEmailAction: (id: unknown) => previewIntakeQuoteEmailAction(id),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

/** K6 (F1): sections default OPEN; expandSection survives for test intent
 *  but only clicks when the section was manually collapsed. */
function expandSection(id: string) {
  const toggle = screen.queryByTestId(`section-toggle-${id}`)
  if (!toggle) return
  if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle)
}

const DISCOUNT_QUOTE: Quote = {
  billingCycle: 1,
  lines: [
    {
      service_key: 'bank_feed_management',
      product_name: 'Bank Feed Management',
      unit_price: 100,
      quantity: 1,
      amount: 100,
      discount: 25,
      bucket: 'monthly',
      unpriced: false,
    },
    {
      service_key: 'specialty_report_1_retro',
      product_name: 'Missed past filings: Oregon Special Report',
      unit_price: 200,
      quantity: 18,
      amount: 3600,
      bucket: 'one_time',
      unpriced: false,
    },
  ],
  totals: {
    totalMonthly: 75,
    totalQuarterly: 0,
    annualExcludingFebruaryBilled: 0,
    totalPayrollMonthly: 0,
    totalFebruaryBilledAnnual: 0,
    totalOneTime: 3600,
    effectiveMonthly: 75,
  },
}

/** The rich estimate fixture: per-account math, all bucket kinds, one-time money. */
const ESTIMATE_QUOTE: Quote = {
  billingCycle: 1,
  lines: [
    { service_key: 'bank_feed_management', product_name: 'Bank Feed Management', unit_price: 100, quantity: 1, amount: 100, bucket: 'monthly', unpriced: false },
    { service_key: 'account_reconciliations', product_name: 'Account Reconciliations', unit_price: 25, quantity: 5, amount: 125, bucket: 'monthly', unpriced: false },
    { service_key: 'monthly_reporting_10', product_name: 'Monthly Reporting (close by the 10th)', unit_price: 50, quantity: 1, amount: 50, bucket: 'monthly', unpriced: false },
    { service_key: 'record_bills', product_name: 'Record Bills', unit_price: 25, quantity: 1, amount: 25, bucket: 'monthly', unpriced: false },
    { service_key: 'payroll_quarterly_filings', product_name: 'Payroll Quarterly Filings', unit_price: 45, quantity: 1, amount: 45, bucket: 'quarterly', unpriced: false },
    { service_key: '1099_collection', product_name: '1099 Collection', unit_price: 50, quantity: 1, amount: 50, bucket: 'annual', unpriced: false },
    { service_key: 'qbo_setup', product_name: 'QBO Setup', unit_price: 150, quantity: 1, amount: 150, bucket: 'one_time', unpriced: false },
    { service_key: 'specialty_report_1_retro', product_name: 'Missed past filings: Oregon Special Report', unit_price: 200, quantity: 18, amount: 3600, bucket: 'one_time', unpriced: false },
    { service_key: 'retroactive_bookkeeping', product_name: 'Retroactive Bookkeeping', unit_price: 350, quantity: 7, amount: 2450, bucket: 'one_time', unpriced: false },
  ],
  totals: {
    totalMonthly: 300,
    totalQuarterly: 45,
    annualExcludingFebruaryBilled: 0,
    totalPayrollMonthly: 0,
    totalFebruaryBilledAnnual: 50,
    totalOneTime: 6200,
    effectiveMonthly: 315,
  },
  retroactive: { months: 7, startMonth: { year: 2025, month: 12 }, perMonthRate: 350, baseTotal: 2450, discountPercent: null, total: 2450 },
}

/** Five statement-proof money accounts -> the recon breakdown's count math. */
const FIVE_ACCOUNTS: WizardAnswers = {
  legalName: 'Estimate Co',
  engagementType: 'bookkeeping',
  checkingAccounts: [
    { name: 'Chase Checking · 4411', accountType: 'checking', proofCategory: 'statement', institution: 'Chase', last4: '4411' },
    { name: 'Chase Checking · 2200', accountType: 'checking', proofCategory: 'statement', institution: 'Chase', last4: '2200' },
  ],
  savingsAccounts: [
    { name: 'Chase Savings · 1005', accountType: 'savings', proofCategory: 'statement', institution: 'Chase', last4: '1005' },
    { name: 'Columbia Savings · 3310', accountType: 'savings', proofCategory: 'statement', institution: 'Columbia', last4: '3310' },
  ],
  creditCardAccounts: [
    { name: 'Amex Credit card · 7007', accountType: 'credit_card', proofCategory: 'statement', institution: 'Amex', last4: '7007' },
  ],
}

function renderReview({
  answers = { legalName: 'Estimate Co', engagementType: 'bookkeeping' } as WizardAnswers,
  quote = DISCOUNT_QUOTE as Quote | null,
  status = 'draft' as const,
  canConvert = false,
  onEdit = () => {},
  onPriceChange,
  onLineBilling,
  onCustomWork,
  acceptedEstimateSnapshot,
  agreementTemplate,
}: {
  answers?: WizardAnswers
  quote?: Quote | null
  status?: 'draft' | 'pending_review' | 'accepted' | 'completed' | 'archived'
  canConvert?: boolean
  onEdit?: (chapterId: string, questionId: string, walk?: boolean) => void
  onPriceChange?: (serviceKey: string, dollars: number | null) => void
  onLineBilling?: (serviceKey: string, patch: Partial<import('@/shared/lib/line-billing').LineBillingConfig>) => void
  onCustomWork?: (patch: Partial<WizardAnswers>) => void
  acceptedEstimateSnapshot?: AcceptedEstimateSnapshot
  agreementTemplate?: AgreementTemplate
} = {}) {
  return render(
    <ReviewScreen
      intakeId={1}
      answers={answers}
      quote={quote}
      status={status}
      canConvert={canConvert}
      managers={[]}
      bookkeepers={[]}
      clientId={null}
      onEdit={onEdit}
      onPriceChange={onPriceChange}
      onLineBilling={onLineBilling}
      onCustomWork={onCustomWork}
      acceptedEstimateSnapshot={acceptedEstimateSnapshot}
      agreementTemplate={agreementTemplate}
    />,
  )
}

describe('sections_default_open_confirm_greens_and_collapses (K6, F1 - 09_30 01:00:58)', () => {
  const answers: WizardAnswers = {
    legalName: 'Accordion Co',
    engagementType: 'bookkeeping',
    contacts: [{ firstName: 'Wren', lastName: 'Okafor', isPrimary: true }],
    taxStructure: 'LLC',
    llcSubclass: 'llc_sml',
    hasCpa: false,
  }

  it('every section starts expanded; the confirm check greens + collapses; uncheck reopens', () => {
    renderReview({ answers, quote: null })
    // All open by default: both chapters' rows render, no summaries.
    expect(screen.getByText('Wren Okafor')).toBeInTheDocument()
    expect(screen.getByText('LLC · single-member')).toBeInTheDocument()
    expect(screen.queryByTestId('section-summary-entity')).toBeNull()

    // Confirm the contact section: greens, collapses, summary returns.
    fireEvent.click(screen.getByTestId('section-confirm-contact'))
    expect(screen.getByTestId('review-section-contact')).toHaveAttribute('data-confirmed', 'true')
    expect(screen.queryByText('Wren Okafor')).toBeNull()
    expect(screen.getByTestId('section-summary-contact')).toBeInTheDocument()
    expect(screen.getByTestId('section-confirm-contact')).toHaveAttribute('aria-checked', 'true')

    // Entity stays open (independent sections - the one-open rule is gone).
    expect(screen.getByText('LLC · single-member')).toBeInTheDocument()

    // Uncheck reopens and ungreens.
    fireEvent.click(screen.getByTestId('section-confirm-contact'))
    expect(screen.getByText('Wren Okafor')).toBeInTheDocument()
    expect(screen.getByTestId('review-section-contact')).not.toHaveAttribute('data-confirmed')
  })

  it('oct28_review_confirmations_survive_remount', () => {
    const onCustomWork = vi.fn()
    const { unmount } = renderReview({ answers, quote: null, onCustomWork })
    fireEvent.click(screen.getByTestId('section-confirm-contact'))
    expect(onCustomWork).toHaveBeenCalledWith({ reviewConfirmations: ['contact'] })
    unmount()

    renderReview({ answers: { ...answers, reviewConfirmations: ['contact'] }, quote: null })
    expect(screen.getByTestId('review-section-contact')).toHaveAttribute('data-confirmed', 'true')
    expect(screen.getByTestId('section-confirm-contact')).toHaveAttribute('aria-checked', 'true')
  })

  it('the estimate greens itself when every chapter is confirmed', () => {
    renderReview({ answers: { ...answers, bookkeepingFrequency: 'monthly', monthlyCloseTier: '10', bookkeepingStartDate: '2026-08-01' }, quote: DISCOUNT_QUOTE })
    expect(screen.getByTestId('review-quote')).not.toHaveAttribute('data-confirmed')
    // Jason's flow: work down the page confirming each section in turn.
    for (const el of screen.getAllByTestId(/^section-confirm-/)) {
      if (el.getAttribute('aria-checked') !== 'true') fireEvent.click(el)
    }
    expect(screen.getByTestId('review-quote')).toHaveAttribute('data-confirmed', 'true')
  })

  it('the chevron still collapses/expands manually without confirming', () => {
    renderReview({ answers, quote: null })
    const toggle = screen.getByTestId('section-toggle-entity')
    fireEvent.click(toggle) // collapse
    expect(screen.queryByText('LLC · single-member')).toBeNull()
    expect(screen.getByTestId('review-section-entity')).not.toHaveAttribute('data-confirmed')
    fireEvent.click(toggle) // expand again
    expect(screen.getByText('LLC · single-member')).toBeInTheDocument()
  })
})

describe('V1 edit affordances feed the overlay (never navigation)', () => {
  it('every section and every row reports its own edit target', () => {
    const onEdit = vi.fn()
    renderReview({
      answers: {
        legalName: 'Edit Co',
        engagementType: 'bookkeeping',
        contacts: [{ firstName: 'Wren', lastName: 'Okafor', isPrimary: true }],
        taxStructure: 'LLC',
        llcSubclass: 'llc_sml',
        hasCpa: false,
        checkingAccounts: [
          { name: 'Chase Checking · 4411', accountType: 'checking', proofCategory: 'statement', institution: 'Chase', last4: '4411' },
        ],
      },
      quote: null,
      onEdit,
    })
    // Section-level edit: the chapter's first question, in WALK mode (L1/G1:
    // the parent Edit steps through every question in the chapter).
    fireEvent.click(screen.getByTestId('edit-contact'))
    expect(onEdit).toHaveBeenCalledWith('contact', 'legal-name', true)
    // Row-level edit: the exact question behind the row (single-question).
    fireEvent.click(screen.getByTestId('edit-row-main-contact'))
    expect(onEdit).toHaveBeenCalledWith('contact', 'main-contact')
    expect(onEdit).toHaveBeenCalledTimes(2)

    // Account rows edit their type's count card.
    expandSection('balance')
    fireEvent.click(screen.getByTestId('edit-account-row-checking-0'))
    expect(onEdit).toHaveBeenCalledWith('balance', 'checking-accounts')
    expect(onEdit).toHaveBeenCalledTimes(3)
  })

  it('oct28_cpa_row_edit_starts_the_dependent_cpa_walk', () => {
    const onEdit = vi.fn()
    renderReview({
      answers: { legalName: 'CPA Co', engagementType: 'bookkeeping', hasCpa: true, cpaName: 'CPA Group' },
      quote: null,
      onEdit,
    })
    fireEvent.click(screen.getByTestId('edit-row-has-cpa'))
    expect(onEdit).toHaveBeenCalledWith('entity', 'has-cpa', true)
  })

  it('no edit affordances for read-only reviewers', () => {
    renderReview({
      answers: { legalName: 'Read Only Co', engagementType: 'bookkeeping', contacts: [{ firstName: 'Wren', isPrimary: true }], taxStructure: 'LLC', llcSubclass: 'llc_sml', hasCpa: false },
      quote: null,
      status: 'pending_review',
    })
    expect(screen.queryByTestId('edit-contact')).toBeNull()
    expect(screen.queryByTestId('edit-row-main-contact')).toBeNull()
  })
})

describe('October 28 sourced service add-ons', () => {
  it('shows standards and a collapsed, deduplicated add-on list with its source reason', () => {
    renderReview({
      answers: {
        legalName: 'Services Co',
        engagementType: 'bookkeeping',
        serviceKeys: ['bank_feed_management', 'account_reconciliations', 'invoicing', 'invoicing'],
      },
    })
    const addons = screen.getByTestId('service-addons')
    expect(addons).not.toHaveAttribute('open')
    expect(screen.getByTestId('services-review')).toHaveTextContent('Standards')
    fireEvent.click(screen.getByTestId('service-addons-toggle'))
    expect(addons).toHaveAttribute('open')
    expect(addons).toHaveTextContent('Add-ons (1)')
    expect(within(addons).getAllByText('Invoicing — Selected in Services')).toHaveLength(1)
  })
})

describe('price_edit_replaces_discount_flow (V4)', () => {
  it('legacy discounted lines show the standard struck through and the net - never a negative number', () => {
    renderReview({ onPriceChange: () => {} })
    expandSection('quote')
    const row = screen.getByText('Bank Feed Management').closest('li')!
    expect(row).toHaveTextContent('$100') // standard struck
    expect(screen.getByTestId('price-input-bank_feed_management')).toHaveValue(75)
    // No discount input, no pencil, no popup save step.
    expect(screen.queryByTestId('review-discount-bank_feed_management')).toBeNull()
    expect(screen.queryByTestId('discount-bank_feed_management')).toBeNull()
    expect(screen.queryByTestId('price-edit-bank_feed_management')).toBeNull()
    expect(screen.queryByTestId('price-save-bank_feed_management')).toBeNull()
    expect(row.textContent).not.toMatch(/−\$|-\$/)
  })

  it('editing a price reports the override; reset clears it', () => {
    const onPriceChange = vi.fn()
    renderReview({ onPriceChange })
    expandSection('quote')
    const input = screen.getByTestId('price-input-bank_feed_management')
    expect(input).toHaveValue(75) // the effective (discounted) price prefills
    fireEvent.change(input, { target: { value: '90' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onPriceChange).toHaveBeenCalledWith('bank_feed_management', 90)
  })

  it('an overridden line shows the override over the struck standard', () => {
    const quote: Quote = {
      ...DISCOUNT_QUOTE,
      lines: DISCOUNT_QUOTE.lines.map((l) =>
        l.service_key === 'bank_feed_management' ? { ...l, discount: 25, price_override: 60 } : l,
      ),
    }
    renderReview({ quote, onPriceChange: () => {} })
    expandSection('quote')
    const row = screen.getByText('Bank Feed Management').closest('li')!
    expect(row).toHaveTextContent('$100')
    expect(screen.getByTestId('price-input-bank_feed_management')).toHaveValue(60)
    // The reset affordance clears override + legacy discount in one call.
    fireEvent.click(screen.getByTestId('price-reset-bank_feed_management'))
  })
})

describe('breakdown_shows_accounts_with_count_math (V5)', () => {
  it('the reconciliation breakdown lists the actual accounts with 5 x $25 = $125 math', () => {
    renderReview({ answers: FIVE_ACCOUNTS, quote: ESTIMATE_QUOTE })
    expandSection('quote')
    // The count x rate math is visible on the line.
    expect(screen.getByTestId('estimate-math-account_reconciliations')).toHaveTextContent(
      '5 accounts × $25 = $125/mo',
    )
    // The breakdown is collapsed by default; expanding lists the accounts
    // with the bank -> type -> last4 standard labels.
    expect(screen.queryByTestId('breakdown-account_reconciliations')).toBeNull()
    const toggle = screen.getByTestId('breakdown-toggle-account_reconciliations')
    expect(toggle).toHaveTextContent('5 accounts')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    const breakdown = screen.getByTestId('breakdown-account_reconciliations')
    expect(breakdown.querySelectorAll('[data-testid="breakdown-account"]')).toHaveLength(5)
    expect(breakdown).toHaveTextContent('Chase Checking · 4411')
    expect(breakdown).toHaveTextContent('Amex Credit card · 7007')
  })

  it('L4/G7: the recon factor is editable per account - excluding one reprices the factor', () => {
    const onToggleReconAccount = vi.fn()
    render(
      <ReviewScreen
        intakeId={1}
        answers={{ ...FIVE_ACCOUNTS, reconExcludedAccounts: ['Chase Savings · 1005'] } as WizardAnswers}
        quote={ESTIMATE_QUOTE}
        status="draft"
        canConvert
        managers={[]}
        bookkeepers={[]}
        clientId={null}
        onEdit={() => {}}
        onPriceChange={() => {}}
        onToggleReconAccount={onToggleReconAccount}
      />,
    )
    expandSection('quote')
    fireEvent.click(screen.getByTestId('breakdown-toggle-account_reconciliations'))
    // The excluded account renders struck-through and unchecked; including
    // it again reports included=true.
    const breakdown = screen.getByTestId('breakdown-account_reconciliations')
    const excludedToggle = screen.getByTestId('factor-toggle-Chase Savings · 1005')
    expect(excludedToggle).toHaveAttribute('aria-checked', 'false')
    expect(within(breakdown).getByText('Chase Savings · 1005')).toHaveClass('line-through')
    const includedToggle = screen.getByTestId('factor-toggle-Chase Checking · 4411')
    expect(includedToggle).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(includedToggle)
    expect(onToggleReconAccount).toHaveBeenCalledWith('Chase Checking · 4411', false)
    fireEvent.click(excludedToggle)
    expect(onToggleReconAccount).toHaveBeenCalledWith('Chase Savings · 1005', true)
  })

  it('bank feed management gets its own account breakdown (flat rate, no count math)', () => {
    renderReview({ answers: FIVE_ACCOUNTS, quote: ESTIMATE_QUOTE })
    expandSection('quote')
    expect(screen.queryByTestId('estimate-math-bank_feed_management')).toBeNull()
    fireEvent.click(screen.getByTestId('breakdown-toggle-bank_feed_management'))
    const breakdown = screen.getByTestId('breakdown-bank_feed_management')
    expect(breakdown.querySelectorAll('[data-testid="breakdown-account"]')).toHaveLength(5)
  })
})

/** L4 (G9, 10_06 01:21:18): "this annual report that's $225 per year - do I
 *  divide that by 12 or do I just say this report's due in January? Let's
 *  just include this on the January invoice… I should be able to click the
 *  drop down here." */
describe('annual_line_assigned_to_january (L4/G9, M3 billing grid)', () => {
  const ANNUAL_REPORT_QUOTE: Quote = {
    billingCycle: 1,
    lines: [
      { service_key: 'bank_feed_management', product_name: 'Bank Feed Management', unit_price: 100, quantity: 1, amount: 100, bucket: 'monthly', unpriced: false },
      { service_key: 'specialty_report_1', product_name: 'Oregon Special Report', unit_price: 225, quantity: 1, amount: 225, bucket: 'annual', unpriced: false },
    ],
    totals: {
      totalMonthly: 100,
      totalQuarterly: 0,
      annualExcludingFebruaryBilled: 225,
      totalPayrollMonthly: 0,
      totalFebruaryBilledAnnual: 0,
      totalOneTime: 0,
      effectiveMonthly: 100,
    },
  }

  function renderAnnual(answers: WizardAnswers, onLineBilling: (k: string, p: Partial<import('@/shared/lib/line-billing').LineBillingConfig>) => void) {
    return render(
      <ReviewScreen
        intakeId={1}
        answers={answers}
        quote={ANNUAL_REPORT_QUOTE}
        status="draft"
        canConvert={false}
        managers={[]}
        bookkeepers={[]}
        clientId={null}
        onEdit={() => {}}
        onPriceChange={() => {}}
        onLineBilling={onLineBilling}
      />,
    )
  }

  it('every line carries the M3 billing grid; the annual line defaults to annual billing with the month select', () => {
    const onLineBilling = vi.fn()
    renderAnnual({ legalName: 'Annual Co', engagementType: 'bookkeeping' } as WizardAnswers, onLineBilling)
    expandSection('quote')
    // The annual report: calc annual, bill annually, no month assigned yet.
    expect(screen.getByTestId('calc-freq-specialty_report_1')).toHaveAttribute('data-value', 'annual')
    expect(screen.getByTestId('bill-freq-specialty_report_1')).toHaveAttribute('data-value', 'annual')
    const select = screen.getByTestId('bill-month-specialty_report_1')
    expect(select).toHaveAttribute('data-value', '')
    expect(screen.queryByTestId('bill-month-badge-specialty_report_1')).toBeNull()
    // The monthly line's grid defaults to monthly billing (day-of-month, not a month select).
    expect(screen.getByTestId('bill-freq-bank_feed_management')).toHaveAttribute('data-value', 'monthly')
    expect(screen.getByTestId('bill-day-bank_feed_management')).toBeInTheDocument()
    expect(screen.queryByTestId('bill-month-bank_feed_management')).toBeNull()

    fireEvent.change(select, { target: { value: '1' } })
    expect(onLineBilling).toHaveBeenCalledWith('specialty_report_1', { billMonth: 1 })
  })

  it('an assigned line reads "billed each January" with the month selected', () => {
    renderAnnual(
      { legalName: 'Annual Co', engagementType: 'bookkeeping', billingMonths: { specialty_report_1: 1 } } as WizardAnswers,
      () => {},
    )
    expandSection('quote')
    expect(screen.getByTestId('bill-month-badge-specialty_report_1')).toHaveTextContent('billed each January')
    expect(screen.getByTestId('bill-month-specialty_report_1')).toHaveAttribute('data-value', '1')
  })

  it('the 1099s default to February but the month is selectable (01:23:41)', () => {
    const onLineBilling = vi.fn()
    render(
      <ReviewScreen
        intakeId={1}
        answers={FIVE_ACCOUNTS}
        quote={ESTIMATE_QUOTE}
        status="draft"
        canConvert={false}
        managers={[]}
        bookkeepers={[]}
        clientId={null}
        onEdit={() => {}}
        onPriceChange={() => {}}
        onLineBilling={onLineBilling}
      />,
    )
    expandSection('quote')
    // Unassigned: the §6.5 February badge and the drop-down preselects it.
    expect(screen.getByTestId('bill-month-badge-1099_collection')).toHaveTextContent('billed each February')
    expect(screen.getByTestId('bill-month-1099_collection')).toHaveAttribute('data-value', '2')
    // Placeholder + the twelve months.
    fireEvent.click(screen.getByTestId('bill-month-1099_collection'))
    const options = Array.from(document.querySelectorAll('[role="option"]'))
    expect(options).toHaveLength(13)
    // Moving it to January writes the billing-model patch.
    fireEvent.change(screen.getByTestId('bill-month-1099_collection'), { target: { value: '1' } })
    expect(onLineBilling).toHaveBeenCalledWith('1099_collection', { billMonth: 1 })
  })

  it('edits the canonical estimated 1099 filing count from the annual section', () => {
    const onCustomWork = vi.fn()
    renderReview({
      answers: { ...FIVE_ACCOUNTS, estimated1099Count: 5 },
      quote: ESTIMATE_QUOTE,
      onPriceChange: () => {},
      onCustomWork,
    })
    expandSection('quote')
    expect(screen.getByTestId('estimated-filings')).toHaveTextContent('Estimated 1099 filings: 5')
    fireEvent.click(screen.getByTestId('edit-estimated-filings'))
    fireEvent.change(screen.getByTestId('estimated-filings-input'), { target: { value: '25' } })
    fireEvent.click(screen.getByTestId('save-estimated-filings'))
    expect(onCustomWork).toHaveBeenCalledWith({ estimated1099Count: 25 })
  })
})
describe('estimate_buckets_match_schedule (V6)', () => {
  const schedule: NonNullable<WizardAnswers['routineSchedule']> = {
    categorize_transactions: { bucket: 'weekly', order: 0, weekdays: [5], everyNWeeks: 1 },
    reconcile_accounts: { bucket: 'weekly', order: 1, weekdays: [5], everyNWeeks: 1 },
    send_reports: { bucket: 'quarterly', order: 0, daysAfterPeriodEnd: 10 },
    'record-bills': { bucket: 'daily', order: 0, weekdays: [1, 2, 3, 4, 5] },
  }

  it('recurring lines group into the routine buckets from the committed schedule', () => {
    renderReview({
      answers: { ...FIVE_ACCOUNTS, routineSchedule: schedule },
      quote: ESTIMATE_QUOTE,
    })
    expandSection('quote')
    // Schedule-driven buckets: bills daily, feed + recon weekly, reporting quarterly.
    expect(screen.getByTestId('estimate-bucket-daily')).toHaveTextContent('Record Bills')
    const weekly = screen.getByTestId('estimate-bucket-weekly')
    expect(weekly).toHaveClass('bg-status-on-track-bg/30')
    expect(screen.getByTestId('estimate-recurring').children).toHaveLength(4)
    expect(weekly).toHaveTextContent('Bank Feed Management')
    expect(weekly).toHaveTextContent('Account Reconciliations')
    expect(screen.getByTestId('estimate-bucket-total-weekly')).toHaveTextContent('$225/mo')
    const quarterly = screen.getByTestId('estimate-bucket-quarterly')
    expect(quarterly).toHaveTextContent('Monthly Reporting (close by the 10th)')
    // No schedule entry for payroll-handling: the filings fall back to their
    // engine bucket (quarterly), with the ÷ 3 math visible.
    expect(quarterly).toHaveTextContent('Payroll Quarterly Filings')
    expect(screen.getByTestId('estimate-math-payroll_quarterly_filings')).toHaveTextContent(
      '$45/quarter',
    )
    // 1099 collection is February-billed: annual bucket, off the monthly rate.
    expect(screen.getByTestId('estimate-bucket-annual')).toHaveTextContent('billed each February')
    expect(screen.getByTestId('estimate-math-1099_collection')).toHaveTextContent('$50/year · billed each February')
    // Nothing lands in the monthly bucket under this schedule.
    expect(screen.queryByTestId('estimate-bucket-monthly')).toBeNull()
  })

  it('without a committed schedule the engine buckets drive the grouping', () => {
    renderReview({ answers: FIVE_ACCOUNTS, quote: ESTIMATE_QUOTE })
    expandSection('quote')
    const monthly = screen.getByTestId('estimate-bucket-monthly')
    expect(monthly).toHaveTextContent('Bank Feed Management')
    expect(monthly).toHaveTextContent('Account Reconciliations')
    expect(monthly).toHaveTextContent('Monthly Reporting (close by the 10th)')
    expect(monthly).toHaveTextContent('Record Bills')
    expect(screen.getByTestId('estimate-bucket-total-monthly')).toHaveTextContent('$300/mo')
  })
})

describe('one_time_fees_separate_from_recurring (V7)', () => {
  it('QBO setup, missed filings, and the retro cleanup list separately, split by period', () => {
    renderReview({ answers: FIVE_ACCOUNTS, quote: ESTIMATE_QUOTE })
    expandSection('quote')
    // K6 (D5/D7): one-time fees up top hold QBO setup only - missed filings
    // and the cleanup moved to the retro block at the bottom.
    const oneTime = screen.getByTestId('estimate-one-time')
    expect(oneTime).toHaveTextContent('One-time fees')
    expect(oneTime).not.toHaveTextContent('Missed past filings')
    expect(screen.getByTestId('one-time-qbo_setup')).toHaveTextContent('$150')
    const retroBlock = screen.getByTestId('estimate-retro')
    expect(retroBlock).toHaveTextContent('Retroactive cleanup')
    expect(screen.getByTestId('retro-specialty_report_1_retro')).toHaveTextContent('$3,600')
    // L4 (G5): the cleanup is compartmentalized per year - each period its
    // own priced line with its months x rate math.
    const retro2025 = screen.getByTestId('retro-retroactive_bookkeeping_2025')
    expect(retro2025).toHaveTextContent('2025 cleanup')
    expect(retro2025).toHaveTextContent('$350')
    expect(retro2025).toHaveTextContent('1 month × $350/mo')
    const retro2026 = screen.getByTestId('retro-retroactive_bookkeeping_2026')
    expect(retro2026).toHaveTextContent('2026 cleanup')
    expect(retro2026).toHaveTextContent('$2,100')
    expect(retro2026).toHaveTextContent('6 months × $350/mo')
    // The block total reads the whole retro block (cleanup + missed filings).
    expect(screen.getByTestId('retro-total')).toHaveTextContent('$6,050')
    // No double counting: the priced retro line never appears in recurring,
    // and no recurring bucket names one-time money.
    expect(screen.getByTestId('estimate-recurring')).not.toHaveTextContent('Retroactive')
    expect(screen.getByTestId('estimate-recurring')).not.toHaveTextContent('QBO Setup')
    // The effective monthly header excludes one-time money.
    expect(screen.getByTestId('quote-total')).toHaveTextContent('$315')
  })

  it('itemizes discounted retro services and reconciles every period split to the cent', () => {
    const quote = calculateQuote({
      services: [
        { key: 'bank_feed_management' },
        { key: 'account_reconciliations', quantity: 5 },
        { key: 'payroll_quarterly_filings' },
        { key: '1099_collection' },
        { key: 'retroactive_bookkeeping' },
      ],
      retroactive: { startDate: '2025-01-01', currentMonth: { year: 2026, month: 1 } },
      retroDiscountPercent: 20,
    })
    renderReview({ answers: { ...FIVE_ACCOUNTS, estimated1099Count: 5 }, quote })
    expandSection('quote')
    expect(screen.getByTestId('retro-total')).toHaveTextContent('$2,304')
    const components = screen.getByTestId('retro-components-retroactive_bookkeeping_2025')
    expect(components).toHaveTextContent('Bank Feed Management')
    expect(components).toHaveTextContent('Account Reconciliations')
    expect(components).toHaveTextContent('5 × $25/mo')
    expect(components).not.toHaveTextContent('1099 Collection')
    const yearlyRows = [...components.querySelectorAll('[data-amount]')]
    expect(yearlyRows.reduce((sum, row) => sum + Number(row.getAttribute('data-amount')), 0)).toBe(2304)

    fireEvent.click(screen.getByTestId('retro-split-quarter'))
    const quarterlyRows = [...screen.getByTestId('estimate-retro').querySelectorAll('[data-amount]')]
    expect(quarterlyRows).toHaveLength(12)
    expect(quarterlyRows.reduce((sum, row) => sum + Number(row.getAttribute('data-amount')), 0)).toBe(2304)
  })

  function retroSelectionQuote(excluded: string[] = [], flatPrice?: number) {
    return calculateQuote({
      services: [
        { key: 'bank_feed_management' },
        { key: 'quickbooks_plus' },
        { key: 'retroactive_bookkeeping' },
      ],
      retroactive: {
        startDate: '2025-01-01',
        currentMonth: { year: 2026, month: 1 },
        excludedServiceKeys: excluded,
      },
      retroDiscountPercent: 20,
      ...(flatPrice != null ? { servicePrices: { retroactive_bookkeeping: flatPrice } } : {}),
    })
  }

  it('selects cleanup services once and filters both year and quarter views', () => {
    const onCustomWork = vi.fn()
    renderReview({
      answers: { ...FIVE_ACCOUNTS, retroExcludedServiceKeys: ['quickbooks_plus'] },
      quote: retroSelectionQuote(['quickbooks_plus']),
      onPriceChange: () => {},
      onCustomWork,
    })
    expandSection('quote')
    expect(screen.getByTestId('retro-total')).toHaveTextContent('$960')
    fireEvent.click(screen.getByTestId('retro-services-toggle'))
    expect(screen.getByTestId('retro-service-summary')).toHaveTextContent('1 of 2 services included')
    const quickbooks = screen.getByRole('checkbox', { name: 'Include QuickBooks Plus (pass-through) in retroactive cleanup' })
    expect(quickbooks).not.toBeChecked()
    fireEvent.click(quickbooks)
    expect(onCustomWork).toHaveBeenCalledWith({ retroExcludedServiceKeys: [] })

    const yearly = screen.getByTestId('retro-components-retroactive_bookkeeping_2025')
    expect(yearly).toHaveTextContent('Bank Feed Management')
    expect(yearly).not.toHaveTextContent('QuickBooks Plus')
    fireEvent.click(screen.getByTestId('retro-split-quarter'))
    for (const list of screen.getAllByTestId(/^retro-components-/)) {
      expect(list).toHaveTextContent('Bank Feed Management')
      expect(list).not.toHaveTextContent('QuickBooks Plus')
    }
  })

  it('keeps one cleanup service selected and does not edit scope behind a flat override', () => {
    const first = renderReview({
      answers: { ...FIVE_ACCOUNTS, retroExcludedServiceKeys: ['quickbooks_plus'] },
      quote: retroSelectionQuote(['quickbooks_plus']),
      onPriceChange: () => {},
      onCustomWork: () => {},
    })
    fireEvent.click(screen.getByTestId('retro-services-toggle'))
    expect(screen.getByRole('checkbox', { name: 'Include Bank Feed Management in retroactive cleanup' })).toBeDisabled()
    expect(screen.getByText('At least one cleanup service must stay included.')).toBeInTheDocument()
    first.unmount()

    renderReview({
      answers: FIVE_ACCOUNTS,
      quote: retroSelectionQuote([], 500),
      onPriceChange: () => {},
      onCustomWork: () => {},
    })
    fireEvent.click(screen.getByTestId('retro-services-toggle'))
    expect(screen.getByRole('checkbox', { name: 'Include QuickBooks Plus (pass-through) in retroactive cleanup' })).toBeDisabled()
    expect(screen.getByText('Reset the flat cleanup price before changing included services.')).toBeInTheDocument()
  })

  it('uses actual active account-months in year and quarter cleanup details', () => {
    const quote = calculateQuote({
      services: [{ key: 'account_reconciliations', quantity: 2 }, { key: 'retroactive_bookkeeping' }],
      retroDiscountPercent: 20,
      retroactive: {
        startDate: '2025-01-01',
        currentMonth: { year: 2026, month: 1 },
        accounts: [
          { label: 'Chase Checking · 1111', account_type: 'checking', statement_day: 31 },
          { label: 'Chase Checking · 2222', account_type: 'checking', statement_day: 31, open_date: '2025-12-15' },
        ],
      },
    })
    renderReview({
      answers: {
        legalName: 'Lifecycle Co',
        engagementType: 'bookkeeping',
        checkingAccounts: [
          { name: 'Chase Checking · 1111', accountType: 'checking', proofCategory: 'statement', institution: 'Chase', last4: '1111' },
          { name: 'Chase Checking · 2222', accountType: 'checking', proofCategory: 'statement', institution: 'Chase', last4: '2222', openDate: '2025-12-15' },
        ],
      } as WizardAnswers,
      quote,
    })
    expandSection('quote')
    expect(screen.getByTestId('retro-total')).toHaveTextContent('$260')
    expect(screen.getByTestId('retro-retroactive_bookkeeping_2025')).toHaveTextContent('13 active account-months')
    fireEvent.click(screen.getByTestId('retro-split-quarter'))
    expect(screen.getByTestId('retro-retroactive_bookkeeping_2025 Q1')).toHaveTextContent('$60')
    expect(screen.getByTestId('retro-retroactive_bookkeeping_2025 Q4')).toHaveTextContent('$80')
  })

  it('an unpriced one-time service stays flagged, not guessed', () => {
    const quote: Quote = {
      ...DISCOUNT_QUOTE,
      lines: [
        ...DISCOUNT_QUOTE.lines,
        { service_key: 'retroactive_bookkeeping', product_name: 'Retroactive Bookkeeping', unit_price: null, quantity: 1, amount: null, bucket: 'one_time', unpriced: true },
      ],
    }
    renderReview({ quote })
    expandSection('quote')
    const row = screen.getByTestId('one-time-retroactive_bookkeeping')
    expect(row).toHaveTextContent('quoted at review')
  })
})

describe('internal notes retain their complete multiline content', () => {
  it('renders every line left aligned in Recurring and notes', () => {
    renderReview({
      answers: {
        legalName: 'Notes Co',
        engagementType: 'bookkeeping',
        internalNotes: 'First line of context\nSecond line of context\n• Third line action item',
      },
      quote: null,
    })
    const recurring = screen.getByTestId('review-section-recurring')
    expect(recurring).toHaveTextContent('First line of context')
    expect(recurring).toHaveTextContent('Second line of context')
    expect(recurring).toHaveTextContent('Third line action item')
    expect(recurring.querySelector('dd')).toHaveClass('sm:text-left')
  })
})

describe('ReviewScreen quote email + plain amounts', () => {
  it('renders plain amounts when no line is discounted', () => {
    renderReview({
      quote: { ...DISCOUNT_QUOTE, lines: DISCOUNT_QUOTE.lines.map((l) => ({ ...l, discount: 0 })) },
    })
    expandSection('quote')
    expect(screen.getByTestId('review-quote')).toHaveTextContent('Bank Feed Management')
    const row = screen.getByText('Bank Feed Management').closest('li')!
    expect(row.querySelector('.line-through')).toBeNull()
  })

  it('opens the compose dialog prefilled with the rendered default and sends the edited copy (L4/K1)', async () => {
    const user = (await import('@testing-library/user-event')).default.setup()
    sendIntakeQuoteEmailAction.mockClear()
    previewIntakeQuoteEmailAction.mockClear()
    render(
      <ReviewScreen
        intakeId={7}
        answers={{ legalName: 'Mail Co', engagementType: 'bookkeeping' }}
        quote={DISCOUNT_QUOTE}
        status="pending_review"
        canConvert
        managers={[]}
        bookkeepers={[]}
        clientId={null}
        onEdit={() => {}}
      />,
    )
    await user.click(screen.getByTestId('email-proposal'))
    // The dialog prefills from the preview action - the fully rendered
    // default letter, nothing sent yet.
    expect(await screen.findByTestId('quote-compose-dialog')).toBeInTheDocument()
    expect(previewIntakeQuoteEmailAction).toHaveBeenCalledWith(7)
    expect(screen.getByTestId('quote-compose-to')).toHaveTextContent('wren@fernfeather.shop')
    expect(screen.getByTestId('quote-compose-subject')).toHaveValue('Your FirmOS proposal is ready')
    expect(screen.getByTestId('quote-compose-body')).toHaveValue(
      'Hi Wren,\n\nYour proposal is ready.\n\nTalk soon,\nThe FirmOS team',
    )
    expect(sendIntakeQuoteEmailAction).not.toHaveBeenCalled()

    // Per-send edit, then submit - the edited copy is what sends.
    fireEvent.change(screen.getByTestId('quote-compose-body'), { target: { value: 'Hi Wren - one-off edit.' } })
    await user.click(screen.getByTestId('quote-compose-send'))
    await waitFor(() =>
      expect(sendIntakeQuoteEmailAction).toHaveBeenCalledWith(7, {
        subject: 'Your FirmOS proposal is ready',
        body: 'Hi Wren - one-off edit.',
      }),
    )
    // After the first send the button reads Resend (D8).
    await waitFor(() => expect(screen.getByTestId('email-proposal')).toHaveTextContent('Resend proposal'))
  })

  it('hides Email proposal from read-only reviewers', () => {
    renderReview()
    expect(screen.queryByTestId('email-proposal')).not.toBeInTheDocument()
  })
})

/** L6 (I3, 10_06 00:58:22): "we're not going to commit to a day of the
 *  week schedule until the estimate is accepted." Conversion stays gated
 *  until a manager marks the estimate accepted. */
describe('day_commitment_blocked_before_acceptance (L6/I3)', () => {
  it('pending_review: convert is disabled behind the acceptance gate', () => {
    renderReview({ status: 'pending_review', canConvert: true, quote: DISCOUNT_QUOTE })
    expect(screen.getByTestId('accept-estimate')).toBeInTheDocument()
    expect(screen.getByTestId('convert-button')).toBeDisabled()
    expect(screen.getByTestId('convert-gated-hint')).toHaveTextContent('accepts the estimate')
  })

  it('accepting marks the estimate through the action', async () => {
    const user = (await import('@testing-library/user-event')).default.setup()
    const { acceptIntakeEstimate } = await import('@/server/actions/intake')
    renderReview({ status: 'pending_review', canConvert: true, quote: DISCOUNT_QUOTE })
    await user.click(screen.getByTestId('accept-estimate'))
    expect(acceptIntakeEstimate).toHaveBeenCalledWith(1)
  })

  it('accepted: the badge shows and convert unlocks', () => {
    renderReview({ status: 'accepted', canConvert: true, quote: DISCOUNT_QUOTE })
    expect(screen.getByTestId('accepted-badge')).toHaveTextContent('Estimate accepted')
    expect(screen.getByTestId('convert-button')).toBeEnabled()
    expect(screen.queryByTestId('accept-estimate')).toBeNull()
  })

  it('previews the supplied agreement from the accepted snapshot without sending it', async () => {
    const user = (await import('@testing-library/user-event')).default.setup()
    renderReview({
      status: 'accepted',
      canConvert: true,
      acceptedEstimateSnapshot: {
        version: 1,
        acceptedAt: '2026-10-28T23:00:00.000Z',
        answers: { legalName: 'Agreement Co', engagementType: 'bookkeeping' },
        quote: DISCOUNT_QUOTE,
      },
      agreementTemplate: {
        firmName: 'Blue Ledger Books',
        body: 'Approved agreement for {{clientName}} with {{firmName}}.',
      },
    })
    await user.click(screen.getByTestId('preview-agreement'))
    expect(await screen.findByTestId('engagement-agreement-dialog')).toBeInTheDocument()
    expect(screen.getByTestId('engagement-agreement-body')).toHaveTextContent(
      'Approved agreement for Agreement Co with Blue Ledger Books.',
    )
    expect(screen.getByTestId('download-agreement')).toBeInTheDocument()
    expect(screen.queryByTestId('send-agreement')).not.toBeInTheDocument()
  })

  it('non-managers see neither gate control', () => {
    renderReview({ status: 'pending_review', canConvert: false, quote: DISCOUNT_QUOTE })
    expect(screen.queryByTestId('accept-estimate')).toBeNull()
    expect(screen.queryByTestId('convert-button')).toBeNull()
  })
})

describe('ReviewScreen I1 answer rendering', () => {
  it('shows custom Other text verbatim, the CPA card, the referral who, and no catch-up row', () => {
    render(
      <ReviewScreen
        intakeId={1}
        answers={{
          legalName: 'Custom Co',
          engagementType: 'bookkeeping',
          contacts: [{ firstName: 'Wren', lastName: 'Okafor', isPrimary: true }],
          taxStructure: 'Other',
          customAnswers: { 'tax-structure': 'Series LLC taxed as a trust' },
          hasCpa: true,
          cpaName: 'Cascade Tax Group',
          referralSource: 'CPA referral',
          referralWho: 'Carlos at Cascade',
          bookkeepingStartDate: '2026-01-05',
        }}
        quote={null}
        status="draft"
        canConvert={false}
        managers={[]}
        bookkeepers={[]}
        clientId={null}
        onEdit={() => {}}
      />,
    )
    // The typed custom text renders verbatim, never the bare "Other".
    expandSection('entity')
    expect(screen.getByText('Series LLC taxed as a trust')).toBeInTheDocument()
    // The CPA card folds name into the yes/no row (J1/C4: linked-vs-new state).
    expect(screen.getByText('Yes · Cascade Tax Group · new contact')).toBeInTheDocument()
    // Referral folds in who to thank.
    expect(screen.getByText('CPA referral · Carlos at Cascade')).toBeInTheDocument()
    // The text-entry date renders as a real date label…
    expandSection('starting')
    expect(screen.getByText('Jan 5, 2026')).toBeInTheDocument()
    // …and the removed catch-up screen has no row anywhere.
    expect(screen.queryByText(/catch-up date/i)).toBeNull()
  })
})

describe('ReviewScreen closeout rows (N2 + A45 + A41/E1-E3)', () => {
  it('shows the renamed books-start row, the established date, and both money-behavior answers with their notes', () => {
    render(
      <ReviewScreen
        intakeId={1}
        answers={{
          legalName: 'Closeout Co',
          engagementType: 'bookkeeping',
          contacts: [{ firstName: 'Wren', lastName: 'Okafor', isPrimary: true }],
          taxStructure: 'LLC',
          llcSubclass: 'llc_sml',
          hasCpa: false,
          bookkeepingStartDate: '2026-01-05',
          businessEstablishedDate: '2019-03-01',
          depositsNonBusiness: true,
          personalOnBusiness: false,
          personalCardForBusiness: true,
          behaviorNotes: {
            'deposits-non-business': 'Owner covers a bill from his personal account some months',
            'personal-card': 'The Amex picks up supplies',
          },
        }}
        quote={null}
        status="draft"
        canConvert={false}
        managers={[]}
        bookkeepers={[]}
        clientId={null}
        onEdit={() => {}}
      />,
    )
    // N2 (meeting #3): the row's label is the renamed start question.
    expandSection('starting')
    expect(screen.getByText('When would you like your bookkeeping to start?')).toBeInTheDocument()
    expect(screen.getByText('Jan 5, 2026')).toBeInTheDocument()
    // A45: the established date is its own row beside it.
    expect(screen.getByText('When was the business established?')).toBeInTheDocument()
    expect(screen.getByText('Mar 1, 2019')).toBeInTheDocument()
    // A41: both money-behavior cards carry review rows.
    expandSection('income')
    expect(screen.getByText("Do they ever deposit anything that isn't business income?")).toBeInTheDocument()
    expect(screen.getByText('Do they ever pay for non-business things on business accounts?')).toBeInTheDocument()
    // The personal-card row (B18) still renders its own answer.
    expect(screen.getByText('Do they pay for business expenses outside the business?')).toBeInTheDocument()
    // J2 (E1-E3): the mandatory notes render on the yes rows.
    expect(screen.getByText('Yes · Owner covers a bill from his personal account some months')).toBeInTheDocument()
    expect(screen.getByText('Yes · The Amex picks up supplies')).toBeInTheDocument()
  })

  it('notes_render_on_review (K1, C9 - 09_30 00:25:18): the typed note itself shows, not a placeholder', () => {
    render(
      <ReviewScreen
        intakeId={1}
        answers={{
          legalName: 'Noted Co',
          engagementType: 'bookkeeping',
          internalNotes: 'Referred by Cascade Tax Group. Wants close by the 10th.',
        }}
        quote={null}
        status="draft"
        canConvert={false}
        managers={[]}
        bookkeepers={[]}
        clientId={null}
        onEdit={() => {}}
      />,
    )
    expandSection('recurring')
    expect(screen.getByText('Referred by Cascade Tax Group. Wants close by the 10th.')).toBeInTheDocument()
    expect(screen.queryByText('Notes on file')).not.toBeInTheDocument()
  })

  it('hides the established-date row when the optional answer was skipped', () => {
    render(
      <ReviewScreen
        intakeId={1}
        answers={{
          legalName: 'Skipped Co',
          engagementType: 'bookkeeping',
          contacts: [{ firstName: 'Wren', isPrimary: true }],
          taxStructure: 'LLC',
          llcSubclass: 'llc_sml',
          hasCpa: false,
          bookkeepingStartDate: '2026-01-05',
        }}
        quote={null}
        status="draft"
        canConvert={false}
        managers={[]}
        bookkeepers={[]}
        clientId={null}
        onEdit={() => {}}
      />,
    )
    expandSection('starting')
    expect(screen.queryByText('When was the business established?')).toBeNull()
    expect(screen.getByText('When would you like your bookkeeping to start?')).toBeInTheDocument()
  })
})

describe('ReviewScreen I2 entity rendering', () => {
  it('shows the LLC subclass on the tax-structure row and the payroll auto-flag row', () => {
    render(
      <ReviewScreen
        intakeId={1}
        answers={{
          legalName: 'Subclass Co',
          engagementType: 'bookkeeping',
          contacts: [{ firstName: 'Wren', lastName: 'Okafor', isPrimary: true }],
          taxStructure: 'LLC',
          llcSubclass: 'llc_scorp',
          hasCpa: false,
          payrollProvider: 'Gusto',
          payrollFrequency: 'biweekly',
        }}
        quote={null}
        status="draft"
        canConvert={false}
        managers={[]}
        bookkeepers={[]}
        clientId={null}
        onEdit={() => {}}
      />,
    )
    // "LLC · taxed as S Corp" - the subclass folds into the one row.
    expandSection('entity')
    expect(screen.getByText('LLC · taxed as S Corp')).toBeInTheDocument()
    // The payroll row shows the derived auto-flag even with no stored answer.
    expandSection('income')
    expect(screen.getByText('Yes · officers must be on payroll')).toBeInTheDocument()
    expect(screen.getByText('Gusto')).toBeInTheDocument()
    expect(screen.getByText('Every two weeks')).toBeInTheDocument()
  })

  it('a single-member LLC reads "LLC · single-member"', () => {
    render(
      <ReviewScreen
        intakeId={1}
        answers={{
          legalName: 'SMLLC Co',
          engagementType: 'bookkeeping',
          contacts: [{ firstName: 'Wren', lastName: 'Okafor', isPrimary: true }],
          taxStructure: 'LLC',
          llcSubclass: 'llc_sml',
          hasCpa: false,
          hasPayroll: false,
        }}
        quote={null}
        status="draft"
        canConvert={false}
        managers={[]}
        bookkeepers={[]}
        clientId={null}
        onEdit={() => {}}
      />,
    )
    expandSection('entity')
    expect(screen.getByText('LLC · single-member')).toBeInTheDocument()
    // No auto-flag: the payroll row is a plain No.
    expandSection('income')
    expect(screen.queryByText(/officers must be on payroll/)).toBeNull()
  })
})

describe('I3 review: accounts grouped by type with institution + proof badges', () => {
  const accountsAnswers: WizardAnswers = {
    legalName: 'Grouped Accounts Co',
    engagementType: 'bookkeeping',
    checkingAccounts: [
      // J1 (D1/D2): money accounts carry the last-4 - the label is derived.
      { name: 'Chase Checking · 4411', accountType: 'checking', proofCategory: 'statement', institution: 'Chase', last4: '4411', grantLoginAccess: true },
    ],
    creditCardAccounts: [
      { name: 'Amex Gold', accountType: 'credit_card', proofCategory: 'statement', institution: 'Amex' },
    ],
    vehicleAssets: [
      { name: 'Transit van', accountType: 'vehicle', proofCategory: 'bill_of_sale', year: 2022, financed: 'financed' },
    ],
    otherAssets: [
      { name: 'Espresso machine', accountType: 'other_asset', assetType: 'equipment', proofCategory: 'owner_declared' },
    ],
    loanAccounts: [
      { name: 'Owner loan', accountType: 'loan', proofCategory: 'owner_declared', lender: 'Wren' },
      // J1 (D5): the financed vehicle's linked loan entry.
      { name: 'Transit van (vehicle loan)', accountType: 'vehicle_loan', proofCategory: 'statement', lender: 'Columbia', fromVehicle: 'Transit van' },
    ],
  }

  function renderAccounts(answers: WizardAnswers) {
    return render(
      <ReviewScreen
        intakeId={1}
        answers={answers}
        quote={null}
        status="draft"
        canConvert={false}
        managers={[]}
        bookkeepers={[]}
        clientId={null}
        onEdit={() => {}}
      />,
    )
  }

  it('groups the accounts under the balance chapter - J1 (D4): assets before loans; D2: the bank-type-last4 label', () => {
    renderAccounts(accountsAnswers)
    expandSection('balance')
    const section = screen.getByTestId('review-accounts')
    const groups = section.querySelectorAll('[data-testid="review-account-group"]')
    // M5 (E2, 10_10 00:39:19): GAAP order - current assets, long-term
    // assets, then the credit card leads CURRENT liabilities and the loans
    // close long-term liabilities.
    expect([...groups].map((g) => g.getAttribute('data-type'))).toEqual([
      'checking',
      'vehicle',
      'fixed_assets', // the equipment bucket maps to fixed assets
      'credit_card',
      'vehicle_loan',
      'loan',
    ])

    // D2: the checking account renders the bank -> type -> last4 label; the
    // institution badge is gone when the label already carries the bank.
    const checking = groups[0]
    expect(checking).toHaveTextContent('Chase Checking · 4411')
    expect(checking).not.toHaveTextContent('Statement · Chase')
    expect(checking).toHaveTextContent('Statement')
    expect(checking).toHaveTextContent('Online access')

    // The vehicle shows year + financed and the bill-of-sale badge.
    expect(groups[1]).toHaveTextContent('Transit van')
    expect(groups[1]).toHaveTextContent('2022 · Financed')
    expect(groups[1]).toHaveTextContent('Bill of sale')

    // Legacy rows (no last-4) keep the old name + institution badge; the
    // owner-declared loan carries its lender detail and badge.
    const legacyCard = groups[3]
    expect(legacyCard).toHaveTextContent('Amex Gold')
    expect(legacyCard).toHaveTextContent('Amex')
    const loan = groups[5]
    expect(loan).toHaveTextContent('Owner loan')
    expect(loan).toHaveTextContent('Wren')
    expect(loan).toHaveTextContent('Owner declared')
    // The linked vehicle-loan entry is badged.
    expect(groups[4]).toHaveTextContent('Transit van (vehicle loan)')
    expect(groups[4]).toHaveTextContent('Vehicle loan')
  })

  it('hides the balance chapter entirely when no accounts were entered', () => {
    renderAccounts({ legalName: 'No Accounts Co', engagementType: 'bookkeeping' })
    expect(screen.queryByTestId('review-accounts')).toBeNull()
    expect(screen.queryByText('Balance sheet')).toBeNull()
  })

  it('online access lists each tagged account in the balance-sheet summary', () => {
    renderAccounts(accountsAnswers)
    expandSection('balance')
    const summary = screen.getByTestId('online-access-summary')
    expect(summary).toHaveTextContent('Chase Checking · 4411')
    expect(screen.queryByTestId('review-section-access')).toBeNull()
    expect(screen.queryByText('1 of 3 with online access')).toBeNull()
  })
})

describe('custom_task_in_review_persists_to_catalog (K8, D4 closeout)', () => {
  it('adding a custom recurring task from the review estimate writes the catalog through onAddCustomTaskTitle', () => {
    const onAddCustomTaskTitle = vi.fn()
    const onCustomWork = vi.fn()
    render(
      <ReviewScreen
        intakeId={1}
        answers={{ legalName: 'Custom Co', engagementType: 'bookkeeping' } as WizardAnswers}
        quote={DISCOUNT_QUOTE}
        status="draft"
        canConvert
        managers={[]}
        bookkeepers={[]}
        clientId={null}
        onEdit={() => {}}
        onPriceChange={() => {}}
        onCustomWork={onCustomWork}
        onAddCustomTaskTitle={onAddCustomTaskTitle}
        customTaskCatalog={[{ id: 1, name: 'Weekly deposit review' }]}
      />,
    )
    // The custom-work adder rides the estimate block (all sections start open).
    fireEvent.click(screen.getByTestId('custom-work-open'))
    fireEvent.change(screen.getByTestId('custom-work-name'), { target: { value: 'Quarterly sales-tax prep' } })
    fireEvent.change(screen.getByTestId('custom-work-cadence'), { target: { value: 'quarterly' } })
    fireEvent.click(screen.getByTestId('custom-work-add'))

    // The title persists to the custom_task_templates catalog via the wizard's wiring.
    expect(onAddCustomTaskTitle).toHaveBeenCalledWith('Quarterly sales-tax prep')
    // And the rule lands in the answers patch.
    expect(onCustomWork).toHaveBeenCalledWith(
      expect.objectContaining({
        customRecurringRules: [expect.objectContaining({ title: 'Quarterly sales-tax prep', scheduleType: 'quarterly' })],
      }),
    )
  })
})

/** L6 (I1, 10_06 00:53:44): "every time I've done 450 on 10 stars I've
 *  been burnt" - the estimate price carries the workload figure beside it. */
describe('stars_appear_beside_estimate_price (L6/I1)', () => {
  it('the estimate header shows the average monthly stars next to the price', () => {
    const answers = {
      legalName: 'Stars Co',
      engagementType: 'bookkeeping',
      monthlyCloseTier: '10',
      bookkeepingFrequency: 'monthly',
      bookkeepingStartDate: '2026-01-01',
      recordDeposits: true,
      routineSchedule: { 'record-deposits': { bucket: 'weekly', order: 0, weekdays: [5] } },
    } as unknown as WizardAnswers
    renderReview({ answers, quote: DISCOUNT_QUOTE })
    const expected = averageMonthlyStars(
      deriveRoutineTasks(answers),
      answers.routineSchedule!,
      new Date().getFullYear(),
    )
    expect(expected).toBeGreaterThan(0)
    expect(screen.getByTestId('quote-stars')).toHaveTextContent(`≈ ${expected} ★/mo`)
    expect(screen.getByTestId('quote-total')).toHaveTextContent('$75')
  })

  it('no schedule committed -> no stars figure', () => {
    renderReview({ quote: DISCOUNT_QUOTE })
    expect(screen.getByTestId('quote-total')).toBeInTheDocument()
    expect(screen.queryByTestId('quote-stars')).toBeNull()
  })
})

/** M3 (10_10, the pricing engine core): "Billing frequency is different
 *  than frequency" (01:03:54) - the per-line grid, occurrence math, and
 *  the frequency-grouped totals. */
describe('M3: the billing grid and frequency totals (10_10 00:55:12-01:03:54)', () => {
  const WEEKLY_SCHEDULE: NonNullable<WizardAnswers['routineSchedule']> = {
    'record-bills': { bucket: 'weekly', order: 0, weekdays: [5], everyNWeeks: 1 },
  }

  it('calc_and_billing_frequency_are_independent - each select writes its own patch', () => {
    const onLineBilling = vi.fn()
    render(
      <ReviewScreen
        intakeId={1}
        answers={{ ...FIVE_ACCOUNTS, routineSchedule: WEEKLY_SCHEDULE }}
        quote={ESTIMATE_QUOTE}
        status="draft"
        canConvert={false}
        managers={[]}
        bookkeepers={[]}
        clientId={null}
        onEdit={() => {}}
        onPriceChange={() => {}}
        onLineBilling={onLineBilling}
      />,
    )
    expandSection('quote')
    // record_bills scheduled weekly: calc weekly (Fridays), billed monthly.
    expect(screen.getByTestId('calc-freq-record_bills')).toHaveAttribute('data-value', 'weekly')
    expect(screen.getByTestId('bill-freq-record_bills')).toHaveAttribute('data-value', 'monthly')
    expect(screen.getByTestId('calc-weekday-record_bills')).toHaveAttribute('data-value', '5')

    fireEvent.change(screen.getByTestId('calc-freq-record_bills'), { target: { value: 'monthly' } })
    expect(onLineBilling).toHaveBeenCalledWith('record_bills', { calcFrequency: 'monthly' })
    fireEvent.change(screen.getByTestId('bill-freq-record_bills'), { target: { value: 'quarterly' } })
    expect(onLineBilling).toHaveBeenCalledWith('record_bills', { billingFrequency: 'quarterly' })
    fireEvent.click(screen.getByTestId('flat-monthly-record_bills'))
    expect(onLineBilling).toHaveBeenCalledWith('record_bills', { flatMonthly: true })
  })

  it('occurrence math reads the current month\'s weekday count', () => {
    renderReview({
      answers: { ...FIVE_ACCOUNTS, routineSchedule: WEEKLY_SCHEDULE },
      quote: ESTIMATE_QUOTE,
      onPriceChange: () => {},
      onLineBilling: () => {},
    })
    expandSection('quote')
    const now = new Date()
    const fridays = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31]
      .filter((d) => d <= new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate())
      .filter((d) => new Date(now.getFullYear(), now.getMonth(), d).getDay() === 5).length
    expect(screen.getByTestId('occurrence-math-record_bills')).toHaveTextContent(`${fridays} Fridays × $25 this month`)
  })

  it('flat monthly pricing labels the amount per month without changing the weekly calculation', () => {
    renderReview({
      answers: {
        ...FIVE_ACCOUNTS,
        routineSchedule: WEEKLY_SCHEDULE,
        lineBilling: { record_bills: { flatMonthly: true } },
      },
      quote: ESTIMATE_QUOTE,
      onPriceChange: () => {},
      onLineBilling: () => {},
    })
    expandSection('quote')
    expect(screen.getByRole('spinbutton', { name: 'Price for Record Bills (per month)' })).toBeInTheDocument()
    expect(screen.getByTestId('calc-freq-record_bills')).toHaveAttribute('data-value', 'weekly')
  })

  it('totals_group_by_billing_frequency - weekly/monthly/quarterly/annual invoicing subtotals', () => {
    renderReview({
      answers: { ...FIVE_ACCOUNTS, routineSchedule: WEEKLY_SCHEDULE },
      quote: ESTIMATE_QUOTE,
      onPriceChange: () => {},
      onLineBilling: () => {},
    })
    expandSection('quote')
    const now = new Date()
    const fridays = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31]
      .filter((d) => d <= new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate())
      .filter((d) => new Date(now.getFullYear(), now.getMonth(), d).getDay() === 5).length
    // Monthly invoicing: bank feed 100 + recon 125 + reporting 50 + bills (Fridays × 25) + payroll filings (45/3) + retro? no.
    const monthly = 100 + 125 + 50 + fridays * 25 + 15
    expect(screen.getByTestId('billing-total-monthly')).toHaveTextContent('Monthly invoicing')
    expect(screen.getByTestId('billing-total-monthly')).toHaveTextContent(`$${monthly}`)
    // Annual invoicing: the 1099 collection ($50, billed February).
    expect(screen.getByTestId('billing-total-annual')).toHaveTextContent('$50/yr')
  })
})

/** M4 (10_10, 00:56:00): the 12-month billing calendar on the estimate. */
describe('M4: the Next-12-months panel (10_10 00:56:00)', () => {
  const PROJECTION_QUOTE: Quote = {
    billingCycle: 1,
    lines: [
      { service_key: 'bank_feed_management', product_name: 'Bank Feed Management', unit_price: 100, quantity: 1, amount: 100, bucket: 'monthly', unpriced: false },
      { service_key: 'record_bills', product_name: 'Record Bills', unit_price: 25, quantity: 1, amount: 25, bucket: 'monthly', unpriced: false },
      { service_key: '1099_collection', product_name: '1099 Collection', unit_price: 50, quantity: 1, amount: 50, bucket: 'annual', unpriced: false },
    ],
    totals: {
      totalMonthly: 125,
      totalQuarterly: 0,
      annualExcludingFebruaryBilled: 0,
      totalPayrollMonthly: 0,
      totalFebruaryBilledAnnual: 50,
      totalOneTime: 0,
      effectiveMonthly: 125,
    },
  }
  const SCHEDULE: NonNullable<WizardAnswers['routineSchedule']> = {
    'record-bills': { bucket: 'weekly', order: 0, weekdays: [5], everyNWeeks: 1 },
  }

  it('twelve month rows; the current month counts Fridays; the 1099 lands in February', () => {
    const now = new Date()
    const anchorId = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
    renderReview({
      answers: { ...FIVE_ACCOUNTS, routineSchedule: SCHEDULE },
      quote: PROJECTION_QUOTE,
      onPriceChange: () => {},
      onLineBilling: () => {},
    })
    expandSection('quote')
    const panel = screen.getByTestId('billing-projection')
    // 12 month rows.
    expect(within(panel).getAllByTestId(/^projection-toggle-/).length).toBe(12)
    // The anchor month totals Fridays x $25 + $100.
    const fridays = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31]
      .filter((d) => d <= new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate())
      .filter((d) => new Date(now.getFullYear(), now.getMonth(), d).getDay() === 5).length
    expect(screen.getByTestId(`projection-${anchorId}`)).toHaveTextContent(`$${100 + fridays * 25}`)
    // Expand the anchor month: the lines drill shows the occurrence amount.
    fireEvent.click(screen.getByTestId(`projection-toggle-${anchorId}`))
    expect(within(screen.getByTestId(`projection-lines-${anchorId}`)).getByText(/Record Bills/)).toBeInTheDocument()
    // The 1099's row is February (of the next year when anchor > Feb).
    const febYear = now.getMonth() + 1 <= 2 ? now.getFullYear() : now.getFullYear() + 1
    const feb = screen.getByTestId(`projection-${febYear}-02`)
    expect(feb).toHaveTextContent('$250')
  })

  it('own-invoice lines group with the marker and their own monthly total (01:12:43)', () => {
    const now = new Date()
    const anchorId = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
    renderReview({
      answers: {
        ...FIVE_ACCOUNTS,
        routineSchedule: SCHEDULE,
        lineBilling: { record_bills: { ownInvoice: true } },
      } as unknown as WizardAnswers,
      quote: PROJECTION_QUOTE,
      onPriceChange: () => {},
      onLineBilling: () => {},
    })
    expandSection('quote')
    const row = screen.getByTestId(`projection-${anchorId}`)
    expect(row).toHaveTextContent('own invoice')
    fireEvent.click(screen.getByTestId(`projection-toggle-${anchorId}`))
    expect(within(screen.getByTestId(`projection-lines-${anchorId}`)).getAllByText('own invoice').length).toBeGreaterThan(0)
  })
})
