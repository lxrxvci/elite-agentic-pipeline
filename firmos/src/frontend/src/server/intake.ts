import { and, eq, or, sql } from "drizzle-orm";

import { db } from "@/db";
import { clientIntakes, clients, intakeOwners } from "@/db/schema";
import type { RoutineSchedule } from "@/shared/lib/routine-schedule";
import type { RealEstatePropertyInput } from "@/shared/lib/real-estate";

/**
 * Intake CRUD + lifecycle (HANDOFF §6.8, routes_intake.py).
 *
 * Statuses: new -> in_progress -> pending_review ("purgatory") -> completed,
 * with archived as a side exit. A converted intake cannot be deleted and has
 * no further transitions; it stays editable, and edits propagate through
 * cascadeIntakeToClient (src/server/cascade.ts).
 *
 * The structured columns carry the cascade-relevant fields; the full
 * seven-step wizard payload lives in form_data (§10). Autosave patches both.
 */

// ── Wizard payload shape (form_data) ──────────────────────────────────────

export interface IntakeOwnerInput {
  name: string;
  email?: string | null;
  ownershipPercent?: number | null;
  /**
   * I1 (00:27:59): owners carry a phone and a receives-reports flag. Both
   * live on form_data only - intake_owners has no columns for them (I6 grew
   * contact_client_links.receives_reports instead; conversion and the cascade
   * read the form_data copy by owner name).
   */
  phone?: string | null;
  receivesReports?: boolean;
  /**
   * K4 (B6): set when the owner was picked from the contact type-ahead -
   * conversion links that row with the owner role instead of name-matching.
   */
  contactId?: number | null;
}

export interface IntakeContactInput {
  firstName?: string | null;
  lastName?: string | null;
  entityName?: string | null;
  email?: string | null;
  phone?: string | null;
  /** M5 (C2, 10_10 00:02:57): every address on file, primary first - the
   *  scalar email/phone stay the canonical primary; these are the extras
   *  ("different email for each business"). */
  emails?: string[];
  phones?: string[];
  /** Business associations for additional channels; legacy string arrays remain supported. */
  emailChannels?: import("@/shared/lib/contact-channels").ContactChannel[];
  phoneChannels?: import("@/shared/lib/contact-channels").ContactChannel[];
  /** Exactly one primary contact becomes the client's primary_contact. */
  isPrimary?: boolean;
  /** K8 (B4): any contact_roles label ("Office manager") or a legacy enum
   *  value - conversion folds core labels onto the enum and keeps custom
   *  wording in role_label. */
  relationshipType?: string;
  /** J1 (C4/C5): set when the contact was picked from the type-ahead lookup
   *  of existing contacts - conversion LINKS that row with the new role
   *  instead of creating a duplicate person. */
  contactId?: number | null;
}

/**
 * I3 (intake restructure, plan §3): how the account's balances are
 * evidenced. Checking/savings/credit-card accounts are locked to
 * "statement" at intake; loans, vehicles, and other assets pick a category.
 * Conversion stamps it onto accounts.proof_category and derives the
 * statement day from it (statement -> month-end default; the other two ->
 * no statement day, out of the recon/statement queues).
 */
export type IntakeProofCategory = "statement" | "owner_declared" | "bill_of_sale";

export interface IntakeAccountInput {
  name: string;
  accountType: string;
  institution?: string | null;
  /** I3: canonical link into the institutions table (dropdown pick or
   *  inline add-new); the institution text above stays as the snapshot. */
  institutionId?: number | null;
  /** I3: proof category; absent on legacy/extraction rows, where conversion
   *  derives it from the account type (statement-mode -> statement). */
  proofCategory?: IntakeProofCategory;
  /** Explicit override; null/undefined falls back to the type default (§15).
   *  I3: no longer captured in intake - conversion-time concern. */
  statementDay?: number | null;
  openDate?: string | null;
  closeDate?: string | null;
  requiresManualTransactions?: boolean;
  /**
   * 3B (01:18:40): the intake's "grant us login access" per-account flag.
   * Conversion opens an expected-credential vault slot for each flagged
   * account; the client fills it in the portal. Set from the account
   * mini-forms and summarized in Balance Sheet review.
   */
  grantLoginAccess?: boolean;
  /** I3 loans: the lender (free text) and an optional current balance.
   *  J1 (D3/D6): balance is no longer captured (researched later); the
   *  lender is an institution dropdown pick when proof = statement
   *  (lenderInstitutionId carries the FK, lender keeps the name snapshot)
   *  and a free-text write-in when proof = owner_declared - write-ins NEVER
   *  enter the institutions table. */
  lender?: string | null;
  lenderInstitutionId?: number | null;
  balance?: number | null;
  /** J1 (D1): the masked last-4 capture on money accounts - exactly 4
   *  digits, enforced by the mini-form and again at conversion. With the
   *  nickname field gone, bank + type + last4 IS the account's name
   *  (derived via shared/lib/account-label). */
  last4?: string | null;
  /** J1 (D5) vehicles: "financed" auto-routes a linked loan entry into the
   *  loans screen ("<description> (vehicle loan)"); "paid" stays an asset
   *  only. Required on the vehicles card. */
  financed?: "financed" | "paid" | null;
  /** J1 (D5): marks an auto-created vehicle-loan entry on the loans card;
   *  the value is the financed vehicle's description, so re-committing the
   *  vehicles card reconciles (create missing, drop orphaned, keep edits). */
  fromVehicle?: string | null;
  /** I3 vehicles: model year and an optional value estimate.
   *  J1 (D3): the value estimate is no longer asked in intake; the field
   *  stays for legacy/extraction rows. */
  year?: number | null;
  value?: number | null;
  /** I3 other assets: the typed bucket (equipment / furniture / goodwill /
   *  investments / other) - also drives the account_type mapping. */
  assetType?: string | null;
}

/** §29 fix: merchant accounts keep every field and never collapse to one.
 *  J1 (E4/DB1): the processor picks from the merchant_processors table
 *  (processorId carries the FK; processor keeps the name snapshot). */
export interface IntakeMerchantAccountInput {
  name: string;
  processor?: string | null;
  processorId?: number | null;
}

/**
 * One report the firm tracks for the client (§6.3), now first-class
 * specialty-report definitions (C10): name + the report's OWN frequency
 * (independent of the client's close frequency), a data-source/portal note,
 * and pricing - estimated hours (priced hours x rate by the quote engine) or
 * a flat per-report price. missedFilings counts unfiled past reports; each
 * prices one-time at the per-report price in the catch-up quote.
 */
export interface IntakeReportDefinition {
  name: string;
  frequency: string;
  /** Where the data comes from (portal, QBO, the client's bookkeeper, ...). */
  dataSource?: string | null;
  /** Persistent report-specific details carried into review and recurring work. */
  notes?: string | null;
  /** Catalog identity and scope; cadence and pricing remain per-client choices. */
  catalogId?: number | null;
  isCommon?: boolean | null;
  sopTemplateId?: number | null;
  sopStatus?: 'existing' | 'create' | 'unsure' | null;
  estimatedHours?: number | null;
  /** Flat price per report; wins over estimatedHours x rate when present. */
  flatPrice?: number | null;
  /** Hourly rate override; the quote engine's default rate applies otherwise. */
  hourlyRate?: number | null;
  /**
   * L3 (10_06 00:25:07-00:29:51): the pricing mode pick - "calculate on
   * estimated hours" or "calculate a flat price per report." Hours mode
   * prices per difficulty tier (bookkeeper/manager/owner hour fields);
   * legacy rows without a mode infer it from the populated fields.
   */
  pricingMode?: "flat" | "hours" | null;
  /** L3: estimated hours per difficulty tier (hours mode). The line prices
   *  Σ(hours x the admin tier rates, defaults $75/$100/$150). */
  tierHours?: {
    bookkeeper?: number | null;
    manager?: number | null;
    owner?: number | null;
  } | null;
  /**
   * J2 (meeting #3): the wizard captures a yes/no - true means past filings
   * were missed and lastFiledDate carries the most recent filing; the quote
   * derives the missed COUNT from that date x the cadence through today
   * (server/quote.ts). Legacy/extraction rows may still carry a raw count
   * (number) - honored verbatim. Either way each missed filing prices
   * one-time at the per-report price.
   */
  missedFilings?: number | boolean | null;
  /** ISO YYYY-MM-DD of the most recent filing (required when missedFilings is true). */
  lastFiledDate?: string | null;
}

export interface IntakeCustomRuleInput {
  title: string;
  description?: string | null;
  scheduleType: "daily" | "weekly" | "monthly" | "quarterly" | "semi_annual" | "annual";
  daysOfWeek?: string | null;
  dayOfMonth?: number | null;
  daysAfterPeriodEnd?: number | null;
  weekday?: number | null;
  weekOfMonth?: number | null;
  anchorMonth?: number | null;
  /** J3 (R4): every-N-weeks interval for weekly rules (null/1 = every week). */
  weekInterval?: number | null;
  isBillable?: boolean;
  unitPrice?: string | number | null;
  /** L2 (H7, 10_06 00:38:20): optional industry tag - a tagged custom add-on
   *  only surfaces as a suggestion when that industry is selected; null =
   *  offered for every intake. */
  industry?: string | null;
  subtasks?: string[];
}

export interface IntakeCustomItemInput {
  productName: string;
  unitPrice: number;
  frequency: "weekly" | "daily" | "monthly" | "quarterly" | "semi_annual" | "annual" | "one_time";
  quantity?: number;
}

/** A mid-intake tangent captured from the wizard's running-notes rail. */
export interface IntakeRunningNote {
  text: string;
  /** ISO timestamp from the wizard client at capture time. */
  at: string;
}

/** Per-account pre-conversion overrides, keyed by account name (§6.8). */
export type IntakeAccountOverrides = Record<
  string,
  { statementDay?: number | null; requiresManualTransactions?: boolean }
>;

export interface IntakeVendorAssignment {
  vendorId: number;
  vendorName: string;
  frequency: IntakeCustomRuleInput["scheduleType"];
  paymentMethod?: "bank_bill_pay" | "vendor_website" | "ach" | "check" | "cash" | "card" | "other" | null;
  /** Per-client override; null inherits the catalog's default portal. */
  portalUrl?: string | null;
  defaultPortalUrl?: string | null;
  sopTemplateId?: number | null;
  sopStatus?: 'existing' | 'create' | 'unsure' | null;
}

/**
 * The seven-step wizard payload (§10). The structured columns on
 * client_intakes duplicate the cascade-relevant parts; everything else the
 * wizard collects lives here so the UI can render it back verbatim.
 */
export interface IntakeFormData {
  // Step 1 - business and contacts
  serviceKeys?: string[];
  /** Explicit unit counts per service key (accounts, classes, filings, ...). */
  serviceQuantities?: Record<string, number>;
  /** L4 (G7, 10_06 01:16:53): normalized account labels excluded from the
   *  reconciliation factor (the estimate's per-account checkboxes). */
  reconExcludedAccounts?: string[];
  /** Service keys excluded from retro cleanup pricing, never ongoing work. */
  retroExcludedServiceKeys?: string[];
  /** L4 (G9, 10_06 01:21:18): per-line billing-month assignment, keyed by
   *  service key (1-12). An annual line assigned a month bills its full
   *  quantity on that month's invoice instead of spreading ÷12 ("this
   *  report's due in January - include it on the January invoice").
   *  Absent/null = the usual unanchored periodic spread. */
  billingMonths?: Record<string, number | null>;
  /** M3 (10_10, 01:03:54): per-line billing model overrides, keyed by
   *  service key - "Billing frequency is different than frequency." Each
   *  entry overrides the defaults (calc = the line's natural cadence,
   *  billing = the closing frequency) field-by-field. */
  lineBilling?: Record<
    string,
    Partial<import("@/shared/lib/line-billing").LineBillingConfig>
  >;
  /** L5 (J3, 10_06 01:10:10): the equity setup - "is everything just
   *  grouped into owner's equity? Are we doing contributions, distributions,
   *  net investment gain/loss? Are we breaking it down by owner?" Drives
   *  the equity accounts seeded at conversion (unanswered = the §6.8
   *  default contributions + distributions pair). */
  equitySetup?: "grouped" | "breakdown";
  /** Which accounts a breakdown seeds: contributions | distributions |
   *  net_investment. */
  equityBreakdown?: string[];
  /** Break the equity accounts down per owner (asked only when owners > 1). */
  equityPerOwner?: boolean;
  /** M5 (C6, 10_10 00:18:39): the accounting-method question was answered
   *  with "I don't know" (accountingMethod stays null; the question reads
   *  answered and the summary says "Confirm at setup"). */
  accountingMethodAnswered?: boolean;
  /** M5 (C7, 10_10 00:39:19): when deposits are recorded (recordDeposits),
   *  does the client make the deposits themselves (true) or does the
   *  firm (false)? Drives how the deposit service is quoted and who the
   *  workflow assigns the task to. */
  makeDeposits?: boolean;
  /** Per-service discount capture (C1): flat dollars off per billing cycle,
   *  keyed by service key; the quote engine clamps each line at zero.
   *  Legacy - J4 (V4) presents direct price editing instead; stored
   *  discounts on old intakes keep pricing exactly as before. */
  serviceDiscounts?: Record<string, number>;
  /** J4 (V4, meeting #3 01:01:22-01:02:14): direct per-line price overrides
   *  (flat dollars per billing cycle), keyed by service key. An override
   *  replaces the line's standard amount outright and wins over any legacy
   *  discount on the same line; it can even price an unpriced line. */
  servicePrices?: Record<string, number>;
  customItems?: IntakeCustomItemInput[];
  owners?: IntakeOwnerInput[];
  contacts?: IntakeContactInput[];
  referralSource?: string | null;
  /** I1: who to thank, when the referral source is a client or CPA.
   *  J1 (C7): the answer is picker-driven - referralContactId/referralClientId
   *  carry the link when an existing contact/client was picked, so referral
   *  bonuses stay attributable over time; referralWho keeps the name. */
  referralWho?: string | null;
  referralContactId?: number | null;
  referralClientId?: number | null;
  /** I2 (00:15:53): the LLC tax classification follow-up - llc_sml /
   *  llc_partnership / llc_scorp / llc_ccorp. Form-data only (the
   *  tax_structure column keeps the stable top-level value). */
  llcSubclass?: string | null;
  /** I1: the dedicated CPA card (00:30:14) - "Do they have a CPA who files
   *  their taxes?" plus the CPA's name/email when yes.
   *  J1 (C6): the card is picker-first - cpaContactId is set when an
   *  existing contact was picked (conversion links it; never a duplicate). */
  hasCpa?: boolean;
  cpaName?: string | null;
  cpaEmail?: string | null;
  cpaContactId?: number | null;
  /** I1 (00:15:53): verbatim custom text behind a select's "Other - type
   *  it" card, keyed by registry question id. The answer key itself keeps
   *  the canonical 'Other' value; conversion treats this as pass-through
   *  record data and never maps it onto enum columns. */
  customAnswers?: Record<string, string>;
  // Step 2 - starting point
  isExistingClient?: boolean;
  /** I1 (00:31:05): 'consulting' runs on the project-engagement track. */
  engagementType?: "bookkeeping" | "project" | "consulting";
  quickbooksStatus?: string | null;
  needsQuickbooksSetup?: boolean;
  /** Seats needed in QuickBooks; drives the tier recommendation (§15 QBO pass-through). */
  qboUserCount?: number | null;
  /** Explicit plan pick; null/absent means the quote recommends from the matrix. */
  qboSubscriptionTier?: "simple_start" | "essentials" | "plus" | "advanced" | null;
  bookkeepingStartDate?: string | null;
  bankFeedCatchupDate?: string | null;
  /** A45 (00:34:18): "When was the business established?" - form_data only
   *  (clients carry no established-date column); informs nothing downstream. */
  businessEstablishedDate?: string | null;
  /** Optional filing period/date; distinct from the bookkeeping start date. */
  lastTaxFiledDate?: string | null;
  // Step 3 - balance sheet
  /**
   * I3: the canonical flattened account list, written by buildPatch from
   * the six per-type arrays below (and still the shape call-notes
   * extraction writes). Conversion, the quote, and cascade read this.
   */
  accounts?: IntakeAccountInput[];
  /** I3 (plan §1 screen 7): the sequential per-type count cards. Each
   *  array holds that type's mini-form entries; buildPatch flattens them
   *  into `accounts` in screen order. Legacy intakes carry only `accounts`
   *  - answersFromIntake splits those back into the per-type arrays. */
  checkingAccounts?: IntakeAccountInput[];
  savingsAccounts?: IntakeAccountInput[];
  creditCardAccounts?: IntakeAccountInput[];
  loanAccounts?: IntakeAccountInput[];
  vehicleAssets?: IntakeAccountInput[];
  otherAssets?: IntakeAccountInput[];
  accountOverrides?: IntakeAccountOverrides;
  isRealEstateClient?: boolean;
  realEstateProperties?: RealEstatePropertyInput[];
  /** Legacy draft fields retained for migration into realEstateProperties. */
  propertyCount?: number | null;
  propertyTypes?: string[];
  depreciationTracking?: string[];
  // Step 4 - income and expenses
  merchantAccounts?: IntakeMerchantAccountInput[];
  paymentMethods?: string[];
  payrollFrequency?: "weekly" | "biweekly" | "semi_monthly" | "monthly";
  /** Weekly/biweekly pay weekday (0 Sunday through 6 Saturday). */
  payrollPayWeekday?: number | null;
  /** One monthly pay day or two semi-monthly pay days; 0 means end of month. */
  payrollPayDates?: number[];
  /** Optional period boundaries; 0 in endDay or payDay means end of month. */
  payrollPeriods?: { startDay: number | null; endDay: number | null; payDay: number | null }[];
  /** B18: "personal credit card used for business" - yes/sometimes both land
   *  here as true; conversion seeds the monthly breakdown reminder task. */
  personalCardForBusiness?: boolean;
  /** A41 (00:48:07): "deposit anything that isn't business income?" - true
   *  seeds the monthly owner-contribution review task at conversion. */
  depositsNonBusiness?: boolean;
  /** Business income deposited into personal accounts, with a recurring review. */
  businessIncomeToPersonal?: boolean;
  /** A41 (00:48:07): "pay for non-business things on business accounts?" -
   *  true seeds the monthly owner-draws confirmation task at conversion. */
  personalOnBusiness?: boolean;
  /** Explanation captured inline when a money-behavior card is answered yes,
   *  keyed by registry question id (deposits-non-business / business-income-personal /
   *  personal-on-business / personal-card). Conversion carries it into the task. */
  behaviorNotes?: Record<string, string>;
  // Step 5 - reporting and payroll
  bookkeepingFrequency?: string | null;
  billingFrequency?: string | null;
  monthlyCloseTier?: string | null;
  /** Actual close offset in days after any monthly/quarterly/annual period end.
   *  The legacy tier above remains the 5/10/15 pricing input. */
  closeDeadlineDaysAfterEnd?: number | null;
  closeDeadlineChoice?: "5" | "10" | "15" | "other" | null;
  accountingMethod?: string | null;
  payrollProvider?: string | null;
  /** J2 (meeting #3, P1): the payroll-services "they process their own
   *  payroll" pick - we just download and enter the reports. Not a service
   *  key (nothing to bill); conversion notes it on the client record. */
  payrollSelfProcessed?: boolean;
  /** L2 (D3): custom payroll services picked from the payroll_services list
   *  (name-valued, unpriced - quoted at review, J14). Static payroll services
   *  keep riding serviceKeys. */
  payrollCustomServices?: string[];
  reportDefinitions?: IntakeReportDefinition[];
  estimated1099Count?: number | null;
  include1099Collection?: boolean;
  include1099FullManagement?: boolean;
  includeMerchantReconciliation?: boolean;
  /** J2 (meeting #3, E6): bills split into record + pay. recordBills drives
   *  the record_bills service key (legacy intakes may carry the old
   *  includeBillPay flag - still honored as the fallback); payBills requires
   *  recordBills and carries the places bills get paid. */
  recordBills?: boolean;
  /** K5 (C10): the deposits mirror of the bills answer. */
  recordDeposits?: boolean;
  /** K6 (D6): bulk discount % on the retroactive cleanup block (0-100). */
  retroDiscountPercent?: number | null;
  /** M7 (A11, 10_10 00:53:32): the retro cleanup's billing frequency -
   *  "am I billing this per month, per quarter, per year… keep the same
   *  logic as these other ones." Null/undefined = one up-front invoice
   *  (legacy behavior); set = installments of 1/3/12 cleanup months per
   *  invoice at the chosen frequency. */
  retroBillingFrequency?: 'monthly' | 'quarterly' | 'annual' | null;
  payBills?: boolean;
  billPayLocations?: string[];
  /** Specific bills/vendors to record; distinct from where bills are paid. */
  recordBillVendors?: string[];
  /** Selected vendors and their client-specific recurring/payment setup. */
  vendorAssignments?: IntakeVendorAssignment[];
  /** J2 (meeting #3, R6): send reports before the client's open questions
   *  are answered; conversion notes it on the seeded Send Reports rule. */
  sendPreliminaryReports?: boolean;
  qboClassNames?: string[];
  qboLocationNames?: string[];
  // Step 6 - recurring and notes
  customRecurringRules?: IntakeCustomRuleInput[];
  internalNotes?: string | null;
  /** B21: keys of the §19 default recurring rules the user UNSELECTED in the
   *  intake checklist (all four are pre-selected; absent = all selected).
   *  Legacy pre-J3 intakes only - the J3 scheduler screen supersedes this. */
  excludedDefaultRules?: string[];
  /** J3 (meeting #3, R1-R5): the "Routine order and frequency" schedule map,
   *  keyed by task key (the standard four, answer-derived add-ons, specialty
   *  reports, custom rules). Present once the final intake screen commits;
   *  absent = the intake never touched the scheduler and converts exactly as
   *  pre-J3. */
  routineSchedule?: RoutineSchedule;
  /** Running-notes rail entries; ride form_data so autosave preserves them. */
  runningNotes?: IntakeRunningNote[];
  /** Confirmed review chapters; persisted so leaving and returning never loses review progress. */
  reviewConfirmations?: string[];
  // Billing modifiers carried through conversion (§6.5)
  monthlyRecurringAmount?: string | number | null;
  baseMonthlyAmount?: string | number | null;
  perAccountPrice?: string | number | null;
  // The wizard evolves faster than this type; unknown keys round-trip.
  [key: string]: unknown;
}

export type IntakeRow = typeof clientIntakes.$inferSelect;
export type IntakeStatus = IntakeRow["status"];

// ── Status machine (§6.8) ─────────────────────────────────────────────────

const ALLOWED_TRANSITIONS: Record<IntakeStatus, readonly IntakeStatus[]> = {
  new: ["in_progress", "pending_review", "archived"],
  in_progress: ["new", "pending_review", "archived"],
  // L6 (I3, 10_06 00:58:22): the estimate must be ACCEPTED before
  // conversion - "we're not going to commit to a day-of-week schedule until
  // the estimate is accepted." pending_review no longer converts directly.
  pending_review: ["in_progress", "accepted", "archived"],
  accepted: ["pending_review", "completed", "archived"],
  // Converted intakes have no transitions; archive is a pre-completion exit.
  completed: [],
  archived: [],
};

export class IntakeStatusError extends Error {
  constructor(
    public readonly from: IntakeStatus,
    public readonly to: IntakeStatus,
  ) {
    super(`intake cannot move from ${from} to ${to}`);
    this.name = "IntakeStatusError";
  }
}

export function assertIntakeTransition(from: IntakeStatus, to: IntakeStatus): void {
  if (from === to) return;
  if (!ALLOWED_TRANSITIONS[from].includes(to)) {
    throw new IntakeStatusError(from, to);
  }
}

export class IntakeConvertedError extends Error {
  constructor(intakeId: number) {
    super(`intake ${intakeId} has been converted and cannot be deleted or archived`);
    this.name = "IntakeConvertedError";
  }
}

export class IntakeNotFoundError extends Error {
  constructor(intakeId: number) {
    super(`intake not found: ${intakeId}`);
    this.name = "IntakeNotFoundError";
  }
}

export async function getIntake(intakeId: number): Promise<IntakeRow> {
  const [row] = await db.select().from(clientIntakes).where(eq(clientIntakes.id, intakeId)).limit(1);
  if (!row) throw new IntakeNotFoundError(intakeId);
  return row;
}

// ── Create / update (autosave) ────────────────────────────────────────────

export interface IntakePatch {
  /** K7 (C2): discovery (default) or manual data-entry mode. */
  intakeMode?: "discovery" | "manual";
  legalName?: string;
  dbaName?: string | null;
  taxStructure?: string | null;
  taxId?: string | null;
  industry?: string | null;
  referralSource?: string | null;
  businessAddress?: string | null;
  businessCity?: string | null;
  businessState?: string | null;
  businessZip?: string | null;
  isExistingClient?: boolean;
  engagementType?: string | null;
  quickbooksStatus?: string | null;
  needsQuickbooksSetup?: boolean;
  bookkeepingStartDate?: string | null;
  bankFeedCatchupDate?: string | null;
  bookkeepingFrequency?: IntakeRow["bookkeepingFrequency"];
  billingFrequency?: IntakeRow["billingFrequency"];
  monthlyCloseTier?: IntakeRow["monthlyCloseTier"];
  accountingMethod?: string | null;
  payrollProvider?: string | null;
  managerId?: number | null;
  bookkeeperId?: number | null;
  monthlyRecurringAmount?: string | number | null;
  baseMonthlyAmount?: string | number | null;
  perAccountPrice?: string | number | null;
  reportDefinitions?: IntakeReportDefinition[];
  customRecurringRules?: IntakeCustomRuleInput[];
  /** Shallow-merged into the stored form_data (autosave sends step slices). */
  formData?: IntakeFormData;
  internalNotes?: string | null;
  /** Full owner list replacement; mirrors into intake_owners. */
  owners?: IntakeOwnerInput[];
}

/** Structured columns a patch may set directly. */
const COLUMN_KEYS = [
  "legalName",
  "dbaName",
  "taxStructure",
  "taxId",
  "industry",
  "referralSource",
  "businessAddress",
  "businessCity",
  "businessState",
  "businessZip",
  "isExistingClient",
  "engagementType",
  "quickbooksStatus",
  "needsQuickbooksSetup",
  "bookkeepingStartDate",
  "bankFeedCatchupDate",
  "bookkeepingFrequency",
  "billingFrequency",
  "monthlyCloseTier",
  "accountingMethod",
  "payrollProvider",
  "managerId",
  "bookkeeperId",
  "monthlyRecurringAmount",
  "baseMonthlyAmount",
  "perAccountPrice",
  "reportDefinitions",
  "customRecurringRules",
  "internalNotes",
] as const;

type ColumnKey = (typeof COLUMN_KEYS)[number];
type IntakeInsert = typeof clientIntakes.$inferInsert;

function columnPatch(patch: IntakePatch): Partial<IntakeInsert> {
  const out: Record<string, unknown> = {};
  for (const key of COLUMN_KEYS) {
    if (key in patch) out[key] = patch[key as keyof IntakePatch];
  }
  return out as Partial<Record<ColumnKey, unknown>> as Partial<IntakeInsert>;
}

function moneyOrNull(value: string | number | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return String(value);
}

async function replaceIntakeOwners(intakeId: number, owners: IntakeOwnerInput[]): Promise<void> {
  // Preserve contact_id (set at conversion) for owners that survive the edit.
  const existing = await db.select().from(intakeOwners).where(eq(intakeOwners.intakeId, intakeId));
  const contactIdByName = new Map(
    existing.filter((o) => o.contactId != null).map((o) => [o.name.trim().toLowerCase(), o.contactId]),
  );
  await db.delete(intakeOwners).where(eq(intakeOwners.intakeId, intakeId));
  if (owners.length === 0) return;
  // I1/I6: phone/receivesReports stay on form_data.owners - intake_owners has
  // no columns for them; the link column (receives_reports) is stamped from
  // this copy at conversion/merge.
  await db.insert(intakeOwners).values(
    owners.map((o) => ({
      intakeId,
      name: o.name,
      email: o.email ?? null,
      ownershipPercent: o.ownershipPercent == null ? null : String(o.ownershipPercent),
      contactId: contactIdByName.get(o.name.trim().toLowerCase()) ?? null,
    })),
  );
}

export async function createIntake(patch: IntakePatch): Promise<IntakeRow> {
  if (!patch.legalName || patch.legalName.trim().length === 0) {
    throw new Error("createIntake: legalName is required");
  }
  const [row] = await db
    .insert(clientIntakes)
    .values({
      ...columnPatch(patch),
      legalName: patch.legalName,
      intakeMode: patch.intakeMode ?? "discovery",
      monthlyRecurringAmount: moneyOrNull(patch.monthlyRecurringAmount),
      baseMonthlyAmount: moneyOrNull(patch.baseMonthlyAmount),
      perAccountPrice: moneyOrNull(patch.perAccountPrice),
      formData: patch.formData ?? {},
      status: "new",
    })
    .returning();
  if (patch.owners) await replaceIntakeOwners(row.id, patch.owners);
  return row;
}

/**
 * Autosave: patches structured columns and shallow-merges form_data. The
 * first autosave moves new -> in_progress (§6.8). Archived intakes reject
 * edits. Converted (completed) intakes stay editable per §6.8; the caller
 * cascades the same patch to the client.
 */
export async function updateIntake(intakeId: number, patch: IntakePatch): Promise<IntakeRow> {
  const existing = await getIntake(intakeId);
  if (existing.status === "archived") {
    throw new IntakeStatusError("archived", existing.status);
  }

  const columns = columnPatch(patch);
  const set: Partial<IntakeInsert> = { ...columns, updatedAt: new Date() };
  if (existing.status === "new") set.status = "in_progress";
  for (const key of ["monthlyRecurringAmount", "baseMonthlyAmount", "perAccountPrice"] as const) {
    if (key in patch) set[key] = moneyOrNull(patch[key]);
  }
  if (patch.formData) {
    const current = (existing.formData ?? {}) as IntakeFormData;
    set.formData = { ...current, ...patch.formData };
  }

  const [row] = await db
    .update(clientIntakes)
    .set(set)
    .where(eq(clientIntakes.id, intakeId))
    .returning();
  if (patch.owners) await replaceIntakeOwners(intakeId, patch.owners);
  return row;
}

// ── Lifecycle ─────────────────────────────────────────────────────────────

/** new/in_progress -> pending_review (the "purgatory" review queue, §6.8). */
export async function submitIntakeForReview(intakeId: number): Promise<IntakeRow> {
  const existing = await getIntake(intakeId);
  assertIntakeTransition(existing.status, "pending_review");
  const [row] = await db
    .update(clientIntakes)
    .set({ status: "pending_review", submittedAt: new Date(), updatedAt: new Date() })
    .where(eq(clientIntakes.id, intakeId))
    .returning();
  return row;
}

/**
 * L6 (I3, 10_06 00:58:22): pending_review -> accepted - the client accepted
 * the estimate. Only an accepted intake converts: day-level scheduling and
 * task assignment finalize at conversion, never before acceptance ("we're
 * not going to commit to a day of the week schedule until the estimate is
 * accepted").
 */
export async function markIntakeAccepted(intakeId: number): Promise<IntakeRow> {
  const existing = await getIntake(intakeId);
  assertIntakeTransition(existing.status, "accepted");
  const { buildAcceptedEstimateSnapshot } = await import("./engagement");
  const snapshot = await buildAcceptedEstimateSnapshot(existing);
  const [row] = await db
    .update(clientIntakes)
    .set({ status: "accepted", acceptedEstimateSnapshot: snapshot, updatedAt: new Date() })
    .where(eq(clientIntakes.id, intakeId))
    .returning();
  return row;
}

/** Side exit; a converted intake can never be archived or deleted (§6.8). */
export async function archiveIntake(intakeId: number): Promise<IntakeRow> {
  const existing = await getIntake(intakeId);
  if (existing.clientId != null || existing.status === "completed") {
    throw new IntakeConvertedError(intakeId);
  }
  assertIntakeTransition(existing.status, "archived");
  const [row] = await db
    .update(clientIntakes)
    .set({ status: "archived", updatedAt: new Date() })
    .where(eq(clientIntakes.id, intakeId))
    .returning();
  return row;
}

export async function deleteIntake(intakeId: number): Promise<void> {
  const existing = await getIntake(intakeId);
  if (existing.clientId != null || existing.status === "completed") {
    throw new IntakeConvertedError(intakeId);
  }
  await db.delete(clientIntakes).where(eq(clientIntakes.id, intakeId));
}

// ── Duplicate detection (§29 fixes) ───────────────────────────────────────

export interface DuplicateCandidate {
  id: number;
  legalName: string;
  dbaName: string | null;
  matchedOn: "tax_id" | "name";
}

/** EIN normalization: digits only; null when nothing usable remains. */
export function normalizeTaxId(taxId: string | null | undefined): string | null {
  if (!taxId) return null;
  const digits = taxId.replace(/\D/g, "");
  return digits.length > 0 ? digits : null;
}

/**
 * findDuplicates - §29 fixes by construction:
 *  - exact EIN match after digit-only normalization (the original never
 *    matched on EIN at all);
 *  - case-insensitive, trimmed equality on legal or DBA name;
 *  - deactivated clients (is_active = false) are EXCLUDED (the original
 *    matched them, blocking legitimate re-onboarding);
 *  - NO phone matching of any kind (the original's fuzzy last-seven-digit
 *    "contains" match produced false positives).
 */
export async function findDuplicates(input: {
  legalName?: string | null;
  taxId?: string | null;
}): Promise<DuplicateCandidate[]> {
  const ein = normalizeTaxId(input.taxId);
  const name = input.legalName?.trim().toLowerCase() || null;
  if (!ein && !name) return [];

  const conditions = [];
  if (ein) {
    conditions.push(sql`regexp_replace(${clients.taxId}, '[^0-9]', '', 'g') = ${ein}`);
  }
  if (name) {
    conditions.push(
      or(
        sql`lower(btrim(${clients.legalName})) = ${name}`,
        sql`lower(btrim(${clients.dbaName})) = ${name}`,
      ),
    );
  }

  const rows = await db
    .select({
      id: clients.id,
      legalName: clients.legalName,
      dbaName: clients.dbaName,
      taxId: clients.taxId,
    })
    .from(clients)
    .where(and(eq(clients.isActive, true), or(...conditions)));

  return rows.map((row) => ({
    id: row.id,
    legalName: row.legalName,
    dbaName: row.dbaName,
    matchedOn:
      ein && normalizeTaxId(row.taxId) === ein ? ("tax_id" as const) : ("name" as const),
  }));
}
