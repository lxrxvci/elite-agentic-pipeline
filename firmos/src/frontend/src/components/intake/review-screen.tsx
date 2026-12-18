'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { AlertTriangle, ArrowRight, Check, CheckCircle2, ChevronDown, Mail, Pencil } from 'lucide-react'
import { toast } from 'sonner'
import type { Quote } from '@firmos/domain'

import { Button } from '@/components/ui/button'
import { MaskedValue } from '@/components/ui/masked-value'
import { NativeSelect } from '@/components/ui/native-select'
import { acceptIntakeEstimate, checkDuplicates, submitIntakeForReview } from '@/server/actions/intake'
import type { DuplicateCandidate, IntakeAccountInput } from '@/server/intake'
import { monthLabel } from '@/shared/lib/date-display'
import { maskTaxId } from '@/shared/lib/mask'
import { equitySeedPlan } from '@/shared/lib/account-types'
import {
  occurrenceMathLabel,
  type BillingFrequency,
  type CalcFrequency,
  type LineBillingConfig,
} from '@/shared/lib/line-billing'
import { accountLabel, normalizeLast4 } from '@/shared/lib/account-label'
import { ROUTINE_BUCKET_LABELS } from '@/shared/lib/routine-schedule'
import { cn } from '@/shared/lib/utils'
import { CustomWorkAdder } from './custom-work'
import { EngagementAgreementDialog } from './engagement-agreement'
import type { AcceptedEstimateSnapshot, AgreementTemplate } from '@/shared/lib/engagement'

import { ConvertDialog, type StaffOption } from './convert-dialog'
import { formatMoney } from './format'
import { dateTextLabel } from './date-text'
import { noteLabel } from './notes-rail'
import { PriceEditControl } from './price-edit'
import { QuoteEmailCompose } from './quote-email-compose'
import { QuoteTemplateButton } from './quote-template-button'
import {
  billingTotalsFor,
  BREAKDOWN_ACCOUNTS,
  buildBillingProjection,
  buildBucketedEstimate,
  lineCycleLabel,
  projectionMonthLabel,
  quoteLineNet,
  type EstimateLine,
} from './review-estimate'
import {
  ACCOUNT_TYPE_LABELS,
  allAccounts,
  ASSET_TYPE_LABELS,
  deriveRoutineTasks,
  PROOF_CATEGORY_LABELS,
  statementAccountRefs,
  visibleChapters,
  visibleQuestions,
  type ChapterDef,
  type QuestionDef,
  type WizardAnswers,
} from './registry'
import { averageMonthlyStars } from './routine-calendar'

/**
 * The review chapter. J4 (meeting #3, V1-V7) as revised by K6 (09_30
 * 01:00:58, F1 - the confirm-green model):
 *  - F1: every section starts EXPANDED (no one-open-at-a-time accordion);
 *    the top-left confirm checkbox turns the section green and collapses it
 *    to signal "reviewed"; unchecking reopens. Left = complete, right =
 *    edit. When every chapter is confirmed the estimate block greens too.
 *  - V1: every section AND every row carries an edit affordance (hover/
 *    focus reveal, always visible on touch) that opens the question's hero
 *    card in the overlay - never a navigation back into the wizard.
 *  - V4/V5/V6/V7: the quote section is the bucketed estimate - one-time
 *    fees top, recurring grouped by the five routine buckets with per-line
 *    monthly math, retro bottom with a bulk-discount control (K6 D5-D7).
 * Never counted in the "Question X of Y" progress.
 */

// ── I3 grouped accounts (plan §1 screen 7 + §3) ───────────────────────────

/** Display order for the review's account groups. J1 (D4): assets before
 *  loans - the count-card order - then anything exotic (legacy/extraction
 *  types) last. M5 (E2, 10_10 00:39:19): equity rows sort GAAP too -
 *  contributions, then distributions, then other equity. */
const REVIEW_ACCOUNT_TYPE_ORDER = [
  'checking',
  'savings',
  'credit_card',
  'vehicle',
  'fixed_assets',
  'investment',
  'other_asset',
  'vehicle_loan',
  'loan',
  'loans_from_shareholders',
  'owner_contributions',
  'owner_distributions',
  'other_equity',
]

/** The balance-chapter question that edits each account group (V1). */
const ACCOUNT_GROUP_QUESTION: Record<string, string> = {
  checking: 'checking-accounts',
  savings: 'savings-accounts',
  credit_card: 'credit-cards',
  vehicle: 'vehicles',
  fixed_assets: 'other-assets',
  investment: 'other-assets',
  other_asset: 'other-assets',
  vehicle_loan: 'loans',
  loan: 'loans',
  // L5 (J3): legacy equity rows edit the equity setup question.
  owner_contributions: 'equity-setup',
  owner_distributions: 'equity-setup',
  other_equity: 'equity-setup',
}

/** L5 (J2, 10_06 01:09:04): the accounting-equation boxes - "here's your
 *  assets, here's your liabilities, and here's your equity as individual
 *  sections… a box within the box." */
type BalanceBoxKey = 'assets' | 'liabilities' | 'equity'
const BALANCE_BOX_ORDER: readonly { key: BalanceBoxKey; label: string }[] = [
  { key: 'assets', label: 'Assets' },
  { key: 'liabilities', label: 'Liabilities' },
  { key: 'equity', label: 'Equity' },
]
const TYPE_TO_BOX: Record<string, BalanceBoxKey> = {
  checking: 'assets',
  savings: 'assets',
  vehicle: 'assets',
  fixed_assets: 'assets',
  investment: 'assets',
  other_asset: 'assets',
  // M5 (E2): credit cards are a CURRENT LIABILITY under GAAP - they sat in
  // Assets before this pass.
  credit_card: 'liabilities',
  vehicle_loan: 'liabilities',
  loan: 'liabilities',
  loans_from_shareholders: 'liabilities',
  owner_contributions: 'equity',
  owner_distributions: 'equity',
  other_equity: 'equity',
}
/** J2: within Assets, current (money) accounts group before long-term. */
const CURRENT_ASSET_TYPES: ReadonlySet<string> = new Set(['checking', 'savings'])
/** M5 (E2): within Liabilities, credit cards group as current; loans
 *  (vehicle, other, shareholder) group as long-term. */
const CURRENT_LIABILITY_TYPES: ReadonlySet<string> = new Set(['credit_card'])

function accountDetailLine(a: IntakeAccountInput): string | null {
  const parts: string[] = []
  if (a.assetType != null && ASSET_TYPE_LABELS[a.assetType]) parts.push(ASSET_TYPE_LABELS[a.assetType])
  if (a.lender) parts.push(a.lender)
  if (a.year != null) parts.push(String(a.year))
  // J1 (D5): the financed pick shows; "financed" means a linked loan entry
  // already sits in the loans group.
  if (a.financed === 'financed') parts.push('Financed')
  if (a.financed === 'paid') parts.push('Paid in full')
  // Legacy rows only: J1 (D3) removed balance/value capture from intake.
  if (a.balance != null) parts.push(`balance ${formatMoney(a.balance)}`)
  if (a.value != null) parts.push(`value ${formatMoney(a.value)}`)
  return parts.length > 0 ? parts.join(' · ') : null
}

/** One account row: label, detail, badges, edit pencil (V1). */
function AccountRow({
  a,
  type,
  i,
  editable,
  onEdit,
}: {
  a: IntakeAccountInput
  type: string
  i: number
  editable: boolean
  onEdit: (chapterId: string, questionId: string, walk?: boolean) => void
}) {
  const detail = accountDetailLine(a)
  const hasLast4 = normalizeLast4(a.last4) != null
  return (
    <li className="group flex flex-wrap items-baseline gap-x-2 gap-y-1" data-testid="review-account-row">
      <span className="text-sm font-medium text-foreground">{accountLabel(a)}</span>
      {detail && <span className="text-xs text-muted-foreground">{detail}</span>}
      {a.institution && !hasLast4 && (
        <span className="rounded bg-accent px-1.5 py-0.5 text-[10px] font-semibold text-accent-foreground">
          {a.institution}
        </span>
      )}
      {a.fromVehicle != null && (
        <span className="rounded bg-accent px-1.5 py-0.5 text-[10px] font-semibold text-accent-foreground">
          Vehicle loan
        </span>
      )}
      <span className="rounded border border-border bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
        {PROOF_CATEGORY_LABELS[a.proofCategory ?? ''] ?? 'Statement'}
      </span>
      {a.grantLoginAccess === true && (
        <span className="rounded bg-accent px-1.5 py-0.5 text-[10px] font-semibold text-accent-foreground">
          Online access
        </span>
      )}
      {editable && (
        <RowEditButton
          label={`${ACCOUNT_TYPE_LABELS[type] ?? type} accounts`}
          testid={`edit-account-row-${type}-${i}`}
          onClick={() => onEdit('balance', ACCOUNT_GROUP_QUESTION[type] ?? 'checking-accounts')}
        />
      )}
    </li>
  )
}

/** The per-type group inside a box: type header + count + rows. */
function AccountTypeGroup({
  type,
  list,
  editable,
  onEdit,
}: {
  type: string
  list: IntakeAccountInput[]
  editable: boolean
  onEdit: (chapterId: string, questionId: string, walk?: boolean) => void
}) {
  return (
    <div className="py-1.5" data-testid="review-account-group" data-type={type}>
      <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        {ACCOUNT_TYPE_LABELS[type] ?? type}
        <span className="tnum ml-1.5">{list.length}</span>
      </p>
      <ul className="mt-1.5 space-y-1.5">
        {list.map((a, i) => (
          <AccountRow key={`${a.name}-${i}`} a={a} type={type} i={i} editable={editable} onEdit={onEdit} />
        ))}
      </ul>
    </div>
  )
}

/** I3: accounts grouped by type, each row carrying its institution and
 *  proof-category badges plus the online-access flag.
 *  J1 (D2): the primary text is the bank -> type -> last4 standard
 *  (accountLabel); legacy rows without a last-4 keep the old name and the
 *  institution badge. J4 (V1): every row edits its type's count card.
 *  L5 (J2): the groups nest inside the accounting-equation boxes - Assets
 *  (current, then long-term), Liabilities, Equity; the Equity box lists the
 *  intake's planned equity accounts (J3) plus any legacy equity rows.
 *  M5 (E2, 10_10 00:39:19): full GAAP order - current assets, fixed assets,
 *  current liabilities (credit cards - moved OUT of Assets), long-term
 *  liabilities (loans), then equity (contributions, distributions, other). */
function ReviewAccounts({
  answers,
  editable,
  onEdit,
}: {
  answers: WizardAnswers
  editable: boolean
  onEdit: (chapterId: string, questionId: string, walk?: boolean) => void
}) {
  const accounts = allAccounts(answers)
  // L5 (J3): the equity accounts conversion will seed, straight from the
  // intake answers; null when the equity question was never answered.
  const equityPlan = equitySeedPlan(answers)
  const onlineAccounts = statementAccountRefs(answers).filter((ref) => ref.item.grantLoginAccess === true)
  if (accounts.length === 0 && !equityPlan) return null
  const groups = new Map<string, IntakeAccountInput[]>()
  for (const a of accounts) {
    const t = (a.accountType ?? 'other').trim().toLowerCase()
    const list = groups.get(t) ?? []
    list.push(a)
    groups.set(t, list)
  }
  const typeOrder = (x: string, y: string) => {
    const ix = REVIEW_ACCOUNT_TYPE_ORDER.indexOf(x)
    const iy = REVIEW_ACCOUNT_TYPE_ORDER.indexOf(y)
    return (ix < 0 ? 99 : ix) - (iy < 0 ? 99 : iy)
  }
  const boxOf = (box: BalanceBoxKey) =>
    [...groups.entries()]
      .filter(([t]) => (TYPE_TO_BOX[t] ?? 'assets') === box)
      .sort(([x], [y]) => typeOrder(x, y))

  const assetGroups = boxOf('assets')
  const currentAssets = assetGroups.filter(([t]) => CURRENT_ASSET_TYPES.has(t))
  const longTermAssets = assetGroups.filter(([t]) => !CURRENT_ASSET_TYPES.has(t))
  const liabilityGroups = boxOf('liabilities')
  // M5 (E2): liabilities split GAAP-style too - current (credit cards)
  // before long-term (loans).
  const currentLiabilities = liabilityGroups.filter(([t]) => CURRENT_LIABILITY_TYPES.has(t))
  const longTermLiabilities = liabilityGroups.filter(([t]) => !CURRENT_LIABILITY_TYPES.has(t))
  const equityGroups = boxOf('equity')
  const equityPlanGroups = new Map<string, string[]>()
  for (const row of equityPlan ?? []) {
    const separator = row.name.lastIndexOf(' - ')
    const parent = separator > 0 ? row.name.slice(0, separator) : row.name
    const owner = separator > 0 ? row.name.slice(separator + 3) : null
    equityPlanGroups.set(parent, [...(equityPlanGroups.get(parent) ?? []), ...(owner ? [owner] : [])])
  }

  return (
    <div className="space-y-3 px-4 py-2.5" data-testid="review-accounts">
      {BALANCE_BOX_ORDER.map(({ key, label }) => {
        if (key === 'assets' && assetGroups.length === 0) return null
        if (key === 'liabilities' && liabilityGroups.length === 0) return null
        return (
          <div
            key={key}
            className="rounded-lg border border-border/70 bg-muted/30 px-3 py-2"
            data-testid={`balance-box-${key}`}
          >
            <p className="text-[11px] font-semibold uppercase tracking-wider text-foreground">{label}</p>
            {key === 'assets' && (
              <div className="mt-1 space-y-2">
                {currentAssets.length > 0 && (
                  <div data-testid="balance-box-assets-current">
                    <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Current</p>
                    <div className="divide-y divide-border/50">
                      {currentAssets.map(([t, list]) => (
                        <AccountTypeGroup key={t} type={t} list={list} editable={editable} onEdit={onEdit} />
                      ))}
                    </div>
                  </div>
                )}
                {longTermAssets.length > 0 && (
                  <div data-testid="balance-box-assets-long-term">
                    <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Long-term</p>
                    <div className="divide-y divide-border/50">
                      {longTermAssets.map(([t, list]) => (
                        <AccountTypeGroup key={t} type={t} list={list} editable={editable} onEdit={onEdit} />
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
            {key === 'liabilities' && (
              <div className="mt-1 space-y-2">
                {currentLiabilities.length > 0 && (
                  <div data-testid="balance-box-liabilities-current">
                    <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Current</p>
                    <div className="divide-y divide-border/50">
                      {currentLiabilities.map(([t, list]) => (
                        <AccountTypeGroup key={t} type={t} list={list} editable={editable} onEdit={onEdit} />
                      ))}
                    </div>
                  </div>
                )}
                {longTermLiabilities.length > 0 && (
                  <div data-testid="balance-box-liabilities-long-term">
                    <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Long-term</p>
                    <div className="divide-y divide-border/50">
                      {longTermLiabilities.map(([t, list]) => (
                        <AccountTypeGroup key={t} type={t} list={list} editable={editable} onEdit={onEdit} />
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
            {key === 'equity' && (
              <div className="mt-1" data-testid="balance-box-equity-body">
                {equityGroups.length > 0 && (
                  <div className="divide-y divide-border/50">
                    {equityGroups.map(([t, list]) => (
                      <AccountTypeGroup key={t} type={t} list={list} editable={editable} onEdit={onEdit} />
                    ))}
                  </div>
                )}
                {equityPlan && (
                  <ul className="mt-1 space-y-2" data-testid="equity-plan">
                    {[...equityPlanGroups.entries()].map(([parent, owners]) => (
                      <li key={parent} data-testid="equity-plan-group">
                        <div className="flex items-baseline gap-2 text-sm">
                          <span className="font-medium text-foreground">{parent}</span>
                          <span className="text-[10px] text-muted-foreground">seeds at conversion</span>
                        </div>
                        {owners.length > 0 && (
                          <ul className="ml-4 mt-0.5 space-y-0.5 border-l border-border/60 pl-3">
                            {owners.map((owner) => (
                              <li key={owner} className="text-sm text-muted-foreground" data-testid="equity-plan-row">
                                {owner}
                              </li>
                            ))}
                          </ul>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {!equityPlan && equityGroups.length === 0 && (
                  <p className="mt-1 flex items-center gap-1.5 text-xs italic text-muted-foreground" data-testid="equity-empty">
                    No equity setup yet
                    {editable && (
                      <RowEditButton label="Equity setup" testid="edit-equity" onClick={() => onEdit('balance', 'equity-setup')} />
                    )}
                  </p>
                )}
              </div>
            )}
          </div>
        )
      })}
      {onlineAccounts.length > 0 && (
        <section className="border-t border-border pt-3" data-testid="online-access-summary" aria-labelledby="online-access-summary-title">
          <h3 id="online-access-summary-title" className="text-sm font-semibold text-foreground">Online access</h3>
          <ul className="mt-2 space-y-2">
            {onlineAccounts.map((ref) => {
              const type = ref.item.accountType ?? 'other'
              return (
                <li key={ref.key} className="flex items-start gap-3" data-testid={`online-access-${ref.key}`}>
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-sm font-medium text-foreground">{accountLabel(ref.item)}</p>
                    <p className="text-xs text-muted-foreground">{ACCOUNT_TYPE_LABELS[type] ?? type}</p>
                  </div>
                  {editable && (
                    <RowEditButton
                      label={`${accountLabel(ref.item)} online access`}
                      testid={`edit-online-access-${ref.key}`}
                      onClick={() => onEdit('balance', ACCOUNT_GROUP_QUESTION[type] ?? 'checking-accounts')}
                    />
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      )}
    </div>
  )
}

/** V1: the row-level edit affordance - hover/focus reveal on pointer
 *  devices, always visible on touch. K1 (F2, 09_30 01:00:58): bigger, with
 *  a visible border on reveal - "it's kind of small... more interactive". */
function RowEditButton({
  label,
  testid,
  onClick,
}: {
  label: string
  testid: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`Edit ${label}`}
      data-testid={testid}
      className="shrink-0 self-center rounded-md border border-transparent p-1.5 text-firm-brand-strong opacity-0 transition-all hover:border-firm-brand/40 hover:bg-accent focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring group-hover:opacity-100 [@media(hover:none)]:opacity-100"
    >
      <Pencil className="h-3.5 w-3.5" aria-hidden />
    </button>
  )
}


/** J1 (D5): a loan entry auto-routed from a financed vehicle carries the
 *  fromVehicle marker - rendered as a "Vehicle loan" badge above. */

// ── V4-V7: the bucketed estimate ──────────────────────────────────────────

/** M3: the calc-weekday selectors' day names (Sunday-first). */
const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const

/** L4 (G9): the billing-month drop-down's options (full month names). */
const BILLING_MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const

/** One recurring estimate line: name, math, optional account breakdown, and
 *  the direct price editor (V4). */
function EstimateLineRow({
  view,
  answers,
  cycle,
  priceEditable,
  onPriceChange,
  breakdownOpen,
  onToggleBreakdown,
  onToggleReconAccount,
  onLineBilling,
}: {
  view: EstimateLine
  answers: WizardAnswers
  cycle: number
  priceEditable: boolean
  onPriceChange?: (serviceKey: string, dollars: number | null) => void
  breakdownOpen: boolean
  onToggleBreakdown: () => void
  /** L4 (G7, 10_06 01:16:53): per-account factor editing on the
   *  reconciliation line - which accounts count toward "4 accounts × $25". */
  onToggleReconAccount?: (label: string, included: boolean) => void
  /** M3 (10_10, 01:03:54): the per-line billing model writer - calc
   *  frequency, billing frequency, and the date selectors. */
  onLineBilling?: (serviceKey: string, patch: Partial<LineBillingConfig>) => void
}) {
  const breakdownFor = BREAKDOWN_ACCOUNTS[view.key]
  const breakdownAccounts = breakdownFor ? breakdownFor(answers) : []
  // L4 (G7): the recon line's factor is editable - which accounts count.
  const factorEditable = view.key === 'account_reconciliations' && priceEditable && onToggleReconAccount != null
  const excludedLabels = new Set((answers.reconExcludedAccounts ?? []).map((n) => n.trim().toLowerCase()))
  // M3 (10_10, 01:03:54): the line's billing model (resolved in the
  // estimate: defaults from its cadence + closing frequency, form_data
  // overrides on top). "Billing frequency is different than frequency."
  const cfg = view.billing
  const effectiveMonth = cfg.billingFrequency === 'annual' ? (cfg.billMonth ?? null) : null
  const billingEditable = priceEditable && onLineBilling != null
  const effectiveUnit = view.billing.calcUnitPrice ?? view.line.price_override ?? view.line.unit_price
  const now = new Date()
  const occurrenceLabel =
    effectiveUnit != null
      ? occurrenceMathLabel(cfg, effectiveUnit, now.getFullYear(), now.getMonth() + 1, (d) => WEEKDAY_NAMES[d] ?? 'Friday', (n) => formatMoney(n))
      : null
  const net = view.cycleNet
  return (
    <li className="group py-2" data-testid={`estimate-line-${view.key}`}>
      <div className="flex items-baseline justify-between gap-4">
        <span className="min-w-0 text-sm text-foreground">
          {view.name}
          {effectiveMonth != null && (
            <span
              className="ml-2 rounded bg-accent px-1.5 py-0.5 text-[10px] font-semibold text-accent-foreground"
              data-testid={`bill-month-badge-${view.key}`}
            >
              billed each {BILLING_MONTH_NAMES[effectiveMonth - 1]}
            </span>
          )}
        </span>
        {priceEditable && onPriceChange ? (
          <PriceEditControl
            serviceKey={view.key}
            name={view.name}
            cycleLabel={cfg.flatMonthly === true
              ? 'per month'
              : view.line.price_override != null && cfg.calcUnitPrice == null
                ? lineCycleLabel(view.line, cycle)
                : cfg.calcFrequency === 'annual'
                ? 'per year'
                : cfg.calcFrequency === 'quarterly'
                  ? 'per quarter'
                  : cfg.calcFrequency === 'weekly'
                    ? 'per week'
                    : cfg.calcFrequency === 'daily'
                      ? 'per day'
                      : 'per month'}
            standard={view.standard}
            effective={net}
            deviates={view.overridden || view.discounted}
            onSave={(dollars) => onPriceChange(view.key, dollars)}
          />
        ) : (
          <StaticPrice standard={view.standard} effective={net} deviates={view.overridden || view.discounted} />
        )}
      </div>
      {view.math && (
        <p className="tnum mt-0.5 text-xs text-muted-foreground" data-testid={`estimate-math-${view.key}`}>
          {view.math}
        </p>
      )}
      {/* M3 (A2): occurrence math for weekly/daily-calc lines - "5 Fridays
          × $25" for the current month (01:08:10). */}
      {occurrenceLabel && (
        <p className="tnum mt-0.5 text-xs text-muted-foreground" data-testid={`occurrence-math-${view.key}`}>
          {occurrenceLabel} this month
        </p>
      )}
      {/* M3 (10_10, 01:03:54): the billing grid - "Billing frequency is
          different than frequency." price × unit × calc frequency × billing
          frequency, with the frequency-driven date selector (weekday for
          weekly, day-of-month for monthly, month for annual). */}
      {billingEditable && (
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground" data-testid={`billing-grid-${view.key}`}>
          <label className="flex items-center gap-1.5">
            Calculate
            <NativeSelect
              aria-label={`Calculation frequency for ${view.name}`}
              data-testid={`calc-freq-${view.key}`}
              value={cfg.calcFrequency}
              onChange={(e) => onLineBilling!(view.key, { calcFrequency: e.target.value as CalcFrequency })}
              className="rounded border-border px-1 py-0.5 text-xs"
              wrapperClassName="inline-block"
            >
              <option value="daily">per day</option>
              <option value="weekly">per week</option>
              <option value="monthly">per month</option>
              <option value="quarterly">per quarter</option>
              <option value="annual">per year</option>
            </NativeSelect>
          </label>
          {(cfg.calcFrequency === 'weekly' || cfg.calcFrequency === 'daily') && !cfg.flatMonthly && (
            <label className="flex items-center gap-1.5">
              on
              {cfg.calcFrequency === 'weekly' ? (
                <NativeSelect
                  aria-label={`Weekday for ${view.name}`}
                  data-testid={`calc-weekday-${view.key}`}
                  optionOrder="source"
                  value={(cfg.calcWeekdays ?? [5])[0]}
                  onChange={(e) => onLineBilling!(view.key, { calcWeekdays: [Number(e.target.value)] })}
                  className="rounded border-border px-1 py-0.5 text-xs"
                  wrapperClassName="inline-block"
                >
                  {WEEKDAY_NAMES.map((name, i) => (
                    <option key={name} value={i}>
                      {name}s
                    </option>
                  ))}
                </NativeSelect>
              ) : (
                <span className="flex items-center gap-1" data-testid={`calc-days-${view.key}`}>
                  {WEEKDAY_NAMES.map((name, i) => {
                    const days = cfg.calcWeekdays ?? []
                    const on = days.includes(i)
                    return (
                      <button
                        key={name}
                        type="button"
                        aria-pressed={on}
                        aria-label={`${on ? 'Remove' : 'Add'} ${name}`}
                        data-testid={`calc-day-${view.key}-${i}`}
                        onClick={() =>
                          onLineBilling!(view.key, {
                            calcWeekdays: on ? days.filter((d) => d !== i) : [...days, i].sort(),
                          })
                        }
                        className={cn(
                          'rounded border px-1.5 py-0.5 text-[10px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                          on ? 'border-firm-brand bg-accent text-accent-foreground' : 'border-border text-muted-foreground',
                        )}
                      >
                        {name.slice(0, 2)}
                      </button>
                    )
                  })}
                </span>
              )}
            </label>
          )}
          {cfg.calcFrequency === 'weekly' && (
            <label className="flex cursor-pointer items-center gap-1.5" data-testid={`flat-monthly-wrap-${view.key}`}>
              <input
                type="checkbox"
                aria-label={`Flat monthly fee for ${view.name}`}
                data-testid={`flat-monthly-${view.key}`}
                checked={cfg.flatMonthly === true}
                onChange={(e) => onLineBilling!(view.key, { flatMonthly: e.target.checked })}
                className="h-3.5 w-3.5 accent-[#007B7F]"
              />
              flat monthly fee
            </label>
          )}
          <label className="flex items-center gap-1.5">
            Bill
            <NativeSelect
              aria-label={`Billing frequency for ${view.name}`}
              data-testid={`bill-freq-${view.key}`}
              value={cfg.billingFrequency}
              onChange={(e) => onLineBilling!(view.key, { billingFrequency: e.target.value as BillingFrequency })}
              className="rounded border-border px-1 py-0.5 text-xs"
              wrapperClassName="inline-block"
            >
              <option value="weekly">weekly</option>
              <option value="monthly">monthly</option>
              <option value="quarterly">quarterly</option>
              <option value="annual">annually</option>
            </NativeSelect>
          </label>
          {cfg.billingFrequency === 'monthly' && (
            <label className="flex items-center gap-1.5">
              on day
              <input
                type="number"
                min={1}
                max={31}
                aria-label={`Billing day of month for ${view.name}`}
                data-testid={`bill-day-${view.key}`}
                value={cfg.billDay ?? ''}
                placeholder="15"
                onChange={(e) =>
                  onLineBilling!(view.key, { billDay: e.target.value === '' ? null : Number(e.target.value) })
                }
                className="tnum w-14 rounded border border-border bg-background px-1 py-0.5 text-xs text-foreground placeholder:text-muted-foreground/60 focus-visible:outline-2 focus-visible:outline-ring"
              />
            </label>
          )}
          {(cfg.billingFrequency === 'annual' || cfg.billingFrequency === 'quarterly') && (
            <label className="flex items-center gap-1.5">
              in
              <NativeSelect
                aria-label={`Billing month for ${view.name}`}
                data-testid={`bill-month-${view.key}`}
                optionOrder="source"
                value={cfg.billMonth ?? ''}
                onChange={(e) =>
                  onLineBilling!(view.key, { billMonth: e.target.value === '' ? null : Number(e.target.value) })
                }
                className="rounded border-border px-1 py-0.5 text-xs"
                wrapperClassName="inline-block"
              >
                <option value="">…</option>
                {BILLING_MONTH_NAMES.map((name, i) => (
                  <option key={name} value={i + 1}>
                    {name}
                  </option>
                ))}
              </NativeSelect>
            </label>
          )}
          {/* M7 (A9, 10_10 01:12:43): "normal billing frequency or its own
              invoice… that would have to be the same for each of these." */}
          <label className="flex items-center gap-1.5">
            on
            <NativeSelect
              aria-label={`Invoice routing for ${view.name}`}
              data-testid={`own-invoice-${view.key}`}
              value={cfg.ownInvoice === true ? 'own' : 'normal'}
              onChange={(e) => onLineBilling!(view.key, { ownInvoice: e.target.value === 'own' })}
              className="rounded border-border px-1 py-0.5 text-xs"
              wrapperClassName="inline-block"
            >
              <option value="normal">the normal invoice</option>
              <option value="own">its own invoice</option>
            </NativeSelect>
          </label>
        </div>
      )}
      {/* L3 (F5, 10_06 00:30:45): tier-priced lines carry the caveat -
          "pricing may vary based on employee selected." The assigned
          person's actual billing rate applies after conversion (F6). */}
      {view.line.pricedByTiers && (
        <p className="mt-0.5 text-[11px] italic text-muted-foreground" data-testid={`tier-caveat-${view.key}`}>
          Estimated at the difficulty-tier rates - pricing may vary based on the employee selected.
        </p>
      )}
      {/* V5: the itemized account breakdown (count x rate math sits in the
          line above; the actual accounts list here). */}
      {breakdownFor && breakdownAccounts.length > 0 && (
        <div className="mt-1">
          <button
            type="button"
            aria-expanded={breakdownOpen}
            aria-controls={`breakdown-${view.key}`}
            data-testid={`breakdown-toggle-${view.key}`}
            onClick={onToggleBreakdown}
            className="inline-flex items-center gap-1 text-xs font-medium text-firm-brand-strong transition-colors hover:text-firm-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            <ChevronDown className={cn('h-3 w-3 transition-transform', breakdownOpen && 'rotate-180')} aria-hidden />
            {breakdownAccounts.length} account{breakdownAccounts.length === 1 ? '' : 's'}
          </button>
          {breakdownOpen && (
            <ul
              id={`breakdown-${view.key}`}
              data-testid={`breakdown-${view.key}`}
              className="mt-1 space-y-0.5 rounded-lg border border-border bg-muted/40 px-3 py-2"
            >
              {breakdownAccounts.map((a, i) => {
                // L4 (G7): the recon factor is editable - each account
                // includes or excludes itself from the count (the line
                // reprices live).
                const label = accountLabel(a)
                const included = !excludedLabels.has(label.trim().toLowerCase())
                const lifecycle = [
                  a.openDate ? `Opened ${dateTextLabel(a.openDate) ?? a.openDate}` : null,
                  a.closeDate ? `Closed ${dateTextLabel(a.closeDate) ?? a.closeDate}` : null,
                ].filter((text): text is string => text != null).join(' · ')
                if (!factorEditable) {
                  return (
                    <li key={`${a.name}-${i}`} className="text-xs text-foreground" data-testid="breakdown-account">
                      <span>{label}</span>
                      {lifecycle !== '' && <span className="ml-2 text-muted-foreground">{lifecycle}</span>}
                    </li>
                  )
                }
                return (
                  <li key={`${a.name}-${i}`} className="flex items-center gap-2 text-xs" data-testid="breakdown-account">
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={included}
                      aria-label={`${included ? 'Exclude' : 'Include'} ${label} in the reconciliation count`}
                      data-testid={`factor-toggle-${label}`}
                      onClick={() => onToggleReconAccount!(label, !included)}
                      className="flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border transition-colors focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      {included && <Check className="h-2.5 w-2.5 text-firm-brand" aria-hidden />}
                    </button>
                    <span className="min-w-0">
                      <span className={cn(included ? 'text-foreground' : 'text-muted-foreground line-through')}>{label}</span>
                      {lifecycle !== '' && <span className="block text-muted-foreground">{lifecycle}</span>}
                    </span>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}
    </li>
  )
}

/** The read-only price: standard struck through when the line nets down. */
function StaticPrice({
  standard,
  effective,
  deviates,
}: {
  standard: number | null
  effective: number | null
  deviates: boolean
}) {
  if (effective == null) return <span className="text-xs italic text-muted-foreground">quoted at review</span>
  return (
    <span className="shrink-0">
      {deviates && standard != null && (
        <span className="tnum mr-1.5 text-xs font-normal text-muted-foreground line-through">
          {formatMoney(standard)}
        </span>
      )}
      <span className="tnum text-sm font-medium text-foreground">{formatMoney(effective)}</span>
    </span>
  )
}

function EstimatedFilingsControl({
  value,
  editable,
  onChange,
}: {
  value: number | null | undefined
  editable: boolean
  onChange: (count: number) => void
}) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  if (editing) {
    const valid = /^\d{1,3}$/.test(text) && Number(text) <= 999
    return (
      <form
        className="mb-3 flex flex-wrap items-center gap-2 text-xs text-foreground"
        data-testid="estimated-filings"
        onSubmit={(event) => {
          event.preventDefault()
          if (!valid) return
          onChange(Number(text))
          setEditing(false)
        }}
      >
        <label htmlFor="estimated-filings-input" className="font-medium">Estimated 1099 filings</label>
        <input
          id="estimated-filings-input"
          data-testid="estimated-filings-input"
          className="tnum h-8 w-20 rounded-md border border-input bg-background px-2 text-right text-sm"
          inputMode="numeric"
          value={text}
          autoFocus
          onChange={(event) => setText(event.target.value.replace(/\D/g, '').slice(0, 3))}
        />
        <Button type="submit" size="sm" disabled={!valid} data-testid="save-estimated-filings">Save</Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
      </form>
    )
  }
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-foreground" data-testid="estimated-filings">
      <span>Estimated 1099 filings: <strong className="tnum">{value ?? 0}</strong></span>
      {editable && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="edit-estimated-filings"
          onClick={() => {
            setText(String(value ?? 0))
            setEditing(true)
          }}
        >
          Edit filings
        </Button>
      )}
    </div>
  )
}

function EstimateSection({
  quote,
  answers,
  priceEditable,
  onPriceChange,
  onToggleReconAccount,
  onLineBilling,
  onRetroDiscountChange,
  onRetroBillingChange,
  onCustomWork,
  customTaskCatalog,
  onAddCustomTaskTitle,
}: {
  quote: Quote
  answers: WizardAnswers
  priceEditable: boolean
  onPriceChange?: (serviceKey: string, dollars: number | null) => void
  /** L4 (G7): per-account factor editing on the recon line. */
  onToggleReconAccount?: (label: string, included: boolean) => void
  /** M3: the per-line billing model writer. */
  onLineBilling?: (serviceKey: string, patch: Partial<LineBillingConfig>) => void
  /** K6 (D6): the retro bulk-discount percent (null clears it). */
  onRetroDiscountChange?: (percent: number | null) => void
  /** M7 (A11, 10_10 00:53:32): the retro cleanup's billing frequency
   *  (null = one up-front invoice). */
  onRetroBillingChange?: (frequency: 'monthly' | 'quarterly' | 'annual' | null) => void
  /** K6 (D3/D4): custom one-time or recurring work added from the review. */
  onCustomWork?: (patch: Partial<WizardAnswers>) => void
  /** K3: persist the custom task title to the shared catalog list. */
  onAddCustomTaskTitle?: (name: string) => void
  customTaskCatalog?: { id: number; name: string }[]
}) {
  // L4 (G5, 10_06 01:15:27): the retro block splits per YEAR (default) or
  // per quarter - "compartmentalized by year… or by whatever frequency."
  const [retroSplit, setRetroSplit] = useState<'year' | 'quarter'>('year')
  const [retroServicesOpen, setRetroServicesOpen] = useState(false)
  const estimate = buildBucketedEstimate(quote, answers, retroSplit)
  const retroComponents = quote.retroactive?.components ?? []
  const excludedRetroServices = new Set(answers.retroExcludedServiceKeys ?? [])
  const includedRetroServiceCount = retroComponents.filter((component) => !excludedRetroServices.has(component.serviceKey)).length
  const retroFlatOverridden = quote.lines.some((line) => line.service_key === 'retroactive_bookkeeping' && line.price_override != null)
  const toggleRetroService = (serviceKey: string, included: boolean) => {
    const current = answers.retroExcludedServiceKeys ?? []
    const next = included
      ? current.filter((key) => key !== serviceKey)
      : current.includes(serviceKey)
        ? current
        : [...current, serviceKey]
    onCustomWork?.({ retroExcludedServiceKeys: next })
  }
  // V5: breakdowns toggle independently of the section accordion (V2).
  const [openBreakdowns, setOpenBreakdowns] = useState<Record<string, boolean>>({})
  // D6: the retro bulk-discount input's local text (commits on blur/Enter).
  const [retroPct, setRetroPct] = useState(
    estimate.retroDiscountPercent != null ? String(estimate.retroDiscountPercent) : '',
  )

  // M3 (A7, 10_10 00:55:12): the frequency-grouped invoicing totals -
  // "total weekly invoicing… total monthly invoicing… total annual
  // billing." The single effective-monthly number was "too subtle."
  const now = new Date()
  const anchor = { year: now.getFullYear(), month: now.getMonth() + 1 }
  const billingTotals = billingTotalsFor(estimate.groups, anchor)
  // M4 (A8, 10_10 00:56:00): the 12-month forward billing calendar. M7
  // (A11): the retro scope threads in for installment spreading.
  const projection = buildBillingProjection(estimate.groups, estimate.oneTime, estimate.retroItems, answers, anchor, 12, {
    months: estimate.retroMonths,
    perMonth: estimate.retroPerMonth,
    monthlyAmounts: estimate.retroMonthlyAmounts,
  })
  const [openMonths, setOpenMonths] = useState<ReadonlySet<string>>(new Set())
  const frequencyTotals = (
    [
      { key: 'weekly', label: 'Weekly invoicing', suffix: '/wk' },
      { key: 'monthly', label: 'Monthly invoicing', suffix: '/mo' },
      { key: 'quarterly', label: 'Quarterly invoicing', suffix: '/qtr' },
      { key: 'annual', label: 'Annual invoicing', suffix: '/yr' },
    ] as const
  ).filter((t) => billingTotals[t.key] > 0)

  return (
    <div data-testid="estimate">
      {(frequencyTotals.length > 0 || estimate.oneTimeTotal > 0) && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border px-4 py-2.5" data-testid="billing-totals">
          {estimate.oneTimeTotal > 0 && (
            <span className="text-xs" data-testid="billing-total-one-time">
              <span className="text-muted-foreground">One-time fees</span>{' '}
              <span className="tnum font-semibold text-money-strong">{formatMoney(estimate.oneTimeTotal)}</span>
            </span>
          )}
          {frequencyTotals.map((t) => (
            <span key={t.key} className="text-xs" data-testid={`billing-total-${t.key}`}>
              <span className="text-muted-foreground">{t.label}</span>{' '}
              <span className="tnum font-semibold text-money-strong">
                {formatMoney(billingTotals[t.key])}
                <span className="font-medium text-muted-foreground">{t.suffix}</span>
              </span>
            </span>
          ))}
        </div>
      )}
      {/* K6 (D5): one-time fees FIRST, recurring buckets in the middle, the
          retro block at the BOTTOM - "one-time fees at the top, recurring in
          the middle, retroactive at the end" (01:02:53). */}
      {estimate.oneTime.length > 0 && (
        <div className="px-4 py-2.5" data-testid="estimate-one-time">
          <p className="flex items-baseline justify-between gap-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            One-time fees
            <span className="tnum font-normal normal-case tracking-normal" data-testid="one-time-total">
              {formatMoney(estimate.oneTimeTotal)}
            </span>
          </p>
          <ul className="mt-1 divide-y divide-border/60">
            {estimate.oneTime.map((item) => (
              <li key={item.key} className="group py-2" data-testid={`one-time-${item.key}`}>
                <div className="flex items-baseline justify-between gap-4">
                  <span className="min-w-0 text-sm text-foreground">{item.name}</span>
                  {priceEditable && onPriceChange ? (
                    <PriceEditControl
                      serviceKey={item.key}
                      name={item.name}
                      cycleLabel="one-time"
                      standard={item.standard}
                      effective={item.amount}
                      deviates={item.overridden}
                      onSave={(dollars) => onPriceChange(item.key, dollars)}
                    />
                  ) : (
                    <StaticPrice
                      standard={item.standard}
                      effective={item.amount}
                      deviates={item.overridden}
                    />
                  )}
                </div>
                {item.math && (
                  <p className="tnum mt-0.5 text-xs text-muted-foreground" data-testid={`one-time-math-${item.key}`}>
                    {item.math}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {estimate.groups.length > 0 && (
        <div className="space-y-3 px-4 py-3" data-testid="estimate-recurring">
          {estimate.groups.map((group) => (
            <div key={group.bucket} className="rounded-lg bg-status-on-track-bg/30 px-4 py-3" data-testid={`estimate-bucket-${group.bucket}`}>
              <div className="flex items-baseline justify-between gap-3 text-xs font-semibold uppercase tracking-wider text-foreground">
                {ROUTINE_BUCKET_LABELS[group.bucket]}
                <span className="tnum font-normal normal-case tracking-normal" data-testid={`estimate-bucket-total-${group.bucket}`}>
                  {/* L4 (G2): cadence buckets total at their own cadence -
                      quarterly/annual are never amortized into /mo. */}
                  {group.bucket === 'quarterly'
                    ? `${formatMoney(group.perYear)}/quarter`
                    : group.bucket === 'annual'
                      ? `${formatMoney(group.perYear)}/yr`
                      : `${formatMoney(group.perMonth)}/mo`}
                </span>
              </div>
              {group.bucket === 'annual' && group.lines.some((view) => view.key.startsWith('1099_')) && (
                <EstimatedFilingsControl
                  value={answers.estimated1099Count}
                  editable={priceEditable && onCustomWork != null}
                  onChange={(count) => onCustomWork?.({ estimated1099Count: count })}
                />
              )}
              <ul className="mt-1 divide-y divide-border/60">
                {group.lines.map((view) => (
                  <EstimateLineRow
                    key={view.key}
                    view={view}
                    answers={answers}
                    cycle={estimate.billingCycle}
                    priceEditable={priceEditable}
                    onPriceChange={onPriceChange}
                    breakdownOpen={openBreakdowns[view.key] === true}
                    onToggleBreakdown={() =>
                      setOpenBreakdowns((o) => ({ ...o, [view.key]: !o[view.key] }))
                    }
                    onToggleReconAccount={onToggleReconAccount}
                    onLineBilling={onLineBilling}
                  />
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}

      {estimate.unpricedRecurringCount > 0 && (
        <p className="px-4 pb-2 text-xs text-muted-foreground">
          {estimate.unpricedRecurringCount} item{estimate.unpricedRecurringCount === 1 ? '' : 's'} priced at
          review, not live
        </p>
      )}

      {/* K6 (D5/D6/D7): the retro block at the bottom - cleanup + missed
          filings, with Jason's bulk discount on the whole block. L4 (G5):
          per-period priced lines, split by year or quarter. */}
      {estimate.retroItems.length > 0 && (
        <div className="border-t border-border px-4 py-2.5" data-testid="estimate-retro">
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            <span>
              Retroactive cleanup
              {/* L4 (G5): year/quarter split toggle. */}
              <span className="ml-2 inline-flex overflow-hidden rounded-md border border-border align-middle normal-case tracking-normal">
                {(['year', 'quarter'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={retroSplit === mode}
                    data-testid={`retro-split-${mode}`}
                    onClick={() => setRetroSplit(mode)}
                    className={cn(
                      'px-2 py-0.5 text-[10px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                      retroSplit === mode ? 'bg-firm-brand text-white' : 'bg-card text-muted-foreground hover:bg-accent/60',
                    )}
                  >
                    {mode === 'year' ? 'By year' : 'By quarter'}
                  </button>
                ))}
              </span>
              {/* M7 (A11, 10_10 00:53:32): "Same thing here with the
                  retroactive cleanup. You would just put the frequency… am
                  I billing this per month, per quarter, per year." */}
              {priceEditable && onRetroBillingChange && (
                <NativeSelect
                  aria-label="Retro cleanup billing frequency"
                  data-testid="retro-billing-frequency"
                  value={answers.retroBillingFrequency ?? ''}
                  onChange={(e) =>
                    onRetroBillingChange(
                      e.target.value === '' ? null : (e.target.value as 'monthly' | 'quarterly' | 'annual'),
                    )
                  }
                  className="ml-2 h-6 rounded border-border px-1 text-[10px] normal-case tracking-normal"
                  wrapperClassName="inline-block align-middle"
                >
                  <option value="">Bill up front</option>
                  <option value="monthly">Bill monthly</option>
                  <option value="quarterly">Bill quarterly</option>
                  <option value="annual">Bill annually</option>
                </NativeSelect>
              )}
            </span>
            <span className="tnum font-normal normal-case tracking-normal" data-testid="retro-total">
              {formatMoney(estimate.retroTotal)}
            </span>
          </div>
          {retroComponents.length > 0 && (
            <div className="mt-3 rounded-md bg-muted/50 px-3 py-2" data-testid="retro-service-selector">
              <button
                type="button"
                aria-expanded={retroServicesOpen}
                aria-controls="retro-service-options"
                onClick={() => setRetroServicesOpen((open) => !open)}
                className="flex min-h-11 w-full items-center justify-between gap-3 text-left text-xs font-medium text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                data-testid="retro-services-toggle"
              >
                <span>Cleanup services</span>
                <span className="flex items-center gap-2 text-muted-foreground">
                  <span data-testid="retro-service-summary">{includedRetroServiceCount} of {retroComponents.length} services included</span>
                  <ChevronDown className={cn('h-3.5 w-3.5', retroServicesOpen && 'rotate-180')} aria-hidden />
                </span>
              </button>
              {retroServicesOpen && (
                <div id="retro-service-options" className="pt-1">
                  <p className="text-xs text-muted-foreground">Selections apply to every cleanup period.</p>
                  {retroFlatOverridden && (
                    <p className="mt-1 text-xs text-muted-foreground">Reset the flat cleanup price before changing included services.</p>
                  )}
                  <ul className="mt-1">
                    {retroComponents.map((component) => {
                      const included = !excludedRetroServices.has(component.serviceKey)
                      const disabled = !priceEditable || !onCustomWork || retroFlatOverridden || (included && includedRetroServiceCount === 1)
                      return (
                        <li key={component.serviceKey}>
                          <label className={cn('flex min-h-11 items-center gap-2 text-xs', disabled ? 'cursor-not-allowed' : 'cursor-pointer')}>
                            <input
                              type="checkbox"
                              checked={included}
                              disabled={disabled}
                              onChange={() => toggleRetroService(component.serviceKey, !included)}
                              aria-label={`Include ${component.productName} in retroactive cleanup`}
                              data-testid={`retro-service-${component.serviceKey}`}
                              className="h-4 w-4 shrink-0 accent-firm-brand focus-visible:outline-2 focus-visible:outline-ring"
                            />
                            <span className={cn('min-w-0', included ? 'text-foreground' : 'text-muted-foreground line-through')}>
                              {component.productName}
                            </span>
                            <span className="tnum ml-auto shrink-0 pl-3 text-muted-foreground">{formatMoney(component.monthlyRate)}/mo</span>
                          </label>
                        </li>
                      )
                    })}
                  </ul>
                  {includedRetroServiceCount === 1 && priceEditable && onCustomWork && !retroFlatOverridden && (
                    <p className="pb-1 text-xs text-muted-foreground">At least one cleanup service must stay included.</p>
                  )}
                  {includedRetroServiceCount === 0 && (
                    <p className="pb-1 text-xs text-status-overdue" role="alert">Select at least one cleanup service before continuing.</p>
                  )}
                </div>
              )}
            </div>
          )}
          <ul className="mt-1 divide-y divide-border/60">
            {estimate.retroItems.map((item) => (
              <li key={item.key} className="group py-2" data-testid={`retro-${item.key}`}>
                <div className="flex items-baseline justify-between gap-4">
                  <span className="min-w-0 text-sm text-foreground">{item.name}</span>
                  {priceEditable && onPriceChange ? (
                    <PriceEditControl
                      serviceKey={item.key}
                      name={item.name}
                      cycleLabel="one-time"
                      standard={item.standard}
                      effective={item.amount}
                      deviates={item.overridden}
                      onSave={(dollars) => onPriceChange(item.key, dollars)}
                    />
                  ) : (
                    <StaticPrice
                      standard={item.standard}
                      effective={item.amount}
                      deviates={item.overridden}
                    />
                  )}
                </div>
                {item.math && (
                  <p className="tnum mt-0.5 text-xs text-muted-foreground" data-testid={`one-time-math-${item.key}`}>
                    {item.math}
                  </p>
                )}
                {item.periods && item.periods.length > 0 && (
                  <p className="mt-0.5 text-xs text-muted-foreground" data-testid="retro-periods">
                    {item.periods
                      .map((p) => `${p.label}: ${p.months} month${p.months === 1 ? '' : 's'}`)
                      .join(' · ')}
                  </p>
                )}
                {item.components && item.components.length > 0 && (
                  <ul className="mt-3 space-y-2 rounded-md bg-muted/50 p-3" data-testid={`retro-components-${item.key}`} aria-label={`${item.name} service breakdown`}>
                    {item.components.map((component) => (
                      <li key={component.key} data-testid={`retro-component-${item.key}-${component.key}`} data-amount={component.amount}>
                        <div className="flex items-start justify-between gap-3">
                          <span className="min-w-0 text-xs font-medium text-foreground">{component.name}</span>
                          <span className="tnum shrink-0 text-xs text-foreground">{formatMoney(component.amount)}</span>
                        </div>
                        <p className="mt-0.5 break-words text-[11px] text-muted-foreground">{component.detail}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
          {/* D6: "I usually give a discount on the retroactive stuff... a bulk
              discount" (01:06:06) - percent off the whole retro block. */}
          {priceEditable && onRetroDiscountChange && (
            <div className="mt-2 flex items-center gap-2">
              <label htmlFor="retro-discount" className="text-xs text-muted-foreground">
                Bulk discount on retroactive work
              </label>
              <input
                id="retro-discount"
                data-testid="retro-discount"
                className="tnum h-8 w-20 rounded-md border border-input bg-background px-2 text-right text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                inputMode="numeric"
                placeholder="0"
                value={retroPct}
                onChange={(e) => setRetroPct(e.target.value)}
                onBlur={() => {
                  const n = retroPct.trim() === '' ? null : Number(retroPct)
                  if (n == null || (Number.isFinite(n) && n >= 0 && n <= 100)) {
                    onRetroDiscountChange(n)
                  } else {
                    setRetroPct(estimate.retroDiscountPercent != null ? String(estimate.retroDiscountPercent) : '')
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                }}
              />
              <span className="text-xs text-muted-foreground">%</span>
            </div>
          )}
        </div>
      )}
      {quote.billingCycle > 1 && (
        <p className="px-4 pb-2.5 text-[11px] text-muted-foreground">
          Billed every {quote.billingCycle} months - shown at the effective monthly rate.
        </p>
      )}
      {/* M4 (A8, 10_10 00:56:00): "why don't we just have it show billing
          calendar for the next 12 months?" - every month computed from the
          lines' billing models; annual fees land in their month; own-invoice
          lines group separately (01:12:43). */}
      <div className="border-t border-border px-4 py-2.5" data-testid="billing-projection">
        <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Next 12 months
        </p>
        <ul className="mt-1 divide-y divide-border/60">
          {projection.map((m) => {
            const id = `${m.year}-${String(m.month).padStart(2, '0')}`
            const open = openMonths.has(id)
            const total = m.normalTotal + m.ownInvoiceTotal
            return (
              <li key={id} className="py-1.5" data-testid={`projection-${id}`}>
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={`projection-lines-${id}`}
                  data-testid={`projection-toggle-${id}`}
                  onClick={() =>
                    setOpenMonths((cur) => {
                      const next = new Set(cur)
                      if (next.has(id)) next.delete(id)
                      else next.add(id)
                      return next
                    })
                  }
                  className="flex w-full items-baseline justify-between gap-3 text-left focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <span className="flex items-baseline gap-1.5 text-sm text-foreground">
                    <ChevronDown className={cn('h-3 w-3 self-center transition-transform', open && 'rotate-180')} aria-hidden />
                    {projectionMonthLabel(m.year, m.month)}
                  </span>
                  <span className="tnum text-sm font-medium text-foreground">
                    {total > 0 ? formatMoney(total) : '—'}
                    {m.ownInvoiceTotal > 0 && (
                      <span className="ml-2 text-[10px] font-normal text-muted-foreground">
                        ({formatMoney(m.ownInvoiceTotal)} own invoice)
                      </span>
                    )}
                  </span>
                </button>
                {open && (
                  <ul
                    id={`projection-lines-${id}`}
                    data-testid={`projection-lines-${id}`}
                    className="mt-1 space-y-0.5 rounded-lg border border-border bg-muted/40 px-3 py-2"
                  >
                    {m.lines.length === 0 && (
                      <li className="text-xs italic text-muted-foreground">Nothing billed this month.</li>
                    )}
                    {m.lines.map((l) => (
                      <li key={`${id}-${l.key}`} className="flex items-baseline justify-between gap-3 text-xs" data-testid="projection-line">
                        <span className="min-w-0 text-foreground">
                          {l.name}
                          {l.note && <span className="ml-1.5 text-[10px] text-muted-foreground">{l.note}</span>}
                          {l.ownInvoice && (
                            <span className="ml-1.5 rounded bg-accent px-1 py-0.5 text-[10px] font-semibold text-accent-foreground">
                              own invoice
                            </span>
                          )}
                        </span>
                        <span className="tnum shrink-0 font-medium text-foreground">{formatMoney(l.amount)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            )
          })}
        </ul>
      </div>

      {/* K6 (D4, 09_30 01:08:26): custom one-time or recurring work enters
          from the services review area - "that's where the services review
          area, we would have the option to enter in custom one time or
          custom recurring." */}
      {priceEditable && onCustomWork && (
        <div className="border-t border-border px-4 py-3" data-testid="estimate-custom-work">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Custom work
          </p>
          <CustomWorkAdder answers={answers} onApply={onCustomWork} onAddToCatalog={onAddCustomTaskTitle} catalog={customTaskCatalog} />
        </div>
      )}
    </div>
  )
}

/** An open section's body: the estimate, running notes, grouped accounts,
 *  or the chapter's answer rows (each with its V1 edit affordance). */
function SectionBody({
  section,
  quote,
  answers,
  editable,
  onEdit,
  onPriceChange,
  onToggleReconAccount,
  onLineBilling,
  onRetroDiscountChange,
  onRetroBillingChange,
  onCustomWork,
  customTaskCatalog,
  onAddCustomTaskTitle,
}: {
  section: SectionDef
  quote: Quote | null
  answers: WizardAnswers
  editable: boolean
  onEdit: (chapterId: string, questionId: string, walk?: boolean) => void
  onPriceChange?: (serviceKey: string, dollars: number | null) => void
  /** L4 (G7): per-account factor editing on the recon line. */
  onToggleReconAccount?: (label: string, included: boolean) => void
  /** M3: the per-line billing model writer. */
  onLineBilling?: (serviceKey: string, patch: Partial<LineBillingConfig>) => void
  onRetroDiscountChange?: (percent: number | null) => void
  /** M7 (A11): the retro cleanup's billing frequency (null = up front). */
  onRetroBillingChange?: (frequency: 'monthly' | 'quarterly' | 'annual' | null) => void
  onCustomWork?: (patch: Partial<WizardAnswers>) => void
  customTaskCatalog?: { id: number; name: string }[]
  onAddCustomTaskTitle?: (name: string) => void
}) {
  if (section.kind === 'quote') {
    if (!quote) return null
    return (
      <EstimateSection
        quote={quote}
        answers={answers}
        priceEditable={editable && onPriceChange != null}
        onPriceChange={onPriceChange}
        onToggleReconAccount={onToggleReconAccount}
        onLineBilling={onLineBilling}
        onRetroDiscountChange={onRetroDiscountChange}
        onRetroBillingChange={onRetroBillingChange}
        onCustomWork={onCustomWork}
        customTaskCatalog={customTaskCatalog}
        onAddCustomTaskTitle={onAddCustomTaskTitle}
      />
    )
  }
  if (section.kind === 'notes') {
    /* Running notes captured mid-wizard ride along to the review and, at
        conversion, into the client's notes. */
    return (
      <ul className="divide-y divide-border px-4" data-testid="review-running-notes">
        {(answers.runningNotes ?? []).map((n, i) => (
          <li key={`${n.at}-${i}`} className="py-2.5" data-testid="running-note">
            <p className="text-sm text-foreground">{n.text}</p>
            <p className="tnum mt-0.5 text-[11px] text-muted-foreground">{noteLabel(n.at)}</p>
          </li>
        ))}
      </ul>
    )
  }
  if (section.chapter.id === 'balance') {
    return <ReviewAccounts answers={answers} editable={editable} onEdit={onEdit} />
  }
  return (
    <dl className="divide-y divide-border px-4">
      {section.questions
        .map((q) => ({ q, text: q.summarize(answers) }))
        .filter((r): r is { q: QuestionDef; text: string } => r.text != null)
        .map(({ q, text }) => (
          <div key={q.id} className="group flex flex-col gap-1 py-2.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
            <dt className="min-w-0 text-xs text-muted-foreground">{q.title}</dt>
            <dd className={cn(
              'flex w-full min-w-0 gap-1.5 break-words text-left text-sm text-foreground [&_span]:min-w-0 sm:w-auto sm:flex-1',
              text.includes('\n') ? 'items-start sm:text-left' : 'items-baseline sm:text-right',
            )}>
              {/* L5 (J1, 10_06 01:07:49): the EIN masks password-style with a
                  hide/unhide toggle - "we can verify what that is." */}
              {q.id === 'tax-id' && typeof answers.taxId === 'string' && answers.taxId.trim() !== '' ? (
                <MaskedValue
                  value={answers.taxId}
                  masked={maskTaxId(answers.taxId)}
                  label="EIN"
                  testid="review-ein"
                />
              ) : (
                <ReviewValue question={q} text={text} />
              )}
              {editable && (
                <RowEditButton
                  label={q.title}
                  testid={`edit-row-${q.id}`}
                  onClick={() => q.id === 'has-cpa'
                    ? onEdit(section.chapter.id, q.id, true)
                    : onEdit(section.chapter.id, q.id)}
                />
              )}
            </dd>
          </div>
        ))}
    </dl>
  )
}

function ReviewList({ text, questionId }: { text: string; questionId?: string }) {
  if (questionId === 'owners' && text.includes('\n')) {
    return (
      <ul className="space-y-1">
        {text.split('\n').map((name) => (
          <li key={name} className="flex gap-1.5"><span aria-hidden>•</span><span>{name}</span></li>
        ))}
      </ul>
    )
  }
  if (!text.includes('\n')) return <span>{text}</span>
  return (
    <div className="space-y-2">
      {text.split(/\n{2,}/).filter((chunk) => chunk.trim()).map((chunk, index) => {
        const prose = chunk.split('\n').filter((line) => !line.trimStart().startsWith('•'))
        const items = chunk.split('\n').filter((line) => line.trimStart().startsWith('•'))
        return (
          <div key={index}>
            {prose.length > 0 && <p className="whitespace-pre-line">{prose.join('\n')}</p>}
            {items.length > 0 && (
              <ul className="space-y-1">
                {items.map((item, itemIndex) => (
                  <li key={`${itemIndex}-${item}`} className="flex gap-1.5">
                    <span aria-hidden>•</span>
                    <span>{item.trimStart().replace(/^•\s*/, '')}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )
      })}
    </div>
  )
}

function ServicesReviewValue({ text }: { text: string }) {
  const [standardBlock, addonBlock] = text.split('\n\nAdd-ons:\n')
  const standards = standardBlock.replace(/^Standards:\n/, '').split('\n').filter((line) => line.startsWith('•'))
  const addons = (addonBlock ?? '').split('\n').filter((line) => line.startsWith('•'))
  return (
    <div className="min-w-0 space-y-3" data-testid="services-review">
      <section aria-label="Standards">
        <p className="mb-1 text-xs font-medium text-muted-foreground">Standards</p>
        <ul className="space-y-1">
          {standards.map((item) => (
            <li key={item} className="flex gap-1.5"><span aria-hidden>•</span><span>{item.replace(/^•\s*/, '')}</span></li>
          ))}
        </ul>
      </section>
      {addons.length > 0 && (
        <details data-testid="service-addons">
          <summary className="cursor-pointer text-xs font-medium text-firm-brand-strong" data-testid="service-addons-toggle">
            Add-ons ({addons.length})
          </summary>
          <ul className="mt-1.5 space-y-1">
            {addons.map((item) => (
              <li key={item} className="flex gap-1.5"><span aria-hidden>•</span><span>{item.replace(/^•\s*/, '')}</span></li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}

function ReviewValue({ question, text }: { question: QuestionDef; text: string }) {
  return question.id === 'services' ? <ServicesReviewValue text={text} /> : <ReviewList text={text} questionId={question.id} />
}

// ── The section model (V2 accordion) ──────────────────────────────────────

type SectionDef =
  | { kind: 'chapter'; id: string; chapter: ChapterDef; questions: QuestionDef[] }
  | { kind: 'quote'; id: 'quote' }
  | { kind: 'notes'; id: 'notes' }

type Phase = 'review' | 'duplicates' | 'submitted'

export function ReviewScreen({
  intakeId,
  answers,
  quote,
  status,
  canConvert,
  managers,
  bookkeepers,
  clientId,
  onEdit,
  onPriceChange,
  onToggleReconAccount,
  onLineBilling,
  onRetroDiscountChange,
  onRetroBillingChange,
  onCustomWork,
  customTaskCatalog,
  onAddCustomTaskTitle,
  acceptedEstimateSnapshot,
  agreementTemplate,
}: {
  intakeId: number
  answers: WizardAnswers
  quote: Quote | null
  status: 'draft' | 'pending_review' | 'accepted' | 'completed' | 'archived'
  canConvert: boolean
  managers: StaffOption[]
  bookkeepers: StaffOption[]
  clientId: number | null
  /** V1: opens the question's hero card in the edit overlay (never navigates). */
  onEdit: (chapterId: string, questionId: string, walk?: boolean) => void
  /** V4: direct per-line price editing; present only on the editable review. */
  onPriceChange?: (serviceKey: string, dollars: number | null) => void
  /** L4 (G7): per-account factor editing on the recon line. */
  onToggleReconAccount?: (label: string, included: boolean) => void
  /** M3: the per-line billing model writer (editable review). */
  onLineBilling?: (serviceKey: string, patch: Partial<LineBillingConfig>) => void
  /** K6 (D6): retro bulk-discount percent writer (editable review only). */
  onRetroDiscountChange?: (percent: number | null) => void
  /** M7 (A11): retro billing-frequency writer (editable review only). */
  onRetroBillingChange?: (frequency: 'monthly' | 'quarterly' | 'annual' | null) => void
  /** K6 (D3/D4): custom work writer (editable review only). */
  onCustomWork?: (patch: Partial<WizardAnswers>) => void
  /** K3: custom task titles catalog for the type-ahead. */
  customTaskCatalog?: { id: number; name: string }[]
  onAddCustomTaskTitle?: (name: string) => void
  acceptedEstimateSnapshot?: AcceptedEstimateSnapshot | null
  agreementTemplate?: AgreementTemplate | null
}) {
  const [agreementOpen, setAgreementOpen] = useState(false)
  const [phase, setPhase] = useState<Phase>('review')
  const [duplicates, setDuplicates] = useState<DuplicateCandidate[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [convertOpen, setConvertOpen] = useState(false)
  // L4 (K1): the proposal compose dialog (prefilled default, edit per send).
  const [composeOpen, setComposeOpen] = useState(false)
  // L6 (I3): the acceptance gate - conversion opens once the estimate is
  // accepted; accepting flips the page's status server-side. The wizard's
  // liveStatus is frozen at mount, so a successful accept also flips the
  // local mirror (acceptedLocally) - the refresh then confirms it.
  const [accepting, setAccepting] = useState(false)
  const [acceptedLocally, setAcceptedLocally] = useState(false)
  // The wizard's liveStatus is frozen at mount, so submit/accept mirror the
  // server flips locally; router.refresh() then confirms them.
  const [submittedLocally, setSubmittedLocally] = useState(false)
  const effectiveStatus =
    acceptedLocally || status === 'accepted'
      ? 'accepted'
      : submittedLocally
        ? 'pending_review'
        : status
  const isAccepted = effectiveStatus === 'accepted'
  const router = useRouter()
  const acceptEstimate = async () => {
    setAccepting(true)
    try {
      const res = await acceptIntakeEstimate(intakeId)
      if (!res.ok) {
        toast.error(res.error)
        return
      }
      toast.success('Estimate marked accepted - conversion is open.')
      setAcceptedLocally(true)
      // From the success screen, return to the review so the accepted state
      // (convert unlocked) shows immediately; the refresh confirms it.
      if (phase === 'submitted') setPhase('review')
      router.refresh()
    } finally {
      setAccepting(false)
    }
  }
  // K6 (F1, 09_30 01:00:58-01:02:53): the confirm-green model replaces the
  // V2 accordion - "It should default to all of them being open... you click
  // a check mark and it turns it green. Boom. And it closes it... when
  // you're done they're all green." Left = complete (green), right = edit.
  const [confirmed, setConfirmed] = useState<ReadonlySet<string>>(
    () => new Set(answers.reviewConfirmations ?? []),
  )
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  // D8 (01:07:50): after the first proposal send the button reads Resend.
  const [proposalSent, setProposalSent] = useState(false)

  const editable = status === 'draft'

  // L6 (I1, 10_06 00:53:44): the average month's stars beside the estimate
  // price - the price↔workload gut check ("450 on 10 stars, always burnt").
  const starsPerMonth = useMemo(() => {
    const schedule = answers.routineSchedule
    if (!schedule || Object.keys(schedule).length === 0) return null
    const year = new Date().getFullYear()
    const stars = averageMonthlyStars(deriveRoutineTasks(answers), schedule, year)
    return stars > 0 ? stars : null
  }, [answers])

  // ── The section list, in display order: chapters, then the estimate,
  //    then running notes. ──
  const sections: SectionDef[] = []
  for (const chapter of visibleChapters(answers)) {
    const questions = visibleQuestions(chapter, answers)
    const rows = questions
      .map((q) => ({ q, text: q.summarize(answers) }))
      .filter((r) => r.text != null)
    // I3: the balance chapter's rows all fold into the grouped accounts
    // section; render it whenever accounts exist. L5 (J3): an answered
    // equity setup also keeps the section (the Equity box lists the plan).
    const isAccountsChapter = chapter.id === 'balance'
    if (rows.length === 0 && !isAccountsChapter) continue
    if (isAccountsChapter && allAccounts(answers).length === 0 && !answers.equitySetup) continue
    sections.push({ kind: 'chapter', id: chapter.id, chapter, questions })
  }
  if (quote && quote.lines.length > 0) {
    sections.push({ kind: 'quote', id: 'quote' })
  }
  if ((answers.runningNotes ?? []).length > 0) {
    sections.push({ kind: 'notes', id: 'notes' })
  }

  const isOpen = (id: string) => !confirmed.has(id) && !collapsed.has(id)
  // The chevron manually collapses/expands without touching the review state.
  const toggleSection = (id: string) =>
    setCollapsed((cur) => {
      const next = new Set(cur)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  // The confirm check: green + collapse; uncheck reopens (and ungreens).
  const toggleConfirm = (id: string) =>
    setConfirmed((cur) => {
      const next = new Set(cur)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      onCustomWork?.({ reviewConfirmations: [...next] })
      return next
    })
  // "...when you're done they're all green. And then the final estimate at
  // the bottom thing turns green." The estimate greens itself once every
  // chapter section is confirmed.
  const chapterIds = sections.filter((s) => s.kind === 'chapter').map((s) => s.id)
  const allChaptersConfirmed = chapterIds.length > 0 && chapterIds.every((id) => confirmed.has(id))

  /** V2's collapsed one-liner, per section. */
  const summaryFor = (section: SectionDef): string | null => {
    if (section.kind === 'quote') {
      if (!quote) return null
      // L4 (G3, 10_06 01:14:26): the condensed panel mirrors the grouped
      // estimate - one-time top, the five frequency buckets middle, retro
      // bottom; cadence totals at their own cadence (never amortized).
      const estimate = buildBucketedEstimate(quote, answers)
      const parts: string[] = []
      if (estimate.oneTimeTotal > 0 || estimate.oneTime.length > 0) parts.push(`One-time ${formatMoney(estimate.oneTimeTotal)}`)
      for (const g of estimate.groups) {
        if (g.bucket === 'daily') parts.push(`Daily ${formatMoney(g.perMonth)}/mo`)
        else if (g.bucket === 'weekly') parts.push(`Weekly ${formatMoney(g.perMonth)}/mo`)
        else if (g.bucket === 'monthly') parts.push(`Monthly ${formatMoney(g.perMonth)}/mo`)
        else if (g.bucket === 'quarterly') parts.push(`Quarterly ${formatMoney(g.perYear)}/quarter`)
        else if (g.bucket === 'annual') parts.push(`Annual ${formatMoney(g.perYear)}/yr`)
      }
      if (estimate.retroTotal > 0 || estimate.retroItems.length > 0) parts.push(`Retro ${formatMoney(estimate.retroTotal)}`)
      return parts.length > 0 ? parts.join(' · ') : `${formatMoney(quote.totals.effectiveMonthly)}/mo effective`
    }
    if (section.kind === 'notes') {
      const n = (answers.runningNotes ?? []).length
      return `${n} note${n === 1 ? '' : 's'}`
    }
    if (section.chapter.id === 'balance') {
      const counts = new Map<string, number>()
      for (const a of allAccounts(answers)) {
        const t = (a.accountType ?? 'other').trim().toLowerCase()
        counts.set(t, (counts.get(t) ?? 0) + 1)
      }
      return [...counts.entries()]
        .map(([t, n]) => `${n} ${ACCOUNT_TYPE_LABELS[t] ?? t}`)
        .join(' · ')
    }
    const rows = section.questions
      .map((q) => ({ text: q.summarize(answers) }))
      .filter((r): r is { text: string } => r.text != null)
    if (rows.length === 0) return null
    return rows.length > 1 ? `${rows[0].text} · +${rows.length - 1} more` : rows[0].text
  }

  const titleFor = (section: SectionDef): string =>
    section.kind === 'quote' ? 'Estimate' : section.kind === 'notes' ? 'Running notes' : section.chapter.label

  // L4 (K1, 10_06 01:01:28): the proposal email composes before sending -
  // the dialog prefills the rendered default copy, edits are per-send.

  const submit = async (force: boolean) => {
    setBusy(true)
    setError(null)
    if (!force) {
      const dup = await checkDuplicates({ legalName: answers.legalName, taxId: answers.taxId })
      if (!dup.ok) {
        setBusy(false)
        setError(dup.error)
        return
      }
      if (dup.data.length > 0) {
        setBusy(false)
        setDuplicates(dup.data)
        setPhase('duplicates')
        return
      }
    }
    const res = await submitIntakeForReview(intakeId)
    setBusy(false)
    if (!res.ok) {
      setError(res.error)
      return
    }
    setSubmittedLocally(true)
    setPhase('submitted')
  }

  if (status === 'completed' && clientId != null) {
    return (
      <div className="rounded-xl border border-border bg-card p-6 text-center" data-testid="converted-state">
        <CheckCircle2 className="mx-auto h-8 w-8 text-status-on-track" aria-hidden />
        <h2 className="mt-3 font-display text-lg font-semibold text-foreground">
          This intake is converted
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Answers stay editable here and cascade to the client record.
        </p>
        <Button asChild className="mt-4">
          <Link href={`/clients/${clientId}`}>
            Open the client
            <ArrowRight className="h-4 w-4" aria-hidden />
          </Link>
        </Button>
      </div>
    )
  }

  if (phase === 'submitted') {
    return (
      <div className="rounded-xl border border-border bg-card p-6 text-center" data-testid="submitted-success">
        <CheckCircle2 className="mx-auto h-8 w-8 text-status-on-track" aria-hidden />
        <h2 className="mt-3 font-display text-lg font-semibold text-foreground">
          Submitted for review
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {answers.legalName} is in the review queue. Once the client accepts the estimate, a
          manager can convert it to a client.
        </p>
        <div className="mt-4 flex items-center justify-center gap-3">
          {/* L6 (I3): the gate holds on the success screen too - acceptance
              first, conversion after (00:58:22). */}
          {canConvert && (
            <>
              <Button
                variant="action"
                onClick={() => void acceptEstimate()}
                disabled={accepting}
                data-testid="accept-estimate"
              >
                {accepting ? 'Marking…' : 'Mark estimate accepted'}
              </Button>
              <Button variant="outline" disabled data-testid="convert-button" aria-disabled="true">
                Convert to client
              </Button>
            </>
          )}
          <Button asChild variant="outline">
            <Link href="/intake">Back to intakes</Link>
          </Button>
        </div>
        {canConvert && (
          <ConvertDialog
            intakeId={intakeId}
            intakeName={answers.legalName ?? 'this intake'}
            managers={managers}
            bookkeepers={bookkeepers}
            open={convertOpen}
            onOpenChange={setConvertOpen}
          />
        )}
      </div>
    )
  }

  return (
    <div className="space-y-5" data-testid="review-screen">
      {/* K6 (D8, 09_30 01:07:50): the proposal email lives top-right -
          "that'll be your resend." After the first send it reads Resend. */}
      {(effectiveStatus === 'draft' || effectiveStatus === 'pending_review' || effectiveStatus === 'accepted') && canConvert && quote != null && phase === 'review' && (
        <div className="flex justify-end gap-2">
          {/* K8 (D8): the email template options ride the same top-right row. */}
          <QuoteTemplateButton />
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="email-proposal"
            onClick={() => setComposeOpen(true)}
          >
            <Mail className="h-3.5 w-3.5" aria-hidden />
            {proposalSent ? 'Resend proposal' : 'Email proposal'}
          </Button>
        </div>
      )}
      <QuoteEmailCompose
        intakeId={intakeId}
        open={composeOpen}
        onOpenChange={setComposeOpen}
        onSent={() => setProposalSent(true)}
      />
      <div className="space-y-4">
        {sections.map((section) => {
          const isConfirmed = confirmed.has(section.id)
          // K6 (F1): all sections default open; confirm greens + collapses.
          const open = isOpen(section.id)
          // The estimate greens itself once every chapter is confirmed.
          const greened = isConfirmed || (section.kind === 'quote' && allChaptersConfirmed)
          const title = titleFor(section)
          const summary = summaryFor(section)
          const first = section.kind === 'chapter' ? section.questions[0] : undefined
          return (
            <section
              key={section.id}
              className={cn(
                'rounded-xl border bg-card transition-colors duration-200',
                greened ? 'border-status-on-track bg-status-on-track-bg/30' : 'border-border',
              )}
              data-chapter={section.kind === 'chapter' ? section.chapter.id : undefined}
              data-confirmed={greened || undefined}
              data-testid={section.kind === 'quote' ? 'review-quote' : `review-section-${section.id}`}
            >
              <div
                className={cn(
                  'flex items-center gap-1 px-4 py-2.5',
                  open && 'border-b border-border',
                )}
              >
                {/* K6 (F1): the confirm check on the left - "left side is
                    complete, right side is not complete" (edit stays right). */}
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={isConfirmed}
                  aria-label={`Mark ${title} reviewed`}
                  data-testid={`section-confirm-${section.id}`}
                  onClick={() => toggleConfirm(section.id)}
                  className={cn(
                    'flex h-5 w-5 shrink-0 items-center justify-center rounded border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                    isConfirmed
                      ? 'border-status-on-track bg-status-on-track text-white'
                      : 'border-input bg-card hover:border-firm-brand/60',
                  )}
                >
                  {isConfirmed && <Check className="h-3.5 w-3.5" aria-hidden />}
                </button>
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={`review-panel-${section.id}`}
                  data-testid={`section-toggle-${section.id}`}
                  onClick={() => toggleSection(section.id)}
                  className="flex min-w-0 flex-1 items-center justify-between gap-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  <span className="min-w-0">
                    <span className="block text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      {title}
                      {section.kind === 'notes' && (
                        <span className="tnum ml-1.5">{(answers.runningNotes ?? []).length}</span>
                      )}
                    </span>
                    {!open && summary && (
                      <span
                        className="mt-0.5 block truncate text-xs normal-case tracking-normal text-muted-foreground"
                        data-testid={`section-summary-${section.id}`}
                      >
                        {summary}
                      </span>
                    )}
                  </span>
                  <ChevronDown
                    className={cn('h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')}
                    aria-hidden
                  />
                </button>
                <span className="flex shrink-0 items-center gap-2">
                  {section.kind === 'quote' && quote && (
                    <span className="tnum text-sm font-semibold text-money-strong" data-testid="quote-total">
                      {formatMoney(quote.totals.effectiveMonthly)}
                      <span className="ml-1 text-xs font-medium text-muted-foreground">/mo effective</span>
                      {/* L6 (I1, 10_06 00:53:44): the workload figure beside
                          the price - "every time I've done 450 on 10 stars
                          I've been burnt." One star = one scheduled task
                          occurrence; the average month's count. */}
                      {starsPerMonth != null && (
                        <span
                          className="ml-2 rounded bg-accent px-1.5 py-0.5 text-[11px] font-semibold text-accent-foreground"
                          data-testid="quote-stars"
                          title="One star = one scheduled task occurrence; the average month's total across a year."
                        >
                          ≈ {starsPerMonth} ★/mo
                        </span>
                      )}
                    </span>
                  )}
                  {section.kind === 'chapter' && editable && first && (
                    <button
                      type="button"
                      onClick={() => onEdit(section.chapter.id, first.id, true)}
                      data-testid={`edit-${section.chapter.id}`}
                      className="inline-flex items-center gap-1 text-xs font-medium text-firm-brand-strong transition-colors hover:text-firm-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                    >
                      <Pencil className="h-3 w-3" aria-hidden />
                      Edit
                    </button>
                  )}
                </span>
              </div>

              {open && (
                <div id={`review-panel-${section.id}`}>
                  <SectionBody
                    section={section}
                    quote={quote}
                    answers={answers}
                    editable={editable}
                    onEdit={onEdit}
                    onPriceChange={onPriceChange}
                    onToggleReconAccount={onToggleReconAccount}
                    onLineBilling={onLineBilling}
                    onRetroDiscountChange={onRetroDiscountChange}
                    onRetroBillingChange={onRetroBillingChange}
                    onCustomWork={onCustomWork}
                    customTaskCatalog={customTaskCatalog}
                    onAddCustomTaskTitle={onAddCustomTaskTitle}
                  />
                </div>
              )}
            </section>
          )
        })}
      </div>

      {phase === 'duplicates' && (
        <div
          className="rounded-xl border border-status-due-soon bg-status-due-soon-bg p-4"
          role="alert"
          data-testid="duplicate-warning"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-status-due-soon" aria-hidden />
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-foreground">
                Possible duplicate{duplicates.length === 1 ? '' : 's'} found
              </h3>
              <ul className="mt-2 space-y-1">
                {duplicates.map((d) => (
                  <li key={d.id} className="text-sm text-foreground">
                    <span className="font-medium">{d.dbaName ?? d.legalName}</span>
                    <span className="text-muted-foreground">
                      {' '}
                      matches on {d.matchedOn === 'tax_id' ? 'tax ID (EIN)' : 'business name'}
                    </span>
                  </li>
                ))}
              </ul>
              <div className="mt-3 flex items-center gap-3">
                <Button onClick={() => submit(true)} disabled={busy} data-testid="submit-anyway">
                  {busy ? 'Submitting…' : 'Submit anyway'}
                </Button>
                <Button variant="outline" onClick={() => setPhase('review')} disabled={busy}>
                  Go back
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {error && (
        <p className="text-sm font-medium text-status-overdue" role="alert">
          {error}
        </p>
      )}

      {status === 'draft' && !submittedLocally && phase === 'review' && (
        <Button variant="action" onClick={() => submit(false)} disabled={busy} data-testid="submit-intake">
          {busy ? 'Checking…' : 'Submit for review'}
          <ArrowRight className="h-4 w-4" aria-hidden />
        </Button>
      )}

      {effectiveStatus === 'pending_review' && phase === 'review' && (
        <div className="flex flex-wrap items-center gap-3" data-testid="pending-review-actions">
          {canConvert ? (
            <>
              {/* L6 (I3, 10_06 00:58:22): the estimate must be ACCEPTED
                  before conversion - "we're not going to commit to a day of
                  the week schedule until the estimate is accepted." */}
              <Button
                variant="action"
                onClick={() => void acceptEstimate()}
                disabled={accepting}
                data-testid="accept-estimate"
              >
                {accepting ? 'Marking…' : 'Mark estimate accepted'}
              </Button>
              <span className="text-xs text-muted-foreground" data-testid="convert-gated-hint">
                Conversion opens once the client accepts the estimate - the day-of-week schedule
                finalizes then.
              </span>
              <Button variant="outline" disabled data-testid="convert-button" aria-disabled="true">
                Convert to client
              </Button>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              Waiting on a manager to review and convert.
            </p>
          )}
          <Button asChild variant="outline">
            <Link href="/intake">Back to intakes</Link>
          </Button>
        </div>
      )}

      {isAccepted && phase === 'review' && (
        <div className="flex flex-wrap items-center gap-3" data-testid="accepted-actions">
          <span
            className="rounded bg-status-on-track-bg px-2 py-1 text-[11px] font-semibold text-status-on-track"
            data-testid="accepted-badge"
          >
            Estimate accepted
          </span>
          {acceptedEstimateSnapshot && agreementTemplate && (
            <Button variant="outline" onClick={() => setAgreementOpen(true)} data-testid="preview-agreement">
              Preview service agreement
            </Button>
          )}
          {canConvert ? (
            <Button variant="action" onClick={() => setConvertOpen(true)} data-testid="convert-button">
              Convert to client
            </Button>
          ) : (
            <p className="text-sm text-muted-foreground">
              Accepted - waiting on a manager to convert.
            </p>
          )}
          <Button asChild variant="outline">
            <Link href="/intake">Back to intakes</Link>
          </Button>
        </div>
      )}

      {acceptedEstimateSnapshot && agreementTemplate && (
        <EngagementAgreementDialog
          open={agreementOpen}
          onOpenChange={setAgreementOpen}
          snapshot={acceptedEstimateSnapshot}
          template={agreementTemplate}
        />
      )}

      {canConvert && (
        <ConvertDialog
          intakeId={intakeId}
          intakeName={answers.legalName ?? 'this intake'}
          managers={managers}
          bookkeepers={bookkeepers}
          open={convertOpen}
          onOpenChange={setConvertOpen}
        />
      )}
    </div>
  )
}
