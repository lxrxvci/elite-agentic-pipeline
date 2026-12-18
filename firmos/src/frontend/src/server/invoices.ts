import { and, asc, eq, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import {
  addDays,
  addMonths,
  billingCycleMonths,
  customItemQuantity,
  diffMonths,
  februaryBilledDue,
  formatLocalDate,
  generatesRecurringWork,
  isFebruaryBilledService,
  isReconciliationBillableAccountInMonth,
  lastDayOfMonth,
  parseLocalDate,
  recurringBillingQuantityForMonth,
  renormalizeTemplateQuantity,
  type LocalDate,
  type Month,
  type RecurringRuleShape,
} from "@firmos/domain";

import { db } from "@/db";
import {
  accounts,
  clients,
  invoiceLineItems,
  invoices,
  meetings,
  projects,
  recurringTasks,
  tasks,
  users,
} from "@/db/schema";

import { SECTION_DISCOUNT_KEY } from "./billing-sync";
import { localToday } from "./dates";
import { toDomainClient, type ClientRow } from "./domain-adapters";
import { firmLocalWallToUtc, firmTimezone } from "./notifications";
import { getPricingOverrides } from "./pricing-config";
import { weekdayOccurrencesInMonth } from "@/shared/lib/routine-schedule";
import {
  billingAmountForPeriod,
  type BillingFrequency,
  type CalcFrequency,
  type LineBillingConfig,
} from "@/shared/lib/line-billing";
import type { TemplateLineItem } from "./quote";

/**
 * Invoicing (HANDOFF §6.5 monthly generation, §15 routes_invoices.py).
 *
 * The template path is authoritative when a template is present
 * (client.recurring_services_template); template-less clients with a
 * monthly_recurring_amount fall through to the FROZEN legacy compatibility
 * branch (§30 convention 7: no new business rules there - retire a client
 * off it with resyncAllBilling).
 *
 * Quantities are recomputed from LIVE data at invoice time (§15
 * _build_itemized_line_items): the reconciliation count is a live query of
 * active statement-day accounts excluding loans and merchants (domain
 * predicate - never re-derived here), class/location tracking counts come
 * from the client's current QBO name lists, monthly template items are
 * renormalized quantity / intake_cycle x billing_cycle (§6.5 - the two
 * frequencies are not the same thing), anchored weekly/daily/quarterly/
 * semi-annual/annual items are summed across the months the invoice covers,
 * and 1099 services bill only in February of years after the anchor year
 * (domain februaryBilledDue). Discounts aggregate into a single negative
 * "Preferred Customer Discount" line, capped per line at the line's billed
 * amount and in aggregate at the billed subtotal, so no combination of
 * discounts can produce a negative line net or a negative invoice.
 *
 * The same monthly run also picks up C15 milestone billing: projects with a
 * milestone schedule invoice progress amounts every N months from their
 * start, and bill-on-completion projects invoice their fixed price once when
 * they close (generateProjectMilestoneInvoices; stamped idempotent on the
 * project row). Milestone invoices are separate one-off rows, never the
 * per-(client, period) auto-generated invoice.
 *
 * Phase 3C: the run also picks up billable meetings that have already
 * happened (getPendingBillableMeetings) as "Billable meeting: {title}
 * ({date})" lines, stamping billed_invoice_id on the meeting - the same
 * pickup/idempotency pattern as completed billable tasks.
 */

export class InvoiceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvoiceError";
  }
}

export type InvoiceLineType = "recurring" | "task" | "quickbooks_subscription" | "other";

/** One computed invoice line, before persistence. */
export interface InvoiceLineSpec {
  lineType: InvoiceLineType;
  serviceKey: string | null;
  description: string;
  quantity: number;
  unitPrice: number;
  discount: number;
  amount: number;
  taskId?: number | null;
  /** Phase 3C: billable-meeting pickup stamps the meeting row after insert. */
  meetingId?: number | null;
  /** M4 (01:12:43): the line bills on its own invoice, never bundled. */
  ownInvoice?: boolean;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** QBO export cap (§15: the CSV is capped at 1000 rows). */
export const QBO_CSV_ROW_CAP = 1000;

// ── Itemized line items (§15) ─────────────────────────────────────────────

/** The months one invoice covers: billing_cycle months starting at (year, month). */
export function coveredMonths(year: number, month: number, billingCycle: number): Month[] {
  const start: Month = { year, month };
  return Array.from({ length: billingCycle }, (_, i) => addMonths(start, i));
}

function scheduleOf(line: TemplateLineItem): RecurringRuleShape | null {
  const days = (line.days_of_week as string | null | undefined) ?? null;
  const weekday = (line.weekday as number | null | undefined) ?? null;
  const weekOfMonth = (line.week_of_month as number | null | undefined) ?? null;
  const dayOfMonth = (line.day_of_month as number | null | undefined) ?? null;
  const anchorMonth = (line.anchor_month as number | null | undefined) ?? null;
  if (!days && weekday == null && weekOfMonth == null && dayOfMonth == null && anchorMonth == null) {
    return null;
  }
  return {
    schedule_type: line.frequency,
    days_of_week: days,
    day_of_month: dayOfMonth,
    weekday,
    week_of_month: weekOfMonth,
    anchor_month: anchorMonth,
    next_run: null, // replaced per covered month below
  };
}

function baseQuantityOf(line: TemplateLineItem): number {
  const base = line.base_quantity;
  return typeof base === "number" && Number.isFinite(base) && base > 0 ? base : 1;
}

/** Occurrences of an anchored/weekly/daily line across the covered months (§15). */
function occurrenceQuantity(line: TemplateLineItem, covered: Month[]): number {
  const shape = scheduleOf(line);
  const base = baseQuantityOf(line);
  if (!shape) {
    // No schedule fields: fall back to the domain's per-month scaling for the
    // item's own frequency, summed over the covered months.
    if (line.frequency === "weekly" || line.frequency === "daily") {
      return covered.reduce(
        (sum) => sum + customItemQuantity(line.frequency as "weekly" | "daily", 1, base),
        0,
      );
    }
    return -1; // caller handles the unanchored periodic spread
  }
  return covered.reduce(
    (sum, m) =>
      sum +
      recurringBillingQuantityForMonth(
        { ...shape, next_run: formatLocalDate({ year: m.year, month: m.month, day: 1 }) },
        m.year,
        m.month,
      ) *
        base,
    0,
  );
}

/** Months per occurrence for an unanchored periodic frequency. */
const PERIOD_SPREAD_MONTHS: Record<string, number> = {
  quarterly: 3,
  semi_annual: 6,
  annual: 12,
};

/**
 * M3 (10_10, 01:03:54): quantity for a line carrying the resolved billing
 * model (bill_frequency + calc_frequency + calc_weekdays stamped at
 * conversion). Actual counts per period - never a smoothed average
 * (01:09:53): weekly/daily-calc bills its real weekday occurrences;
 * monthly-calc counts months; annual-calc divides.
 */
export function configQuantityForMonth(
  line: TemplateLineItem,
  period: "monthly" | "quarterly" | "annual",
  year: number,
  month: number,
  startMonth: number,
): number {
  const calcFreq = line.calc_frequency as string | undefined;
  const calcWeekdays = (line.calc_weekdays as number[] | null) ?? [5];
  const qty = line.quantity;
  const monthlyFamily = line.flat_monthly === true || calcFreq == null || calcFreq === "monthly";
  const specialty = /^specialty_report_\d+(_retro)?$/.test(line.service_key);
  const calcQuantity = line.calc_quantity as number | undefined;
  const validCalcFrequency = calcFreq != null && ["daily", "weekly", "monthly", "quarterly", "annual"].includes(calcFreq)
    ? calcFreq as CalcFrequency
    : null;

  if (calcQuantity != null && validCalcFrequency != null) {
    const config: LineBillingConfig = {
      calcFrequency: validCalcFrequency,
      billingFrequency: period as BillingFrequency,
      calcWeekdays,
      billDay: line.bill_day as number | null,
      billMonth: (line.bill_month as number | null) ?? startMonth,
      flatMonthly: line.flat_monthly === true,
    };
    return billingAmountForPeriod(config, 1, calcQuantity, period, { year, month });
  }

  const monthlyShare = specialty
    ? qty
    : monthlyFamily
      ? qty
      : calcFreq === "quarterly"
        ? qty / 3
        : calcFreq === "annual"
          ? qty / 12
          : qty;

  if (line.flat_monthly === true) {
    if (period === "monthly") return monthlyShare;
    if (period === "quarterly") return monthlyShare * 3;
    return monthlyShare * 12;
  }

  if (period === "monthly") {
    if (calcFreq === "weekly" || calcFreq === "daily") {
      return weekdayOccurrencesInMonth(year, month, calcWeekdays) * qty;
    }
    return monthlyShare;
  }
  if (period === "quarterly") {
    const anchor = (line.bill_month as number | null) ?? startMonth;
    if ((((month - anchor) % 3) + 3) % 3 !== 0) return 0;
    if (calcFreq === "weekly" || calcFreq === "daily") {
      const quarterMonths = [0, 1, 2].map((i) => {
        const d = new Date(year, month - 1 + i, 1);
        return { year: d.getFullYear(), month: d.getMonth() + 1 };
      });
      return quarterMonths.reduce(
        (t, m) => t + weekdayOccurrencesInMonth(m.year, m.month, calcWeekdays) * qty,
        0,
      );
    }
    return monthlyShare * 3;
  }
  const billMonth = (line.bill_month as number | null) ?? 1;
  if (month !== billMonth) return 0;
  if (calcFreq === "weekly" || calcFreq === "daily") {
    let total = 0;
    for (let m = 1; m <= 12; m++) total += weekdayOccurrencesInMonth(year, m, calcWeekdays) * qty;
    return total;
  }
  return monthlyShare * 12;
}

export async function buildItemizedLineItems(
  client: ClientRow,
  year: number,
  month: number,
  // §30 conv. 4 entry-point convention; live-state queries are as-of-now.
  _today: LocalDate = localToday(),
): Promise<InvoiceLineSpec[]> {
  void _today;
  const template = Array.isArray(client.recurringServicesTemplate)
    ? (client.recurringServicesTemplate as TemplateLineItem[])
    : [];
  if (template.length === 0) return [];

  const intakeCycle = billingCycleMonths(client.bookkeepingFrequency);
  const billingCycle = billingCycleMonths(client.billingFrequency);
  const covered = coveredMonths(year, month, billingCycle);
  const anchorYear = client.bookkeepingStartDate
    ? parseLocalDate(client.bookkeepingStartDate).year
    : year;
  // M3: quarterly billing anchors on this when the line picks no month.
  const startMonth = client.bookkeepingStartDate
    ? parseLocalDate(client.bookkeepingStartDate).month
    : 1;

  // Admin pricing overrides (owner call notes): they reprice non-manual
  // template lines at invoice time, so a rate change bills on the next
  // invoice without waiting for a billing resync.
  const pricingOverrides = await getPricingOverrides();

  // §15: the reconciliation count is a LIVE query of active accounts with a
  // statement day, excluding merchant and loan types (domain predicate).
  const liveAccounts = await db
    .select()
    .from(accounts)
    .where(and(eq(accounts.clientId, client.id), eq(accounts.isActive, true)));
  const reconCount = liveAccounts.filter((a) =>
    isReconciliationBillableAccountInMonth({
      account_type: a.accountType,
      is_active: a.isActive,
      statement_day: a.statementDay,
      open_date: a.openDate,
      close_date: a.closeDate,
    }, { year, month }),
  ).length;
  const classCount = ((client.qboClassNames as string[] | null) ?? []).length;
  const locationCount = ((client.qboLocationNames as string[] | null) ?? []).length;

  const lines: InvoiceLineSpec[] = [];
  let discountTotal = 0;
  // Sum of the positive line amounts; the aggregate discount line is capped
  // at it so an invoice can reach zero but never go negative.
  let billableSubtotal = 0;

  for (const line of template) {
    if (!line || typeof line.service_key !== "string") continue;
    if (line.frequency === "one_time") {
      // M7 (A11, 10_10 00:53:32): the retro cleanup bills in installments
      // at its stamped frequency - "am I billing this per month, per
      // quarter, per year… keep the same logic as these other ones." Each
      // due invoice bills the next 1/3/12 cleanup months (quantity = total
      // cleanup months on the template line) until the total is covered;
      // installments already billed are counted from live line items, so a
      // rerun of the same month never double-bills. Unstamped one-time
      // lines keep their legacy behavior (never auto-billed).
      if (line.service_key === "retroactive_bookkeeping") {
        const freq =
          typeof line.retro_billing_frequency === "string" ? line.retro_billing_frequency : null;
        const per = freq === "monthly" ? 1 : freq === "quarterly" ? 3 : freq === "annual" ? 12 : 0;
        const templateUnitPrice = line.unit_price;
        if (per > 0 && templateUnitPrice != null && line.quantity > 0) {
          const billed = await db
            .select({ year: invoices.year, month: invoices.month, qty: invoiceLineItems.quantity })
            .from(invoiceLineItems)
            .innerJoin(invoices, eq(invoiceLineItems.invoiceId, invoices.id))
            .where(
              and(
                eq(invoices.clientId, client.id),
                eq(invoiceLineItems.serviceKey, "retroactive_bookkeeping"),
                ne(invoices.status, "void"),
              ),
            )
            .orderBy(asc(invoices.year), asc(invoices.month));
          const billedQty = billed.reduce((a, r) => a + Number(r.qty), 0);
          if (billedQty < line.quantity) {
            const anchorIdx =
              billed.length > 0 ? (billed[0]?.year ?? year) * 12 + (billed[0]?.month ?? month) : year * 12 + month;
            const idx = year * 12 + month;
            if (idx >= anchorIdx && (idx - anchorIdx) % per === 0) {
              const quantity = round2(Math.min(per, line.quantity - billedQty));
              const monthlyAmounts = Array.isArray(line.retro_monthly_amounts)
                ? line.retro_monthly_amounts as Array<{ grossAmount: number; discountAmount: number }>
                : [];
              const scheduled = monthlyAmounts.slice(Math.round(billedQty), Math.round(billedQty + quantity));
              if (monthlyAmounts.length > 0 && scheduled.length !== quantity) {
                throw new Error("Retroactive cleanup monthly schedule is incomplete");
              }
              const amount = scheduled.length > 0
                ? round2(scheduled.reduce((sum, month) => sum + Number(month.grossAmount), 0))
                : round2(templateUnitPrice * quantity);
              const perLineDiscount = Number(line.discount ?? 0);
              if (perLineDiscount > 0) {
                const factor = line.quantity > 0 ? quantity / line.quantity : 1;
                const discount = scheduled.length > 0
                  ? round2(scheduled.reduce((sum, month) => sum + Number(month.discountAmount), 0))
                  : perLineDiscount * factor;
                discountTotal -= Math.min(discount, amount);
              }
              billableSubtotal += amount;
              lines.push({
                lineType: "recurring",
                serviceKey: line.service_key,
                description: `Retroactive cleanup (installment ${billed.length + 1})`,
                quantity,
                unitPrice: scheduled.length > 0 ? round2(amount / quantity) : templateUnitPrice,
                discount: perLineDiscount,
                amount,
              });
            }
          }
        }
      }
      continue; // one-time services never recur
    }

    // Section discounts aggregate into the single negative line (§15).
    if (line.service_key === SECTION_DISCOUNT_KEY) {
      const qty = renormalizeTemplateQuantity(line.quantity, intakeCycle, billingCycle);
      discountTotal += (line.unit_price ?? 0) * qty;
      continue;
    }

    // §6.5: 1099 services bill only in February of years after the anchor year.
    // L4 (G9, 10_06 01:23:41): an explicit billing-month assignment WINS over
    // the February rule - "I should be able to select that… click the drop
    // down here." Unassigned 1099s keep February + the anchor-year rule.
    const febBilled = isFebruaryBilledService(line.service_key);
    // L4 (G9): the assigned billing month (1-12), set from the estimate's
    // billing-month drop-down; invalid values are ignored.
    const billMonthRaw = line.bill_month as number | null | undefined;
    const billMonth =
      billMonthRaw != null && billMonthRaw >= 1 && billMonthRaw <= 12 ? billMonthRaw : null;
    if (febBilled && billMonth == null && !februaryBilledDue(line.service_key, { year, month }, anchorYear)) {
      continue;
    }

    let quantity: number;
    switch (line.service_key) {
      case "account_reconciliations":
        // §15: live count x billing cycle (per-account pricing).
        quantity = reconCount * billingCycle;
        break;
      case "class_tracking":
        quantity = classCount * billingCycle;
        break;
      case "location_tracking":
        quantity = locationCount * billingCycle;
        break;
      default:
        // M3: weekly-BILLED lines never land on the monthly invoice - the
        // weekly run bills them (M3.5).
        if ((line.bill_frequency as string | undefined) === "weekly") {
          quantity = 0;
        } else if (
          (line.bill_frequency as string | undefined) != null &&
          !febBilled
        ) {
          // M3 config path: the line's resolved calc/billing frequencies
          // drive the quantity (§6.5 febBilled stays on the legacy branch).
          quantity = configQuantityForMonth(
            line,
            line.bill_frequency as "monthly" | "quarterly" | "annual",
            year,
            month,
            startMonth,
          );
        } else if (line.frequency === "weekly" || line.frequency === "daily") {
          quantity = occurrenceQuantity(line, covered);
        } else if (
          line.frequency === "quarterly" ||
          line.frequency === "semi_annual" ||
          line.frequency === "annual"
        ) {
          if (billMonth != null) {
            // L4 (G9): an assigned billing month bills the line's FULL
            // quantity on the invoice whose covered range includes that
            // month ("this report's due in January"); every other invoice
            // skips the line entirely - no ÷12 spread. Wins over the §6.5
            // February rule when explicitly set (01:23:41).
            quantity = covered.some((m) => m.month === billMonth) ? line.quantity : 0;
          } else if (febBilled) {
            quantity = line.quantity; // February-billed: fixed annual quantity
          } else if ((line.anchor_month as number | null | undefined) != null) {
            quantity = occurrenceQuantity(line, covered); // anchored: sum covered months
          } else {
            // Unanchored periodic services spread across their natural cycle,
            // matching the effective-monthly formula (§15).
            quantity =
              (line.quantity * billingCycle) / (PERIOD_SPREAD_MONTHS[line.frequency] ?? 1);
          }
        } else {
          // §6.5: monthly template items renormalize qty / intake_cycle x billing_cycle.
          quantity = renormalizeTemplateQuantity(line.quantity, intakeCycle, billingCycle);
        }
    }

    if (quantity <= 0) continue;

    // Price resolution: a manual_edit line is a client-specific contract and
    // keeps its stored price; every other line bills at the admin override
    // when one exists, else its stored template price (identical to before
    // when no overrides are configured). An override can also price a line
    // the template carries unpriced (§15 states no amount for it).
    const unitPrice =
      line.manual_edit === true
        ? line.unit_price
        : (pricingOverrides[line.service_key] ?? line.unit_price);
    if (unitPrice == null) continue; // unpriced - billed manually

    // A per-line discount scales with the same factor its quantity did, and
    // is capped at the line's own billed amount: a discount can zero its
    // line out, never produce a negative line net.
    const amount = round2(unitPrice * quantity);
    const perLineDiscount = Number(line.discount ?? 0);
    if (perLineDiscount > 0) {
      const factor = line.quantity > 0 ? quantity / line.quantity : 1;
      discountTotal -= Math.min(perLineDiscount * factor, amount);
    }
    billableSubtotal += amount;
    lines.push({
      lineType: line.service_key.startsWith("quickbooks_")
        ? "quickbooks_subscription"
        : "recurring",
      serviceKey: line.service_key,
      description: line.product_name,
      quantity: round2(quantity),
      unitPrice,
      discount: perLineDiscount,
      amount,
      // M4 (01:12:43): the template's own_invoice flag carries through.
      ownInvoice: line.own_invoice === true,
    });
  }

  if (discountTotal !== 0) {
    // The aggregate discount never exceeds the billed subtotal: a template
    // full of over-discounts bottoms out at a $0.00 invoice, not a negative
    // client balance.
    const total = round2(Math.max(discountTotal, -billableSubtotal));
    lines.push({
      lineType: "other",
      serviceKey: SECTION_DISCOUNT_KEY,
      description: "Preferred Customer Discount",
      quantity: 1,
      unitPrice: total,
      discount: 0,
      amount: total,
    });
  }

  return lines;
}

// ── Pending billable tasks (§6.5) ─────────────────────────────────────────

export interface PendingBillableTask {
  taskId: number;
  clientId: number;
  clientName: string;
  title: string;
  completedAt: Date | null;
  attributedYear: number | null;
  attributedMonth: number | null;
  /** From the originating recurring rule; null when ad-hoc (SCHEMA GAP:
   *  tasks has no unit_price column, so ad-hoc billable tasks invoice at
   *  0.00 until staff edits the draft line). */
  unitPrice: string | null;
}

/** Completed billable tasks not yet on any invoice (the pending queue, §15). */
export async function getPendingBillableTasks(clientId?: number): Promise<PendingBillableTask[]> {
  const conditions = [
    eq(tasks.status, "completed"),
    eq(tasks.billableStatus, "billable"),
    isNull(tasks.invoicedAt),
    isNull(tasks.deletedAt),
  ];
  if (clientId != null) conditions.push(eq(tasks.clientId, clientId));
  const rows = await db
    .select({
      taskId: tasks.id,
      clientId: tasks.clientId,
      clientName: clients.legalName,
      title: tasks.title,
      completedAt: tasks.completedAt,
      attributedYear: tasks.attributedYear,
      attributedMonth: tasks.attributedMonth,
      unitPrice: recurringTasks.unitPrice,
    })
    .from(tasks)
    .innerJoin(clients, eq(tasks.clientId, clients.id))
    .leftJoin(recurringTasks, eq(tasks.recurringTaskId, recurringTasks.id))
    .where(and(...conditions))
    .orderBy(asc(tasks.id));
  return rows
    .filter((r) => r.clientId != null)
    .map((r) => ({ ...r, clientId: r.clientId as number }));
}

async function pendingBillableTasksFor(clientId: number): Promise<PendingBillableTask[]> {
  return getPendingBillableTasks(clientId);
}

// ── Pending billable meetings (§6.5 + Phase 3C) ───────────────────────────

export interface PendingBillableMeeting {
  meetingId: number;
  clientId: number;
  clientName: string;
  title: string;
  startsAt: Date;
  /** Explicit price on the meeting; null = billable but unpriced, and the
   *  invoice line bills 0.00 with the "No price set" flag (same contract as
   *  unpriced billable tasks). */
  amount: string | null;
}

/**
 * Billable meetings that have happened (started by end of `today`, firm-local)
 * and are not on any invoice yet - the meeting half of the §6.5
 * completed-billable pickup. billed_invoice_id is the idempotency stamp.
 */
export async function getPendingBillableMeetings(
  clientId?: number,
  today: LocalDate = localToday(),
): Promise<PendingBillableMeeting[]> {
  // "Happened" = started before firm-local tomorrow 00:00 (exact, no
  // DB-session-zone dependence).
  const tomorrowUtc = firmLocalWallToUtc(addDays(today, 1), 0, 0);
  const conditions = [
    eq(meetings.billable, true),
    isNull(meetings.billedInvoiceId),
    lt(meetings.startsAt, tomorrowUtc),
  ];
  if (clientId != null) conditions.push(eq(meetings.clientId, clientId));
  const rows = await db
    .select({
      meetingId: meetings.id,
      clientId: meetings.clientId,
      clientName: clients.legalName,
      title: meetings.title,
      startsAt: meetings.startsAt,
      amount: meetings.amount,
    })
    .from(meetings)
    .innerJoin(clients, eq(meetings.clientId, clients.id))
    .where(and(...conditions))
    .orderBy(asc(meetings.startsAt), asc(meetings.id));
  return rows
    .filter((r) => r.clientId != null)
    .map((r) => ({ ...r, clientId: r.clientId as number }));
}

/** "Aug 18, 2026" - firm-local start day of the meeting, for the line item. */
function meetingDateLabel(startsAt: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: firmTimezone(),
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(startsAt);
}

// ── Milestone billing (C15) ───────────────────────────────────────────────

/**
 * Project milestone invoicing, picked up by the monthly run (owner
 * walkthrough 01:42:10: "progress invoice at 6 months / bill on completion").
 *
 *  - Progress: a project with milestone_interval_months=N bills
 *    milestone_amount once per N full months elapsed from the project start
 *    (start_date, else the created day). Accrues while the project is
 *    pending/in_progress; completing the project freezes progress accrual
 *    (the completion invoice is the final bill when configured).
 *  - Completion: bill_on_completion projects bill fixed_price once when the
 *    project closes.
 *
 * Idempotent: milestones_invoiced / completion_invoiced_at stamp what has
 * been billed, so a rerun of the same period creates nothing new. Milestone
 * invoices are NOT auto-generated rows (they never collide with the
 * per-(client, period) generated-invoice unique index); they read as
 * progress/completion invoices in the client billing timeline.
 */
export async function generateProjectMilestoneInvoices(
  client: ClientRow,
  year: number,
  month: number,
): Promise<number> {
  const rows = await db
    .select()
    .from(projects)
    .where(and(eq(projects.clientId, client.id), ne(projects.status, "cancelled")));
  const billable = rows.filter(
    (p) =>
      (p.milestoneIntervalMonths != null && p.milestoneAmount != null) ||
      (p.billOnCompletion && p.fixedPrice != null),
  );
  if (billable.length === 0) return 0;

  let created = 0;
  for (const project of billable) {
    const lines: InvoiceLineSpec[] = [];
    let numberSuffix: string | null = null;
    let milestonesNow = 0;

    // Progress milestones due as of the run period.
    if (
      project.milestoneIntervalMonths != null &&
      project.milestoneAmount != null &&
      (project.status === "pending" || project.status === "in_progress")
    ) {
      const interval = project.milestoneIntervalMonths;
      if (interval >= 1) {
        const start = project.startDate
          ? parseLocalDate(project.startDate)
          : localToday(new Date(project.createdAt ?? Date.now()));
        const elapsed = Math.max(0, diffMonths({ year: start.year, month: start.month }, { year, month }));
        const due = Math.floor(elapsed / interval) - project.milestonesInvoiced;
        if (due > 0) {
          const first = project.milestonesInvoiced + 1;
          const last = project.milestonesInvoiced + due;
          const price = Number(project.milestoneAmount);
          lines.push({
            lineType: "other",
            serviceKey: null,
            description: `Progress billing - ${project.name} (milestone${due === 1 ? "" : "s"} ${first}${due === 1 ? "" : `-${last}`}, every ${interval} months from project start)`,
            quantity: due,
            unitPrice: price,
            discount: 0,
            amount: round2(price * due),
          });
          milestonesNow = due;
          numberSuffix = `P${project.id}-${last}`;
        }
      }
    }

    // Completion invoice (only when no progress lines fired this run -
    // progress accrual freezes at completion, so they never double up).
    if (
      milestonesNow === 0 &&
      project.billOnCompletion &&
      project.status === "completed" &&
      project.completionInvoicedAt == null &&
      project.fixedPrice != null &&
      Number(project.fixedPrice) > 0
    ) {
      const price = Number(project.fixedPrice);
      lines.push({
        lineType: "other",
        serviceKey: null,
        description: `Project completion - ${project.name}`,
        quantity: 1,
        unitPrice: price,
        discount: 0,
        amount: round2(price),
      });
      numberSuffix = `C${project.id}`;
    }

    if (lines.length === 0 || numberSuffix == null) continue;

    const total = round2(lines.reduce((sum, l) => sum + l.amount, 0));
    const [inserted] = await db
      .insert(invoices)
      .values({
        clientId: client.id,
        invoiceNumber: `INV-${year}${String(month).padStart(2, "0")}-${client.id}-${numberSuffix}`,
        status: "draft",
        year,
        month,
        isAutoGenerated: false, // milestone rows are progress invoices, not the monthly recurring one
        issueDate: formatLocalDate({ year, month, day: 1 }),
        dueDate: net15DueDate(year, month),
        total: total.toFixed(2),
        notes: `Milestone billing for project "${project.name}".`,
      })
      .onConflictDoNothing()
      .returning({ id: invoices.id });
    if (!inserted) continue; // invoice number already exists - nothing to do

    await db.insert(invoiceLineItems).values(
      lines.map((l, position) => ({
        invoiceId: inserted.id,
        lineType: l.lineType,
        serviceKey: l.serviceKey,
        description: l.description,
        quantity: l.quantity.toFixed(2),
        unitPrice: l.unitPrice.toFixed(2),
        discount: l.discount.toFixed(2),
        amount: l.amount.toFixed(2),
        taskId: l.taskId ?? null,
        position,
      })),
    );

    await db
      .update(projects)
      .set({
        milestonesInvoiced: project.milestonesInvoiced + milestonesNow,
        completionInvoicedAt:
          milestonesNow === 0 && project.status === "completed" ? new Date() : project.completionInvoicedAt,
        updatedAt: new Date(),
      })
      .where(eq(projects.id, project.id));
    created += 1;
  }
  return created;
}

// ── Monthly generation (§6.5) ─────────────────────────────────────────────

export interface GenerateFailure {
  clientId: number;
  clientName: string;
  error: string;
}

export interface GenerateSummary {
  year: number;
  month: number;
  invoicesCreated: number;
  skippedExisting: number;
  skippedCadence: number;
  skippedIneligible: number;
  skippedNoBilling: number;
  /** Invoices that would have ended up with no line items (§6.5: deleted
   *  rather than left empty - they are never persisted). */
  emptySkipped: number;
  tasksAttached: number;
  /** C15: progress/completion invoices created from project milestones. */
  milestoneInvoicesCreated: number;
  /** Phase 3C: billable meetings attached to generated invoices. */
  meetingsAttached: number;
  /** M4 (01:12:43): own-invoice rows created alongside the monthly one. */
  ownInvoiceRowsCreated: number;
  failures: GenerateFailure[];
}

/** Net 15 from the 1st of the target month (§6.5). */
export function net15DueDate(year: number, month: number): string {
  return formatLocalDate(addDays({ year, month, day: 1 }, 15));
}

export interface GenerateWeeklySummary {
  weekStart: string;
  invoicesCreated: number;
  skippedExisting: number;
  skippedNoWeeklyLines: number;
  failures: GenerateFailure[];
}

/** The Sunday starting the week containing `day` (the schedule's week grid). */
export function weekStartSunday(day: LocalDate): LocalDate {
  const dow = new Date(Date.UTC(day.year, day.month - 1, day.day)).getUTCDay();
  return addDays(day, -dow);
}

/**
 * M3 (10_10, 01:00:46 + 00:59:22): weekly-BILLED lines invoice weekly -
 * "we're going to charge your card every week, calculated on a weekly
 * basis." One invoice per client per week from the template's
 * bill_frequency "weekly" rows, at Jason's weekly amounts (weekly/daily
 * calc: each selected weekday once; monthly-family calc prorates x12/52,
 * his cross-frequency rule at 01:04:37). Idempotent per week via the notes
 * marker; isAutoGenerated stays false so the (client, year, month)
 * generated-unique index - which guards the monthly row - never collides
 * with the weekly series (the milestone rows' precedent).
 */
export async function generateWeeklyInvoices(
  day: LocalDate,
  today: LocalDate = localToday(),
): Promise<GenerateWeeklySummary> {
  void today;
  const start = weekStartSunday(day);
  const weekStart = formatLocalDate(start);
  const marker = `weekly:${weekStart}`;
  const summary: GenerateWeeklySummary = {
    weekStart,
    invoicesCreated: 0,
    skippedExisting: 0,
    skippedNoWeeklyLines: 0,
    failures: [],
  };

  const pricingOverrides = await getPricingOverrides();
  const allClients = await db.select().from(clients);
  for (const client of allClients) {
    if (!generatesRecurringWork(toDomainClient(client))) continue;
    try {
      const template = Array.isArray(client.recurringServicesTemplate)
        ? (client.recurringServicesTemplate as TemplateLineItem[])
        : [];
      const weeklyLines = template.filter(
        (l) => l && (l.bill_frequency as string | undefined) === "weekly",
      );
      if (weeklyLines.length === 0) {
        summary.skippedNoWeeklyLines += 1;
        continue;
      }
      const [existing] = await db
        .select({ id: invoices.id })
        .from(invoices)
        .where(and(eq(invoices.clientId, client.id), eq(invoices.notes, marker)))
        .limit(1);
      if (existing) {
        summary.skippedExisting += 1;
        continue;
      }

      const specs: InvoiceLineSpec[] = [];
      let discountTotal = 0;
      for (const line of weeklyLines) {
        const unitPrice =
          line.manual_edit === true ? line.unit_price : (pricingOverrides[line.service_key] ?? line.unit_price);
        if (unitPrice == null) continue;
        const calcFreq = (line.calc_frequency as string | undefined) ?? "weekly";
        const calcWeekdays = (line.calc_weekdays as number[] | null) ?? [5];
        const specialty = /^specialty_report_\d+(_retro)?$/.test(line.service_key);
        const monthlyShare = specialty
          ? line.quantity
          : calcFreq === "quarterly"
            ? line.quantity / 3
            : calcFreq === "annual"
              ? line.quantity / 12
              : line.quantity;
        const validCalcFrequency = ["daily", "weekly", "monthly", "quarterly", "annual"].includes(calcFreq)
          ? calcFreq as CalcFrequency
          : "weekly";
        const quantity = line.calc_quantity != null
          ? billingAmountForPeriod(
              {
                calcFrequency: validCalcFrequency,
                billingFrequency: "weekly",
                calcWeekdays,
                flatMonthly: line.flat_monthly === true,
              },
              1,
              line.calc_quantity as number,
              "weekly",
              { year: start.year, month: start.month },
            )
          : calcFreq === "weekly" || calcFreq === "daily"
            ? line.quantity * calcWeekdays.length
            : (monthlyShare * 12) / 52;
        const amount = round2(unitPrice * quantity);
        if (amount <= 0) continue;
        const perLineDiscount = Number(line.discount ?? 0);
        if (perLineDiscount > 0) {
          const factor = line.quantity > 0 ? quantity / line.quantity : 1;
          discountTotal -= Math.min(perLineDiscount * factor, amount);
        }
        specs.push({
          lineType: "recurring",
          serviceKey: line.service_key,
          description: line.product_name,
          quantity: round2(quantity),
          unitPrice,
          discount: perLineDiscount,
          amount,
        });
      }
      if (specs.length === 0) {
        summary.skippedNoWeeklyLines += 1;
        continue;
      }
      const billableSubtotal = round2(specs.reduce((sum, l) => sum + l.amount, 0));
      if (discountTotal !== 0) {
        const total = round2(Math.max(discountTotal, -billableSubtotal));
        specs.push({
          lineType: "other",
          serviceKey: SECTION_DISCOUNT_KEY,
          description: "Preferred Customer Discount",
          quantity: 1,
          unitPrice: total,
          discount: 0,
          amount: total,
        });
      }
      const total = round2(specs.reduce((sum, l) => sum + l.amount, 0));
      if (total <= 0) {
        summary.skippedNoWeeklyLines += 1;
        continue;
      }

      const [inserted] = await db
        .insert(invoices)
        .values({
          clientId: client.id,
          invoiceNumber: `INV-W${weekStart.replaceAll("-", "")}-${client.id}`,
          status: "draft",
          year: start.year,
          month: start.month,
          // M3: NOT the monthly generated row - the weekly series shares the
          // month with the monthly invoice and with itself (milestone precedent).
          isAutoGenerated: false,
          issueDate: weekStart,
          dueDate: formatLocalDate(addDays(start, 15)),
          total: total.toFixed(2),
          notes: marker,
        })
        .returning({ id: invoices.id });
      await db.insert(invoiceLineItems).values(
        specs.map((l, position) => ({
          invoiceId: inserted.id,
          lineType: l.lineType,
          serviceKey: l.serviceKey,
          description: l.description,
          quantity: l.quantity.toFixed(2),
          unitPrice: l.unitPrice.toFixed(2),
          discount: l.discount.toFixed(2),
          amount: l.amount.toFixed(2),
          taskId: l.taskId ?? null,
          position,
        })),
      );
      summary.invoicesCreated += 1;
    } catch (err) {
      console.error(`[weekly-invoices] client ${client.id} (${client.legalName}) failed:`, err);
      summary.failures.push({
        clientId: client.id,
        clientName: client.legalName,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return summary;
}

export async function generateMonthlyInvoices(
  year: number,
  month: number,
  today: LocalDate = localToday(),
): Promise<GenerateSummary> {
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new InvoiceError(`invalid month: ${month}`);
  }
  const summary: GenerateSummary = {
    year,
    month,
    invoicesCreated: 0,
    skippedExisting: 0,
    skippedCadence: 0,
    skippedIneligible: 0,
    skippedNoBilling: 0,
    emptySkipped: 0,
    tasksAttached: 0,
    milestoneInvoicesCreated: 0,
    meetingsAttached: 0,
    ownInvoiceRowsCreated: 0,
    failures: [],
  };

  const allClients = await db.select().from(clients);
  for (const client of allClients) {
    // C15: milestone billing runs for every live client, independent of the
    // recurring-billing eligibility below - project-engagement clients never
    // get a recurring invoice but DO get progress/completion invoices.
    if (client.isActive && !client.isPaused) {
      try {
        summary.milestoneInvoicesCreated += await generateProjectMilestoneInvoices(client, year, month);
      } catch (err) {
        // §9 - per-client try/catch: one bad client cannot abort the batch.
        console.error(`[invoices] milestone billing for client ${client.id} (${client.legalName}) failed:`, err);
        summary.failures.push({
          clientId: client.id,
          clientName: client.legalName,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    // §6.2 worked-clients predicate via the domain (§30 conv. 2): paused,
    // inactive, and project-only clients never invoice here.
    if (!generatesRecurringWork(toDomainClient(client))) {
      summary.skippedIneligible += 1;
      continue;
    }
    try {
      const result = await generateForClient(client, year, month, today);
      if (result === "exists") summary.skippedExisting += 1;
      else if (result === "cadence") summary.skippedCadence += 1;
      else if (result === "no_billing") summary.skippedNoBilling += 1;
      else if (result === "empty") summary.emptySkipped += 1;
      else {
        summary.invoicesCreated += 1;
        summary.tasksAttached += result.tasksAttached;
        summary.meetingsAttached += result.meetingsAttached;
        if (result.ownCreated) summary.ownInvoiceRowsCreated += 1;
      }
    } catch (err) {
      // §9 - per-client try/catch: one bad client cannot abort the batch.
      console.error(`[invoices] client ${client.id} (${client.legalName}) failed:`, err);
      summary.failures.push({
        clientId: client.id,
        clientName: client.legalName,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return summary;
}

type GenerateOutcome =
  | "exists"
  | "cadence"
  | "no_billing"
  | "empty"
  | { tasksAttached: number; meetingsAttached: number; ownCreated?: boolean };

/**
 * M4 (01:12:43): the own-invoice row for a client's own-invoice template
 * lines - "or you can have it be its own invoice." One row per month,
 * marked and idempotent, isAutoGenerated false so the monthly generated
 * unique index never collides (the weekly series' precedent).
 */
async function generateOwnInvoiceRow(
  client: ClientRow,
  year: number,
  month: number,
  ownLines: InvoiceLineSpec[],
): Promise<boolean> {
  const marker = `own-invoice:${year}-${String(month).padStart(2, "0")}`;
  const [existing] = await db
    .select({ id: invoices.id })
    .from(invoices)
    .where(and(eq(invoices.clientId, client.id), eq(invoices.notes, marker)))
    .limit(1);
  if (existing) return false;

  const total = round2(ownLines.reduce((sum, l) => sum + l.amount, 0));
  if (total <= 0) return false;
  const [inserted] = await db
    .insert(invoices)
    .values({
      clientId: client.id,
      invoiceNumber: `INV-O${year}${String(month).padStart(2, "0")}-${client.id}`,
      status: "draft",
      year,
      month,
      isAutoGenerated: false,
      issueDate: formatLocalDate({ year, month, day: 1 }),
      dueDate: net15DueDate(year, month),
      total: total.toFixed(2),
      notes: marker,
    })
    .returning({ id: invoices.id });
  await db.insert(invoiceLineItems).values(
    ownLines.map((l, position) => ({
      invoiceId: inserted.id,
      lineType: l.lineType,
      serviceKey: l.serviceKey,
      description: l.description,
      quantity: l.quantity.toFixed(2),
      unitPrice: l.unitPrice.toFixed(2),
      discount: l.discount.toFixed(2),
      amount: l.amount.toFixed(2),
      taskId: l.taskId ?? null,
      position,
    })),
  );
  return true;
}

async function generateForClient(
  client: ClientRow,
  year: number,
  month: number,
  today: LocalDate,
): Promise<GenerateOutcome> {
  const billingCycle = billingCycleMonths(client.billingFrequency);

  // §6.5: non-monthly billing cadences invoice only in their cycle month,
  // anchored on the bookkeeping start month (January when no start date).
  const anchor: Month = client.bookkeepingStartDate
    ? parseLocalDate(client.bookkeepingStartDate)
    : { year, month: 1 };
  const diff = diffMonths(anchor, { year, month });
  if (diff < 0 || diff % billingCycle !== 0) return "cadence";

  const hasTemplate =
    Array.isArray(client.recurringServicesTemplate) &&
    (client.recurringServicesTemplate as unknown[]).length > 0;
  const [billableRule] = await db
    .select({ id: recurringTasks.id })
    .from(recurringTasks)
    .where(
      and(
        eq(recurringTasks.clientId, client.id),
        eq(recurringTasks.isActive, true),
        eq(recurringTasks.isBillable, true),
      ),
    )
    .limit(1);
  if (!hasTemplate && client.monthlyRecurringAmount == null && !billableRule) {
    return "no_billing";
  }

  // §6.5: skip clients that already have an invoice for the period. The DB
  // partial unique on (client, year, month) for generated rows is the race
  // guard; this check is the fast path.
  const [existing] = await db
    .select({ id: invoices.id })
    .from(invoices)
    .where(
      and(
        eq(invoices.clientId, client.id),
        eq(invoices.year, year),
        eq(invoices.month, month),
        eq(invoices.isAutoGenerated, true),
      ),
    )
    .limit(1);
  if (existing) return "exists";

  const lines: InvoiceLineSpec[] = hasTemplate
    ? await buildItemizedLineItems(client, year, month, today)
    : [];
  if (!hasTemplate && client.monthlyRecurringAmount != null) {
    // FROZEN legacy compatibility branch (§6.5, §30 conv. 7): bill the flat
    // monthly_recurring_amount once per covered month. NO new business rules
    // here - retire a client off this branch by giving it a template via
    // resyncAllBilling().
    const monthly = Number(client.monthlyRecurringAmount);
    lines.push({
      lineType: "recurring",
      serviceKey: null,
      description: "Monthly Bookkeeping Services",
      quantity: billingCycle,
      unitPrice: monthly,
      discount: 0,
      amount: round2(monthly * billingCycle),
    });
  }

  // §6.5: add completed billable tasks that have not been invoiced yet.
  const pending = await pendingBillableTasksFor(client.id);
  for (const task of pending) {
    const price = task.unitPrice == null ? 0 : Number(task.unitPrice);
    lines.push({
      lineType: "task",
      serviceKey: null,
      description: task.title,
      quantity: 1,
      unitPrice: price,
      discount: 0,
      amount: round2(price),
      taskId: task.taskId,
    });
  }

  // Phase 3C: billable meetings that already happened and are not yet
  // invoiced - same pickup pattern as completed billable tasks. An unpriced
  // billable meeting bills 0.00 and is flagged "No price set" on the pending
  // queue, never silently skipped.
  const pendingMeetings = await getPendingBillableMeetings(client.id, today);
  for (const meeting of pendingMeetings) {
    const price = meeting.amount == null ? 0 : Number(meeting.amount);
    lines.push({
      lineType: "other",
      serviceKey: null,
      description: `Billable meeting: ${meeting.title} (${meetingDateLabel(meeting.startsAt)})`,
      quantity: 1,
      unitPrice: price,
      discount: 0,
      amount: round2(price),
      meetingId: meeting.meetingId,
    });
  }

  // M4 (01:12:43): own-invoice lines split onto their own invoice row.
  const ownLines = lines.filter((l) => l.ownInvoice === true);
  const normalLines = lines.filter((l) => l.ownInvoice !== true);
  let ownCreated = false;
  if (ownLines.length > 0) {
    ownCreated = await generateOwnInvoiceRow(client, year, month, ownLines);
  }

  // §6.5: invoices that end up with no line items are deleted rather than
  // left empty - they are simply never persisted. An own-invoice-only month
  // still counts as billed (the own row covers it).
  if (normalLines.length === 0) return ownCreated ? { tasksAttached: 0, meetingsAttached: 0, ownCreated } : "empty";
  lines.length = 0;
  lines.push(...normalLines);

  const total = round2(lines.reduce((sum, l) => sum + l.amount, 0));
  const [inserted] = await db
    .insert(invoices)
    .values({
      clientId: client.id,
      invoiceNumber: `INV-${year}${String(month).padStart(2, "0")}-${client.id}`,
      status: "draft",
      year,
      month,
      isAutoGenerated: true,
      issueDate: formatLocalDate({ year, month, day: 1 }),
      dueDate: net15DueDate(year, month),
      total: total.toFixed(2),
    })
    .onConflictDoNothing()
    .returning({ id: invoices.id });
  if (!inserted) return "exists"; // lost the race to the partial unique index

  await db.insert(invoiceLineItems).values(
    lines.map((l, position) => ({
      invoiceId: inserted.id,
      lineType: l.lineType,
      serviceKey: l.serviceKey,
      description: l.description,
      quantity: l.quantity.toFixed(2),
      unitPrice: l.unitPrice.toFixed(2),
      discount: l.discount.toFixed(2),
      amount: l.amount.toFixed(2),
      taskId: l.taskId ?? null,
      position,
    })),
  );

  // §6.5: completed billable tasks are invoiced once, then stamped.
  const taskIds = lines.map((l) => l.taskId).filter((id): id is number => id != null);
  if (taskIds.length > 0) {
    await db
      .update(tasks)
      .set({ invoicedAt: new Date(), updatedAt: new Date() })
      .where(inArray(tasks.id, taskIds));
  }

  // Phase 3C: billable meetings are stamped with the invoice they landed on
  // (billed_invoice_id is the pickup filter - a rerun never double-bills).
  const meetingIds = lines.map((l) => l.meetingId).filter((id): id is number => id != null);
  if (meetingIds.length > 0) {
    await db
      .update(meetings)
      .set({ billedInvoiceId: inserted.id, updatedAt: new Date() })
      .where(inArray(meetings.id, meetingIds));
  }

  return { tasksAttached: taskIds.length, meetingsAttached: meetingIds.length, ownCreated };
}

// ── Lifecycle (§7: draft / sent / paid / overdue / void) ──────────────────

export type InvoiceRow = typeof invoices.$inferSelect;

async function invoiceOrThrow(invoiceId: number): Promise<InvoiceRow> {
  const [invoice] = await db.select().from(invoices).where(eq(invoices.id, invoiceId)).limit(1);
  if (!invoice) throw new InvoiceError(`invoice not found: ${invoiceId}`);
  return invoice;
}

/** draft -> sent, stamping sent_at (§15 send endpoint). */
export async function sendInvoice(invoiceId: number): Promise<InvoiceRow> {
  const invoice = await invoiceOrThrow(invoiceId);
  if (invoice.status !== "draft") {
    throw new InvoiceError(`only a draft invoice can be sent (status: ${invoice.status})`);
  }
  const [updated] = await db
    .update(invoices)
    .set({ status: "sent", sentAt: new Date(), updatedAt: new Date() })
    .where(eq(invoices.id, invoiceId))
    .returning();
  return updated;
}

/** sent/overdue -> paid, stamping paid_at (an overdue invoice is still payable). */
export async function markInvoicePaid(invoiceId: number): Promise<InvoiceRow> {
  const invoice = await invoiceOrThrow(invoiceId);
  if (invoice.status !== "sent" && invoice.status !== "overdue") {
    throw new InvoiceError(
      `only a sent or overdue invoice can be marked paid (status: ${invoice.status})`,
    );
  }
  const [updated] = await db
    .update(invoices)
    .set({ status: "paid", paidAt: new Date(), updatedAt: new Date() })
    .where(eq(invoices.id, invoiceId))
    .returning();
  return updated;
}

/** draft/sent/overdue -> void. Paid invoices are terminal. */
export async function voidInvoice(invoiceId: number): Promise<InvoiceRow> {
  const invoice = await invoiceOrThrow(invoiceId);
  if (invoice.status === "paid" || invoice.status === "void") {
    throw new InvoiceError(`a ${invoice.status} invoice cannot be voided`);
  }
  const [updated] = await db
    .update(invoices)
    .set({ status: "void", voidedAt: new Date(), updatedAt: new Date() })
    .where(eq(invoices.id, invoiceId))
    .returning();
  return updated;
}

export interface MarkOverdueSummary {
  today: string;
  updated: number;
  invoiceIds: number[];
}

/** Job-style helper: sent invoices past their due date become overdue. */
export async function markOverdueInvoices(
  today: LocalDate = localToday(),
): Promise<MarkOverdueSummary> {
  const todayStr = formatLocalDate(today);
  const updated = await db
    .update(invoices)
    .set({ status: "overdue", updatedAt: new Date() })
    .where(and(eq(invoices.status, "sent"), sql`${invoices.dueDate} < ${todayStr}`))
    .returning({ id: invoices.id });
  return { today: todayStr, updated: updated.length, invoiceIds: updated.map((r) => r.id) };
}

// ── QuickBooks CSV export (§15) ───────────────────────────────────────────

/** mm/dd/yyyy, parsed from an ISO-local date string (never `new Date`, §30 conv. 4). */
function qboDate(iso: string | null): string {
  if (!iso) return "";
  const d = parseLocalDate(iso);
  return `${String(d.month).padStart(2, "0")}/${String(d.day).padStart(2, "0")}/${d.year}`;
}

function csvCell(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export const QBO_CSV_HEADER =
  "Invoice No,Customer,Invoice Date,Due Date,Item,Description,Qty,Rate,Amount";

/**
 * The QBO export (§15): the columns QuickBooks expects, dates mm/dd/yyyy,
 * capped at QBO_CSV_ROW_CAP data rows.
 */
export async function quickbooksCsv(invoiceIds: number[]): Promise<string> {
  if (invoiceIds.length === 0) return `${QBO_CSV_HEADER}\n`;
  const rows = await db
    .select({
      invoiceId: invoices.id,
      invoiceNumber: invoices.invoiceNumber,
      issueDate: invoices.issueDate,
      dueDate: invoices.dueDate,
      customer: clients.legalName,
      lineType: invoiceLineItems.lineType,
      description: invoiceLineItems.description,
      quantity: invoiceLineItems.quantity,
      unitPrice: invoiceLineItems.unitPrice,
      amount: invoiceLineItems.amount,
      position: invoiceLineItems.position,
    })
    .from(invoices)
    .innerJoin(clients, eq(invoices.clientId, clients.id))
    .innerJoin(invoiceLineItems, eq(invoiceLineItems.invoiceId, invoices.id))
    .where(inArray(invoices.id, invoiceIds))
    .orderBy(asc(invoices.id), asc(invoiceLineItems.position));

  const lines = [QBO_CSV_HEADER];
  for (const row of rows.slice(0, QBO_CSV_ROW_CAP)) {
    // QBO's Item column expects the product/service name; our recurring
    // descriptions ARE the product names, task lines export as Billable Task.
    const item = row.lineType === "task" ? "Billable Task" : row.description;
    lines.push(
      [
        row.invoiceNumber ?? `INV-${row.invoiceId}`,
        row.customer,
        qboDate(row.issueDate),
        qboDate(row.dueDate),
        item,
        row.description,
        String(Number(row.quantity)),
        Number(row.unitPrice).toFixed(2),
        Number(row.amount).toFixed(2),
      ]
        .map(csvCell)
        .join(","),
    );
  }
  return `${lines.join("\n")}\n`;
}

// ── By-employee billing report (§15) ──────────────────────────────────────

export interface EmployeeBillingRow {
  bookkeeperId: number | null;
  bookkeeperName: string;
  invoiceCount: number;
  total: string;
}

/**
 * §15 by-employee billing report: invoiced totals grouped by the client's
 * bookkeeper, over invoices sent or paid in the month (the commission
 * population, §15 payroll).
 */
export async function byEmployeeBillingReport(
  year: number,
  month: number,
): Promise<EmployeeBillingRow[]> {
  const first = formatLocalDate({ year, month, day: 1 });
  const last = formatLocalDate({ year, month, day: lastDayOfMonth(year, month) });
  const rows = await db
    .select({
      invoiceId: invoices.id,
      total: invoices.total,
      bookkeeperId: clients.bookkeeperId,
      firstName: users.firstName,
      lastName: users.lastName,
    })
    .from(invoices)
    .innerJoin(clients, eq(invoices.clientId, clients.id))
    .leftJoin(users, eq(clients.bookkeeperId, users.id))
    .where(
      and(
        inArray(invoices.status, ["sent", "paid", "overdue"]),
        sql`(${invoices.sentAt}::date between ${first} and ${last}) or (${invoices.paidAt}::date between ${first} and ${last})`,
      ),
    );

  const grouped = new Map<number | null, { name: string; count: number; total: number }>();
  for (const row of rows) {
    const key = row.bookkeeperId;
    const entry = grouped.get(key) ?? {
      name: key == null ? "Unassigned" : `${row.firstName ?? ""} ${row.lastName ?? ""}`.trim(),
      count: 0,
      total: 0,
    };
    entry.count += 1;
    entry.total += Number(row.total ?? 0);
    grouped.set(key, entry);
  }
  return [...grouped.entries()]
    .map(([bookkeeperId, entry]) => ({
      bookkeeperId,
      bookkeeperName: entry.name,
      invoiceCount: entry.count,
      total: round2(entry.total).toFixed(2),
    }))
    .sort((a, b) => Number(b.total) - Number(a.total));
}
