/**
 * @firmos/domain - the pricing engine (HANDOFF §6.5/§15, routes_quotes.py).
 *
 * The PRICING table is ported verbatim - every dollar amount below is stated
 * in HANDOFF §15. A few lines the handoff names without an amount
 * (process_payroll per-period price, daily/weekly reporting, specialty
 * reports) carry unit_price: null and are flagged `unpriced` on quote lines
 * rather than guessed. Retroactive bookkeeping is the exception: §15 states
 * no amount, but the owner's walkthrough prices it month by month at the
 * quote's own effective monthly rate, so calculateQuote fills the line in
 * when it is handed the scope (start date + current month).
 *
 * Pure: calculate_quote() takes duck-typed intake answers and returns line
 * items plus totals; no DB, no clock (the current month is a parameter).
 * Per-line discounts (flat dollars off per billing cycle) ride the service
 * input and reduce the totals net-of-discount, clamped at zero per line, so
 * the effective monthly rate - and the retroactive per-month rate derived
 * from it - always follows the discounted price and can never go negative.
 *
 * J4 (V4, meeting #3 01:01:22-01:02:14): direct per-line price overrides
 * ride the quote-level `servicePrices` map - the review screen edits PRICES
 * ("negative = positive makes no sense"), never discounts. An override
 * replaces its line's standard amount outright (clamped at zero), wins over
 * any legacy discount on that line, and can even price a line the handoff
 * leaves unpriced. Lines without an override price exactly as before.
 */

import { FEBRUARY_BILLED_SERVICE_KEYS, isReconciliationBillableAccountInMonth } from "./billing.ts";
import { addMonths, diffMonths, parseLocalDate, type Month } from "./dates.ts";

export type PricingBucket = "one_time" | "monthly" | "quarterly" | "annual" | "payroll_monthly";

/**
 * How a service's quote quantity is derived (HANDOFF §15 "Quantity scaling"):
 *  - flat_monthly:        quantity = billing cycle months
 *  - per_unit_monthly:    live unit count (accounts / classes / locations) × cycle
 *  - payroll_per_period:  payroll periods-per-month × cycle
 *  - fixed:               the raw quantity given (filings, hours, one-time jobs)
 */
export type PricingScaling = "flat_monthly" | "per_unit_monthly" | "payroll_per_period" | "fixed";

export interface PricingEntry {
  product_name: string;
  group:
    | "one_time"
    | "core_monthly"
    | "reporting"
    | "tracking"
    | "1099"
    | "payroll"
    | "consulting"
    | "other";
  /** null where HANDOFF §15 names the service without stating an amount */
  unit_price: number | null;
  unit: string;
  scaling: PricingScaling;
  bucket: PricingBucket;
}

/** HANDOFF §15 PRICING table, grouped exactly as the handoff groups it. */
export const PRICING: Record<string, PricingEntry> = {
  // One-time
  qbo_setup: { product_name: "QBO Setup", group: "one_time", unit_price: 150, unit: "one_time", scaling: "fixed", bucket: "one_time" }, // $150 min
  software_setup: { product_name: "Accounting Software Setup", group: "one_time", unit_price: null, unit: "one_time", scaling: "fixed", bucket: "one_time" },
  initial_payroll_setup: { product_name: "Initial Payroll Setup", group: "one_time", unit_price: 150, unit: "one_time", scaling: "fixed", bucket: "one_time" }, // $150 min
  // Core monthly
  bank_feed_management: { product_name: "Bank Feed Management", group: "core_monthly", unit_price: 100, unit: "month", scaling: "flat_monthly", bucket: "monthly" }, // $100 min
  account_reconciliations: { product_name: "Account Reconciliations", group: "core_monthly", unit_price: 25, unit: "account", scaling: "per_unit_monthly", bucket: "monthly" },
  merchant_account_reconciliation: { product_name: "Merchant Account Reconciliation", group: "core_monthly", unit_price: 25, unit: "month", scaling: "flat_monthly", bucket: "monthly" }, // $25 min
  loans_and_liabilities: { product_name: "Loans and Liabilities", group: "core_monthly", unit_price: 25, unit: "month", scaling: "flat_monthly", bucket: "monthly" }, // $25 min
  invoicing: { product_name: "Invoicing", group: "core_monthly", unit_price: 100, unit: "month", scaling: "flat_monthly", bucket: "monthly" }, // $100 min
  payment_processing: { product_name: "Payment Processing", group: "core_monthly", unit_price: 100, unit: "month", scaling: "flat_monthly", bucket: "monthly" }, // $100 min
  record_bills: { product_name: "Record Bills", group: "core_monthly", unit_price: 25, unit: "month", scaling: "flat_monthly", bucket: "monthly" }, // $25 min
  record_deposits: { product_name: "Record Deposits", group: "core_monthly", unit_price: null, unit: "month", scaling: "flat_monthly", bucket: "monthly" }, // K5 (C10): named, unpriced - quoted at review (J14)
  // Reporting - monthly at three close tiers; quarterly/semi-annual/annual at $25
  monthly_reporting_5: { product_name: "Monthly Reporting (close by the 5th)", group: "reporting", unit_price: 100, unit: "month", scaling: "flat_monthly", bucket: "monthly" },
  monthly_reporting_10: { product_name: "Monthly Reporting (close by the 10th)", group: "reporting", unit_price: 50, unit: "month", scaling: "flat_monthly", bucket: "monthly" },
  monthly_reporting_15: { product_name: "Monthly Reporting (close by the 15th)", group: "reporting", unit_price: 25, unit: "month", scaling: "flat_monthly", bucket: "monthly" },
  quarterly_reporting: { product_name: "Quarterly Reporting", group: "reporting", unit_price: 25, unit: "month", scaling: "flat_monthly", bucket: "monthly" },
  semi_annual_reporting: { product_name: "Semi-Annual Reporting", group: "reporting", unit_price: 25, unit: "month", scaling: "flat_monthly", bucket: "monthly" },
  annual_reporting: { product_name: "Annual Reporting", group: "reporting", unit_price: 25, unit: "month", scaling: "flat_monthly", bucket: "monthly" },
  daily_reporting: { product_name: "Daily Reporting", group: "reporting", unit_price: null, unit: "unit", scaling: "per_unit_monthly", bucket: "monthly" }, // per unit; amount not stated in §15
  weekly_reporting: { product_name: "Weekly Reporting", group: "reporting", unit_price: null, unit: "unit", scaling: "per_unit_monthly", bucket: "monthly" }, // per unit; amount not stated in §15
  // Tracking
  class_tracking: { product_name: "Class Tracking", group: "tracking", unit_price: 25, unit: "class", scaling: "per_unit_monthly", bucket: "monthly" },
  location_tracking: { product_name: "Location Tracking", group: "tracking", unit_price: 25, unit: "location", scaling: "per_unit_monthly", bucket: "monthly" },
  // 1099 (February-billed, HANDOFF §6.5)
  "1099_collection": { product_name: "1099 Collection", group: "1099", unit_price: 50, unit: "year", scaling: "fixed", bucket: "annual" },
  "1099_full_management": { product_name: "1099 Full Management", group: "1099", unit_price: 250, unit: "year", scaling: "fixed", bucket: "annual" },
  "1099_per_filing": { product_name: "1099 Per Filing", group: "1099", unit_price: 10, unit: "filing", scaling: "fixed", bucket: "annual" },
  // Payroll
  payroll_quarterly_filings: { product_name: "Payroll Quarterly Filings", group: "payroll", unit_price: 45, unit: "quarter", scaling: "fixed", bucket: "quarterly" },
  payroll_state_local_payments: { product_name: "Payroll State and Local Payments", group: "payroll", unit_price: 25, unit: "month", scaling: "flat_monthly", bucket: "payroll_monthly" },
  payroll_hours_commission_calculations: { product_name: "Payroll Hours and Commission Calculations", group: "payroll", unit_price: 25, unit: "month", scaling: "flat_monthly", bucket: "payroll_monthly" }, // $25 min
  process_payroll: { product_name: "Process Payroll", group: "payroll", unit_price: null, unit: "pay_period", scaling: "payroll_per_period", bucket: "payroll_monthly" }, // per pay period; amount not stated in §15
  payroll_corrections: { product_name: "Payroll Corrections", group: "payroll", unit_price: 150, unit: "hour", scaling: "fixed", bucket: "one_time" },
  // Consulting - the three named rates
  consulting_tier_1: { product_name: "Consulting (Tier 1)", group: "consulting", unit_price: 150, unit: "hour", scaling: "fixed", bucket: "one_time" },
  consulting_tier_2: { product_name: "Consulting (Tier 2)", group: "consulting", unit_price: 100, unit: "hour", scaling: "fixed", bucket: "one_time" },
  consulting_tier_3: { product_name: "Consulting (Tier 3)", group: "consulting", unit_price: 75, unit: "hour", scaling: "fixed", bucket: "one_time" },
  // Other
  specialty_reports: { product_name: "Specialty Reports", group: "other", unit_price: null, unit: "report", scaling: "fixed", bucket: "one_time" }, // amount not stated in §15
  additional_therapist_tracking: { product_name: "Additional Therapist Tracking", group: "other", unit_price: 100, unit: "month", scaling: "flat_monthly", bucket: "monthly" },
  retroactive_bookkeeping: { product_name: "Retroactive Bookkeeping", group: "other", unit_price: null, unit: "project", scaling: "fixed", bucket: "one_time" }, // amount not stated in §15
  quickbooks_simple_start: { product_name: "QuickBooks Simple Start (pass-through)", group: "other", unit_price: 30, unit: "month", scaling: "flat_monthly", bucket: "monthly" },
  quickbooks_essentials: { product_name: "QuickBooks Essentials (pass-through)", group: "other", unit_price: 60, unit: "month", scaling: "flat_monthly", bucket: "monthly" },
  quickbooks_plus: { product_name: "QuickBooks Plus (pass-through)", group: "other", unit_price: 90, unit: "month", scaling: "flat_monthly", bucket: "monthly" },
  quickbooks_advanced: { product_name: "QuickBooks Advanced (pass-through)", group: "other", unit_price: 200, unit: "month", scaling: "flat_monthly", bucket: "monthly" },
  // M6 (10_10 01:19:20): Jason's platform fee - "I'm only going to charge
  // you $15 a month for this software… that money is going to me, not
  // QuickBooks." Admin-configurable like every price in this table.
  firmos_access: { product_name: "FirmOS Client Access", group: "other", unit_price: 15, unit: "month", scaling: "flat_monthly", bucket: "monthly" },
};

/**
 * Admin-configurable price overrides (owner call notes: the pricing table is
 * editable in admin, so a QuickBooks price increase never needs a code
 * change). Keyed by PRICING key; a number replaces the entry's unit_price,
 * null/undefined falls back to the default. Unknown keys are ignored - the
 * server layer validates keys before they are ever stored.
 */
export type PricingOverrides = Partial<Record<string, number | null | undefined>>;

/**
 * PRICING with overrides merged over it. Returns the PRICING table itself
 * when there is nothing to merge, so the no-override path is identical.
 */
/**
 * K3 (J16): customEntries are admin-created catalog services (keys unknown
 * to the static PRICING table). They sit UNDER the canonical table - a
 * custom key colliding with a canonical one never shadows it - and take
 * overrides like any other entry.
 */
export function mergedPricing(
  overrides?: PricingOverrides | null,
  customEntries?: Record<string, PricingEntry> | null,
): Record<string, PricingEntry> {
  const base: Record<string, PricingEntry> = customEntries ? { ...customEntries, ...PRICING } : PRICING;
  if (!overrides) return base;
  let merged: Record<string, PricingEntry> | null = null;
  for (const [key, price] of Object.entries(overrides)) {
    const entry = base[key];
    if (!entry || price == null) continue;
    merged ??= { ...base };
    merged[key] = { ...entry, unit_price: price };
  }
  return merged ?? base;
}

export type ReportFrequency = "monthly" | "quarterly" | "semi_annual" | "annual";
export type PayrollFrequency = "weekly" | "biweekly" | "semi_monthly" | "monthly";

// ── QuickBooks tier recommendation (owner walkthrough) ────────────────────

export type QboTier = "simple_start" | "essentials" | "plus" | "advanced";

/** Tier -> the pass-through service key in PRICING. */
export const QBO_TIER_SERVICE_KEY: Record<QboTier, string> = {
  simple_start: "quickbooks_simple_start",
  essentials: "quickbooks_essentials",
  plus: "quickbooks_plus",
  advanced: "quickbooks_advanced",
};

export const QBO_TIER_LABEL: Record<QboTier, string> = {
  simple_start: "QuickBooks Simple Start",
  essentials: "QuickBooks Essentials",
  plus: "QuickBooks Plus",
  advanced: "QuickBooks Advanced",
};

export interface QboTierInput {
  /** Seats needed in QuickBooks; null/undefined counts as one (the owner). */
  userCount?: number | null;
  classTracking?: boolean | null;
  locationTracking?: boolean | null;
  /** A plan picked by hand always wins over the matrix. */
  explicitTier?: QboTier | null;
}

/**
 * The owner's tier matrix, stated on the walkthrough call: "If they need two
 * users, at least Essentials. Four users, Plus. Class tracking or location
 * tracking, Plus." Seats map onto the plan limits: Simple Start seats 1,
 * Essentials 3, Plus 5, Advanced beyond that. Tracking complexity (class or
 * location) floors the recommendation at Plus. An explicit choice wins.
 */
export function recommendedQboTier(input: QboTierInput): QboTier {
  if (input.explicitTier) return input.explicitTier;
  const users = Math.max(1, Math.floor(input.userCount ?? 1));
  let tier: QboTier =
    users <= 1 ? "simple_start" : users <= 3 ? "essentials" : users <= 5 ? "plus" : "advanced";
  if ((input.classTracking || input.locationTracking) && (tier === "simple_start" || tier === "essentials")) {
    tier = "plus";
  }
  return tier;
}

/** Inverse of QBO_TIER_SERVICE_KEY; null for non-QBO keys. */
export function qboTierForServiceKey(serviceKey: string): QboTier | null {
  for (const [tier, key] of Object.entries(QBO_TIER_SERVICE_KEY) as Array<[QboTier, string]>) {
    if (key === serviceKey) return tier;
  }
  return null;
}

/** HANDOFF §15: the billing cycle multiplier derives from the report frequency. */
export function billingCycleMonths(reportFrequency?: string | null): number {
  switch (reportFrequency) {
    case "quarterly":
      return 3;
    case "semi_annual":
      return 6;
    case "annual":
      return 12;
    default:
      return 1;
  }
}

/** HANDOFF §15: payroll periods-per-month - weekly 52/12, biweekly 26/12, semi-monthly 2, monthly 1. */
export function payrollPeriodsPerMonth(frequency: PayrollFrequency): number {
  switch (frequency) {
    case "weekly":
      return 52 / 12;
    case "biweekly":
      return 26 / 12;
    case "semi_monthly":
      return 2;
    case "monthly":
      return 1;
  }
}

export interface EffectiveMonthlyTotals {
  totalMonthly: number;
  totalQuarterly: number;
  annualExcludingFebruaryBilled: number;
  totalPayrollMonthly: number;
}

/** HANDOFF §15, the formula verbatim. */
export function effectiveMonthly(t: EffectiveMonthlyTotals, billingCycle: number): number {
  return (
    t.totalMonthly / billingCycle +
    t.totalQuarterly / 3 +
    t.annualExcludingFebruaryBilled / 12 +
    t.totalPayrollMonthly / billingCycle
  );
}

export interface QuoteServiceInput {
  key: string;
  /** Raw units: live account/class/location counts, filings, hours. Ignored for flat services. */
  quantity?: number;
  /**
   * Flat dollars off the line per billing cycle (the recurring-services
   * template's per-line discount, §15). Clamped so a line never contributes
   * less than 0 to the totals - a discount can zero a line out, never push
   * the quote negative.
   */
  discount?: number;
}

export type CustomItemFrequency = "weekly" | "daily" | "monthly" | "quarterly" | "semi_annual" | "annual" | "one_time";

export interface CustomItemInput {
  key: string; // custom_item_{n}
  product_name: string;
  unit_price: number;
  frequency: CustomItemFrequency;
  quantity?: number;
}

// ── Specialty reports (C10) ───────────────────────────────────────────────

/**
 * Specialty reports price hours x rate (owner walkthrough: the 3-hour
 * specialty report at $450/mo is the tier-1 consulting rate x 3). When the
 * intake states hours but no custom rate, the tier-1 rate applies.
 */
export const SPECIALTY_REPORT_DEFAULT_RATE = 150;

/** Months between occurrences of a specialty report's own cadence. */
export const SPECIALTY_REPORT_PERIOD_MONTHS: Record<string, number> = {
  monthly: 1,
  quarterly: 3,
  semi_annual: 6,
  annual: 12,
};

/**
 * One specialty report definition as the quote sees it. frequency is the
 * report's OWN cadence, independent of the client's close frequency. Retro
 * scope: missedFilings unfiled past reports price one-time at the per-report
 * price (C10: 18 unfiled Oregon reports x the per-report price).
 */
export interface SpecialtyReportInput {
  name: string;
  frequency: "monthly" | "quarterly" | "semi_annual" | "annual" | string;
  estimatedHours?: number | null;
  /** Flat price per report; wins over estimatedHours x rate when present. */
  flatPrice?: number | null;
  /** Hourly rate override; defaults to SPECIALTY_REPORT_DEFAULT_RATE. */
  hourlyRate?: number | null;
  /**
   * L3 (10_06): estimated hours per difficulty tier (bookkeeper/manager/
   * owner). Prices Σ(hours x the tier rates); beats estimatedHours, loses
   * to flatPrice.
   */
  tierHours?: {
    bookkeeper?: number | null;
    manager?: number | null;
    owner?: number | null;
  } | null;
  /** Unfiled past filings; each prices one-time at the per-report price. */
  missedFilings?: number | null;
}

/**
 * The per-occurrence price of a specialty report: the flat price when stated,
 * else estimated hours x the hourly rate. null when the intake captured
 * neither - priced at review, never guessed (§15 convention for unnamed
 * amounts).
 */
export interface SpecialtyRateTiers {
  bookkeeper: number;
  manager: number;
  owner: number;
}

/** Jason's defaults (10_06 00:27:38): $75 bookkeeper, $100 manager, $150 owner. */
export const SPECIALTY_REPORT_DEFAULT_TIERS: SpecialtyRateTiers = { bookkeeper: 75, manager: 100, owner: 150 };

export function specialtyReportPrice(
  report: SpecialtyReportInput,
  tiers: SpecialtyRateTiers = SPECIALTY_REPORT_DEFAULT_TIERS,
): number | null {
  if (report.flatPrice != null && report.flatPrice > 0) return round2(report.flatPrice);
  // L3 (10_06 00:29:51): hours x the difficulty-tier rates - "the
  // bookkeeper does initial data entry… and then a manager reviews it or an
  // owner reviews it."
  const th = report.tierHours ?? null;
  if (th && ((th.bookkeeper ?? 0) > 0 || (th.manager ?? 0) > 0 || (th.owner ?? 0) > 0)) {
    return round2(
      (th.bookkeeper ?? 0) * tiers.bookkeeper +
        (th.manager ?? 0) * tiers.manager +
        (th.owner ?? 0) * tiers.owner,
    );
  }
  if (report.estimatedHours != null && report.estimatedHours > 0) {
    return round2(report.estimatedHours * (report.hourlyRate ?? SPECIALTY_REPORT_DEFAULT_RATE));
  }
  return null;
}

export interface QuoteInput {
  /** How often the books are closed; drives the billing cycle multiplier. */
  reportFrequency?: string | null;
  payrollFrequency?: PayrollFrequency;
  services?: QuoteServiceInput[];
  customItems?: CustomItemInput[];
  /**
   * J4 (V4): direct per-line price overrides, keyed by service key - flat
   * dollars per billing cycle replacing the line's standard amount (never
   * a discount; the review screen edits the price itself). Applies to every
   * line the quote builds, including the QBO pass-through, custom items,
   * and specialty reports; an override on an unpriced line prices it.
   * Legacy per-line discounts still net out when no override exists.
   */
  servicePrices?: Record<string, number>;
  /**
   * Present when the client has (or is getting) QuickBooks Online: the quote
   * carries the pass-through line for the recommended tier (or the explicit
   * pick) so the estimate reflects the real subscription cost.
   */
  qbo?: QboTierInput | null;
  /**
   * Retroactive bookkeeping scope. Required to PRICE the
   * retroactive_bookkeeping service; without it that line stays unpriced
   * ("quoted at review").
   */
  retroactive?: RetroactiveQuoteInput | null;
  /** K6 (D6, 09_30 01:06:06): a bulk discount percent on the retroactive
   *  cleanup block only ("I usually give a discount on that... retro work is
   *  done in one pass"). 0-100, clamped; the recurring lines never see it. */
  retroDiscountPercent?: number | null;
  /**
   * Specialty report definitions (C10). Each recurs at its own cadence with
   * calc_quantity preserving the natural report count alongside the
   * cycle-normalized quantity. Missed filings add a one-time retro line.
   * Reports without pricing remain visible as unpriced lines.
   */
  specialtyReports?: SpecialtyReportInput[];
  /** L3 (10_06): the admin difficulty-tier rates for tier-hour pricing;
   *  the defaults apply when unset. */
  rateTiers?: SpecialtyRateTiers | null;
}

/**
 * Retroactive scope (owner walkthrough): cleanup is priced month by month
 * from the bookkeeping start date up to the current month. `startDate` is
 * the first month of the books (ISO-local YYYY-MM-DD); `currentMonth` is a
 * parameter, never a clock read (HANDOFF §30 convention 4).
 */
export interface RetroactiveAccountInput {
  label: string;
  account_type?: string | null;
  is_active?: boolean | null;
  statement_day?: number | null;
  open_date?: string | null;
  close_date?: string | null;
  excluded?: boolean;
}

export interface RetroactiveMonthAmount {
  year: number;
  month: number;
  grossAmount: number;
  discountAmount: number;
  netAmount: number;
  reconciliationAccountCount: number;
}

export interface RetroactiveQuoteInput {
  startDate: string;
  currentMonth: Month;
  /** Services excluded from cleanup only, applied across every cleanup period. */
  excludedServiceKeys?: string[];
  /** Candidate reconciliation accounts used for full-month lifecycle proration. */
  accounts?: RetroactiveAccountInput[];
}

export interface QuoteLine {
  service_key: string;
  product_name: string;
  unit_price: number | null;
  quantity: number;
  /** Natural occurrences at the calculation cadence, before intake-cycle normalization. */
  calc_quantity?: number;
  /** Flat dollars off per billing cycle; absent/0 for undiscounted lines. */
  discount?: number;
  /**
   * J4 (V4): the direct per-cycle price set at review; replaces `amount`
   * (and any discount) in the totals, clamped at zero. Present only when
   * the intake carries a servicePrices override for this line.
   */
  price_override?: number;
  /** null when the handoff states no price for the service */
  amount: number | null;
  bucket: PricingBucket;
  unpriced: boolean;
  /** L3 (10_06): the price came from difficulty-tier hours - the estimate
   *  shows "pricing may vary based on the employee selected" (F5). */
  pricedByTiers?: boolean;
}

export interface QuoteTotals extends EffectiveMonthlyTotals {
  totalFebruaryBilledAnnual: number;
  totalOneTime: number;
  effectiveMonthly: number;
}

export interface RetroactiveQuoteComponent {
  serviceKey: string;
  productName: string;
  bucket: PricingBucket;
  quantity: number;
  unitPrice: number | null;
  cycleNet: number;
  monthlyRate: number;
}

export interface Quote {
  billingCycle: number;
  lines: QuoteLine[];
  totals: QuoteTotals;
  /**
   * The QBO pass-through line on this quote: which tier, its service key,
   * and whether it came from the recommendation matrix (recommended) or an
   * explicit pick. null when the client is not on (or getting) QBO.
   */
  qbo?: { tier: QboTier; serviceKey: string; recommended: boolean } | null;
  /**
   * Priced retroactive cleanup (owner walkthrough): the elapsed months from
   * the bookkeeping start date up to the current month, billed ONE TIME at
   * the quote's own effective monthly rate. One-time money never feeds back
   * into totals.effectiveMonthly. null when retroactive work is unpriced
   * (no start date / no current month) or not in scope.
   */
  retroactive?: {
    months: number;
    startMonth: Month;
    /** Uniform rate, or the gross monthly average when monthly amounts vary. */
    perMonthRate: number;
    /** Before the bulk discount or flat override; the schedule's gross sum when present. */
    baseTotal: number;
    /** K6 (D6): the applied bulk-discount percent; null when none. */
    discountPercent: number | null;
    total: number;
    /** Service-rate components behind perMonthRate; absent on legacy snapshots. */
    components?: RetroactiveQuoteComponent[];
    /** Actual monthly gross, discount, and net amounts when lifecycle dates prorate cleanup. */
    monthlyAmounts?: RetroactiveMonthAmount[];
  } | null;
}

/**
 * HANDOFF §15 custom-item scaling by the item's own frequency: weekly × 4,
 * daily × 22, quarterly by cycle/3, semi-annual by cycle/6. The weekly/daily
 * multipliers are per month, so they scale with the cycle like every other
 * monthly quantity (HANDOFF §30 convention 9); the quarterly/semi-annual
 * forms already carry the cycle.
 */
export function customItemQuantity(frequency: CustomItemFrequency, cycle: number, base = 1): number {
  switch (frequency) {
    // K6 (D4): one-time custom work prices once, never monthly.
    case "one_time":
      return 1;
    case "annual":
      return cycle / 12;
    case "weekly":
      return base * 4 * cycle;
    case "daily":
      return base * 22 * cycle;
    case "monthly":
      return base * cycle;
    case "quarterly":
      return (base * cycle) / 3;
    case "semi_annual":
      return (base * cycle) / 6;
  }
}

function naturalServiceQuantity(
  entry: PricingEntry,
  rawQuantity: number | undefined,
  payrollFrequency: PayrollFrequency,
): number {
  switch (entry.scaling) {
    case "flat_monthly":
      return 1;
    case "per_unit_monthly":
      return rawQuantity ?? 1;
    case "payroll_per_period":
      return payrollPeriodsPerMonth(payrollFrequency);
    case "fixed":
      return rawQuantity ?? 1;
  }
}

function serviceQuantity(
  entry: PricingEntry,
  rawQuantity: number | undefined,
  cycle: number,
  payrollFrequency: PayrollFrequency,
): number {
  switch (entry.scaling) {
    case "flat_monthly":
      return cycle;
    case "per_unit_monthly":
      return (rawQuantity ?? 1) * cycle;
    case "payroll_per_period":
      return payrollPeriodsPerMonth(payrollFrequency) * cycle;
    case "fixed":
      return rawQuantity ?? 1;
  }
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** HANDOFF §15 calculate_quote(): intake answers → full quote. */
export function calculateQuote(
  input: QuoteInput,
  pricingOverrides?: PricingOverrides | null,
  customEntries?: Record<string, PricingEntry> | null,
): Quote {
  const pricing = mergedPricing(pricingOverrides, customEntries);
  const cycle = billingCycleMonths(input.reportFrequency);
  const payrollFrequency = input.payrollFrequency ?? "monthly";
  const lines: QuoteLine[] = [];

  const requestedKeys = new Set((input.services ?? []).map((s) => s.key));

  for (const svc of input.services ?? []) {
    const entry = pricing[svc.key];
    if (!entry) throw new Error(`unknown service key: ${svc.key}`);
    const quantity = serviceQuantity(entry, svc.quantity, cycle, payrollFrequency);
    lines.push({
      service_key: svc.key,
      product_name: entry.product_name,
      unit_price: entry.unit_price,
      quantity,
      calc_quantity: naturalServiceQuantity(entry, svc.quantity, payrollFrequency),
      discount: Math.max(0, svc.discount ?? 0),
      amount: entry.unit_price == null ? null : entry.unit_price * quantity,
      bucket: entry.bucket,
      unpriced: entry.unit_price == null,
    });
  }

  // QBO pass-through (owner walkthrough): when the client has or is getting
  // QuickBooks, the quote carries the subscription line at the recommended
  // tier. A quickbooks_* key already in services is the explicit pick and is
  // never duplicated; an explicitTier on the input wins over the matrix.
  let qbo: Quote["qbo"] = null;
  if (input.qbo) {
    const explicitKey = (input.services ?? [])
      .map((s) => s.key)
      .find((k) => qboTierForServiceKey(k) != null);
    if (explicitKey) {
      qbo = { tier: qboTierForServiceKey(explicitKey)!, serviceKey: explicitKey, recommended: false };
    } else {
      const tier = recommendedQboTier(input.qbo);
      const serviceKey = QBO_TIER_SERVICE_KEY[tier];
      const entry = pricing[serviceKey];
      lines.push({
        service_key: serviceKey,
        product_name: entry.product_name,
        unit_price: entry.unit_price,
        quantity: cycle,
        calc_quantity: 1,
        discount: 0,
        amount: entry.unit_price == null ? null : entry.unit_price * cycle,
        bucket: entry.bucket,
        unpriced: false,
      });
      qbo = { tier, serviceKey, recommended: input.qbo.explicitTier == null };
    }
  }

  for (const item of input.customItems ?? []) {
    const quantity = customItemQuantity(item.frequency, cycle, item.quantity ?? 1);
    lines.push({
      service_key: item.key,
      product_name: item.product_name,
      unit_price: item.unit_price,
      quantity,
      calc_quantity: item.quantity ?? 1,
      discount: 0,
      amount: item.unit_price * quantity,
      // K6 (D4): one-time custom work lands in the one-time block.
      bucket: item.frequency === "one_time" ? "one_time" : item.frequency === "annual" ? "annual" : "monthly",
      unpriced: false,
    });
  }

  // Specialty reports (C10): each prices at its OWN cadence, normalized into
  // the monthly bucket like every other periodic service (occurrences per
  // cycle = cycle / period months). Missed past filings ride as a one-time
  // retro line at the same per-report price, so the catch-up quote shows the
  // full number. A report with neither hours nor a flat price emits an
  // unpriced line ("quoted at review"), never a guessed amount.
  for (const [i, report] of (input.specialtyReports ?? []).entries()) {
    const price = specialtyReportPrice(report, input.rateTiers ?? undefined);
    const tierPriced =
      report.flatPrice == null &&
      report.tierHours != null &&
      ((report.tierHours.bookkeeper ?? 0) > 0 ||
        (report.tierHours.manager ?? 0) > 0 ||
        (report.tierHours.owner ?? 0) > 0);
    const months = SPECIALTY_REPORT_PERIOD_MONTHS[report.frequency] ?? 1;
    const quantity = cycle / months;
    lines.push({
      service_key: `specialty_report_${i + 1}`,
      product_name: `Specialty Report: ${report.name}`,
      unit_price: price,
      quantity,
      calc_quantity: 1,
      discount: 0,
      amount: price == null ? null : round2(price * quantity),
      bucket: "monthly",
      unpriced: price == null,
      ...(tierPriced ? { pricedByTiers: true } : {}),
    });
    const missed = Math.max(0, Math.floor(report.missedFilings ?? 0));
    if (missed > 0) {
      lines.push({
        service_key: `specialty_report_${i + 1}_retro`,
        product_name: `Missed past filings: ${report.name}`,
        unit_price: price,
        quantity: missed,
        discount: 0,
        amount: price == null ? null : round2(price * missed),
        bucket: "one_time",
        unpriced: price == null,
      });
    }
  }

  const totals: QuoteTotals = {
    totalMonthly: 0,
    totalQuarterly: 0,
    annualExcludingFebruaryBilled: 0,
    totalFebruaryBilledAnnual: 0,
    totalPayrollMonthly: 0,
    totalOneTime: 0,
    effectiveMonthly: 0,
  };
  // J4 (V4): stamp direct price overrides on every line they name (service,
  // QBO pass-through, custom item, specialty report - uniform by key).
  const priceOverrides = input.servicePrices ?? {};
  for (const line of lines) {
    const override = priceOverrides[line.service_key];
    if (override != null && Number.isFinite(override) && override >= 0) {
      line.price_override = override;
    }
  }
  const netForLine = (line: QuoteLine): number | null =>
    line.price_override != null
      ? Math.max(0, line.price_override)
      : line.amount == null
        ? null
        : Math.max(0, line.amount - (line.discount ?? 0));
  for (const line of lines) {
    // The retroactive line's one-time contribution is owned by the pricing
    // block below (it derives - or overrides - the total once the monthly
    // rate exists); skipping it here keeps the two from double counting.
    if (line.service_key === "retroactive_bookkeeping" && input.retroactive) continue;
    const net = netForLine(line);
    if (net == null) continue;
    switch (line.bucket) {
      case "monthly":
        totals.totalMonthly += net;
        break;
      case "quarterly":
        totals.totalQuarterly += net;
        break;
      case "annual":
        // HANDOFF §15: February-billed services are excluded from the annual term
        if (FEBRUARY_BILLED_SERVICE_KEYS.has(line.service_key)) {
          totals.totalFebruaryBilledAnnual += net;
        } else {
          totals.annualExcludingFebruaryBilled += net;
        }
        break;
      case "payroll_monthly":
        totals.totalPayrollMonthly += net;
        break;
      case "one_time":
        totals.totalOneTime += net;
        break;
    }
  }
  totals.effectiveMonthly = effectiveMonthly(totals, cycle);

  // Retroactive bookkeeping, priced (owner walkthrough): the cleanup months
  // are the elapsed months from the bookkeeping start date up to the current
  // month - the current month itself is worked live, not retroactively. Each
  // month is one line item billed at the quote's own effective monthly rate,
  // totalled as a ONE-TIME amount, so it never inflates effectiveMonthly.
  // Without a start date / current month the line stays unpriced; with a
  // zero effective rate there is nothing to price against, same outcome.
  let retroactive: Quote["retroactive"] = null;
  if (requestedKeys.has("retroactive_bookkeeping") && input.retroactive && totals.effectiveMonthly > 0) {
    const start = parseLocalDate(input.retroactive.startDate);
    const startMonth: Month = { year: start.year, month: start.month };
    const months = Math.max(0, diffMonths(startMonth, input.retroactive.currentMonth));
    const line = lines.find((l) => l.service_key === "retroactive_bookkeeping");
    const excludedServiceKeys = new Set(input.retroactive.excludedServiceKeys ?? []);
    const components = lines.flatMap((candidate): RetroactiveQuoteComponent[] => {
      if (candidate.service_key === "retroactive_bookkeeping") return [];
      if (candidate.bucket === "annual" && FEBRUARY_BILLED_SERVICE_KEYS.has(candidate.service_key)) return [];
      const cycleNet = netForLine(candidate);
      if (cycleNet == null) return [];
      let monthlyRate: number;
      switch (candidate.bucket) {
        case "monthly":
        case "payroll_monthly":
          monthlyRate = cycleNet / cycle;
          break;
        case "quarterly":
          monthlyRate = cycleNet / 3;
          break;
        case "annual":
          monthlyRate = cycleNet / 12;
          break;
        default:
          return [];
      }
      return [{
        serviceKey: candidate.service_key,
        productName: candidate.product_name,
        bucket: candidate.bucket,
        quantity: candidate.calc_quantity ?? candidate.quantity,
        unitPrice: candidate.unit_price,
        cycleNet,
        monthlyRate,
      }];
    });
    const selectedComponents = components.filter((component) => !excludedServiceKeys.has(component.serviceKey));
    const hasExcludedComponents = selectedComponents.length !== components.length;
    const candidateAccounts = input.retroactive.accounts ?? [];
    const hasLifecycleDates = candidateAccounts.some((account) => Boolean(account.open_date || account.close_date));
    const monthlyAmounts: RetroactiveMonthAmount[] = [];
    if (hasLifecycleDates && months > 0) {
      const fixedMonthlyRate = selectedComponents
        .filter((component) => component.serviceKey !== "account_reconciliations")
        .reduce((sum, component) => sum + component.monthlyRate, 0);
      const reconciliation = selectedComponents.find((component) => component.serviceKey === "account_reconciliations");
      const perAccountRate = reconciliation?.unitPrice ?? 0;
      for (let index = 0; index < months; index++) {
        const month = addMonths(startMonth, index);
        const reconciliationAccountCount = reconciliation == null
          ? 0
          : candidateAccounts.filter((account) => account.excluded !== true && isReconciliationBillableAccountInMonth(account, month)).length;
        const grossAmount = round2(fixedMonthlyRate + reconciliationAccountCount * perAccountRate);
        monthlyAmounts.push({
          year: month.year,
          month: month.month,
          grossAmount,
          discountAmount: 0,
          netAmount: grossAmount,
          reconciliationAccountCount,
        });
      }
    }
    const perMonthRate = monthlyAmounts.length > 0
      ? round2(monthlyAmounts.reduce((sum, month) => sum + month.grossAmount, 0) / months)
      : hasExcludedComponents
        ? round2(selectedComponents.reduce((sum, component) => sum + component.monthlyRate, 0))
        : round2(totals.effectiveMonthly);
    // J4 (V4): a direct price override on the retro line prices the whole
    // cleanup project flat; the months x rate math stays on the line for
    // display, but the total - and only the total - follows the override.
    const baseTotal =
      line?.price_override != null
        ? round2(Math.max(0, line.price_override))
        : monthlyAmounts.length > 0
          ? round2(monthlyAmounts.reduce((sum, month) => sum + month.grossAmount, 0))
          : round2(perMonthRate * months);
    // K6 (D6): the retro bulk discount applies after any flat override.
    const rawPct = input.retroDiscountPercent;
    const pct = rawPct != null && Number.isFinite(rawPct) ? Math.min(100, Math.max(0, rawPct)) : null;
    const total = pct != null ? round2(baseTotal * (1 - pct / 100)) : baseTotal;
    if (monthlyAmounts.length > 0) {
      const grossTotal = monthlyAmounts.reduce((sum, month) => sum + month.grossAmount, 0);
      let remainingNet = total;
      monthlyAmounts.forEach((month, index) => {
        const netAmount = index === monthlyAmounts.length - 1
          ? remainingNet
          : grossTotal > 0
            ? round2(month.grossAmount * total / grossTotal)
            : 0;
        month.netAmount = netAmount;
        month.discountAmount = round2(month.grossAmount - netAmount);
        remainingNet = round2(remainingNet - netAmount);
      });
    }
    if (line) {
      line.unit_price = perMonthRate;
      line.quantity = months;
      line.amount = total;
      line.unpriced = false;
    }
    totals.totalOneTime += total;
    retroactive = {
      months,
      startMonth,
      perMonthRate,
      baseTotal,
      discountPercent: pct,
      total,
      components,
      ...(monthlyAmounts.length > 0 ? { monthlyAmounts } : {}),
    };
  }

  return { billingCycle: cycle, lines, totals, qbo, retroactive };
}
