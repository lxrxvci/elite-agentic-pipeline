'use client'

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, Eye, EyeOff, Info, Pencil, Plus, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { NativeSelect } from '@/components/ui/native-select'
import { SearchSelect, type SearchSelectOption } from '@/components/ui/search-select'
import { SopChoiceFields, type SopStatus } from './sop-choice'
import type { ContactLookupResults } from '@/server/contact-lookup'
import { contactChannelBusinesses, type ContactBusinessAssociation, type ContactChannel } from '@/shared/lib/contact-channels'
import { isRealEstateIndustry } from '@/shared/lib/real-estate'
import type { IntakeAccountInput } from '@/server/intake'
import type { InstitutionRow } from '@/server/institutions'
import type { MerchantProcessorRow } from '@/server/merchant-processors'
import type { PayrollProviderRow } from '@/server/payroll-providers'
import { cn } from '@/shared/lib/utils'

import { AccountCountScreen, inputCls, InstitutionSelect } from './account-screens'
import { ConfirmDeleteDialog } from './confirm-delete-dialog'
import { CustomWorkAdder, type CustomWorkAdderHandle } from './custom-work'
import { UnsavedDraftDialog } from './unsaved-draft-dialog'
import { CardNavigation } from './navigation'
import { ContactPicker, type ContactPickerHit } from './contact-picker'
import { NoteOnYesPanel } from './note-on-yes-panel'
import { PayrollServicesScreen } from './payroll-services'
import { ProcessorStackScreen } from './processor-stack'
import { PropertySetupScreen } from './property-setup'
import { dateTextDigits, dateTextToIso, isoToDateText, maskDateText } from './date-text'
import { formatPhone, phoneDigits } from './format'
import { RoutineSchedulerScreen } from './routine-scheduler'
import { VendorSetupScreen } from './vendor-setup'
import type { VendorCatalogRow, VendorDefaultsInput } from '@/server/vendors'
import type { ReportCatalogRow } from '@/server/reports-catalog'
import {
  CUSTOM_OTHER_VALUE,
  customAllowed,
  groupedQuestions,
  isGroupedFlow,
  FREQUENCY_LABELS,
  laterAddonQualified,
  mergeListOptions,
  qualifyingFactorFor,
  type ServiceCatalogRowLite,
  type FieldDef,
  type OptionListValueLite,
  type QuestionDef,
  type RepeatablePrefill,
  type WizardAnswers,
} from './registry'

/**
 * Question renderers for the conversational intake wizard. One question or
 * grouped flow per screen; each type knows how to collect its value and calls back into the
 * wizard (which owns autosave and the branch walk). J4 harness (meeting
 * 09_30): nothing auto-advances - every screen commits via its Continue
 * button. J1: the contact type-ahead (ContactPicker) sits on the
 * contacts/CPA/referral questions, and the payroll-provider /
 * merchant-processor fields read their database lists - all data arrives
 * via props from the wizard.
 */

// ── The hero card chrome ──────────────────────────────────────────────────

/**
 * The question hero: title + recommendation badge + help + info callout.
 * Shared by the wizard card and - J4 (V1, meeting #3 00:58:28-00:59:29) -
 * the review screen's edit overlay, so editing in place looks and behaves
 * exactly like the question itself.
 */
export function QuestionHero({
  q,
  answers,
  titleAs: Title = 'h1',
}: {
  q: QuestionDef
  answers: WizardAnswers
  /** h1 on the wizard screen; h2 inside the dialog overlay. */
  titleAs?: 'h1' | 'h2'
}) {
  // I2: helper copy can derive from the answers (EIN note for sole props,
  // owner-count rules, ...).
  const help = typeof q.help === 'function' ? q.help(answers) : q.help
  const callout = q.callout?.(answers) ?? null
  const badge = q.badge?.(answers) ?? null
  return (
    <>
      {/* L5 (J2, 10_06 01:09:04): the accounting-equation eyebrow -
          "assets kind of grouped together… a box within the box." */}
      {q.section && (
        <p
          className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-firm-brand-strong"
          data-testid="question-section"
        >
          {q.section}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2.5">
        <Title className="font-display text-2xl font-semibold tracking-tight text-foreground">
          {q.dynamicTitle?.(answers) ?? q.title}
        </Title>
        {badge && (
          <span
            className="rounded bg-accent px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-accent-foreground"
            data-testid="recommendation-badge"
          >
            {badge}
          </span>
        )}
      </div>
      {help && <p className="mt-1.5 text-sm text-muted-foreground">{help}</p>}
      {callout && (
        <p
          className="mt-4 flex items-start gap-2.5 rounded-lg border border-firm-brand/40 bg-accent px-3.5 py-2.5 text-sm text-accent-foreground"
          role="note"
          data-testid="question-callout"
        >
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span>{callout}</span>
        </p>
      )}
    </>
  )
}

// ── Option cards (single select) ──────────────────────────────────────────

export function OptionCards({
  options,
  current,
  onPick,
  allowCustom = false,
}: {
  options: NonNullable<QuestionDef['options']>
  current: string | undefined
  onPick: (value: string) => void
  /** I1: append the "Other - type it" card when the question allows a custom answer. */
  allowCustom?: boolean
}) {
  const all =
    allowCustom && !options.some((o) => o.value === CUSTOM_OTHER_VALUE)
      ? [...options, { value: CUSTOM_OTHER_VALUE, label: 'Other — type it' }]
      : options
  return (
    <div className="grid gap-2.5 sm:grid-cols-2" role="listbox" aria-label="Options">
      {all.map((o) => {
        const selected = current === o.value
        const disabled = o.disabled === true
        return (
          <button
            key={o.value}
            type="button"
            role="option"
            aria-selected={selected}
            // I2: aria-disabled (not the disabled attribute) keeps the locked
            // option discoverable to screen readers; the click guard enforces it.
            aria-disabled={disabled || undefined}
            data-testid={`option-${o.value}`}
            data-selected={selected || undefined}
            onClick={() => {
              if (disabled) return
              onPick(o.value)
            }}
            className={cn(
              'group flex items-start gap-3 rounded-xl border px-4 py-3.5 text-left transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
              selected
                ? 'border-firm-brand bg-accent'
                : 'border-border bg-card hover:border-firm-brand/60 hover:bg-accent/50',
              disabled && 'cursor-not-allowed opacity-50 hover:border-border hover:bg-card',
            )}
          >
            <span
              aria-hidden
              className={cn(
                'mt-0.5 flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full border transition-colors',
                selected ? 'border-firm-brand bg-firm-brand text-primary-foreground' : 'border-input',
              )}
            >
              {selected && <Check className="h-3 w-3" />}
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-medium text-foreground">{o.label}</span>
              {o.sub && <span className="mt-0.5 block text-xs text-muted-foreground">{o.sub}</span>}
            </span>
          </button>
        )
      })}
    </div>
  )
}

// ── Multi-select chips ────────────────────────────────────────────────────

export function MultiChips({
  options,
  values,
  onToggle,
  onAdd,
  optionOrder = 'alphabetical',
}: {
  options: NonNullable<QuestionDef['options']>
  values: string[]
  onToggle: (value: string) => void
  onAdd?: (name: string) => Promise<void>
  optionOrder?: 'alphabetical' | 'source'
}) {
  return (
    <SearchSelect
      multiple
      ariaLabel="Choices"
      optionOrder={optionOrder}
      options={options.map((option) => ({
        id: option.value,
        label: option.label,
        description: option.sub,
        disabled: option.disabled,
        testidExact: `chip-${option.value}`,
        data: option,
      }))}
      values={values}
      onChange={(_next, option) => onToggle(option.data.value)}
      onAdd={onAdd}
      addLabel={(query) => (query ? `Add "${query}" as new` : 'Something else…')}
      listboxTestid="multi-stack"
      testidPrefix="multi"
      placeholder="Search or select options…"
    />
  )
}

// ── I4 services screen: three standards + modular add-ons ─────────────────

/**
 * I4 (plan §1 screen 5, §3C, 00:18:13-00:19:27): the services screen is a
 * guided list, not a mixed card grid. The three standards render as an
 * "Included in every engagement" group - pre-selected, never unselectable;
 * the add-ons render as toggle rows on the same service keys as before.
 * Add-ons quoted but captured by their own cards (payroll, bill entry,
 * 1099 prep, specialty reports, merchant reconciliation) are listed for
 * completeness. Continue always commits the standards, even untouched.
 *
 * N1 (meeting #3, 00:12:50): the screen sits at the END of the flow, so
 * those later answers are already in - rows they qualified carry an
 * "Added by your answers" badge.
 */
export function ServicesScreen({
  q,
  values,
  answers,
  onCommit,
  onAdvance,
  catalogRows,
  onCustomWork,
  customTaskCatalog,
  onAddCustomTaskTitle,
  industrySuggestions = [],
  industries = [],
  onTagIndustry,
  onJumpTo,
}: {
  q: QuestionDef
  values: string[]
  /** N1: the current answers - later-addon rows badge when already qualified. */
  answers: WizardAnswers
  onCommit: (values: string[]) => void
  onAdvance: () => void
  /** K3 (J16): the services catalog drives membership (which rows are
   *  standards/add-ons and what is hidden); registry copy wins for the
   *  canonical keys it knows. */
  catalogRows?: ServiceCatalogRowLite[]
  /** K6 (D3, 09_30 00:48:39): custom recurring work enters HERE, on the
   *  services screen - the standalone card is gone. */
  onCustomWork?: (patch: Partial<WizardAnswers>) => void
  customTaskCatalog?: OptionListValueLite[]
  onAddCustomTaskTitle?: (name: string) => void
  /** K6 (D2): industry-driven suggestions - suggestive, never auto-added. */
  industrySuggestions?: { id: number; serviceKey: string; explainer: string }[]
  /** L2 (H7): the industries list behind the custom-work industry tag. */
  industries?: OptionListValueLite[]
  /** L2 (H7): a tagged custom joins the industry suggestion engine. */
  onTagIndustry?: (industry: string, title: string) => void
  /** L4 (G6): the wizard's chapter-rail jump for qualifying-factor links. */
  onJumpTo?: (chapterId: string, questionId: string) => void
}) {
  const grouping = q.services!
  const registryStandards = grouping.standards
  const registryOptions = q.options ?? []
  let options = registryOptions
  let standards = registryStandards
  if (catalogRows) {
    const active = catalogRows.filter((r) => r.isActive)
    standards = [
      ...registryStandards.filter((s) => s.derived || active.some((r) => r.isStandard && r.serviceKey === s.value)),
      ...active
        .filter((r) => r.isStandard && !registryStandards.some((s) => s.value === r.serviceKey))
        .map((r) => ({ value: r.serviceKey, label: r.productName })),
    ]
    options = [
      ...active
        .filter((r) => r.isAddon)
        .map((r) => registryOptions.find((o) => o.value === r.serviceKey) ?? { value: r.serviceKey, label: r.productName, sub: 'Custom service' }),
    ]
  }
  const addonValues = values.filter((v) => options.some((o) => o.value === v))
  const realEstateClassTracking = answers.isRealEstateClient === true && isRealEstateIndustry(answers.industry)
  // L1 (H1, 10_06 00:37:30): the pending custom-work deletion - every delete
  // confirms first (H4, 00:31:41).
  const [pendingDelete, setPendingDelete] = useState<{ name: string; consequence: string; remove: () => void } | null>(null)
  // L1 (H1): custom work lists HERE, in the add-ons section - not only on the
  // master schedule ("Walk My Dog is showing up on the scheduler, not on the
  // add-ons tab"). Recurring rules show cadence + price; one-time its fee.
  const customAddons: {
    key: string
    title: string
    cadence: string
    price: number | null
    industry: string | null
    edit: { kind: 'rule' | 'item'; index: number }
    remove: () => void
  }[] = onCustomWork
    ? [
        ...(answers.customRecurringRules ?? []).map((r, i) => {
          const priceNum = r.unitPrice == null ? null : Number(r.unitPrice)
          return {
            key: `rule-${i}`,
            title: r.title,
            cadence: FREQUENCY_LABELS[String(r.scheduleType)] ?? String(r.scheduleType),
            price: r.isBillable && priceNum != null && Number.isFinite(priceNum) ? priceNum : null,
            industry: r.industry ?? null,
            edit: { kind: 'rule' as const, index: i },
            remove: () =>
              onCustomWork({
                customRecurringRules: (answers.customRecurringRules ?? []).filter((_, j) => j !== i),
              }),
          }
        }),
        ...(answers.customItems ?? []).map((c, i) => ({
          key: `item-${i}`,
          title: c.productName,
          cadence: c.frequency === 'one_time' ? 'One-time' : (FREQUENCY_LABELS[c.frequency] ?? c.frequency),
          price: c.unitPrice,
          industry: null,
          edit: { kind: 'item' as const, index: i },
          remove: () =>
            onCustomWork({
              customItems: (answers.customItems ?? []).filter((_, j) => j !== i),
            }),
        })),
      ]
    : []
  // L2 (H7, 10_06 00:41:21): custom add-ons are editable - name, cadence,
  // price, industry tag ("databases, editable, standard").
  const [editingAddon, setEditingAddon] = useState<{ kind: 'rule' | 'item'; index: number } | null>(null)
  const [editName, setEditName] = useState('')
  const [editCadence, setEditCadence] = useState('monthly')
  const [editPrice, setEditPrice] = useState('')
  const [editIndustry, setEditIndustry] = useState('')
  const customWorkRef = useRef<CustomWorkAdderHandle>(null)
  const [confirmCustomWork, setConfirmCustomWork] = useState(false)

  const openAddonEdit = (target: { kind: 'rule' | 'item'; index: number }) => {
    if (target.kind === 'rule') {
      const r = (answers.customRecurringRules ?? [])[target.index]
      if (!r) return
      setEditName(r.title)
      setEditCadence(String(r.scheduleType))
      setEditPrice(r.unitPrice == null ? '' : String(r.unitPrice))
      setEditIndustry(r.industry ?? '')
    } else {
      const c = (answers.customItems ?? [])[target.index]
      if (!c) return
      setEditName(c.productName)
      setEditCadence('one_time')
      setEditPrice(String(c.unitPrice))
      setEditIndustry('')
    }
    setEditingAddon(target)
  }

  const saveAddonEdit = () => {
    if (!editingAddon || !onCustomWork) return
    const name = editName.trim()
    if (name === '') return
    const priceNum = editPrice.trim() === '' ? null : Number(editPrice)
    if (priceNum != null && (!Number.isFinite(priceNum) || priceNum < 0)) return
    if (editingAddon.kind === 'rule') {
      const prior = (answers.customRecurringRules ?? [])[editingAddon.index]
      onCustomWork({
        customRecurringRules: (answers.customRecurringRules ?? []).map((r, j) =>
          j === editingAddon.index
            ? {
                ...r,
                title: name,
                scheduleType: editCadence as 'weekly' | 'monthly' | 'quarterly' | 'annual',
                ...(priceNum != null ? { isBillable: true, unitPrice: priceNum } : { isBillable: false, unitPrice: null }),
                industry: editIndustry.trim() !== '' ? editIndustry.trim() : null,
              }
            : r,
        ),
      })
      // A tagged (or renamed-and-tagged) custom refreshes the suggestion.
      if (editIndustry.trim() !== '') onTagIndustry?.(editIndustry.trim(), name)
    } else {
      onCustomWork({
        customItems: (answers.customItems ?? []).map((c, j) =>
          j === editingAddon.index && priceNum != null ? { ...c, productName: name, unitPrice: priceNum } : c,
        ),
      })
    }
    setEditingAddon(null)
  }
  const toggle = (v: string) =>
    onCommit(addonValues.includes(v) ? addonValues.filter((x) => x !== v) : [...addonValues, v])

  /** L2 (H7): a `custom:{title}` industry suggestion adds as a custom
   *  recurring rule (monthly, unpriced - the user sets cadence/price in the
   *  custom work list below), never as a service key. */
  const addCustomSuggestion = (serviceKey: string) => {
    if (!onCustomWork) return
    const title = serviceKey.slice('custom:'.length)
    if ((answers.customRecurringRules ?? []).some((r) => r.title === title)) return
    onCustomWork({
      customRecurringRules: [
        ...(answers.customRecurringRules ?? []),
        { title, scheduleType: 'monthly', subtasks: [] },
      ],
    })
  }

  return (
    <div className="space-y-5">
      <section data-testid="services-standards" aria-label="Included in every engagement">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Included in every engagement
        </h2>
        <ul className="mt-2 space-y-2">
          {standards.map((s) => (
            <li
              key={s.value}
              data-testid={`standard-${s.value}`}
              data-checked="true"
              className="flex items-start gap-3 rounded-xl border border-firm-brand/50 bg-accent px-4 py-3"
            >
              <span
                aria-hidden
                className="mt-0.5 flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full border border-firm-brand bg-firm-brand text-primary-foreground"
              >
                <Check className="h-3 w-3" />
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-medium text-accent-foreground">{s.label}</span>
                {s.sub && <span className="mt-0.5 block text-xs text-muted-foreground">{s.sub}</span>}
                {/* L4 (G6, 10_06 00:33:23): the REAL qualifying factor with a
                    link back to the hero card that qualified this row. */}
                {(() => {
                  const factor = qualifyingFactorFor(s.value, answers)
                  return factor ? (
                    <button
                      type="button"
                      data-testid={`factor-${s.value}`}
                      onClick={() => onJumpTo?.(factor.chapterId, factor.questionId)}
                      className="mt-1 block text-left text-[11px] font-medium text-firm-brand-strong transition-colors hover:text-firm-brand focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      {factor.reason} →
                    </button>
                  ) : null
                })()}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section data-testid="services-addons" aria-label="Add-ons">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Add-ons
        </h2>
        <ul className="mt-2 space-y-2">
          {options.map((o) => {
            const derived = o.value === 'class_tracking' && realEstateClassTracking
            const on = addonValues.includes(o.value) || derived
            return (
              <li key={o.value}>
                <button
                  type="button"
                  aria-pressed={on}
                  data-testid={`addon-${o.value}`}
                  data-selected={on || undefined}
                  data-derived={derived || undefined}
                  disabled={derived}
                  onClick={() => toggle(o.value)}
                  className={cn(
                    'flex w-full items-start gap-3 rounded-xl border px-4 py-3 text-left transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                    on
                      ? 'border-firm-brand bg-accent'
                      : 'border-border bg-card hover:border-firm-brand/60 hover:bg-accent/50',
                  )}
                >
                  <span
                    aria-hidden
                    className={cn(
                      'mt-0.5 flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded border transition-colors',
                      on ? 'border-firm-brand bg-firm-brand text-primary-foreground' : 'border-input',
                    )}
                  >
                    {on && <Check className="h-3 w-3" />}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-foreground">{o.label}</span>
                    {o.sub && <span className="mt-0.5 block text-xs text-muted-foreground">{o.sub}</span>}
                    {derived && <span className="mt-0.5 block text-xs text-muted-foreground">Added from your real estate answers</span>}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      </section>

      {grouping.laterAddons.length > 0 && (
        <section data-testid="services-later-addons" aria-label="From your answers">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            From your answers
          </h2>
          {/* L2 (B4, 10_06 00:34:12): this list IS alphabetical - "everything
              in alphabetical order when applicable." ("Included in every
              engagement" is the deliberate exception: workflow order.) */}
          <ul className="mt-2 divide-y divide-border rounded-xl border border-dashed border-border bg-muted/40 px-4">
            {[...grouping.laterAddons]
              .sort((a, b) => a.label.toLowerCase().localeCompare(b.label.toLowerCase()))
              .map((o) => {
              const qualified = laterAddonQualified(o.value, answers)
              const factor = qualified ? qualifyingFactorFor(o.value, answers) : null
              return (
                <li key={o.value} className="flex flex-col gap-2 py-2 sm:flex-row sm:items-start sm:justify-between" data-testid={`later-${o.value}`}>
                  <span className="min-w-0 flex-1 break-words text-sm text-muted-foreground sm:min-w-40">{o.label}</span>
                  <span className="flex min-w-0 flex-wrap items-center gap-2 sm:flex-1 sm:justify-end">
                    {/* L4 (G6): the real qualifying factor, linked back. */}
                    {factor && (
                      <button
                        type="button"
                        data-testid={`factor-${o.value}`}
                        onClick={() => onJumpTo?.(factor.chapterId, factor.questionId)}
                        className="min-w-0 break-words text-left text-[11px] font-medium text-firm-brand-strong transition-colors hover:text-firm-brand focus-visible:outline-2 focus-visible:outline-ring"
                      >
                        {factor.reason} →
                      </button>
                    )}
                    {qualified && (
                      <span
                        className="rounded bg-accent px-1.5 py-0.5 text-[10px] font-semibold text-accent-foreground"
                        data-testid={`later-badge-${o.value}`}
                      >
                        Added from your answers
                      </span>
                    )}
                    {o.sub && <span className="text-[11px] text-muted-foreground">{o.sub}</span>}
                  </span>
                </li>
              )
            })}
          </ul>
        </section>
      )}

      {/* K6 (D2, 09_30 00:44:51): industry suggestions - "if there's tasks
          that we've done before for that industry, it'll pop up as a
          suggested task on this page." Suggestive only: a click adds. */}
      {industrySuggestions.length > 0 && (
        <section data-testid="services-suggestions" aria-label="Suggested for this industry">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Suggested for this industry
          </h2>
          <ul className="mt-2 space-y-2">
            {industrySuggestions.map((s) => {
              const isCustom = s.serviceKey.startsWith('custom:')
              const customTitle = isCustom ? s.serviceKey.slice('custom:'.length) : null
              const on = isCustom
                ? (answers.customRecurringRules ?? []).some((r) => r.title === customTitle)
                : addonValues.includes(s.serviceKey)
              return (
                <li
                  key={s.id}
                  className="flex items-start gap-3 rounded-xl border border-dashed border-firm-brand/50 bg-accent/40 px-4 py-3"
                  data-testid={`suggestion-${s.serviceKey}`}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-foreground">
                      {customTitle ??
                        options.find((o) => o.value === s.serviceKey)?.label ??
                        catalogRows?.find((r) => r.serviceKey === s.serviceKey)?.productName ??
                        s.serviceKey.replaceAll('_', ' ')}
                    </span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">{s.explainer}</span>
                  </span>
                  <Button
                    type="button"
                    variant={on ? 'outline' : 'action'}
                    size="sm"
                    aria-pressed={on}
                    data-testid={`suggestion-add-${s.serviceKey}`}
                    onClick={() => (isCustom ? addCustomSuggestion(s.serviceKey) : toggle(s.serviceKey))}
                  >
                    {on ? 'Added' : 'Add'}
                  </Button>
                </li>
              )
            })}
          </ul>
        </section>
      )}

      {/* K6 (D3/D4): custom one-time or recurring work enters in the
          services area, merged with the standard bookkeeping tasks and
          add-ons (00:48:39). */}
      {onCustomWork && (
        <section data-testid="services-custom-work" aria-label="Custom work">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Custom work
          </h2>
          {customAddons.length > 0 && (
            <ul className="mt-2 space-y-2" data-testid="custom-addon-list">
              {customAddons.map((c) => {
                const editing = editingAddon?.kind === c.edit.kind && editingAddon.index === c.edit.index
                return (
                  <li
                    key={c.key}
                    className="rounded-xl border border-border bg-card px-4 py-2.5"
                    data-testid={`custom-addon-${c.title}`}
                  >
                    {editing ? (
                      <div className="flex flex-wrap items-center gap-2" data-testid="custom-addon-edit-form">
                        <input
                          aria-label="Name"
                          className={inputCls}
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                        />
                        {c.edit.kind === 'rule' ? (
                          <NativeSelect
                            aria-label="Cadence"
                            data-testid="custom-addon-edit-cadence"
                            className="h-10"
                            value={editCadence}
                            onChange={(e) => setEditCadence(e.target.value)}
                          >
                            <option value="weekly">Weekly</option>
                            <option value="monthly">Monthly</option>
                            <option value="quarterly">Quarterly</option>
                            <option value="annual">Annual</option>
                          </NativeSelect>
                        ) : (
                          <span className="text-xs text-muted-foreground">One-time</span>
                        )}
                        <input
                          aria-label="Price"
                          className={`${inputCls} tnum`}
                          placeholder="$ (optional)"
                          inputMode="numeric"
                          value={editPrice}
                          onChange={(e) => setEditPrice(e.target.value)}
                        />
                        {c.edit.kind === 'rule' && (
                          <NativeSelect
                            aria-label="Industry tag (optional)"
                            optionOrder="alphabetical"
                            data-testid="custom-addon-edit-industry"
                            className="h-10"
                            value={editIndustry}
                            onChange={(e) => setEditIndustry(e.target.value)}
                          >
                            <option value="">Every industry</option>
                            {industries.map((v) => (
                              <option key={v.id} value={v.name}>
                                {v.name}
                              </option>
                            ))}
                          </NativeSelect>
                        )}
                        <Button type="button" variant="action" size="sm" data-testid="custom-addon-edit-save" onClick={saveAddonEdit}>
                          Save
                        </Button>
                        <Button type="button" variant="ghost" size="sm" onClick={() => setEditingAddon(null)}>
                          Cancel
                        </Button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-3">
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-foreground">{c.title}</span>
                          <span className="mt-0.5 block text-xs text-muted-foreground">
                            {c.cadence}
                            {c.price != null && <span className="tnum"> · ${c.price}</span>}
                            {c.industry && <span> · {c.industry}</span>}
                          </span>
                        </span>
                        <button
                          type="button"
                          aria-label={`Edit ${c.title}`}
                          data-testid={`custom-addon-edit-${c.title}`}
                          className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                          onClick={() => openAddonEdit(c.edit)}
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden />
                        </button>
                        <button
                          type="button"
                          aria-label={`Delete ${c.title}`}
                          data-testid={`custom-addon-delete-${c.title}`}
                          className="rounded p-1 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:outline-2 focus-visible:outline-ring"
                          onClick={() =>
                            setPendingDelete({
                              name: c.title,
                              consequence: `This removes "${c.title}" (${c.cadence.toLowerCase()}) from the add-ons, the routine schedule, and the estimate.`,
                              remove: c.remove,
                            })
                          }
                        >
                          <X className="h-3.5 w-3.5" aria-hidden />
                        </button>
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
          <div className="mt-2">
            <CustomWorkAdder
              ref={customWorkRef}
              answers={answers}
              onApply={onCustomWork}
              onAddToCatalog={onAddCustomTaskTitle}
              catalog={customTaskCatalog}
              industries={industries}
              onTagIndustry={onTagIndustry}
            />
          </div>
        </section>
      )}
      <ConfirmDeleteDialog
        open={pendingDelete != null}
        itemName={pendingDelete?.name ?? ''}
        consequence={pendingDelete?.consequence}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          pendingDelete?.remove()
          setPendingDelete(null)
        }}
      />
      <UnsavedDraftDialog
        open={confirmCustomWork}
        itemLabel="custom work"
        addLabel="Add"
        onSave={() => {
          if (!customWorkRef.current?.save()) return
          setConfirmCustomWork(false)
          onCommit(addonValues)
          onAdvance()
        }}
        onDiscard={() => {
          customWorkRef.current?.discard()
          setConfirmCustomWork(false)
          onCommit(addonValues)
          onAdvance()
        }}
        onCancel={() => setConfirmCustomWork(false)}
      />

      <CardNavigation
        onClick={() => {
          if (customWorkRef.current?.hasPending()) {
            setConfirmCustomWork(true)
            return
          }
          onCommit(addonValues)
          onAdvance()
        }}
        data-testid="continue"
      >
        Continue
      </CardNavigation>
    </div>
  )
}

// ── Pre-selected checklist (B21) ──────────────────────────────────────────

/**
 * A checklist whose items start SELECTED (the caller's `get` derives the
 * selected set, defaulting to all) and can be individually unselected -
 * the §19 default-recurring-rules picker. Unlike MultiChips there is no
 * empty-state disable: unselecting everything is a valid answer.
 */
export function ChecklistCards({
  options,
  values,
  onToggle,
}: {
  options: NonNullable<QuestionDef['options']>
  values: string[]
  onToggle: (value: string) => void
}) {
  return (
    <ul className="space-y-2" aria-label="Checklist">
      {options.map((o) => {
        const checked = values.includes(o.value)
        return (
          <li key={o.value}>
            <button
              type="button"
              role="checkbox"
              aria-checked={checked}
              data-testid={`check-${o.value}`}
              data-checked={checked || undefined}
              onClick={() => onToggle(o.value)}
              className={cn(
                'flex w-full items-start gap-3 rounded-xl border px-4 py-3 text-left transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                checked
                  ? 'border-firm-brand bg-accent'
                  : 'border-border bg-card hover:border-firm-brand/60 hover:bg-accent/50',
              )}
            >
              <span
                aria-hidden
                className={cn(
                  'mt-0.5 flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded border transition-colors',
                  checked ? 'border-firm-brand bg-firm-brand text-primary-foreground' : 'border-input',
                )}
              >
                {checked && <Check className="h-3 w-3" />}
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-medium text-foreground">{o.label}</span>
                {o.sub && <span className="mt-0.5 block text-xs text-muted-foreground">{o.sub}</span>}
              </span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

// ── Field rows (shared by `fields` questions and repeatable drafts) ───────

/**
 * I1 text-entry date (00:33:00): masked MM/DD/YYYY, keyboard-first, no
 * popup. Only complete real dates commit (as ISO); partial or impossible
 * dates commit null and show an inline hint once 8 digits are in.
 */
export function DateTextInput({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string
  value: unknown
  onChange: (iso: string | null) => void
  placeholder?: string
}) {
  const [text, setText] = useState(() => isoToDateText(typeof value === 'string' ? value : null))
  const [invalid, setInvalid] = useState(false)
  const lastDigits = useRef(0)
  const expandedYear = useRef(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const caretToEnd = useRef(false)
  // Programmatic value changes (the year expansion and its step-aside) leave
  // the browser caret mid-string; typing must continue at the end.
  useLayoutEffect(() => {
    if (!caretToEnd.current) return
    caretToEnd.current = false
    const el = inputRef.current
    if (el) el.setSelectionRange(el.value.length, el.value.length)
  }, [text])
  return (
    <div>
      <input
        ref={inputRef}
        aria-label={label}
        aria-invalid={invalid}
        className={cn(inputCls, 'tnum')}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        placeholder={placeholder ?? 'MM/DD/YYYY'}
        value={text}
        onChange={(e) => {
          let masked = maskDateText(e.target.value)
          // Uncapped digits - dateTextDigits caps at 8, which would hide the
          // 9th keystroke that means "I'm typing a 4-digit year".
          const rawDigits = e.target.value.replace(/\D/g, '')
          const digits = dateTextDigits(e.target.value)
          // M5 (C4, 10_10 00:06:33 + 00:07:42): typing the 6th digit expands
          // the 2-digit year - "it needs to put the 20 in first… then from
          // there you could change it if you wanted to." Expands only while
          // typing forward (deleting back to 6 stays editable). When the
          // typist keeps going into a 4-digit year (the e2e flow types
          // "01012026"), the inserted "20" steps aside for the real digits.
          if (digits.length === 6 && lastDigits.current < 6) {
            masked = maskDateText(`${digits.slice(0, 4)}20${digits.slice(4)}`)
            expandedYear.current = true
            caretToEnd.current = true
          } else if (expandedYear.current && rawDigits.length > 8) {
            expandedYear.current = false
            caretToEnd.current = true
            masked = maskDateText(`${rawDigits.slice(0, 4)}${rawDigits.slice(6)}`)
          } else if (digits.length < 8) {
            expandedYear.current = false
          }
          lastDigits.current = dateTextDigits(masked).length
          setText(masked)
          if (dateTextDigits(masked).length < 8) {
            setInvalid(false)
            onChange(null)
            return
          }
          const iso = dateTextToIso(masked)
          setInvalid(iso == null)
          onChange(iso)
        }}
      />
      {invalid && (
        <p className="mt-1 text-xs font-medium text-status-overdue" role="alert">
          That date isn&apos;t real - use MM/DD/YYYY.
        </p>
      )}
    </div>
  )
}

/** L5 (J1): the password-style masked text input with a hide/unhide eye. */
function MaskedTextInput({
  def,
  value,
  onChange,
}: {
  def: FieldDef
  value: unknown
  onChange: (key: string, v: unknown) => void
}) {
  const [show, setShow] = useState(false)
  return (
    <span className="relative block">
      <input
        aria-label={def.label}
        className={cn(inputCls, 'tnum pr-10')}
        type={show ? 'text' : 'password'}
        autoComplete="off"
        placeholder={def.placeholder}
        value={value == null ? '' : String(value)}
        onChange={(e) => onChange(def.key, e.target.value)}
        data-testid={`masked-input-${def.key}`}
      />
      <button
        type="button"
        aria-label={show ? `Hide ${def.label}` : `Show ${def.label}`}
        aria-pressed={show}
        data-testid={`masked-toggle-${def.key}`}
        onClick={() => setShow((s) => !s)}
        className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        {show ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
      </button>
    </span>
  )
}

function FieldInput({  def,
  value,
  onChange,
  processors,
  onAddProcessor,
  allValues,
  optionLists,
  onAddOptionListValue,
  reportTools,
}: {
  def: FieldDef
  value: unknown
  onChange: (key: string, v: unknown) => void
  /** J1 (E4): the merchant_processors list behind `processor` fields. */
  processors?: MerchantProcessorRow[]
  onAddProcessor?: (name: string) => Promise<MerchantProcessorRow | null>
  /** The full draft - the processor picker reads it to pre-fill the name. */
  allValues?: Record<string, unknown>
  /** K3: option_list_values rows behind optionsFromList text fields. */
  optionLists?: Record<string, OptionListValueLite[]>
  onAddOptionListValue?: (listKey: string, name: string) => Promise<OptionListValueLite | null>
  reportTools?: ReportTools
}) {
  // L5 (J1, 10_06 01:07:49): masked fields (the EIN) type password-style
  // with a hide/unhide toggle - the stored value stays raw text.
  if (def.kind === 'text' && def.masked) {
    return <MaskedTextInput def={def} value={value} onChange={onChange} />
  }
  if (def.kind === 'select' && def.optionsFromList === 'sop_templates') {
    return (
      <SopChoiceFields
        label="SOP"
        status={(allValues?.sopStatus as SopStatus | null | undefined) ?? (value ? 'existing' : null)}
        sopTemplateId={typeof value === 'number' ? value : null}
        sops={reportTools?.sops ?? []}
        onChange={(patch) => {
          onChange('sopStatus', patch.sopStatus)
          onChange(def.key, patch.sopTemplateId)
        }}
      />
    )
  }
  if (def.kind === 'text' && def.optionsFromList === 'report_types' && reportTools) {
    const currentText = value == null ? '' : String(value)
    const selected = reportTools.catalog.find((row) => row.name === currentText)
    return (
      <SearchSelect
        ariaLabel={def.label}
        options={reportTools.catalog.map((row) => ({
          id: String(row.id),
          label: row.name,
          description: row.isCommon ? 'Shared report' : 'This client only',
          data: row,
        }))}
        value={selected == null ? null : String(selected.id)}
        selectedLabel={currentText}
        placeholder={def.placeholder}
        inputTestid={`datalist-${def.key}`}
        testidPrefix={def.key}
        onChange={(_id, option) => {
          onChange('catalogId', option.data.id)
          onChange('isCommon', option.data.isCommon)
          onChange('sopTemplateId', option.data.sopTemplateId)
          onChange('sopStatus', option.data.sopTemplateId != null ? 'existing' : null)
          onChange(def.key, option.data.name)
        }}
        onQueryChange={(query) => {
          if (query === '') return
          onChange(def.key, query)
          onChange('catalogId', null)
          onChange('isCommon', false)
          onChange('sopTemplateId', null)
        }}
        onAdd={async (name) => {
          const row = await reportTools.onAdd(name, false, null)
          if (!row) throw new Error('Could not add the report type - try again.')
          onChange('catalogId', row.id)
          onChange('isCommon', row.isCommon)
          onChange('sopTemplateId', row.sopTemplateId)
          onChange('sopStatus', row.sopTemplateId != null ? 'existing' : null)
          onChange(def.key, row.name)
        }}
        onRename={async (option, name) => {
          const row = await reportTools.onRename(option.data.id, name)
          if (!row) throw new Error('Could not rename the report type - try again.')
          onChange('catalogId', row.id)
          onChange('isCommon', row.isCommon)
          onChange('sopTemplateId', row.sopTemplateId)
          onChange('sopStatus', row.sopTemplateId != null ? 'existing' : null)
          onChange(def.key, row.name)
        }}
      />
    )
  }
  if (def.kind === 'text' && def.optionsFromList) {
    const listKey = def.optionsFromList
    const rows = optionLists?.[listKey] ?? []
    const currentText = value == null ? '' : String(value)
    const selected = rows.find((row) => row.name === currentText)
    return (
      <SearchSelect
        ariaLabel={def.label}
        options={rows.map((row) => ({ id: String(row.id), label: row.name, data: row }))}
        value={selected == null ? null : String(selected.id)}
        selectedLabel={currentText}
        placeholder={def.placeholder}
        inputTestid={`datalist-${def.key}`}
        testidPrefix={def.key}
        onChange={(_id, option) => onChange(def.key, option.data.name)}
        onQueryChange={(query) => {
          if (query !== '') onChange(def.key, query)
        }}
        onAdd={onAddOptionListValue
          ? async (name) => {
              const row = await onAddOptionListValue(listKey, name)
              if (!row) throw new Error('Could not add the option - try again.')
              onChange(def.key, row.name)
            }
          : undefined}
        onRename={async (option, name) => {
          const { renameOptionValueAction } = await import('@/server/actions/option-lists')
          const result = await renameOptionValueAction(listKey, option.data.id, name)
          if (!result.ok) throw new Error(result.error)
          onChange(def.key, result.data.name)
        }}
      />
    )
  }
  if (def.kind === 'processor') {
    // J1 (E4/DB1): the processor dropdown reads the merchant_processors
    // table; add-new persists globally. Two commits per pick: the processor
    // NAME (stable answer key) and its FK id. The functional-setState
    // repeatables path composes both (never used on `fields` questions).
    return (
      <InstitutionSelect
        institutions={processors ?? []}
        selectedId={typeof allValues?.processorId === 'number' ? allValues.processorId : null}
        selectedName={typeof value === 'string' ? value : null}
        index={0}
        ariaLabel={def.label}
        testidPrefix="processor"
        listboxLabel="Processors"
        selectPlaceholder="Pick the processor…"
        addToggleLabel="Add a new processor…"
        addSubmitLabel="Add processor"
        addPlaceholder="Helcim"
        addErrorLabel="processor"
        onSelect={(row) => {
          onChange(def.key, row.name)
          onChange('processorId', row.id)
          if (!String(allValues?.name ?? '').trim()) onChange('name', row.name)
        }}
        onAdd={async (name) => (onAddProcessor ? onAddProcessor(name) : null)}
      />
    )
  }
  if (def.kind === 'date-text') {
    return (
      <DateTextInput
        label={def.label}
        value={value}
        onChange={(iso) => onChange(def.key, iso)}
        placeholder={def.placeholder}
      />
    )
  }
  if (def.kind === 'tel') {
    // I1 (00:30:14): auto-format (###) ###-#### while typing; store digits.
    return (
      <input
        aria-label={def.label}
        className={cn(inputCls, 'tnum')}
        type="tel"
        inputMode="tel"
        placeholder={def.placeholder}
        value={formatPhone(value)}
        onChange={(e) => onChange(def.key, phoneDigits(e.target.value) || null)}
      />
    )
  }
  if (def.kind === 'select') {
    return (
      <NativeSelect
        aria-label={def.label}
        className="h-10"
        optionOrder={def.optionOrder ?? 'alphabetical'}
        value={String(value ?? '')}
        onChange={(e) => onChange(def.key, e.target.value || undefined)}
      >
        <option value="">Select…</option>
        {(def.options ?? []).map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </NativeSelect>
    )
  }
  if (def.kind === 'textarea') {
    return (
      <textarea
        aria-label={def.label}
        className={cn(inputCls, 'h-auto min-h-20 py-2')}
        placeholder={def.placeholder}
        value={String(value ?? '')}
        onChange={(e) => onChange(def.key, e.target.value)}
      />
    )
  }
  if (def.kind === 'checkbox') {
    return (
      <label className="flex h-10 cursor-pointer items-center gap-2 text-sm text-foreground">
        <input
          type="checkbox"
          aria-label={def.label}
          checked={value === true}
          onChange={(e) => onChange(def.key, e.target.checked)}
          className="h-4 w-4 accent-[#007B7F]"
        />
        {def.label}
      </label>
    )
  }
  return (
    <input
      aria-label={def.label}
      className={cn(inputCls, def.kind === 'number' && 'tnum')}
      type={def.kind === 'number' ? 'number' : def.kind}
      inputMode={def.kind === 'number' ? 'numeric' : undefined}
      min={def.min}
      max={def.max}
      placeholder={def.placeholder}
      value={value == null ? '' : String(value)}
      onChange={(e) => onChange(def.key, e.target.value)}
    />
  )
}

function FieldGrid({
  fields,
  value,
  onChange,
  processors,
  onAddProcessor,
  optionLists,
  onAddOptionListValue,
  reportTools,
}: {
  fields: FieldDef[]
  value: Record<string, unknown>
  onChange: (key: string, v: unknown) => void
  /** J1 (E4): merchant-processor dropdown data for `processor` fields. */
  processors?: MerchantProcessorRow[]
  onAddProcessor?: (name: string) => Promise<MerchantProcessorRow | null>
  optionLists?: Record<string, OptionListValueLite[]>
  onAddOptionListValue?: (listKey: string, name: string) => Promise<OptionListValueLite | null>
  reportTools?: ReportTools
}) {
  const visible = fields.filter((f) => !f.visibleIf || f.visibleIf(value))
  // M7 (10_10 00:20:21): consecutive rowGroup fields fold into one full-width
  // row under the group header; everything else renders as before.
  type Unit = { kind: 'single'; f: FieldDef } | { kind: 'group'; header: string; fields: FieldDef[] }
  const units: Unit[] = []
  for (const f of visible) {
    const last = units[units.length - 1]
    if (f.rowGroup && last?.kind === 'group' && last.header === f.rowGroup) last.fields.push(f)
    else if (f.rowGroup) units.push({ kind: 'group', header: f.rowGroup, fields: [f] })
    else units.push({ kind: 'single', f })
  }
  const renderInput = (f: FieldDef) => (
    <FieldInput
      def={f}
      value={value[f.key]}
      onChange={onChange}
      processors={processors}
      onAddProcessor={onAddProcessor}
      allValues={value}
      optionLists={optionLists}
      onAddOptionListValue={onAddOptionListValue}
      reportTools={reportTools}
    />
  )
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {units.map((u) =>
        u.kind === 'group' ? (
          <div key={`group-${u.header}`} className="sm:col-span-2" data-testid={`row-group-${u.header.toLowerCase().replace(/\s+/g, '-')}`}>
            <label className="mb-1 block text-xs font-medium text-muted-foreground">{u.header}</label>
            <div className="grid gap-3 sm:grid-cols-3">
              {u.fields.map((f) => (
                <div key={f.key}>
                  <span className="mb-1 block text-[11px] text-muted-foreground/80">{f.label}</span>
                  {renderInput(f)}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div key={u.f.key} className={cn(u.f.half || u.f.kind === 'checkbox' ? '' : 'sm:col-span-2')}>
            {u.f.kind !== 'checkbox' && (
              <label className="mb-1 block text-xs font-medium text-muted-foreground">{u.f.label}</label>
            )}
            {renderInput(u.f)}
          </div>
        ),
      )}
    </div>
  )
}

function validateFields(fields: FieldDef[], value: Record<string, unknown>): string | null {
  for (const f of fields) {
    // K1 (C11): a hidden field can never block.
    if (f.visibleIf && !f.visibleIf(value)) continue
    const v = value[f.key]
    const empty = v == null || String(v).trim() === ''
    // J2 (R6): a conditionally required field (requiredIf) must be filled
    // whenever its predicate holds over the current form value.
    if ((f.required || (f.requiredIf?.(value) ?? false)) && empty) return `${f.label.replace(' (optional)', '')} is required.`
    // date-text commits ISO or null, so a stray non-ISO value means the
    // typed date never resolved to a real one.
    if (!empty && f.kind === 'date-text' && !/^\d{4}-\d{2}-\d{2}$/.test(String(v))) {
      return `${f.label.replace(' (optional)', '')} needs a real date as MM/DD/YYYY.`
    }
    if (!empty && f.kind === 'number') {
      const n = Number(v)
      if (!Number.isFinite(n)) return `${f.label.replace(' (optional)', '')} should be a number.`
      if (f.min != null && n < f.min) return `${f.label.replace(' (optional)', '')} should be at least ${f.min}.`
      if (f.max != null && n > f.max) return `${f.label.replace(' (optional)', '')} should be ${f.max} or less.`
    }
  }
  return null
}

function inlineQuestionError(q: QuestionDef, answers: WizardAnswers): string | null {
  if (q.type === 'fields') {
    const value = q.fieldsValue?.(answers) ?? Object.fromEntries((q.fields ?? []).map((field) => [field.key, answers[field.key]]))
    const fields = q.required
      ? (q.fields ?? [])
      : (q.fields ?? []).filter((field) => {
          const input = value[field.key]
          return input != null && String(input).trim() !== ''
        })
    return validateFields(fields, value)
  }
  if (q.type === 'multi') {
    const values = (q.get(answers) as string[] | undefined) ?? []
    if (q.payrollServices && answers.payrollSelfProcessed !== true && !(answers.serviceKeys ?? []).includes('process_payroll')) {
      return 'Pick who runs payroll first - their own, or us.'
    }
    if (q.required && values.length === 0) return 'Pick at least one before continuing.'
    const followup = q.followup
    if (followup && followup.keys.some((key) => values.includes(key)) &&
        (followup.when?.(answers) ?? true) && followup.valueKind === 'boolean' && answers[followup.key] == null) {
      return 'Answer the follow-up question before continuing.'
    }
  }
  if (q.type === 'select' && q.required) {
    const value = q.get(answers)
    if (value == null || value === '') return 'Choose an answer before continuing.'
  }
  if (q.type === 'repeatable') {
    const items = (q.get(answers) as Array<Record<string, unknown>> | undefined) ?? []
    if (q.required && items.length === 0) {
      return q.repeatable?.processorStack ? 'Pick at least one processor, or go back.' : 'Add at least one before continuing.'
    }
    const itemError = q.validateItems?.(items, answers)
    if (itemError) return itemError
    if (q.merchantReconcile && items.length > 0 && answers.includeMerchantReconciliation == null) {
      return 'Choose whether we should reconcile the merchant accounts.'
    }
  }
  if (q.type === 'vendor-setup' || q.type === 'payment-instructions') {
    const current = q.get(answers)
    if (q.required && current == null) return 'Choose an answer before continuing.'
    const assignments: Array<{ paymentMethod?: string | null }> = answers.vendorAssignments ?? (answers.recordBillVendors ?? []).map(() => ({}))
    if (current === 'yes' && assignments.length === 0) return 'Select a vendor or add a one-off vendor before continuing.'
    if (q.type === 'payment-instructions' && current === 'yes' && assignments.some((assignment) => !assignment.paymentMethod)) {
      return 'Choose a payment method for every selected vendor.'
    }
  }
  return null
}

// ── Repeatable mini-entity loop ───────────────────────────────────────────

interface ReportTools {
  catalog: ReportCatalogRow[]
  sops: { id: number; title: string }[]
  onAdd: (name: string, isCommon: boolean, sopTemplateId: number | null) => Promise<ReportCatalogRow | null>
  onRename: (id: number, name: string) => Promise<ReportCatalogRow | null>
}

export function RepeatableScreen({
  q,
  items,
  prefills = [],
  maxItems = null,
  capNote = null,
  itemsNote = null,
  validateItems,
  validateAddItem,
  onCommit,
  onAdvance,
  contactSearch,
  processors,
  onAddProcessor,
  optionLists,
  onAddOptionListValue,
  reportTools,
}: {
  q: QuestionDef
  items: Array<Record<string, unknown>>
  /** I1 (00:29:05): one-tap draft prefills, e.g. "Same as [owner name]". */
  prefills?: RepeatablePrefill[]
  /** I2: entity-driven cap (sole prop / single-member LLC = 1 owner). */
  maxItems?: number | null
  /** Note replacing the draft form once the cap is reached. */
  capNote?: string | null
  /** J1 (C3): non-blocking note under the committed list (ownership % < 100). */
  itemsNote?: string | null
  /** I2: plain-language Continue blocker over the committed list. */
  validateItems?: (items: Array<Record<string, unknown>>) => string | null
  /** B1: add-time blocker over the committed list plus the pending draft. */
  validateAddItem?: (items: Array<Record<string, unknown>>, draft: Record<string, unknown>) => string | null
  onCommit: (items: Array<Record<string, unknown>>) => void
  onAdvance: () => void
  /** J1 (C5): the type-ahead lookup behind `contactPicker` repeatables. */
  contactSearch?: ((query: string, associationContactId?: number | null, role?: 'cpa') => Promise<ContactLookupResults | null>) | null
  /** J1 (E4): the merchant_processors list behind `processor` item fields. */
  processors?: MerchantProcessorRow[]
  onAddProcessor?: (name: string) => Promise<MerchantProcessorRow | null>
  /** K3: option_list_values rows + the persist write for list-backed fields. */
  optionLists?: Record<string, OptionListValueLite[]>
  onAddOptionListValue?: (listKey: string, name: string) => Promise<OptionListValueLite | null>
  reportTools?: ReportTools
}) {
  const rep = q.repeatable!
  const searchFirst = rep.contactPicker === true && q.id === 'contacts' && contactSearch != null
  const [draft, setDraft] = useState<Record<string, unknown>>(q.id === 'reports' ? { isCommon: false } : {})
  const [error, setError] = useState<string | null>(null)
  const [createRequested, setCreateRequested] = useState(false)
  const [duplicateHits, setDuplicateHits] = useState<ContactPickerHit[]>([])
  const [checkingDuplicates, setCheckingDuplicates] = useState(false)
  // K1 (09_30 00:38:21): Continue with a filled-but-unadded draft asks
  // "save this before proceeding?" instead of silently committing it (the
  // 00:23:52 processor bug) or silently dropping it.
  const [confirmDraftSave, setConfirmDraftSave] = useState(false)
  // K4 (09_30 00:01:54 + 00:03:13): committed items are vertical cards that
  // expand in place for editing - "is there a way to edit it after you added
  // it?... it sucks having to type the whole thing again."
  const [editingIndex, setEditingIndex] = useState<number | null>(null)
  const [editDraft, setEditDraft] = useState<Record<string, unknown>>({})
  // L1 (H4, 10_06 00:31:41): every delete confirms first - "anytime you're
  // going to delete something, there should be a warning."
  const [pendingDelete, setPendingDelete] = useState<{ idx: number; name: string } | null>(null)

  const draftValid = rep.itemValid(draft)
  const draftTouched = Object.entries(draft).some(([key, value]) => key === 'isCommon' ? value === true : value != null && value !== '')
  const editDirty = editingIndex != null && JSON.stringify(editDraft) !== JSON.stringify(q.id === 'reports'
    ? { ...items[editingIndex], isCommon: items[editingIndex].isCommon !== false }
    : items[editingIndex])
  const capped = maxItems != null && items.length >= maxItems

  const removeAt = (idx: number) => {
    setEditingIndex(null)
    onCommit(items.filter((_, i) => i !== idx))
  }

  const [closeOnly, setCloseOnly] = useState(false)
  const normalizedItem = (item: Record<string, unknown>) => q.id === 'reports'
    ? { ...item, isCommon: item.isCommon !== false }
    : item

  const openEdit = (idx: number) => {
    setError(null)
    setEditingIndex((current) => {
      const dirty = current != null && JSON.stringify(editDraft) !== JSON.stringify(normalizedItem(items[current]))
      if (current != null && current !== idx && dirty) {
        setError('Save or discard the current edit before opening another item.')
        return current
      }
      if (current === idx) {
        if (dirty) {
          setCloseOnly(true)
          setConfirmDraftSave(true)
        } else {
          setEditingIndex(null)
        }
        return current
      }
      setCloseOnly(false)
      setEditDraft(normalizedItem(items[idx]))
      return idx
    })
  }

  const saveEdit = async () => {
    if (editingIndex == null) return
    const err = validateFields(rep.itemFields, editDraft)
    if (err) {
      setError(err)
      return
    }
    try {
      const saved = await persistItemLists(editDraft)
      setError(null)
      onCommit(items.map((item, i) => (i === editingIndex ? saved : item)))
      setEditingIndex(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save this item - try again.')
    }
  }

  const persistItemLists = async (item: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const next = { ...item }
    for (const f of rep.itemFields) {
      const v = next[f.key]
      if (!f.optionsFromList || typeof v !== 'string' || v.trim() === '') continue
      if (f.optionsFromList === 'report_types' && reportTools) {
        const row = await reportTools.onAdd(v.trim(), next.isCommon !== false, (next.sopTemplateId as number | null | undefined) ?? null)
        if (!row) throw new Error('Could not save the report type - try again.')
        next.catalogId = row.id
        next.isCommon = row.isCommon
      } else if (onAddOptionListValue) {
        await onAddOptionListValue(f.optionsFromList, v.trim())
      }
    }
    return next
  }

  const commitContact = (hit: ContactPickerHit) => {
    if (hit.kind !== 'contact') return
    const item = rep.pickerItem
      ? rep.pickerItem(hit)
      : {
          contactId: hit.id,
          firstName: hit.firstName,
          lastName: hit.lastName,
          entityName: hit.entityName,
          email: hit.email,
          phone: hit.phone,
          relationshipType: 'related',
        }
    const existingIndex = items.findIndex((existing) => existing.contactId === hit.id)
    const draftChanges = Object.fromEntries(
      Object.entries(draft).filter(([, fieldValue]) => fieldValue != null && fieldValue !== ''),
    )
    const nextItems = existingIndex >= 0
      ? items.map((existing, index) => index === existingIndex
        ? { ...existing, ...draftChanges, contactId: hit.id }
        : existing)
      : [...items, item]
    setError(null)
    setDuplicateHits([])
    setCreateRequested(false)
    setDraft(q.id === 'reports' ? { isCommon: false } : {})
    onCommit(nextItems)
  }

  const addAnother = async (allowDistinct = false) => {
    if (capped) return
    const err = validateFields(rep.itemFields, draft)
    if (err || !draftValid) {
      setError(err ?? 'A little more detail first.')
      return
    }
    const addError = validateAddItem?.(items, draft) ?? null
    if (addError) {
      setError(addError)
      return
    }
    try {
      const name = String(
        draft.entityName || [draft.firstName, draft.lastName].filter(Boolean).join(' ') || draft.name || '',
      ).trim()
      if (searchFirst && contactSearch && draft.contactId == null && !allowDistinct && name) {
        setCheckingDuplicates(true)
        const results = await contactSearch(name)
        if (!results) {
          setError('Could not check for an existing contact. Try again before adding this person.')
          return
        }
        const folded = name.replace(/\s+/g, ' ').toLocaleLowerCase()
        const matches = results.contacts.filter(
          (hit) => hit.name.replace(/\s+/g, ' ').toLocaleLowerCase() === folded,
        )
        if (matches.length > 0) {
          setDuplicateHits(matches)
          return
        }
      }
      const saved = await persistItemLists(draft)
      setError(null)
      setDuplicateHits([])
      setCreateRequested(false)
      onCommit([...items, saved])
      setDraft(q.id === 'reports' ? { isCommon: false } : {})
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not add this item - try again.')
    } finally {
      setCheckingDuplicates(false)
    }
  }

  const proceed = (next: Array<Record<string, unknown>>): boolean => {
    if (next.length === 0 && q.required) {
      setError('Add at least one, or go back.')
      return false
    }
    const countError = validateItems?.(next) ?? null
    if (countError) {
      setError(countError)
      return false
    }
    setError(null)
    onCommit(next)
    onAdvance()
    return true
  }

  const finish = () => {
    if (draftTouched && !capped) {
      const err = validateFields(rep.itemFields, draft)
      if (err || !draftValid) {
        setError(err ?? 'A little more detail first, or clear the form to skip.')
        return
      }
    }
    if (editDirty) {
      const err = validateFields(rep.itemFields, editDraft)
      if (err) {
        setError(err)
        return
      }
    }
    if ((draftTouched && !capped) || editDirty) {
      setError(null)
      setConfirmDraftSave(true)
      return
    }
    proceed(items)
  }

  const finishWithDraft = async (saveDraft: boolean) => {
    try {
      let next = items
      if (saveDraft && editingIndex != null) {
        const saved = await persistItemLists(editDraft)
        next = next.map((item, index) => index === editingIndex ? saved : item)
      }
      if (saveDraft && draftTouched) {
        next = [...next, await persistItemLists(draft)]
      }
      if (closeOnly) {
        onCommit(next)
        setEditingIndex(null)
      } else if (!proceed(next)) {
        return
      }
      setDraft(q.id === 'reports' ? { isCommon: false } : {})
      setEditingIndex(null)
      setCloseOnly(false)
      setConfirmDraftSave(false)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save this item - try again.')
    }
  }

  return (
    <div className="space-y-4">
      {items.length > 0 && (
        <ul className="space-y-2" aria-label="Added so far">
          {items.map((item, i) => {
            const sub = rep.sub?.(item)
            const editing = editingIndex === i
            return (
              <li
                key={`${rep.summarize(item)}-${i}`}
                className="rounded-xl border border-firm-brand/40 bg-accent px-3.5 py-2.5"
                data-testid="entity-chip"
              >
                <div className="flex items-center gap-2">
                  {/* K4: click the card to expand and edit in place. */}
                  <button
                    type="button"
                    onClick={() => openEdit(i)}
                    aria-expanded={editing}
                    data-testid={`entity-edit-${i}`}
                    className="flex min-w-0 flex-1 items-baseline gap-2 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    <span className="truncate text-sm font-medium text-accent-foreground">{rep.summarize(item)}</span>
                    {sub && <span className="shrink-0 text-xs text-muted-foreground">{sub}</span>}
                    <Pencil className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove ${rep.summarize(item)}`}
                    data-testid={`entity-remove-${i}`}
                    onClick={() => setPendingDelete({ idx: i, name: rep.summarize(item) })}
                    className="rounded-full p-1 text-muted-foreground transition-colors hover:bg-background hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    <X className="h-3 w-3" aria-hidden />
                  </button>
                </div>
                {editing && (
                  <div className="mt-3 border-t border-firm-brand/20 pt-3" data-testid={`entity-edit-form-${i}`}>
                    <FieldGrid
                      fields={rep.itemFields}
                      value={editDraft}
                      onChange={(k, v) => setEditDraft((d) => ({ ...d, [k]: v }))}
                      processors={processors}
                      onAddProcessor={onAddProcessor}
                      optionLists={optionLists}
                      onAddOptionListValue={onAddOptionListValue}
                      reportTools={reportTools}
                    />
                    <div className="mt-3 flex items-center gap-2">
                      <Button type="button" variant="action" size="sm" onClick={saveEdit} data-testid={`entity-edit-save-${i}`}>
                        Save
                      </Button>
                      <Button type="button" variant="ghost" size="sm" onClick={() => setEditingIndex(null)} data-testid={`entity-edit-cancel-${i}`}>
                        Cancel
                      </Button>
                    </div>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}

      {itemsNote && (
        <p className="text-xs text-muted-foreground" role="note" data-testid="items-note">
          {itemsNote}
        </p>
      )}

      <div className="rounded-xl border border-border bg-card p-4">
        {capped ? (
          <p className="text-sm text-muted-foreground" data-testid="cap-note" role="note">
            {capNote ?? 'That is the maximum for this list.'}
          </p>
        ) : (
          <>
            {rep.contactPicker && contactSearch && (
              <div className="mb-3">
                <ContactPicker
                  search={contactSearch}
                  includeClients={false}
                  currentContacts={items.map((item) => ({
                    id: typeof item.contactId === 'number' && item.contactId > 0 ? item.contactId : null,
                    name: rep.summarize(item),
                  }))}
                  ariaLabel="Search existing contacts"
                  placeholder="Search people already on file…"
                  createLabel={(name) => `Add "${name || 'new'}" as a new contact`}
                  onPick={commitContact}
                  onOpenChange={(open) => {
                    if (open && searchFirst) {
                      setError(null)
                      setDuplicateHits([])
                      setCreateRequested(false)
                    }
                  }}
                  onCreateNew={searchFirst ? (name) => {
                    const [firstName, ...rest] = name.trim().split(/\s+/)
                    setError(null)
                    setDuplicateHits([])
                    setCreateRequested(true)
                    setDraft(rep.itemFields.some((field) => field.key === 'firstName')
                      ? { firstName, lastName: rest.join(' ') }
                      : { name: name.trim() })
                  } : undefined}
                />
                <p className="mt-1.5 text-xs text-muted-foreground">
                  Select an existing person, or use the pinned Add New Contact action.
                </p>
              </div>
            )}
            {duplicateHits.length > 0 && (
              <div className="mb-3 rounded-md border border-status-waiting-client bg-muted p-3" role="alert" data-testid="duplicate-contact-choice">
                <p className="text-sm font-medium">A matching person is already on file.</p>
                <p className="mt-1 text-xs text-muted-foreground">Merge this entry with the existing contact, or explicitly create a different person.</p>
                <ul className="mt-3 space-y-2">
                  {duplicateHits.map((hit) => (
                    <li key={`${hit.kind}-${hit.id}`} className="flex flex-wrap items-center gap-2">
                      <span className="min-w-0 flex-1 text-sm">{hit.name}</span>
                      <Button type="button" size="sm" variant="outline" onClick={() => commitContact(hit)}>Merge with existing contact</Button>
                    </li>
                  ))}
                </ul>
                <Button className="mt-3" type="button" size="sm" variant="ghost" onClick={() => void addAnother(true)}>
                  Create distinct contact
                </Button>
              </div>
            )}
            {(!searchFirst || createRequested) && (
              <>
                {prefills.length > 0 && (
                  <div className="mb-3 flex flex-wrap items-center gap-2">
                    <span className="text-xs text-muted-foreground">Prefill:</span>
                    {prefills.map((p, i) => (
                      <button
                        key={p.label}
                        type="button"
                        data-testid={`prefill-${i}`}
                        onClick={() => setDraft((d) => ({ ...d, ...p.patch }))}
                        className="inline-flex items-center rounded-full border border-border bg-card px-3 py-1 text-xs font-medium text-foreground transition-colors hover:border-firm-brand/60 hover:bg-accent/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                )}
                <FieldGrid
                  fields={rep.itemFields}
                  value={draft}
                  onChange={(k, v) => setDraft((d) => ({ ...d, [k]: v }))}
                  processors={processors}
                  onAddProcessor={onAddProcessor}
                  optionLists={optionLists}
                  onAddOptionListValue={onAddOptionListValue}
                  reportTools={reportTools}
                />
                <div className="mt-3">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void addAnother()}
                    disabled={!draftValid || checkingDuplicates}
                    data-testid="add-another"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden />
                    {checkingDuplicates ? 'Checking…' : rep.addLabel}
                  </Button>
                </div>
              </>
            )}
          </>
        )}
      </div>

      {error && (
        <p className="text-sm font-medium text-status-overdue" role="alert">
          {error}
        </p>
      )}

      <CardNavigation onClick={finish} data-testid="continue">
        {items.length === 0 && !q.required && (validateItems?.(items) ?? null) == null
          ? 'Skip for now'
          : 'Continue'}
      </CardNavigation>

      {/* K1 (09_30 00:38:21): the unsaved-work guardrail - "Do you want to
          save this contact before moving to the next page?" Never auto-add,
          never silently drop. */}
      <UnsavedDraftDialog
        open={confirmDraftSave}
        itemLabel={editingIndex != null ? rep.summarize(editDraft) : rep.summarize(draft) || 'an item'}
        addLabel={editingIndex != null ? 'Save' : rep.addLabel}
        onSave={() => finishWithDraft(true)}
        onDiscard={() => finishWithDraft(false)}
        onCancel={() => setConfirmDraftSave(false)}
      />

      {/* L1 (H4, 10_06 00:31:41): the committed-card X confirms first -
          "anytime you're going to delete something, there should be a
          warning." */}
      <ConfirmDeleteDialog
        open={pendingDelete != null}
        itemName={pendingDelete?.name ?? ''}
        consequence={`This removes "${pendingDelete?.name}" from the list. The estimate and schedule update to match.`}
        confirmLabel="Remove"
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          if (pendingDelete) removeAt(pendingDelete.idx)
          setPendingDelete(null)
        }}
      />
    </div>
  )
}

// ── Field forms (one question's field grid + picker) ─────────────────────

/**
 * `fields` questions. J2/B1 (meeting #3, 00:04:23 - "space bar saves it"):
 * the form keeps a local typing buffer so the re-derived answer value can
 * never clobber an in-progress keystroke. The main-contact card round-trips
 * its name through splitFullName on every change; pre-fix, a trailing space
 * typed into "Full name" got trimmed by the round trip, the controlled
 * input snapped back (the space never landed), and the apply still fired
 * the debounced autosave. The buffer renders exactly what was typed;
 * normalization happens on commit. Picker writes (a contact pick or
 * create-new) clear the buffer so programmatic values render immediately.
 */
/**
 * M5 (C2, 10_10 00:02:57): additional emails and phones beyond the primary
 * scalar. Each channel can now select its associated business from the client
 * database; the scalar email/phone stays primary and legacy strings migrate.
 */
function BusinessAssociations({
  channel,
  label,
  contactId,
  contactSearch,
  testidPrefix,
  onChange,
}: {
  channel: ContactChannel
  label: string
  contactId?: number | null
  contactSearch?: ((query: string, associationContactId?: number | null, role?: 'cpa') => Promise<ContactLookupResults | null>) | null
  testidPrefix: string
  onChange: (businesses: ContactBusinessAssociation[]) => void
}) {
  const selected = contactChannelBusinesses(channel)
  const businessKey = (business: ContactBusinessAssociation) => business.id == null
    ? `name:${business.name.toLowerCase()}`
    : `id:${business.id}`
  const selectedRef = useRef(selected)
  selectedRef.current = selected
  const requestRef = useRef(0)
  const [options, setOptions] = useState<SearchSelectOption<ContactBusinessAssociation>[]>([])
  const [loading, setLoading] = useState(false)
  const load = useCallback(async (query: string) => {
    const request = ++requestRef.current
    setLoading(true)
    const results = await contactSearch?.(query, contactId ?? null) ?? null
    if (request !== requestRef.current) return
    setLoading(false)
    const selectedOptions = selectedRef.current.map((business) => ({
      id: businessKey(business), label: business.name, data: business,
    }))
    const remoteOptions = (results?.clients ?? []).map((client) => ({
      id: `id:${client.id}`, label: client.name, data: { id: client.id, name: client.name },
    }))
    setOptions([...selectedOptions, ...remoteOptions].filter((option, index, all) =>
      all.findIndex((candidate) => candidate.id === option.id) === index,
    ))
  }, [contactSearch, contactId])
  useEffect(() => {
    void load('')
    return () => { requestRef.current += 1 }
  }, [load])
  const available = [...selected, ...options.map((option) => option.data)]

  return (
    <div className="mt-2 min-w-0">
      <SearchSelect
        multiple
        ariaLabel={label}
        options={options}
        values={selected.map(businessKey)}
        onChange={(ids) => onChange(ids.flatMap((id) => {
          const business = available.find((candidate) => businessKey(candidate) === id)
          return business ? [business] : []
        }))}
        onSearch={load}
        loading={loading}
        placeholder="Associated businesses…"
        inputTestid={`${testidPrefix}-input`}
        testidPrefix={testidPrefix}
      />
      {contactId == null && (
        <p className="mt-1.5 text-xs text-muted-foreground">Add the business through its client record, then resume this intake to associate it.</p>
      )}
    </div>
  )
}

function ChannelList({
  label,
  kind,
  values,
  currentBusinessName,
  contactId,
  contactSearch,
  testidPrefix,
  onChange,
}: {
  label: string
  kind: 'email' | 'tel'
  values: Array<ContactChannel | string>
  currentBusinessName: string
  contactId?: number | null
  contactSearch?: ((query: string, associationContactId?: number | null, role?: 'cpa') => Promise<ContactLookupResults | null>) | null
  testidPrefix: string
  onChange: (next: ContactChannel[]) => void
}) {
  const channels: ContactChannel[] = values.map((value) =>
    typeof value === 'string' ? { value, businessName: currentBusinessName || null } : value,
  )
  const update = (index: number, patch: Partial<ContactChannel>) =>
    onChange(channels.map((channel, i) => (i === index ? { ...channel, ...patch } : channel)))

  return (
    <div>
      <p className="mb-1 text-xs font-medium text-muted-foreground">{label}</p>
      <ul className="space-y-2">
        {channels.map((channel, i) => (
          <li key={i} className="rounded-lg border border-border/70 p-2">
            <div className="flex items-center gap-2">
              <input
                aria-label={`${label} ${i + 1}`}
                type={kind === 'tel' ? 'tel' : 'text'}
                inputMode={kind === 'tel' ? 'tel' : undefined}
                className={inputCls}
                value={channel.value}
                data-testid={`${testidPrefix}-${i}`}
                onChange={(e) => update(i, { value: e.target.value })}
              />
              <button
                type="button"
                aria-label={`Remove ${label} ${i + 1}`}
                data-testid={`${testidPrefix}-remove-${i}`}
                onClick={() => onChange(channels.filter((_, j) => j !== i))}
                className="rounded p-1 text-muted-foreground transition-colors hover:text-status-overdue focus-visible:outline-2 focus-visible:outline-ring"
              >
                <X className="h-3.5 w-3.5" aria-hidden />
              </button>
            </div>
            <BusinessAssociations
              channel={channel}
              label={`Associated businesses for ${label} ${i + 1}`}
              contactId={contactId}
              contactSearch={contactSearch}
              testidPrefix={`${testidPrefix}-business-picker-${i}`}
              onChange={(businesses) => update(i, { businessId: null, businessName: null, businesses })}
            />
          </li>
        ))}
      </ul>
      <button
        type="button"
        data-testid={`${testidPrefix}-add`}
        onClick={() => onChange([...channels, { value: '', businessName: currentBusinessName || null }])}
        className="mt-1.5 inline-flex items-center gap-1.5 rounded-lg border border-dashed border-border px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:border-firm-brand/60 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <Plus className="h-3 w-3" aria-hidden />
        Add another
      </button>
    </div>
  )
}

function FieldsScreen({
  q,
  answers,
  onApply,
  onAdvance,
  contactSearch = null,
  optionLists,
  onAddOptionListValue,
  showNavigation = true,
}: {
  q: QuestionDef
  answers: WizardAnswers
  onApply: (patch: Partial<WizardAnswers>) => void
  onAdvance: () => void
  showNavigation?: boolean
  contactSearch?: ((query: string, associationContactId?: number | null, role?: 'cpa') => Promise<ContactLookupResults | null>) | null
  optionLists?: Record<string, OptionListValueLite[]>
  onAddOptionListValue?: (listKey: string, name: string) => Promise<OptionListValueLite | null>
}) {
  const [error, setError] = useState<string | null>(null)
  const [typed, setTyped] = useState<Record<string, unknown>>({})
  const [createRequested, setCreateRequested] = useState(false)
  const [duplicateHit, setDuplicateHit] = useState<ContactPickerHit | null>(null)
  const fields = q.fields ?? []
  const picker = q.contactPicker
  const pickerMode = picker?.mode === 'referral'
    ? answers.referralSource === 'CPA referral' ? 'cpa' : 'client'
    : picker?.mode ?? 'all'
  const pickerPlaceholder = pickerMode === 'cpa'
    ? 'Search CPAs on file…'
    : pickerMode === 'client'
      ? 'Search clients on file…'
      : picker?.placeholder ?? ''
  const derived: Record<string, unknown> = q.fieldsValue
    ? q.fieldsValue(answers)
    : Object.fromEntries(fields.map((f) => [f.key, answers[f.key]]))
  const baseValue: Record<string, unknown> = picker
    ? {
        ...derived,
        [picker.nameKey]: derived[picker.nameKey] ?? answers[picker.nameKey] ?? '',
        [picker.linkKey]: answers[picker.linkKey] ?? null,
        ...(picker.clientLinkKey ? { [picker.clientLinkKey]: answers[picker.clientLinkKey] ?? null } : {}),
      }
    : derived
  const value: Record<string, unknown> = { ...baseValue, ...typed }
  const hasAny = fields.some((f) => {
    const v = value[f.key]
    return v != null && String(v).trim() !== ''
  })
  const submit = async (allowDistinct = false) => {
    const linkedId = picker ? value[picker.linkKey] : null
    const linkedClient = picker?.clientLinkKey ? value[picker.clientLinkKey] : null
    const candidateName = picker ? String(value[picker.nameKey] ?? '').trim() : ''
    if (picker?.createFirst && linkedId == null && linkedClient == null && !candidateName) {
      setError('Select an existing record or choose Add New.')
      return
    }
    const err = q.required ? validateFields(fields, value) : validateFields(fields.filter((f) => {
      const v = value[f.key]
      return v != null && String(v).trim() !== ''
    }), value)
    if (err) {
      setError(err)
      return
    }
    if (picker?.createFirst && pickerMode !== 'client' && !allowDistinct && linkedId == null && candidateName && contactSearch) {
      const results = await contactSearch(candidateName)
      const folded = candidateName.replace(/\s+/g, ' ').toLocaleLowerCase()
      const match = results?.contacts.find((hit) => hit.name.replace(/\s+/g, ' ').toLocaleLowerCase() === folded)
      if (match) {
        setDuplicateHit(match)
        return
      }
    }
    setError(null)
    setDuplicateHit(null)
    if (onAddOptionListValue) {
      for (const f of fields) {
        const v = value[f.key]
        if (f.optionsFromList && typeof v === 'string' && v.trim() !== '') {
          await onAddOptionListValue(f.optionsFromList, v.trim())
        }
      }
    }
    onApply(q.apply(answers, value))
    onAdvance()
  }
  const linkedContactId = picker ? (value[picker.linkKey] as number | null | undefined) : null
  const linkedClientId = picker?.clientLinkKey ? (value[picker.clientLinkKey] as number | null | undefined) : null
  const showPickerFields = !picker?.createFirst || createRequested ||
    (linkedContactId == null && linkedClientId == null && hasAny) ||
    (picker.nameKey === 'cpaName' && linkedContactId != null)
  const pickerPick = (hit: ContactPickerHit) => {
    if (!picker) return
    const patch: Record<string, unknown> = { ...value, [picker.nameKey]: hit.name }
    if (picker.emailKey) patch[picker.emailKey] = hit.kind === 'contact' ? (hit.email ?? '') : ''
    if (picker.phoneKey) patch[picker.phoneKey] = hit.kind === 'contact' ? (hit.phone ?? '') : ''
    patch[picker.linkKey] = hit.kind === 'contact' && hit.id > 0 ? hit.id : null
    if (picker.clientLinkKey) patch[picker.clientLinkKey] = hit.kind === 'client' ? hit.id : null
    setTyped({})
    setCreateRequested(false)
    setDuplicateHit(null)
    onApply(q.apply(answers, patch))
  }
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      {picker && contactSearch && (
        <div>
          <ContactPicker
            search={(query) => contactSearch(query, undefined, pickerMode === 'cpa' ? 'cpa' : undefined)}
            includeContacts={pickerMode !== 'client'}
            includeClients={pickerMode === 'client' || (pickerMode === 'all' && picker.clientLinkKey != null)}
            ariaLabel={pickerPlaceholder}
            placeholder={pickerPlaceholder}
            createLabel={(name) => pickerMode === 'cpa'
              ? `Add "${name || 'new'}" as a new CPA`
              : pickerMode === 'client'
                ? `Add "${name || 'new'}" as a new client`
                : `Add "${name}" as new`}
            onPick={pickerPick}
            onCreateNew={async (name) => {
              if (pickerMode === 'client') {
                const { createReferralClientAction } = await import('@/server/actions/contacts')
                const result = await createReferralClientAction(name)
                if (!result.ok) throw new Error(result.error)
                pickerPick(result.data)
                return
              }
              const patch: Record<string, unknown> = {
                ...value,
                [picker.nameKey]: name,
                [picker.linkKey]: null,
              }
              if (picker.clientLinkKey) patch[picker.clientLinkKey] = null
              setTyped({})
              setCreateRequested(true)
              setDuplicateHit(null)
              onApply(q.apply(answers, patch))
            }}
          />
          {(linkedContactId != null || linkedClientId != null) && (
            <p
              className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-firm-brand/40 bg-accent px-2.5 py-1 text-xs font-medium text-accent-foreground"
              data-testid="picker-linked-badge"
            >
              <Check className="h-3 w-3" aria-hidden />
              Linked to the existing record - no duplicate is created.
            </p>
          )}
          {duplicateHit && (
            <div className="mt-3 rounded-md border border-status-waiting-client bg-muted p-3" role="alert" data-testid="duplicate-contact-choice">
              <p className="text-sm font-medium">{duplicateHit.name} is already on file.</p>
              <p className="mt-1 text-xs text-muted-foreground">Use that record, or explicitly create a different person with the same name.</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button type="button" size="sm" onClick={() => pickerPick(duplicateHit)}>Use existing contact</Button>
                <Button type="button" size="sm" variant="outline" onClick={() => void submit(true)}>Create distinct contact</Button>
              </div>
            </div>
          )}
        </div>
      )}
      {showPickerFields && (
        <FieldGrid
          fields={fields}
          value={value}
          optionLists={optionLists}
          onAddOptionListValue={onAddOptionListValue}
          onChange={(k, v) => {
            setTyped((t) => ({ ...t, [k]: v }))
            const next = { ...value, [k]: v }
            onApply(q.apply(answers, next))
          }}
        />
      )}
      {q.contactChannels === true && (
        <div className="space-y-5" data-testid="contact-channels">
          <ChannelList
            label="Other emails (optional)"
            kind="email"
            values={Array.isArray(value.contactEmailsExtra) ? (value.contactEmailsExtra as Array<ContactChannel | string>) : []}
            currentBusinessName={answers.legalName ?? ''}
            contactId={linkedContactId}
            contactSearch={contactSearch}
            testidPrefix="channel-email"
            onChange={(next) => {
              setTyped((t) => ({ ...t, contactEmailsExtra: next }))
              onApply(q.apply(answers, { ...value, contactEmailsExtra: next }))
            }}
          />
          <ChannelList
            label="Other phones (optional)"
            kind="tel"
            values={Array.isArray(value.contactPhonesExtra) ? (value.contactPhonesExtra as Array<ContactChannel | string>) : []}
            currentBusinessName={answers.legalName ?? ''}
            contactId={linkedContactId}
            contactSearch={contactSearch}
            testidPrefix="channel-phone"
            onChange={(next) => {
              setTyped((t) => ({ ...t, contactPhonesExtra: next }))
              onApply(q.apply(answers, { ...value, contactPhonesExtra: next }))
            }}
          />
        </div>
      )}
      {error && (
        <p className="text-sm font-medium text-status-overdue" role="alert">
          {error}
        </p>
      )}
      {showNavigation && (
        <CardNavigation type="submit" data-testid="continue">
          {q.required || hasAny ? 'Continue' : 'Skip for now'}
        </CardNavigation>
      )}
    </form>
  )
}

// ── J2 (E6): yes/no + an addable string list ──────────────────────────────

/**
 * `yes-no-list` questions: yes/no option cards plus an addable-rows editor.
 * Pay-bill locations are optional; record-bill vendors are required when the
 * card says yes. Reusable values persist through their respective option lists.
 */
function YesNoListScreen({
  q,
  answers,
  onApply,
  onAdvance,
  onPickOption,
  optionLists,
  onAddOptionListValue,
}: {
  q: QuestionDef
  answers: WizardAnswers
  onApply: (patch: Partial<WizardAnswers>) => void
  onAdvance: () => void
  onPickOption: (value: string) => void
  optionLists?: Record<string, OptionListValueLite[]>
  onAddOptionListValue?: (listKey: string, name: string) => Promise<OptionListValueLite | null>
}) {
  const cfg = q.yesNoList!
  const current = q.get(answers) as string | undefined
  const locations = (answers[cfg.listKey] as string[] | undefined) ?? []
  const [draft, setDraft] = useState('')
  const [listError, setListError] = useState<string | null>(null)
  // L1 (H4, 10_06 00:31:41): chip removals confirm first.
  const [pendingDelete, setPendingDelete] = useState<string | null>(null)

  const optionListKey = cfg.optionListKey ?? 'bill_pay_locations'
  const commitLocations = (next: string[]) => onApply({ [cfg.listKey]: next } as Partial<WizardAnswers>)
  const addLocation = (raw?: string) => {
    const text = (raw ?? draft).trim()
    if (text === '') return
    const fold = text.toLowerCase()
    if (!locations.some((l) => l.toLowerCase() === fold)) {
      commitLocations([...locations, text])
    }
    void onAddOptionListValue?.(optionListKey, text)
    setDraft('')
  }
  // K3: one-tap re-use of places entered on prior intakes.
  const quickPlaces = (optionLists?.[optionListKey] ?? []).filter(
    (v) => !locations.some((l) => l.toLowerCase() === v.name.toLowerCase()),
  )
  const finish = () => {
    if (cfg.requireItems === true && current === 'yes' && locations.length === 0) {
      setListError('Add at least one bill or vendor before continuing.')
      return
    }
    setListError(null)
    onAdvance()
  }

  return (
    <div className="space-y-4">
      <OptionCards options={q.options ?? []} current={current} onPick={onPickOption} />
      {current === 'yes' && (
        <div className="rounded-xl border border-border bg-card p-4" data-testid="yes-no-list-editor">
          <label
            htmlFor={`${cfg.listKey}-input`}
            className="mb-1 block text-xs font-medium text-muted-foreground"
          >
            {cfg.label}
          </label>
          {locations.length > 0 && (
            <ul className="mb-3 flex flex-wrap gap-2" aria-label="Added places">
              {locations.map((loc, i) => (
                <li
                  key={`${loc}-${i}`}
                  className="inline-flex items-center gap-2 rounded-full border border-firm-brand/40 bg-accent py-1.5 pl-3.5 pr-1.5 text-sm"
                  data-testid="list-chip"
                >
                  <span className="font-medium text-accent-foreground">{loc}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${loc}`}
                    onClick={() => setPendingDelete(loc)}
                    className="rounded-full p-1 text-muted-foreground transition-colors hover:bg-background hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    <X className="h-3 w-3" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {quickPlaces.length > 0 && (
            <div className="mb-3 flex flex-wrap items-center gap-1.5" data-testid="quick-places">
              <span className="text-xs text-muted-foreground">Recent:</span>
              {quickPlaces.slice(0, 6).map((v) => (
                <button
                  key={v.id}
                  type="button"
                  data-testid={`quick-place-${v.id}`}
                  onClick={() => addLocation(v.name)}
                  className="inline-flex items-center gap-1 rounded-full border border-dashed border-border px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:border-firm-brand/60 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  <Plus className="h-3 w-3" aria-hidden />
                  {v.name}
                </button>
              ))}
            </div>
          )}
          <div className="flex items-center gap-2">
            <input
              id={`${cfg.listKey}-input`}
              data-testid="list-input"
              className={inputCls}
              placeholder={cfg.placeholder}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  addLocation()
                }
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => addLocation()}
              disabled={draft.trim() === ''}
              data-testid="list-add"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden />
              {cfg.addLabel}
            </Button>
          </div>
        </div>
      )}
      {listError && <p className="text-sm font-medium text-status-overdue" role="alert">{listError}</p>}
      {current != null && (
        <CardNavigation onClick={finish} data-testid="continue">
          Continue
        </CardNavigation>
      )}

      {/* L1 (H4, 10_06 00:31:41): chip removals confirm first. */}
      <ConfirmDeleteDialog
        open={pendingDelete != null}
        itemName={pendingDelete ?? ''}
        consequence={`This removes "${pendingDelete}" from the list.`}
        confirmLabel="Remove"
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          commitLocations(locations.filter((l) => l !== pendingDelete))
          setPendingDelete(null)
        }}
      />
    </div>
  )
}

function GroupedIntakeCard({
  q,
  answers,
  onApply,
  onAdvance,
  onPickOption,
  showNavigation = true,
  ...props
}: Parameters<typeof QuestionScreen>[0]) {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const children = groupedQuestions(q, answers)
  const current = q.get(answers)
  const missingParent = q.required === true && (current == null || current === '' || (Array.isArray(current) && current.length === 0))
  const advance = async () => {
    if (busy || missingParent) return
    const message = children.map((child) => inlineQuestionError(child, answers)).find((value) => value != null)
    if (message) {
      setError(message)
      return
    }
    const customText = (answers.customAnswers?.[q.id] as string | undefined)?.trim()
    if (q.optionsFromList && customText && props.onAddOptionListValue) {
      setBusy(true)
      try {
        const row = await props.onAddOptionListValue(q.optionsFromList, customText)
        if (!row) throw new Error('Could not add the option - try again.')
        if (q.id === 'qbo-status') {
          const customAnswers = { ...(answers.customAnswers ?? {}) }
          delete customAnswers[q.id]
          onApply({ ...q.apply(answers, row.name), customAnswers })
        }
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Could not add the option - try again.')
        return
      } finally {
        setBusy(false)
      }
    }
    setError(null)
    onAdvance()
  }
  return (
    <div className="space-y-4" data-testid={`question-group-${q.id}`}>
      <QuestionScreen
        {...props}
        q={q}
        answers={answers}
        onApply={(patch) => {
          setError(null)
          onApply(patch)
        }}
        onAdvance={() => {}}
        onPickOption={onPickOption}
        showNavigation={false}
        skipGroupedFlow
      />
      {children.map((child) => {
        const help = typeof child.help === 'function' ? child.help(answers) : child.help
        const badge = child.badge?.(answers) ?? null
        const callout = child.callout?.(answers) ?? null
        return (
          <section className="border-t border-border pt-4" aria-label={child.title} data-testid={`inline-followup-${child.id}`} key={child.id}>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-base font-semibold text-foreground">{child.title}</h2>
              {badge && <span className="rounded bg-accent px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-accent-foreground" data-testid="recommendation-badge">{badge}</span>}
            </div>
            {help && <p className="mt-1 text-sm text-muted-foreground">{help}</p>}
            {callout && <p className="mt-2 text-sm text-muted-foreground" role="note">{callout}</p>}
            <div className="mt-3">
              <QuestionScreen
                {...props}
                q={child}
                answers={answers}
                onApply={(patch) => {
                  setError(null)
                  onApply(patch)
                }}
                onAdvance={() => {}}
                onPickOption={(value) => {
                  setError(null)
                  onApply(child.apply(answers, value))
                }}
                showNavigation={false}
              />
            </div>
          </section>
        )
      })}
      {error && <p className="text-sm font-medium text-status-overdue" role="alert">{error}</p>}
      {showNavigation && (
        <CardNavigation onClick={() => void advance()} disabled={busy || missingParent} data-testid="continue">
          {busy ? 'Saving…' : 'Continue'}
        </CardNavigation>
      )}
    </div>
  )
}

// ── The screen dispatcher ─────────────────────────────────────────────────

export function QuestionScreen({
  q,
  answers,
  onApply,
  onAdvance,
  onPickOption,
  institutions = [],
  onAddInstitution,
  payrollProviders = [],
  onAddPayrollProvider,
  merchantProcessors = [],
  onAddMerchantProcessor,
  contactSearch = null,
  optionLists,
  onAddOptionListValue,
  servicesCatalog,
  industrySuggestions,
  onJumpTo,
  onTagIndustry,
  showNavigation = true,
  skipGroupedFlow = false,
  intakeId = 0,
  vendorCatalog = [],
  sopTemplates = [],
  onAddVendor,
  onRenameVendor,
  onVendorDefaults,
  reportCatalog = [],
  onAddReportType,
  onRenameReportType,
}: {
  q: QuestionDef
  answers: WizardAnswers
  /** Merge a patch into answers (no navigation). */
  onApply: (patch: Partial<WizardAnswers>) => void
  onAdvance: () => void
  /** Option-card pick: the wizard applies and notes; Continue advances. */
  onPickOption: (value: string) => void
  /** I3: the seeded institution list for the account mini-form bank
   *  dropdowns; the add-new handler persists and returns the new row. */
  institutions?: InstitutionRow[]
  onAddInstitution?: (name: string) => Promise<InstitutionRow | null>
  /** J1 (P2/E4, DB1): the payroll-provider and merchant-processor lists
   *  behind the provider dropdown and processor item fields. */
  payrollProviders?: PayrollProviderRow[]
  onAddPayrollProvider?: (name: string) => Promise<PayrollProviderRow | null>
  merchantProcessors?: MerchantProcessorRow[]
  onAddMerchantProcessor?: (name: string) => Promise<MerchantProcessorRow | null>
  /** J1 (C5/C6/C7): the contact+client type-ahead behind picker questions. */
  contactSearch?: ((query: string, associationContactId?: number | null, role?: 'cpa') => Promise<ContactLookupResults | null>) | null
  /** K3 (DB1/J1): the option_list_values rows behind optionsFromList
   *  questions/fields, and the persist write for customs. */
  optionLists?: Record<string, OptionListValueLite[]>
  onAddOptionListValue?: (listKey: string, name: string) => Promise<OptionListValueLite | null>
  /** K3 (J16): the services catalog behind the services screen. */
  servicesCatalog?: ServiceCatalogRowLite[]
  /** K6 (D2): industry-driven suggestions for the services screen. */
  industrySuggestions?: { id: number; serviceKey: string; explainer: string }[]
  /** L2 (H5): the wizard's chapter-rail jump (qualifier drop-downs). */
  onJumpTo?: (chapterId: string, questionId: string) => void
  /** L2 (H7): tagged customs join the industry suggestion engine. */
  onTagIndustry?: (industry: string, title: string) => void
  showNavigation?: boolean
  skipGroupedFlow?: boolean
  intakeId?: number
  vendorCatalog?: VendorCatalogRow[]
  sopTemplates?: { id: number; title: string }[]
  onAddVendor?: (name: string, input: VendorDefaultsInput) => Promise<VendorCatalogRow | null>
  onRenameVendor?: (id: number, name: string) => Promise<VendorCatalogRow | null>
  onVendorDefaults?: (id: number, input: VendorDefaultsInput) => Promise<VendorCatalogRow | null>
  reportCatalog?: ReportCatalogRow[]
  onAddReportType?: (name: string, isCommon: boolean, sopTemplateId: number | null) => Promise<ReportCatalogRow | null>
  onRenameReportType?: (id: number, name: string) => Promise<ReportCatalogRow | null>
}) {
  // J2 (P1): the required-multi empty-attempt message (payroll handling).
  const [requiredError, setRequiredError] = useState<string | null>(null)

  if (isGroupedFlow(q) && !skipGroupedFlow) {
    return (
      <GroupedIntakeCard
        q={q}
        answers={answers}
        onApply={onApply}
        onAdvance={onAdvance}
        onPickOption={onPickOption}
        institutions={institutions}
        onAddInstitution={onAddInstitution}
        payrollProviders={payrollProviders}
        onAddPayrollProvider={onAddPayrollProvider}
        merchantProcessors={merchantProcessors}
        onAddMerchantProcessor={onAddMerchantProcessor}
        contactSearch={contactSearch}
        optionLists={optionLists}
        onAddOptionListValue={onAddOptionListValue}
        servicesCatalog={servicesCatalog}
        industrySuggestions={industrySuggestions}
        onJumpTo={onJumpTo}
        onTagIndustry={onTagIndustry}
        showNavigation={showNavigation}
        intakeId={intakeId}
        vendorCatalog={vendorCatalog}
        sopTemplates={sopTemplates}
        onAddVendor={onAddVendor}
        onRenameVendor={onRenameVendor}
        onVendorDefaults={onVendorDefaults}
        reportCatalog={reportCatalog}
        onAddReportType={onAddReportType}
        onRenameReportType={onRenameReportType}
      />
    )
  }

  // I3: the per-type account count card (plan §1 screen 7).
  if (q.type === 'account-count') {
    return (
      <AccountCountScreen
        q={q}
        items={(q.get(answers) as IntakeAccountInput[] | undefined) ?? []}
        institutions={institutions}
        onAddInstitution={onAddInstitution ?? (async () => null)}
        onCommit={(items) => onApply(q.apply(answers, items))}
        onAdvance={onAdvance}
      />
    )
  }

  // J3 (R1-R5): the "Routine order and frequency" scheduler - the final
  // content screen before review. Continue commits.
  if (q.type === 'routine-scheduler') {
    return (
      <RoutineSchedulerScreen q={q} answers={answers} onApply={onApply} onAdvance={onAdvance} onJumpTo={onJumpTo} />
    )
  }

  if (q.type === 'vendor-setup' || q.type === 'payment-instructions') {
    return (
      <VendorSetupScreen
        q={q}
        answers={answers}
        mode={q.type === 'vendor-setup' ? 'record' : 'pay'}
        intakeId={intakeId}
        vendors={vendorCatalog}
        sops={sopTemplates}
        onApply={onApply}
        onAdvance={onAdvance}
        onPickOption={onPickOption}
        onAddVendor={onAddVendor ?? (async () => null)}
        onRenameVendor={onRenameVendor ?? (async () => null)}
        onVendorDefaults={onVendorDefaults ?? (async () => null)}
        showNavigation={showNavigation}
      />
    )
  }

  if (q.type === 'property-setup') {
    return (
      <PropertySetupScreen
        q={q}
        answers={answers}
        onApply={onApply}
        onAdvance={onAdvance}
        showNavigation={showNavigation}
        optionLists={optionLists}
        onAddOptionListValue={onAddOptionListValue}
      />
    )
  }

  if (q.type === 'select') {
    const current = q.get(answers) as string | undefined

    if (q.dropdown === 'payrollProviders') {
      const rows = payrollProviders
      const selected = rows.find((r) => r.name === current) ?? null
      return (
        <div className="space-y-4">
          <SearchSelect
            ariaLabel={q.title}
            options={rows.map((row) => ({ id: String(row.id), label: row.name, data: row }))}
            value={selected == null ? null : String(selected.id)}
            selectedLabel={current ?? null}
            placeholder="Search or pick the payroll provider…"
            testidPrefix="provider"
            inputTestid="provider-select-0"
            addLabel={(query) => (query ? `Add "${query}" as a new provider` : 'Add a new provider…')}
            onChange={(_id, option) => onApply(q.apply(answers, option.data.name))}
            onAdd={async (name) => {
              const row = onAddPayrollProvider ? await onAddPayrollProvider(name) : null
              if (!row) throw new Error('Could not add the provider - try again.')
              onApply(q.apply(answers, row.name))
            }}
          />
          {showNavigation && current != null && current !== '' && (
            <CardNavigation onClick={onAdvance} data-testid="continue">
              Continue
            </CardNavigation>
          )}
        </div>
      )
    }

    const customOn = customAllowed(q)
    // I1: picking "Other - type it" opens the inline text field; Continue
    // commits once the custom text is in.
    const otherOpen = customOn && current === CUSTOM_OTHER_VALUE
    // I2: per-option locks (e.g. corporate payroll's "No").
    // K3 (DB1/J2): the list's values join as extra cards - a custom typed on
    // a prior intake returns first-class instead of stranding.
    const options = mergeListOptions(
      (q.options ?? []).map((o) =>
        q.optionDisabled?.(o.value, answers) ? { ...o, disabled: true } : o,
      ),
      q.optionsFromList,
      optionLists,
    )
    const inlineQuestion = q.inlineFollowup?.when(answers) ? q.inlineFollowup.question : null
    // K3 (J2): the typed custom persists to the question's list before
    // moving on, so it is offered on every future intake.
    const persistCustomThenAdvance = async () => {
      // L1 (C1/C2 + J2): a note-on-yes card still can't move on until the
      // note says something - mandatory, just no longer a blocking overlay.
      if (q.noteOnYes && current === 'yes' && ((answers.behaviorNotes?.[q.id] as string | undefined) ?? '').trim() === '') {
        setRequiredError('Add the note before continuing - the card can\u2019t move on without it.')
        return
      }
      const inlineError = inlineQuestion ? inlineQuestionError(inlineQuestion, answers) : null
      if (inlineError) {
        setRequiredError(inlineError)
        return
      }
      setRequiredError(null)
      const customText = (answers.customAnswers?.[q.id] as string | undefined)?.trim()
      if (q.optionsFromList && customText && onAddOptionListValue) {
        const row = await onAddOptionListValue(q.optionsFromList, customText)
        if (q.id === 'qbo-status' && row) {
          const customAnswers = { ...(answers.customAnswers ?? {}) }
          delete customAnswers[q.id]
          onApply({ ...q.apply(answers, row.name), customAnswers })
        }
      }
      onAdvance()
    }
    return (
      <div className="space-y-4">
        {options.length > 2 ? (
          <SearchSelect
            ariaLabel={q.title}
            optionOrder={q.optionOrder ?? 'alphabetical'}
            options={(customOn && !options.some((option) => option.value === CUSTOM_OTHER_VALUE)
              ? [...options, { value: CUSTOM_OTHER_VALUE, label: 'Other — type it' }]
              : options
            ).map((option) => ({
              id: option.value,
              label: option.label,
              description: option.sub,
              disabled: option.disabled,
              pin: option.value === CUSTOM_OTHER_VALUE ? 'last' : undefined,
              testidExact: `option-${option.value}`,
              data: option,
            }))}
            value={current ?? ''}
            selectedLabel={options.find((option) => option.value === current)?.label ?? current ?? null}
            placeholder="Search or select an answer…"
            testidPrefix={`question-${q.id}`}
            onChange={(_id, option) => onPickOption(option.data.value)}
            onAdd={q.optionsFromList && onAddOptionListValue
              ? async (name) => {
                  const row = await onAddOptionListValue(q.optionsFromList!, name)
                  if (!row) throw new Error('Could not add the option - try again.')
                  onPickOption(row.name)
                }
              : undefined}
            onRename={q.optionsFromList
              ? async (option, name) => {
                  const listKey = q.optionsFromList!
                  const row = optionLists?.[listKey]?.find((item) => item.name === option.data.value)
                  if (!row) throw new Error('This option cannot be renamed here.')
                  const { renameOptionValueAction } = await import('@/server/actions/option-lists')
                  const result = await renameOptionValueAction(listKey, row.id, name)
                  if (!result.ok) throw new Error(result.error)
                  if (current === option.data.value) onPickOption(result.data.name)
                }
              : undefined}
          />
        ) : (
          <OptionCards
            options={options}
            current={current}
            onPick={onPickOption}
            allowCustom={customOn}
          />
        )}
        {/* L1 (C1/C2, 10_06 00:12:26): the note rides INSIDE the card as a
            drop-down panel tied to the yes pick - never a blocking overlay,
            and a no hides it without deleting it (re-picking yes restores). */}
        {q.noteOnYes && current === 'yes' && (
          <NoteOnYesPanel q={q} answers={answers} onApply={onApply} />
        )}
        {inlineQuestion && (
          <section className="border-t border-border pt-4" aria-label={inlineQuestion.title} data-testid={`inline-followup-${inlineQuestion.id}`}>
            <h2 className="text-base font-semibold text-foreground">{inlineQuestion.title}</h2>
            {typeof inlineQuestion.help === 'string' && <p className="mt-1 text-sm text-muted-foreground">{inlineQuestion.help}</p>}
            <div className="mt-3">
              <QuestionScreen
                q={inlineQuestion}
                answers={answers}
                onApply={onApply}
                onAdvance={onAdvance}
                onPickOption={onPickOption}
                contactSearch={contactSearch}
                optionLists={optionLists}
                onAddOptionListValue={onAddOptionListValue}
                showNavigation={false}
              />
            </div>
          </section>
        )}
        {requiredError && (
          <p className="text-sm font-medium text-status-overdue" role="alert" data-testid={`note-required-${q.id}`}>
            {requiredError}
          </p>
        )}
        {otherOpen && (
          <div>
            <label
              htmlFor={`custom-${q.id}`}
              className="mb-1 block text-xs font-medium text-muted-foreground"
            >
              Type the answer in their words
            </label>
            <input
              id={`custom-${q.id}`}
              data-testid={`custom-input-${q.id}`}
              className={inputCls}
              placeholder="Something completely different…"
              value={(answers.customAnswers?.[q.id] as string | undefined) ?? ''}
              onChange={(e) =>
                onApply({
                  customAnswers: { ...(answers.customAnswers ?? {}), [q.id]: e.target.value },
                })
              }
            />
          </div>
        )}
        {/* A select with an answer but no pending pick needs a way forward:
            the pre-answered corporate payroll card (I2) and any screen
            revisited via Back would otherwise dead-end (live-verified
            2026-09: the wizard stalled here with no affordance). */}
        {showNavigation && (
          <CardNavigation
            onClick={() => void persistCustomThenAdvance()}
            disabled={!otherOpen && current == null}
            data-testid="continue"
          >
            Continue
          </CardNavigation>
        )}
      </div>
    )
  }

  // L2 (D1/D3, 10_06 00:16:31): the payroll-services question renders the
  // core pick (they/us) then the DB-backed secondary stack.
  if (q.type === 'multi' && q.payrollServices) {
    return (
      <PayrollServicesScreen
        q={q}
        answers={answers}
        onApply={onApply}
        onAdvance={onAdvance}
        optionLists={optionLists}
        onAddOptionListValue={onAddOptionListValue}
        showNavigation={showNavigation}
      />
    )
  }

  // I4: the services screen (standards group + add-on toggles) replaces the
  // generic chip grid; the answer key and service_key wiring are unchanged.
  // N1: answers ride along so later-addon rows can badge answer-qualified scope.
  if (q.type === 'multi' && q.services) {
    const values = (q.get(answers) as string[]) ?? []
    return (
      <ServicesScreen
        q={q}
        values={values}
        answers={answers}
        onCommit={(next) => onApply(q.apply(answers, next))}
        onAdvance={onAdvance}
        catalogRows={servicesCatalog}
        industrySuggestions={industrySuggestions}
        onCustomWork={onApply}
        customTaskCatalog={optionLists?.custom_task_templates}
        onAddCustomTaskTitle={onAddOptionListValue ? (name) => void onAddOptionListValue('custom_task_templates', name) : undefined}
        industries={optionLists?.industries}
        onTagIndustry={onTagIndustry}
        onJumpTo={onJumpTo}
      />
    )
  }

  if (q.type === 'multi') {
    const values = (q.get(answers) as string[]) ?? []
    const toggle = (v: string) =>
      onApply(q.apply(answers, values.includes(v) ? values.filter((x) => x !== v) : [...values, v]))
    const followupVisible = q.followup != null &&
      q.followup.keys.some((key) => values.includes(key)) &&
      (q.followup.when?.(answers) ?? true)
    const followupNeedsAnswer = followupVisible && q.followup!.valueKind === 'boolean' && answers[q.followup!.key] == null
    // J2 (P1): a required multi never skips silently - Continue stays
    // clickable and an empty attempt explains itself (payroll handling).
    const canContinue = (values.length > 0 || !q.required) && !followupNeedsAnswer
    const options = mergeListOptions(q.dynamicOptions?.(answers) ?? q.options ?? [], q.optionsFromList, optionLists)
    const addCustomOption = async (name: string) => {
      if (!q.optionsFromList || !onAddOptionListValue) return
      const row = await onAddOptionListValue(q.optionsFromList, name)
      if (!row) throw new Error('Could not add the option - try again.')
      if (!values.includes(row.name)) toggle(row.name)
    }
    return (
      <div className="space-y-4">
        <MultiChips
          options={options}
          optionOrder={q.optionOrder ?? 'alphabetical'}
          values={values}
          onToggle={toggle}
          onAdd={q.optionsFromList && onAddOptionListValue ? addCustomOption : undefined}
        />
        {/* K5 (D1): an inline follow-up revealed by the current picks (the
            1099 estimate count rides the 1099 card - 09_30 00:35:49). */}
        {followupVisible && q.followup && (
          <div className="rounded-lg border border-border bg-muted/40 px-3.5 py-3" data-testid="followup">
            <label
              htmlFor={`followup-${q.followup.key}`}
              className="mb-1 block text-xs font-medium text-muted-foreground"
            >
              {q.followup.label}
            </label>
            {q.followup.numeric ? (
              <input
                id={`followup-${q.followup.key}`}
                data-testid={`followup-input-${q.followup.key}`}
                className={cn(inputCls, 'tnum')}
                inputMode="numeric"
                placeholder="56"
                value={String(answers[q.followup.key] ?? '')}
                onChange={(e) => {
                  const digits = e.target.value.replace(/[^0-9]/g, '').slice(0, 3)
                  onApply({ [q.followup!.key]: digits === '' ? null : Number(digits) } as Partial<WizardAnswers>)
                }}
              />
            ) : (
              <NativeSelect
                id={`followup-${q.followup.key}`}
                data-testid={`followup-select-${q.followup.key}`}
                className="h-10"
                value={q.followup.valueKind === 'boolean'
                  ? answers[q.followup.key] === true ? 'yes' : answers[q.followup.key] === false ? 'no' : ''
                  : String(answers[q.followup.key] ?? '')}
                onChange={(e) => {
                  const raw = e.target.value
                  onApply({
                    [q.followup!.key]: q.followup!.valueKind === 'boolean'
                      ? raw === '' ? null : raw === 'yes'
                      : raw === '' ? null : Number(raw),
                  } as Partial<WizardAnswers>)
                }}
              >
                <option value="">{q.followup.valueKind === 'boolean' ? 'Choose…' : 'Estimate…'}</option>
                {(q.followup.options ?? []).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </NativeSelect>
            )}
          </div>
        )}
        {requiredError && (
          <p className="text-sm font-medium text-status-overdue" role="alert">
            {requiredError}
          </p>
        )}
        {showNavigation && (
          <CardNavigation
            onClick={() => {
              if (!canContinue) {
                setRequiredError(followupNeedsAnswer ? 'Answer the follow-up question before continuing.' : 'Pick at least one before continuing.')
                return
              }
              setRequiredError(null)
              onAdvance()
            }}
            data-testid="continue"
          >
            {values.length === 0 && !q.required ? 'Skip for now' : 'Continue'}
          </CardNavigation>
        )}
      </div>
    )
  }

  // B21 checklist: pre-selected items the user can unselect; unselecting
  // everything is a valid answer, so Continue never disables.
  if (q.type === 'checklist') {
    const values = (q.get(answers) as string[]) ?? []
    const options = q.options ?? q.dynamicOptions?.(answers) ?? []
    const toggle = (v: string) =>
      onApply(q.apply(answers, values.includes(v) ? values.filter((x) => x !== v) : [...values, v]))
    return (
      <div className="space-y-4">
        <ChecklistCards options={options} values={values} onToggle={toggle} />
        <CardNavigation onClick={onAdvance} data-testid="continue">
          Continue
        </CardNavigation>
      </div>
    )
  }

  if (q.type === 'fields') {
    return (
      <FieldsScreen
        q={q}
        answers={answers}
        onApply={onApply}
        onAdvance={onAdvance}
        contactSearch={contactSearch}
        optionLists={optionLists}
        onAddOptionListValue={onAddOptionListValue}
        showNavigation={showNavigation}
      />
    )
  }

  // J2 (E6): yes/no + the addable string list (bill-pay locations).
  // Continue commits like every other screen.
  if (q.type === 'yes-no-list') {
    return (
      <YesNoListScreen
        q={q}
        answers={answers}
        onApply={onApply}
        onAdvance={onAdvance}
        onPickOption={onPickOption}
        optionLists={optionLists}
        onAddOptionListValue={onAddOptionListValue}
      />
    )
  }

  // The merchants question uses the shared searchable multi-select with
  // inline add and pencil rename; the answer shape stays unchanged.
  if (q.type === 'repeatable' && q.repeatable?.processorStack) {
    return (
      <ProcessorStackScreen
        q={q}
        answers={answers}
        processors={merchantProcessors}
        onAddProcessor={onAddMerchantProcessor}
        onApply={onApply}
        onAdvance={onAdvance}
        showNavigation={showNavigation}
      />
    )
  }

  // repeatable
  const items = (q.get(answers) as Array<Record<string, unknown>>) ?? []
  return (
    <RepeatableScreen
      q={q}
      items={items}
      prefills={q.repeatable?.prefills?.(answers) ?? []}
      maxItems={q.repeatable?.maxItems?.(answers) ?? null}
      capNote={q.repeatable?.capNote?.(answers) ?? null}
      itemsNote={q.repeatable?.itemsNote?.(items, answers) ?? null}
      validateItems={q.validateItems ? (next) => q.validateItems!(next, answers) : undefined}
      validateAddItem={q.validateAddItem ? (next, draft) => q.validateAddItem!(next, draft, answers) : undefined}
      onCommit={(next) => onApply(q.apply(answers, next))}
      onAdvance={onAdvance}
      contactSearch={contactSearch}
      processors={merchantProcessors}
      onAddProcessor={onAddMerchantProcessor}
      optionLists={optionLists}
      onAddOptionListValue={onAddOptionListValue}
      reportTools={reportCatalog.length > 0 || onAddReportType || onRenameReportType ? {
        catalog: reportCatalog,
        sops: sopTemplates,
        onAdd: onAddReportType ?? (async () => null),
        onRename: onRenameReportType ?? (async () => null),
      } : undefined}
    />
  )
}
