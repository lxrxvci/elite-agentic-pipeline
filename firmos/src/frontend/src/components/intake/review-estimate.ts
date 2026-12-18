import {
  QBO_TIER_LABEL,
  isFebruaryBilledService,
  isReconciliationBillableAccount,
  parseDaysOfWeek,
  type Month,
  type Quote,
  type QuoteLine,
  type RetroactiveMonthAmount,
  type RetroactiveQuoteComponent,
} from '@firmos/domain'

import type { IntakeAccountInput } from '@/server/intake'
import { statementDayForIntakeAccount } from '@/shared/lib/account-types'
import {
  billingAmountForPeriod,
  defaultLineBilling,
  resolveLineBilling,
  round2 as round2Billing,
  type BillingFrequency,
  type LineBillingConfig,
} from '@/shared/lib/line-billing'
import {
  ROUTINE_BUCKETS,
  isRoutineBucket,
  weekdayOccurrencesInMonth,
  type RoutineBucket,
  type RoutineSchedule,
} from '@/shared/lib/routine-schedule'

import { formatMoney } from './format'
import { allAccounts, type WizardAnswers } from './registry'

/**
 * J4 (V5/V6/V7, meeting #3 01:02:53-01:06:58): the review screen's bucketed
 * estimate view-model. Pure: a server-computed Quote plus the wizard answers
 * in, display rows out - the UI never prices anything itself.
 *
 *  - V6: recurring lines group into the five routine buckets, reading the
 *    committed form_data.routineSchedule when present (a line's bucket is
 *    its task's bucket; lines with no schedule mapping fall back to their
 *    engine bucket). Every line shows its math normalized to the quote
 *    engine's effective-monthly conventions ($/mo), so the numbers always
 *    reconcile with the totals.
 *  - V7: one-time money (QBO setup, missed filings, the retroactive cleanup
 *    split by period) lists separately - never mixed into recurring, never
 *    double counted.
 *  - V5: the per-account lines carry the accounts their breakdown lists.
 */

// ── Shared line helpers (the panel + review both render these) ────────────

/** Display name for a quote line; the recommended QBO tier is called out. */
export function quoteLineName(quote: Quote, line: QuoteLine): string {
  if (quote.qbo && line.service_key === quote.qbo.serviceKey && quote.qbo.recommended) {
    return `${QBO_TIER_LABEL[quote.qbo.tier]} (recommended)`
  }
  return line.product_name
}

/**
 * A line's net per billing cycle: the direct price override (J4/V4) wins,
 * else the legacy per-cycle discount nets out of the standard amount; both
 * clamp at zero (engine rule). null when the line is unpriced.
 */
export function quoteLineNet(line: QuoteLine): number | null {
  if (line.price_override != null) return Math.max(0, line.price_override)
  if (line.amount == null) return null
  return Math.max(0, line.amount - (line.discount ?? 0))
}

/** The per-line cadence basis for price editing ("per month", "one-time").
 *  Monthly-bucket lines follow the engagement's billing cycle; the periodic
 *  buckets name their own period. */
export function lineCycleLabel(line: QuoteLine, cycle: number): string {
  switch (line.bucket) {
    case 'one_time':
      return 'one-time'
    case 'quarterly':
      return 'per quarter'
    case 'annual':
      return 'per year'
    default:
      if (cycle === 3) return 'per quarter'
      if (cycle === 6) return 'every 6 months'
      if (cycle === 12) return 'per year'
      return 'per month'
  }
}

// ── V5 breakdown accounts ─────────────────────────────────────────────────

/** The accounts the reconciliation line bills for - the server's exact rule
 *  (statement-day-bearing accounts minus loan/merchant types, §6.5), so the
 *  breakdown count always matches the quote's per-account quantity. */
export function reconciliationAccounts(answers: WizardAnswers): IntakeAccountInput[] {
  return allAccounts(answers).filter((a) =>
    isReconciliationBillableAccount({
      account_type: a.accountType,
      statement_day: statementDayForIntakeAccount(a),
    }),
  )
}

const BANK_FEED_TYPES = new Set(['checking', 'savings', 'credit_card'])

/** The money accounts whose feeds the bank-feed line manages. */
export function bankFeedAccounts(answers: WizardAnswers): IntakeAccountInput[] {
  return allAccounts(answers).filter((a) =>
    BANK_FEED_TYPES.has(String(a.accountType ?? '').trim().toLowerCase()),
  )
}

/** Which service keys get an itemized account breakdown, and which list. */
export const BREAKDOWN_ACCOUNTS: Partial<
  Record<string, (answers: WizardAnswers) => IntakeAccountInput[]>
> = {
  bank_feed_management: bankFeedAccounts,
  account_reconciliations: reconciliationAccounts,
}

// ── V6 bucket mapping ─────────────────────────────────────────────────────

/** service_key -> the routine-scheduler task keys that carry its cadence. */
const SERVICE_TASK_KEYS: Record<string, readonly string[]> = {
  bank_feed_management: ['categorize_transactions'],
  account_reconciliations: ['reconcile_accounts'],
  merchant_account_reconciliation: ['merchant-reconciliation'],
  record_bills: ['record-bills'],
  // M1 (A12, 10_10 00:50:38): the deposits line was missing here and fell
  // back to the engine bucket - a weekly record-deposits rendered under
  // monthly on the estimate ("thrown in with monthly… should have been
  // part of the weekly").
  record_deposits: ['record-deposits'],
  monthly_reporting_5: ['send_reports'],
  monthly_reporting_10: ['send_reports'],
  monthly_reporting_15: ['send_reports'],
  quarterly_reporting: ['send_reports'],
  semi_annual_reporting: ['send_reports'],
  annual_reporting: ['send_reports'],
  '1099_collection': ['1099-collection'],
  '1099_full_management': ['1099-management'],
  '1099_per_filing': ['1099-management', '1099-collection'],
  process_payroll: ['payroll-handling'],
  payroll_quarterly_filings: ['payroll-handling'],
  payroll_state_local_payments: ['payroll-handling'],
  payroll_hours_commission_calculations: ['payroll-handling'],
  payroll_corrections: ['payroll-handling'],
}

export function taskKeysFor(line: QuoteLine): string[] {
  const direct = SERVICE_TASK_KEYS[line.service_key]
  if (direct) return [...direct]
  if (/^specialty_report_\d+(_retro)?$/.test(line.service_key)) {
    const name = line.product_name
      .replace(/^Specialty Report: /, '')
      .replace(/^Missed past filings: /, '')
    return [`specialty:${name}`]
  }
  if (line.service_key.startsWith('custom_item_') || line.service_key.startsWith('custom_rule_')) return [`custom:${line.product_name}`]
  return []
}

const ENGINE_BUCKET_FALLBACK: Record<string, RoutineBucket> = {
  monthly: 'monthly',
  payroll_monthly: 'monthly',
  quarterly: 'quarterly',
  annual: 'annual',
}

/** A recurring line's display bucket: the committed routine schedule wins
 *  (per-service frequencies), the engine's pricing bucket otherwise.
 *  one-time lines have no bucket (V7 separates them). */
export function estimateLineBucket(
  line: QuoteLine,
  schedule: RoutineSchedule | null | undefined,
  reportDefinitions?: WizardAnswers['reportDefinitions'],
): RoutineBucket | null {
  if (line.bucket === 'one_time') return null
  if (schedule && Object.keys(schedule).length > 0) {
    for (const key of taskKeysFor(line)) {
      const bucket = schedule[key]?.bucket
      if (isRoutineBucket(bucket)) return bucket
    }
  }
  const specialty = /^specialty_report_(\d+)$/.exec(line.service_key)
  const reportFrequency = specialty ? reportDefinitions?.[Number(specialty[1]) - 1]?.frequency : undefined
  if (reportFrequency === 'annual' || reportFrequency === 'quarterly') return reportFrequency
  return ENGINE_BUCKET_FALLBACK[line.bucket] ?? 'monthly'
}

// ── The estimate rows ─────────────────────────────────────────────────────

export interface EstimateLine {
  key: string
  name: string
  line: QuoteLine
  bucket: RoutineBucket
  /** Natural occurrences at the selected calculation cadence. */
  calcQuantity: number
  /** M3 (10_10, 01:03:54): the resolved billing model - calc frequency,
   *  billing frequency, and the date selectors (overrides over defaults). */
  billing: import('@/shared/lib/line-billing').LineBillingConfig
  /** Net per billing cycle (override ?? net of discount), clamped. */
  cycleNet: number | null
  /** The standard per-cycle amount before any override/discount. */
  standard: number | null
  overridden: boolean
  /** A legacy stored discount is netting this line down. */
  discounted: boolean
  unpriced: boolean
  /** February-billed annual (1099s) - outside the effective monthly rate. */
  februaryBilled: boolean
  /** The visible math ("5 accounts × $25 = $125/mo"); null when trivial. */
  math: string | null
  /** The effective-monthly contribution; null when excluded from the rate. */
  perMonth: number | null
}

export interface RetroComponentView {
  key: string
  name: string
  detail: string
  amount: number
}

export interface OneTimeItem {
  key: string
  name: string
  amount: number | null
  standard: number | null
  overridden: boolean
  unpriced: boolean
  /** Retro cleanup: the months x rate math. */
  math: string | null
  /** Retro cleanup split by period (V7): one entry per calendar year. */
  periods: { label: string; months: number }[] | null
  components?: RetroComponentView[]
}

export interface EstimateBucketGroup {
  bucket: RoutineBucket
  lines: EstimateLine[]
  /** Sum of the group's effective-monthly contributions. */
  perMonth: number
  /** L4 (G2, 10_06 01:07:03): the annual bucket's honest total - annual
   *  lines are NEVER amortized into a monthly figure ("an annual $150…
   *  amortized into a monthly figure confuses"). Sum of the lines' cycle nets. */
  perYear: number
}

export interface BucketedEstimate {
  billingCycle: number
  groups: EstimateBucketGroup[]
  oneTime: OneTimeItem[]
  oneTimeTotal: number
  /** K6 (D7): the retro block at the BOTTOM - the cleanup + missed filings,
   *  never mixed into recurring or the plain one-time fees. */
  retroItems: OneTimeItem[]
  retroTotal: number
  retroDiscountPercent: number | null
  /** M7 (A11, 10_10 00:53:32): the cleanup's month count + per-month rate
   *  (the discounted or overridden total spread per month), so the 12-month
   *  projection can spread installments at the retro billing frequency.
   *  Null when the retro block is unpriced. */
  retroMonths: number
  retroPerMonth: number | null
  /** Actual net monthly cleanup amounts when lifecycle dates prorate the schedule. */
  retroMonthlyAmounts?: { year: number; month: number; amount: number }[]
  unpricedRecurringCount: number
}

const round2 = (n: number): number => Math.round(n * 100) / 100

function retroComponentViews(
  components: RetroactiveQuoteComponent[],
  months: number,
  discountFactor: number,
  target: number,
  monthlyAmounts?: RetroactiveMonthAmount[],
): RetroComponentView[] {
  const rows = components.map((component) => {
    const unit = component.bucket === 'annual' ? 'yr' : component.bucket === 'quarterly' ? 'qtr' : 'mo'
    const quantity = round2(component.quantity)
    const rate = component.unitPrice ?? component.cycleNet
    const activeAccountMonths = monthlyAmounts?.reduce((sum, month) => sum + month.reconciliationAccountCount, 0) ?? 0
    const proratedReconciliation = component.serviceKey === 'account_reconciliations' && monthlyAmounts != null
    return {
      key: component.serviceKey,
      name: component.productName,
      detail: proratedReconciliation
        ? `${activeAccountMonths} active account-month${activeAccountMonths === 1 ? '' : 's'} × ${formatMoney(rate)}`
        : `${quantity === 1 ? '' : `${quantity} × `}${formatMoney(rate)}/${unit} · ${formatMoney(component.monthlyRate)}/mo × ${months} month${months === 1 ? '' : 's'}`,
      amount: proratedReconciliation
        ? round2(activeAccountMonths * rate * discountFactor)
        : round2(component.monthlyRate * months * discountFactor),
    }
  })
  if (rows.length > 0) {
    const allocated = rows.reduce((sum, row) => sum + row.amount, 0)
    const last = rows[rows.length - 1]
    last.amount = round2(last.amount + round2(target - allocated))
  }
  return rows
}

/** Effective-monthly normalization per the engine's own conventions. */
function perMonthFor(line: QuoteLine, cycleNet: number | null, cycle: number): number | null {
  if (cycleNet == null) return null
  switch (line.bucket) {
    case 'monthly':
    case 'payroll_monthly':
      return round2(cycleNet / cycle)
    case 'quarterly':
      return round2(cycleNet / 3)
    case 'annual':
      return isFebruaryBilledService(line.service_key) ? null : round2(cycleNet / 12)
    default:
      return null
  }
}

/** Months between occurrences for a specialty-report line, derived from its
 *  cycle-normalized quantity (quantity = cycle / period months). */
const CADENCE_BY_MONTHS: Record<number, string> = {
  3: 'quarter',
  6: '6 months',
  12: 'year',
}

/** The visible math for a recurring line - always reconciling with the
 *  engine's own quantity and price. */
function lineMath(
  line: QuoteLine,
  perMonth: number | null,
  cycle: number,
  answers: WizardAnswers,
  displayAmount: number | null,
): string | null {
  if (line.unit_price == null) return null
  if (line.service_key === '1099_per_filing') {
    const count = naturalCalcQuantity(line, cycle, answers)
    const annualAmount = displayAmount ?? round2(line.unit_price * count)
    const filingLabel = `${count} filing${count === 1 ? '' : 's'}`
    return annualAmount === round2(line.unit_price * count)
      ? `${filingLabel} × ${formatMoney(line.unit_price)}/filing = ${formatMoney(annualAmount)}/year · billed each February`
      : `${filingLabel} · ${formatMoney(annualAmount)}/year total · billed each February`
  }
  // February-billed annuals sit outside the effective monthly rate - the
  // math says so instead of normalizing.
  if (line.bucket === 'annual' && isFebruaryBilledService(line.service_key)) {
    return `${formatMoney(line.unit_price)}/year · billed each February`
  }
  if (perMonth == null) return null
  const rate = formatMoney(line.unit_price)

  // Per-unit monthly (account reconciliations): count x rate = monthly.
  if (line.service_key === 'account_reconciliations') {
    const count = round2(line.quantity / cycle)
    return `${count} account${count === 1 ? '' : 's'} × ${rate} = ${formatMoney(perMonth)}/mo`
  }
  // Custom items carry their own frequency scaling (§15: weekly x4, daily
  // x22) - Jason's example: "$200/week × 4 weeks = $800/mo".
  if (line.service_key.startsWith('custom_item_')) {
    const item = (answers.customItems ?? [])[Number(line.service_key.replace('custom_item_', '')) - 1]
    const base = item?.quantity ?? 1
    const times = base !== 1 ? ` × ${base}` : ''
    if (item?.frequency === 'weekly') {
      return `${rate}/week × 4 weeks${times} = ${formatMoney(perMonth)}/mo`
    }
    if (item?.frequency === 'daily') {
      return `${rate}/day × 22 days${times} = ${formatMoney(perMonth)}/mo`
    }
  }
  // L1 (H1): recurring custom rules price with their cadence's math.
  if (line.service_key.startsWith('custom_rule_')) {
    const rule = (answers.customRecurringRules ?? [])[Number(line.service_key.replace('custom_rule_', '')) - 1]
    const freq = rule?.scheduleType
    // L4 (G8, 10_06 01:04:50): weekly work bills per actual weekday count
    // in the month - "five Fridays in October… September only has four."
    // The line shows the next two months' honest occurrence math.
    if (freq === 'weekly') {
      const days = parseDaysOfWeek(rule?.daysOfWeek ?? null)
      const weekdays = days.length > 0 ? days : [5]
      const now = new Date()
      const thisMonth = { year: now.getFullYear(), month: now.getMonth() + 1 }
      const nextMonth = thisMonth.month === 12 ? { year: thisMonth.year + 1, month: 1 } : { year: thisMonth.year, month: thisMonth.month + 1 }
      const labelOf = (m: { year: number; month: number }) => new Date(m.year, m.month - 1, 1).toLocaleString('en-US', { month: 'short' })
      const perMonthText = (m: { year: number; month: number }) => {
        const occurrences = weekdayOccurrencesInMonth(m.year, m.month, weekdays)
        return `${labelOf(m)}: ${occurrences} × ${rate} = ${formatMoney(round2(occurrences * (line.unit_price ?? 0)))}`
      }
      return `${rate}/week · billed by the month's weekday count (${perMonthText(thisMonth)} · ${perMonthText(nextMonth)})`
    }
    if (freq === 'daily') return `${rate}/day × 22 days = ${formatMoney(perMonth)}/mo`
    if (freq === 'quarterly') return `${rate}/quarter ÷ 3 = ${formatMoney(perMonth)}/mo`
    if (freq === 'semi_annual') return `${rate}/6 months ÷ 6 = ${formatMoney(perMonth)}/mo`
    if (freq === 'annual') return `${rate}/year`
    return null // monthly custom rule: the price IS the monthly math
  }
  // Specialty reports recur on their own cadence.
  const specialty = /^specialty_report_\d+$/.test(line.service_key)
  if (specialty) {
    const months = line.quantity > 0 ? Math.round(cycle / line.quantity) : 1
    const cadence = CADENCE_BY_MONTHS[months]
    if (cadence) return `${rate}/${cadence}`
    return `${rate}/mo`
  }
  switch (line.bucket) {
    // L4 (G2, 10_06 01:07:03): cadence money shows at its own cadence -
    // quarterly and annual are never amortized into a monthly figure.
    case 'quarterly':
      return `${rate}/quarter`
    case 'annual':
      return `${rate}/year`
    default:
      // Flat monthly services: the price IS the math.
      return null
  }
}

/** The retro cleanup's per-period split (V7): months by calendar year. */
function retroPeriods(startMonth: Month, months: number, split: 'year' | 'quarter' = 'year'): { label: string; months: number }[] {
  const out: { label: string; months: number }[] = []
  let year = startMonth.year
  let month = startMonth.month
  let remaining = months
  if (split === 'quarter') {
    while (remaining > 0) {
      const quarterStartMonth = Math.floor((month - 1) / 3) * 3 + 1
      const inQuarter = Math.min(remaining, quarterStartMonth + 3 - month)
      const quarterNumber = Math.floor((month - 1) / 3) + 1
      out.push({ label: `${year} Q${quarterNumber}`, months: inQuarter })
      remaining -= inQuarter
      month += inQuarter
      if (month > 12) {
        year += 1
        month = 1
      }
    }
    return out
  }
  while (remaining > 0) {
    const inYear = Math.min(remaining, 12 - month + 1)
    out.push({ label: String(year), months: inYear })
    remaining -= inYear
    year += 1
    month = 1
  }
  return out
}

export function naturalCalcQuantity(line: QuoteLine, cycle: number, answers: WizardAnswers): number {
  if (line.calc_quantity != null) return line.calc_quantity
  if (/^specialty_report_\d+$/.test(line.service_key) && line.quantity > 0) {
    const periodMonths = Math.max(1, Math.round(cycle / line.quantity))
    const normalizedQuantity = cycle / periodMonths
    return normalizedQuantity > 0 ? line.quantity / normalizedQuantity : line.quantity
  }
  if (line.service_key.startsWith('custom_item_')) {
    const index = Number(line.service_key.replace('custom_item_', '')) - 1
    return (answers.customItems ?? [])[index]?.quantity ?? 1
  }
  if (line.service_key.startsWith('custom_rule_')) return 1
  return line.quantity
}

function calculationPriceForDisplay(
  line: QuoteLine,
  defaultConfig: LineBillingConfig,
  selectedConfig: LineBillingConfig,
  calcQuantity: number,
  legacyNet: number | null,
  honorLegacyOverride = true,
): number | null {
  if (selectedConfig.calcUnitPrice != null) return selectedConfig.calcUnitPrice
  if (honorLegacyOverride && line.price_override != null) return legacyNet
  if (line.unit_price == null) return null
  const period = selectedConfig.calcFrequency === 'daily' ? 'weekly' : selectedConfig.calcFrequency
  const now = new Date()
  const anchor = { year: now.getFullYear(), month: now.getMonth() + 1 }
  const amount = billingAmountForPeriod(defaultConfig, line.unit_price, calcQuantity, period, anchor)
  const discountScale = honorLegacyOverride && (line.discount ?? 0) > 0
    ? billingAmountForPeriod(defaultConfig, 1, 1, period, anchor)
    : 0
  const net = Math.max(0, amount - (line.discount ?? 0) * discountScale)
  return selectedConfig.calcFrequency === 'daily' ? net / 7 : net
}

/**
 * Quote + answers -> the bucketed estimate. The priced retroactive line
 * leaves the recurring list (its one-time block owns it - no double
 * counting); zero-quantity lines are noise and drop out.
 */
export function buildBucketedEstimate(quote: Quote, answers: WizardAnswers, retroSplit: 'year' | 'quarter' = 'year'): BucketedEstimate {
  const cycle = quote.billingCycle
  const schedule = answers.routineSchedule ?? null
  const byBucket = new Map<RoutineBucket, EstimateLine[]>()
  const oneTime: OneTimeItem[] = []
  let unpricedRecurringCount = 0

  for (const line of quote.lines) {
    if (line.quantity <= 0) continue
    const name = quoteLineName(quote, line)
    const net = quoteLineNet(line)
    const overridden = line.price_override != null
    const discounted = !overridden && (line.discount ?? 0) > 0
    const bucket = estimateLineBucket(line, schedule, answers.reportDefinitions)

    if (bucket == null) {
      // V7: one-time money. The priced retro line is represented by its own
      // period-split block below; the unpriced one lists here, flagged.
      if (line.service_key === 'retroactive_bookkeeping' && quote.retroactive) continue
      // K6 (D7): missed past filings are retro work - they list in the retro
      // block at the bottom, not the one-time fees up top.
      if (/^specialty_report_\d+_retro$/.test(line.service_key)) continue
      oneTime.push({
        key: line.service_key,
        name,
        amount: net,
        standard: line.amount,
        overridden,
        unpriced: line.unpriced && !overridden,
        math: null,
        periods: null,
      })
      continue
    }

    const perMonth = perMonthFor(line, net, cycle)
    if (line.unpriced && !overridden) unpricedRecurringCount += 1
    // M3: the line's billing model - defaults from its cadence + the
    // schedule's weekdays + the closing frequency (L4's bill_month carried),
    // with any form_data overrides resolved on top.
    const scheduleEntry = taskKeysFor(line)
      .map((k) => schedule?.[k])
      .find((e) => e != null)
    const defaultBilling = defaultLineBilling({
      bucket,
      scheduleWeekdays: scheduleEntry?.weekdays ?? null,
      closingFrequency: answers.bookkeepingFrequency ?? 'monthly',
      // L4 (G9): an explicit L4 assignment carries; §6.5 1099s default to
      // February (selectable like any annual line, 10_06 01:23:41).
      billMonth:
        answers.billingMonths?.[line.service_key] ??
        (isFebruaryBilledService(line.service_key) ? 2 : null),
    })
    const billing = resolveLineBilling(defaultBilling, answers.lineBilling?.[line.service_key])
    const calcQuantity = naturalCalcQuantity(line, cycle, answers)
    const calcOverridden = overridden || billing.calcUnitPrice != null
    const cycleNet = calculationPriceForDisplay(line, defaultBilling, billing, calcQuantity, net)
    const view: EstimateLine = {
      key: line.service_key,
      name,
      line,
      bucket,
      calcQuantity,
      billing,
      cycleNet,
      standard: calculationPriceForDisplay(line, defaultBilling, billing, calcQuantity, line.amount, false),
      overridden: calcOverridden,
      discounted,
      unpriced: line.unpriced && !calcOverridden,
      februaryBilled: isFebruaryBilledService(line.service_key),
      math: lineMath(line, perMonth, cycle, answers, cycleNet),
      perMonth,
    }
    const list = byBucket.get(bucket) ?? []
    list.push(view)
    byBucket.set(bucket, list)
  }

  // L4 (G5, 10_06 01:15:27): the retro cleanup breaks into per-period
  // PRICED LINES - "2025 cleanup — 6 mo × $350 = $2,100" - each period its
  // own scope, billed on completion (matching the per-year projects at
  // conversion). A flat override prices the whole cleanup, so it stays one
  // bundled line (the J4/V4 rule).
  const retroItems: OneTimeItem[] = []
  const retro = quote.retroactive
  if (retro && retro.months > 0) {
    const retroLine = quote.lines.find((l) => l.service_key === 'retroactive_bookkeeping')
    const overridden = retroLine?.price_override != null
    if (overridden) {
      retroItems.push({
        key: 'retroactive_bookkeeping',
        name: 'Retroactive bookkeeping',
        amount: retro.total,
        standard: retro.baseTotal,
        overridden: true,
        unpriced: false,
        math: null,
        periods: retroPeriods(retro.startMonth, retro.months, retroSplit),
      })
    } else {
      const discountFactor = retro.discountPercent != null ? 1 - retro.discountPercent / 100 : 1
      let monthOffset = 0
      for (const p of retroPeriods(retro.startMonth, retro.months, retroSplit)) {
        const monthlyAmounts = retro.monthlyAmounts?.slice(monthOffset, monthOffset + p.months)
        const base = monthlyAmounts != null
          ? round2(monthlyAmounts.reduce((sum, month) => sum + month.grossAmount, 0))
          : round2(p.months * retro.perMonthRate)
        const amount = monthlyAmounts != null
          ? round2(monthlyAmounts.reduce((sum, month) => sum + month.netAmount, 0))
          : round2(base * discountFactor)
        const activeAccountMonths = monthlyAmounts?.reduce((sum, month) => sum + month.reconciliationAccountCount, 0) ?? 0
        retroItems.push({
          key: `retroactive_bookkeeping_${p.label}`,
          name: `${p.label} cleanup`,
          amount,
          standard: base,
          overridden: false,
          unpriced: false,
          math: monthlyAmounts != null
            ? `${p.months} month${p.months === 1 ? '' : 's'} · ${activeAccountMonths} reconciliation account-month${activeAccountMonths === 1 ? '' : 's'}${retro.discountPercent != null ? ` − ${retro.discountPercent}%` : ''}`
            : `${p.months} month${p.months === 1 ? '' : 's'} × ${formatMoney(retro.perMonthRate)}/mo${retro.discountPercent != null ? ` − ${retro.discountPercent}%` : ''}`,
          periods: null,
          components: retroComponentViews(
            (retro.components ?? []).filter((component) => !(answers.retroExcludedServiceKeys ?? []).includes(component.serviceKey)),
            p.months,
            discountFactor,
            amount,
            monthlyAmounts,
          ),
        })
        monthOffset += p.months
      }
    }
  }
  for (const line of quote.lines) {
    if (!/^specialty_report_\d+_retro$/.test(line.service_key) || line.quantity <= 0) continue
    retroItems.push({
      key: line.service_key,
      name: quoteLineName(quote, line),
      amount: quoteLineNet(line),
      standard: line.amount,
      overridden: line.price_override != null,
      unpriced: line.unpriced && line.price_override == null,
      math: null,
      periods: null,
    })
  }

  const groups: EstimateBucketGroup[] = ROUTINE_BUCKETS.map((bucket) => {
    const lines = byBucket.get(bucket) ?? []
    return {
      bucket,
      lines,
      perMonth: round2(lines.reduce((acc, l) => acc + (l.perMonth ?? 0), 0)),
      perYear: round2(lines.reduce((acc, l) => acc + (l.cycleNet ?? 0), 0)),
    }
  }).filter((g) => g.lines.length > 0)

  return {
    billingCycle: cycle,
    groups,
    oneTime,
    // L4 (G4, 10_06 01:14:26): one-time fees NEVER include the retro blocks -
    // the engine's totalOneTime bundles them ("one-time fees $1,100 listing
    // only QBO setup while silently including retroactive cleanup"). The
    // header total is the plain one-time items only.
    oneTimeTotal: round2(oneTime.reduce((acc, i) => acc + (i.amount ?? 0), 0)),
    retroItems,
    retroTotal: round2(retroItems.reduce((acc, i) => acc + (i.amount ?? 0), 0)),
    retroDiscountPercent: retro?.discountPercent ?? null,
    // M7 (A11): months from the scoped cleanup; the installment rate is the
    // (discounted or overridden) total spread per cleanup month.
    retroMonths: retro?.months ?? 0,
    retroPerMonth: retro && retro.months > 0 && retro.total > 0 ? round2(retro.total / retro.months) : null,
    retroMonthlyAmounts: retro?.monthlyAmounts?.map((month) => ({ year: month.year, month: month.month, amount: month.netAmount })),
    unpricedRecurringCount,
  }
}

// ── M3: the frequency-grouped invoicing totals (10_10 00:55:12) ───────────

export interface BillingTotals {
  weekly: number
  monthly: number
  quarterly: number
  annual: number
}

/**
 * The sidebar totals grouped by BILLING frequency - "total weekly
 * invoicing… total monthly invoicing… total annual billing" (00:55:12).
 * The single effective-monthly number was "too subtle"; these are the
 * prominent figures. Each line bills at its resolved config's billing
 * frequency, prorated by Jason's cross-frequency rules; annual-billed lines
 * land their full calc-annual amount (assigned month noted in the UI).
 */
export function billingTotalsFor(
  groups: EstimateBucketGroup[],
  anchor: { year: number; month: number },
): BillingTotals {
  const totals: BillingTotals = { weekly: 0, monthly: 0, quarterly: 0, annual: 0 }
  for (const group of groups) {
    for (const view of group.lines) {
      const unit = view.billing.calcUnitPrice ?? view.line.price_override ?? view.line.unit_price
      if (unit == null) continue
      const period = view.billing.billingFrequency
      totals[period] = round2Billing(
        totals[period] + billingAmountForPeriod(view.billing, unit, (view.billing.calcUnitPrice != null ? 1 : view.calcQuantity), period, anchor),
      )
    }
  }
  return totals
}

// ── M4: the 12-month forward billing projection (10_10 00:56:00) ─────────

export interface ProjectionLine {
  key: string
  name: string
  amount: number
  ownInvoice: boolean
  /** Annual/quarterly lines note their landing month ("billed each January"). */
  note?: string
}

export interface ProjectionMonth {
  year: number
  month: number
  normalTotal: number
  ownInvoiceTotal: number
  lines: ProjectionLine[]
}

/** "Oct 2026" (year always present - annual lines must never "skip" months
 *  (01:11:08). */
export function projectionMonthLabel(year: number, month: number): string {
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  return `${names[month - 1]} ${year}`
}

const PROJECTION_MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const

/** Sundays in a month = the weekly series' invoice count for it. */
function sundaysInMonth(year: number, month: number): number {
  return weekdayOccurrencesInMonth(year, month, [0])
}

/**
 * The next 12 months of billing, computed per line from its resolved
 * billing model (00:56:00, 00:56:54): weekly occurrences per actual month,
 * monthly amounts, quarterly in anchor months, annual fees landing in their
 * month ("January adds the $50 1099"), weekly-BILLED lines totaled as that
 * month's weekly invoices, one-time and retro fees landing on the first
 * invoice. Own-invoice lines group separately (01:12:43).
 */
export function buildBillingProjection(
  groups: EstimateBucketGroup[],
  oneTime: OneTimeItem[],
  retroItems: OneTimeItem[],
  answers: WizardAnswers,
  anchor: { year: number; month: number },
  monthCount = 12,
  // M7 (A11, 10_10 00:53:32): the cleanup scope for installment spreading.
  retroScope?: {
    months: number
    perMonth: number | null
    monthlyAmounts?: { year: number; month: number; amount: number }[]
  } | null,
): ProjectionMonth[] {
  // M7 (A11): the retro block bills up-front on the first invoice unless a
  // billing frequency was picked - then installments of 1/3/12 cleanup
  // months land per period ("am I billing this per month, per quarter,
  // per year… keep the same logic as these other ones").
  const retroFreq = answers.retroBillingFrequency ?? null
  const retroPer = retroFreq === 'monthly' ? 1 : retroFreq === 'quarterly' ? 3 : retroFreq === 'annual' ? 12 : 0
  const retroInstallments =
    retroPer > 0 && retroScope != null && retroScope.months > 0 && retroScope.perMonth != null
      ? { months: retroScope.months, perMonth: retroScope.perMonth, monthlyAmounts: retroScope.monthlyAmounts }
      : null
  const recurring: EstimateLine[] = groups.flatMap((g) => g.lines)
  const startMonth = (() => {
    const raw = answers.bookkeepingStartDate
    if (typeof raw === 'string') {
      const m = /^\d{4}-(\d{2})-\d{2}$/.exec(raw)
      if (m) return Number(m[1])
    }
    return 1
  })()

  const out: ProjectionMonth[] = []
  for (let i = 0; i < monthCount; i++) {
    const d = new Date(anchor.year, anchor.month - 1 + i, 1)
    const year = d.getFullYear()
    const month = d.getMonth() + 1
    const lines: ProjectionLine[] = []

    for (const view of recurring) {
      const unit = view.billing.calcUnitPrice ?? view.line.price_override ?? view.line.unit_price
      if (unit == null) continue
      const cfg = view.billing
      const ownInvoice = cfg.ownInvoice === true
      const qty = (view.billing.calcUnitPrice != null ? 1 : view.calcQuantity)
      let amount = 0
      let note: string | undefined

      if (cfg.billingFrequency === 'weekly') {
        // The month's weekly series: each week's invoice at the weekly amount.
        amount = round2Billing(
          sundaysInMonth(year, month) *
            billingAmountForPeriod(cfg, unit, qty, 'weekly', { year, month }),
        )
        note = `${sundaysInMonth(year, month)} weekly invoices`
      } else if (cfg.billingFrequency === 'monthly') {
        amount = round2Billing(billingAmountForPeriod(cfg, unit, qty, 'monthly', { year, month }))
      } else if (cfg.billingFrequency === 'quarterly') {
        const anchorMonth = cfg.billMonth ?? startMonth
        if ((((month - anchorMonth) % 3) + 3) % 3 === 0) {
          amount = round2Billing(billingAmountForPeriod(cfg, unit, qty, 'quarterly', { year, month }))
          note = 'quarterly'
        }
      } else {
        // annual: the full calc-year amount lands in its month.
        const billMonth = cfg.billMonth ?? 1
        if (month === billMonth) {
          amount = round2Billing(billingAmountForPeriod(cfg, unit, qty, 'annual', { year, month: 1 }))
          note = `billed each ${PROJECTION_MONTH_NAMES[billMonth - 1]}`
        }
      }

      if (amount > 0) lines.push({ key: view.key, name: view.name, amount, ownInvoice, note })
    }

    // One-time fees land on the FIRST invoice (the anchor month); the retro
    // block does too UNLESS a billing frequency spread it (A11, below).
    if (i === 0) {
      for (const item of oneTime) {
        if (item.amount != null && item.amount > 0) {
          lines.push({ key: item.key, name: item.name, amount: round2Billing(item.amount), ownInvoice: false, note: 'one-time' })
        }
      }
      // M7 (A11): up-front retro keeps the legacy month-0 placement; a
      // picked frequency spreads installments below instead.
      if (retroInstallments == null) {
        for (const item of retroItems) {
          if (item.amount != null && item.amount > 0) {
            lines.push({ key: item.key, name: item.name, amount: round2Billing(item.amount), ownInvoice: false, note: 'one-time' })
          }
        }
      }
    }
    // M7 (A11): installment k bills on month k×per for min(per, remaining)
    // cleanup months at the per-month rate - never an averaged split.
    if (retroInstallments != null && i % retroPer === 0) {
      const k = i / retroPer
      const billedMonths = Math.min(retroPer, retroInstallments.months - k * retroPer)
      const scheduled = retroInstallments.monthlyAmounts?.slice(k * retroPer, k * retroPer + billedMonths)
      if (billedMonths > 0) {
        lines.push({
          key: 'retroactive_bookkeeping',
          name: 'Retroactive cleanup',
          amount: round2Billing(scheduled != null
            ? scheduled.reduce((sum, month) => sum + month.amount, 0)
            : billedMonths * retroInstallments.perMonth),
          ownInvoice: false,
          note: `installment ${k + 1}`,
        })
      }
    }

    const normalTotal = round2Billing(lines.filter((l) => !l.ownInvoice).reduce((a, l) => a + l.amount, 0))
    const ownInvoiceTotal = round2Billing(lines.filter((l) => l.ownInvoice).reduce((a, l) => a + l.amount, 0))
    out.push({ year, month, normalTotal, ownInvoiceTotal, lines })
  }
  return out
}
