'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, Check } from 'lucide-react'
import type { Quote } from '@firmos/domain'

import { getQuote, saveIntake } from '@/server/actions/intake'
import { searchContactsAction } from '@/server/actions/contacts'
import { addInstitutionAction, listInstitutionsAction } from '@/server/actions/institutions'
import {
  addMerchantProcessorAction,
  listMerchantProcessorsAction,
} from '@/server/actions/merchant-processors'
import {
  addPayrollProviderAction,
  listPayrollProvidersAction,
} from '@/server/actions/payroll-providers'
import {
  addOptionValueAction,
  listOptionValuesBulkAction,
} from '@/server/actions/option-lists'
import { listServicesCatalogAction } from '@/server/actions/services-catalog'
import { addReportTypeAction, addVendorAction, listReportCatalogAction, listSopTemplatesAction, listVendorCatalogAction, renameReportTypeAction, renameVendorAction, setVendorDefaultsAction } from '@/server/actions/intake-setup'
import type { SopTemplateRow } from '@/server/templates'
import type { VendorCatalogRow, VendorDefaultsInput } from '@/server/vendors'
import type { ReportCatalogRow } from '@/server/reports-catalog'
import { listIndustrySuggestionsAction } from '@/server/actions/industry-suggestions'
import type { IndustrySuggestionRow } from '@/server/industry-suggestions'
import type { ContactLookupResults } from '@/server/contact-lookup'
import type { IntakeRunningNote } from '@/server/intake'
import type { InstitutionRow } from '@/server/institutions'
import type { MerchantProcessorRow } from '@/server/merchant-processors'
import type { OptionValueRow } from '@/server/option-lists'
import type { PayrollProviderRow } from '@/server/payroll-providers'
import { cn } from '@/shared/lib/utils'

import type { StaffOption } from './convert-dialog'
import { EditQuestionDialog, type EditTarget } from './edit-overlay'
import { NotesRail } from './notes-rail'
import { IntakeNavigationProvider } from './navigation'
import {
  allAccounts,
  buildPatch,
  CUSTOM_OTHER_VALUE,
  customAllowed,
  registerCustomAddonServiceKeys,
  syncLinkedContactCopies,
  type ServiceCatalogRowLite,
  effectiveServiceKeys,
  findChapter,
  findQuestion,
  firstUnansweredScreen,
  flattenScreens,
  formContactHits,
  isCustomOtherPick,
  questionGroupParent,
  questionPosition,
  reconcileScreenIndex,
  visibleChapters,
  type WizardAnswers,
} from './registry'
import { ReviewScreen } from './review-screen'
import { QuestionHero, QuestionScreen } from './screens'

/**
 * The conversational client intake wizard: one question or grouped flow per screen on a
 * single page in Jason's dictated order (intake-restructure I1, plan §1),
 * consistent Previous/Next card navigation, debounced autosave through
 * saveIntake, and a final server-priced estimate on Review. The branch map lives in registry.ts,
 * declarative and tested.
 *
 * J4 harness (meeting 09_30, 00:12:36/00:29:04): NOTHING auto-advances -
 * "take any spot where it automatically clicks through when you select
 * something. We don't need it... We can just click the continue." Every
 * screen moves forward only via its Continue button (or the rail jumps).
 *
 * N3 (meeting #3): the chapter rail under the header is also the section
 * navigator - a nav landmark where every reached chapter (plus the current
 * one) jumps straight to that chapter's first question. Jumps never lose
 * answers (they are already in form_data via autosave) and the resume point
 * can never rewind past answered questions; unreached chapters stay disabled
 * until the walk lands on them. K1 (09_30 00:29:54): hovering a rail tab
 * enlarges it and shows the chapter's questions for a direct jump.
 */

export const SAVE_DEBOUNCE_MS = 800
export const QUOTE_DEBOUNCE_MS = 400

/** K3 (DB1): every option list the intake can render - one bulk read. */
export const INTAKE_OPTION_LIST_KEYS = [
  'referral_sources',
  'tax_structure_customs',
  'accounting_software',
  'payment_methods',
  'property_types',
  'industries',
  'report_types',
  'custom_task_templates',
  'payroll_frequencies',
  'bookkeeping_frequencies',
  'engagement_types',
  'bill_pay_locations',
  'record_bill_vendors',
  // K8 (B4): the roles database behind the contacts role type-ahead.
  'contact_roles',
  // L2 (D3): the persistent payroll-services database behind the payroll
  // secondary stack.
  'payroll_services',
] as const

export type IntakeStatusKey =
  | 'new'
  | 'in_progress'
  | 'pending_review'
  /** L6 (I3): the estimate is accepted; conversion is open. */
  | 'accepted'
  | 'completed'
  | 'archived'

export interface IntakeWizardProps {
  intakeId: number
  status: IntakeStatusKey
  /** K7 (C2): manual = "we already know everything" - the whole rail is
   *  jumpable from the start (no forced walk). */
  intakeMode?: 'discovery' | 'manual'
  initialAnswers: WizardAnswers
  initialScreenIndex?: number
  canConvert: boolean
  managers: StaffOption[]
  bookkeepers: StaffOption[]
  clientId: number | null
  acceptedEstimateSnapshot?: import('@/server/engagement').AcceptedEstimateSnapshot | null
  agreementTemplate?: import('@/server/engagement').AgreementTemplate | null
}

export function IntakeWizard({
  intakeId,
  status,
  intakeMode = 'discovery',
  initialAnswers,
  initialScreenIndex,
  canConvert,
  managers,
  bookkeepers,
  clientId,
  acceptedEstimateSnapshot,
  agreementTemplate,
}: IntakeWizardProps) {
  // The status at mount drives editability for the whole session: after a
  // submit, revalidatePath flips the prop to pending_review, but the wizard
  // must keep showing its success state instead of clobbering it.
  // L6 (I3): submit/accept mirror their server flips through ReviewScreen's
  // submittedLocally/acceptedLocally; this mount-frozen status is the other
  // half of that contract - do NOT rehydrate it from the prop without
  // preserving the submitted-success screen.
  const [liveStatus] = useState(status)
  const editable = liveStatus === 'new' || liveStatus === 'in_progress'
  const [answers, setAnswers] = useState<WizardAnswers>(initialAnswers)
  const [screenIndex, setScreenIndex] = useState(() =>
    editable ? (initialScreenIndex ?? firstUnansweredScreen(initialAnswers)) : 0,
  )
  // N3 (meeting #3): direct section navigation. The chapters the walk has
  // REACHED - seeded with everything up to the resume point, so a reopened
  // intake is jumpable everywhere it has already been - plus each chapter as
  // the walk lands on it. Chapter ids (not indexes) so a branch flip that
  // hides chapters never marks an unvisited one as reached.
  const [reachedChapters, setReachedChapters] = useState<ReadonlySet<string>>(() => {
    // K7 (C2): manual-entry mode starts with the whole rail unlocked.
    if (intakeMode === 'manual' && editable) {
      return new Set(visibleChapters(initialAnswers).map((c) => c.id))
    }
    const resumeAt = editable ? (initialScreenIndex ?? firstUnansweredScreen(initialAnswers)) : 0
    const initialScreens = flattenScreens(initialAnswers)
    const reached = new Set<string>()
    for (const c of visibleChapters(initialAnswers)) {
      const firstAt = initialScreens.findIndex((s) => s.kind === 'question' && s.chapterId === c.id)
      if (firstAt >= 0 && firstAt <= resumeAt) reached.add(c.id)
    }
    return reached
  })
  const [direction, setDirection] = useState<'fwd' | 'back'>('fwd')
  const [note, setNote] = useState<string | null>(null)
  // J2 (E1-E3): the money-behavior card whose yes-pick is waiting on its
  // mandatory explanation note. Set = the blocking overlay is open; the yes
  // answer is not applied until the note saves.
  // J2 (E1-E3): the mandatory explanation note rides the in-card panel
  // (L1/C2, 10_06 00:12:26) - no wizard-level overlay state anymore.
  // J4 (V1): the review screen's edit buttons open this overlay - the
  // question's hero card in a dialog, editing in place. The wizard behind
  // never navigates.
  const [editTarget, setEditTarget] = useState<EditTarget | null>(null)
  const [quote, setQuote] = useState<Quote | null>(null)
  const [quoteLoading, setQuoteLoading] = useState(false)
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  // I3: the shared bank list behind the account mini-form dropdowns; an
  // inline add-new lands here in the same session. J1 (DB1): the same
  // pattern for payroll providers and merchant processors.
  const [institutions, setInstitutions] = useState<InstitutionRow[]>([])
  const [payrollProviders, setPayrollProviders] = useState<PayrollProviderRow[]>([])
  const [merchantProcessors, setMerchantProcessors] = useState<MerchantProcessorRow[]>([])
  const [vendorCatalog, setVendorCatalog] = useState<VendorCatalogRow[]>([])
  const [sopTemplates, setSopTemplates] = useState<SopTemplateRow[]>([])
  const [reportCatalog, setReportCatalog] = useState<ReportCatalogRow[]>([])
  // K3 (DB1): the universal option lists behind optionsFromList questions.
  const [optionLists, setOptionLists] = useState<Record<string, OptionValueRow[]>>({})
  const applyReportCatalog = useCallback((rows: ReportCatalogRow[]) => {
    setReportCatalog(rows)
    setOptionLists((current) => ({
      ...current,
      report_types: rows.map((row) => ({
        id: row.id,
        listKey: 'report_types',
        name: row.name,
        meta: { isCommon: row.isCommon, sopTemplateId: row.sopTemplateId },
        isActive: true,
      })),
    }))
  }, [])
  // K3 (J16): the services catalog behind the services screen.
  const [servicesCatalog, setServicesCatalog] = useState<ServiceCatalogRowLite[] | undefined>(undefined)
  // K6 (D2): industry-driven suggestions for the services screen.
  const [industrySuggestions, setIndustrySuggestions] = useState<IndustrySuggestionRow[]>([])

  useEffect(() => {
    void listOptionValuesBulkAction([...INTAKE_OPTION_LIST_KEYS]).then((res) => {
      if (res.ok) setOptionLists(res.data)
    })
    void listIndustrySuggestionsAction(answersRef.current.industry ?? null).then((res) => {
      if (res.ok) setIndustrySuggestions(res.data)
    })
    void listServicesCatalogAction().then((res) => {
      if (res.ok) {
        setServicesCatalog(res.data)
        // Custom add-ons must survive the services screen's apply filter.
        registerCustomAddonServiceKeys(res.data.filter((r) => r.isAddon).map((r) => r.serviceKey))
      }
    })
    void listInstitutionsAction().then((res) => {
      if (res.ok) setInstitutions(res.data)
    })
    void listPayrollProvidersAction().then((res) => {
      if (res.ok) setPayrollProviders(res.data)
    })
    void listMerchantProcessorsAction().then((res) => {
      if (res.ok) setMerchantProcessors(res.data)
    })
    void listVendorCatalogAction(intakeId, answers.industry ?? null).then((res) => {
      if (res.ok) setVendorCatalog(res.data)
    })
    void listSopTemplatesAction().then((res) => {
      if (res.ok) setSopTemplates(res.data.filter((template) => template.isActive))
    })
    void listReportCatalogAction(intakeId).then((res) => {
      if (res.ok) applyReportCatalog(res.data)
    })
  }, [intakeId, applyReportCatalog, answers.industry])

  const addInstitution = useCallback(async (name: string): Promise<InstitutionRow | null> => {
    const res = await addInstitutionAction(name)
    if (!res.ok) return null
    setInstitutions((prev) =>
      prev.some((i) => i.id === res.data.id)
        ? prev
        : [...prev, res.data].sort((a, b) => a.name.localeCompare(b.name)),
    )
    return res.data
  }, [])

  const addPayrollProvider = useCallback(async (name: string): Promise<PayrollProviderRow | null> => {
    const res = await addPayrollProviderAction(name)
    if (!res.ok) return null
    setPayrollProviders((prev) =>
      prev.some((p) => p.id === res.data.id)
        ? prev
        : [...prev, res.data].sort((a, b) => a.name.localeCompare(b.name)),
    )
    return res.data
  }, [])

  const addMerchantProcessor = useCallback(async (name: string): Promise<MerchantProcessorRow | null> => {
    const res = await addMerchantProcessorAction(name)
    if (!res.ok) return null
    setMerchantProcessors((prev) =>
      prev.some((p) => p.id === res.data.id)
        ? prev
        : [...prev, res.data].sort((a, b) => a.name.localeCompare(b.name)),
    )
    return res.data
  }, [])

  const addVendor = useCallback(async (name: string, input: VendorDefaultsInput) => {
    const result = await addVendorAction(name, input)
    if (!result.ok) throw new Error(result.error)
    setVendorCatalog((current) => [...current.filter((row) => row.id !== result.data.id), result.data].sort((a, b) => a.name.localeCompare(b.name)))
    return result.data
  }, [])

  const renameVendor = useCallback(async (id: number, name: string) => {
    const result = await renameVendorAction(id, name)
    if (!result.ok) throw new Error(result.error)
    setVendorCatalog((current) => current.map((row) => row.id === id ? result.data : row).sort((a, b) => a.name.localeCompare(b.name)))
    return result.data
  }, [])

  const saveVendorDefaults = useCallback(async (id: number, input: VendorDefaultsInput) => {
    const result = await setVendorDefaultsAction(id, input)
    if (!result.ok) throw new Error(result.error)
    setVendorCatalog((current) => current.map((row) => row.id === id ? result.data : row))
    return result.data
  }, [])

  const addReportType = useCallback(async (name: string, isCommon: boolean, sopTemplateId: number | null) => {
    const result = await addReportTypeAction(name, { isCommon, sopTemplateId, intakeId })
    if (!result.ok) throw new Error(result.error)
    applyReportCatalog([...reportCatalog.filter((row) => row.id !== result.data.id), result.data].sort((a, b) => a.name.localeCompare(b.name)))
    return result.data
  }, [applyReportCatalog, intakeId, reportCatalog])

  const renameReportType = useCallback(async (id: number, name: string) => {
    const result = await renameReportTypeAction(id, name)
    if (!result.ok) throw new Error(result.error)
    applyReportCatalog(reportCatalog.map((row) => row.id === id ? result.data : row).sort((a, b) => a.name.localeCompare(b.name)))
    return result.data
  }, [applyReportCatalog, reportCatalog])

  // K3 (J1/J2): a custom option persists to its list and lands, sorted,
  // in the local copy - "once added through an intake, it stays in the
  // database for future use."
  const addOptionListValue = useCallback(
    async (listKey: string, name: string): Promise<OptionValueRow | null> => {
      const res = await addOptionValueAction(listKey, name)
      if (!res.ok) return null
      setOptionLists((prev) => {
        const current = prev[listKey] ?? []
        if (current.some((v) => v.id === res.data.id)) return prev
        return {
          ...prev,
          [listKey]: [...current, res.data].sort((a, b) => a.name.localeCompare(b.name)),
        }
      })
      return res.data
    },
    [],
  )

  // J1 (C5/C6/C7): the contact pickers' debounced server read.
  // M5 (C3, 10_10 00:04:46): form-local entries lead the results - the
  // main contact, owners, and CPA entered on THIS form are pickable before
  // the database ("pull from a previous spot on the form").
  const contactSearch = useCallback(
    async (query: string, associationContactId?: number | null, role?: 'cpa'): Promise<ContactLookupResults | null> => {
      const local = (associationContactId === undefined ? formContactHits(answersRef.current, query) : [])
        .filter((hit) => role !== 'cpa' || hit.name.includes("(CPA on this form)"))
      const res = await searchContactsAction(query, associationContactId, role)
      if (!res.ok) return null
      const localFold = (n: string) =>
        n.replace(/ \((this form's main contact|owner on this form|CPA on this form)\)$/, '').trim().toLowerCase()
      const remote = res.data.contacts.filter(
        (r) => !local.some((l) => (l.id > 0 && l.id === r.id) || localFold(l.name) === r.name.trim().toLowerCase()),
      )
      return { contacts: [...local, ...remote], clients: res.data.clients }
    },
    [],
  )

  // L2 (H7, 10_06 00:38:20): an industry-tagged custom add-on joins the
  // suggestion engine - lazy action import keeps the db module out of the
  // wizard bundle (and the jsdom tests). If the tag matches THIS intake's
  // industry, the suggestions refetch so it surfaces immediately.
  const tagIndustry = useCallback(async (industry: string, title: string) => {
    const { tagCustomAddonIndustryAction, listIndustrySuggestionsAction } = await import(
      '@/server/actions/industry-suggestions'
    )
    const res = await tagCustomAddonIndustryAction(industry, title)
    if (!res.ok) return
    const fresh = await listIndustrySuggestionsAction(answersRef.current.industry ?? null)
    if (fresh.ok) setIndustrySuggestions(fresh.data)
  }, [])

  const screens = useMemo(() => flattenScreens(answers), [answers])
  const idx = Math.min(screenIndex, screens.length - 1)
  const screen = screens[idx]
  const answersRef = useRef(answers)
  answersRef.current = answers
  const dirtyRef = useRef(false)
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const quoteTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // ── Autosave (debounced; flushes before advancing screens) ──
  const flushSave = useCallback(async () => {
    if (!dirtyRef.current) return true
    dirtyRef.current = false
    setSaveState('saving')
    const savedAnswers = answersRef.current
    const res = await saveIntake({ intakeId, patch: buildPatch(savedAnswers) })
    if (res.ok && res.data.contactIds) {
      const ids = res.data.contactIds
      const current = answersRef.current
      const contacts = (current.contacts ?? []).map((contact, index) => {
        const saved = savedAnswers.contacts?.[index]
        return saved && saved.entityName === contact.entityName && saved.firstName === contact.firstName && saved.lastName === contact.lastName
          ? { ...contact, contactId: ids.contacts[index] ?? null }
          : contact
      })
      const owners = (current.owners ?? []).map((owner, index) => owner.name === savedAnswers.owners?.[index]?.name
        ? { ...owner, contactId: ids.owners[index] ?? null }
        : owner)
      const next = { ...current, contacts, owners, mainContactId: ids.mainContactId, cpaContactId: ids.cpaContactId, referralContactId: ids.referralContactId }
      answersRef.current = next
      setAnswers(next)
    }
    setSaveState(res.ok ? 'saved' : 'error')
    return res.ok
  }, [intakeId])

  const scheduleSave = useCallback(() => {
    dirtyRef.current = true
    if (saveTimer.current) clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => {
      void flushSave()
    }, SAVE_DEBOUNCE_MS)
  }, [flushSave])

  useEffect(() => {
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current)
      if (quoteTimer.current) clearTimeout(quoteTimer.current)
    }
  }, [])

  // ── Live quote (server-side pricing only, debounced) ──
  const quoteKey = useMemo(
    () =>
      JSON.stringify({
        s: effectiveServiceKeys(answers),
        f: answers.bookkeepingFrequency ?? null,
        p: answers.payrollFrequency ?? null,
        a: allAccounts(answers),
        rx: answers.reconExcludedAccounts ?? [],
        retro: answers.retroExcludedServiceKeys ?? [],
        property: [
          answers.realEstateProperties ?? null,
          answers.propertyCount ?? null,
          answers.propertyTypes ?? [],
          answers.depreciationTracking ?? [],
          answers.industry ?? null,
          answers.qboClassNames ?? [],
          answers.qboLocationNames ?? [],
        ],
        m: answers.merchantAccounts ?? [],
        q: answers.serviceQuantities ?? null,
        d: answers.serviceDiscounts ?? null,
        // J4 (V4): direct per-line price overrides reprice like discounts do.
        pr: answers.servicePrices ?? null,
        n: answers.estimated1099Count ?? null,
        c: answers.customItems ?? [],
        // K6 (D6): the retro bulk discount reprices the cleanup block.
        rd2: answers.retroDiscountPercent ?? null,
        // Specialty report definitions move the quote when priced (C10).
        rd: answers.reportDefinitions ?? [],
        // QBO tier inputs and the retroactive scope move the quote too.
        qb: answers.quickbooksStatus ?? null,
        u: answers.qboUserCount ?? null,
        t: answers.qboSubscriptionTier ?? null,
        sd: answers.bookkeepingStartDate ?? null,
      }),
    [answers],
  )

  // D2: the suggestions follow the industry answer.
  const industryKey = answers.industry ?? ''
  useEffect(() => {
    void listIndustrySuggestionsAction(industryKey === '' ? null : industryKey).then((res) => {
      if (res.ok) setIndustrySuggestions(res.data)
    })
  }, [industryKey])

  useEffect(() => {
    if (quoteTimer.current) clearTimeout(quoteTimer.current)
    quoteTimer.current = setTimeout(() => {
      setQuoteLoading(true)
      const a = answersRef.current
      void getQuote({ ...a, accounts: allAccounts(a), serviceKeys: effectiveServiceKeys(a) }).then((res) => {
        setQuoteLoading(false)
        if (res.ok) setQuote(res.data)
      })
    }, QUOTE_DEBOUNCE_MS)
  }, [quoteKey])

  // ── Navigation ──
  const apply = useCallback(
    (patch: Partial<WizardAnswers>) => {
      const merged = { ...answersRef.current, ...patch }
      // K4 (B7, 09_30 00:06:59): linked contact copies follow the
      // canonical store - edit the primary contact once and the linked
      // owner card shows it too.
      const sync = syncLinkedContactCopies(merged)
      const next = sync ? { ...merged, ...sync } : merged
      answersRef.current = next
      setAnswers(next)
      if (editable) scheduleSave()
    },
    [editable, scheduleSave],
  )

  useEffect(() => {
    void flushSave()
  }, [answers.reviewConfirmations, flushSave])

  // Running notes (the rail): appended into answers like any other field, so
  // the debounced autosave carries them into form_data.runningNotes.
  const addRunningNote = useCallback(
    (text: string) => {
      const entry: IntakeRunningNote = { text, at: new Date().toISOString() }
      apply({ runningNotes: [...(answersRef.current.runningNotes ?? []), entry] })
    },
    [apply],
  )

  const go = useCallback(
    async (dir: 'fwd' | 'back') => {
      if (editable && !(await flushSave())) return
      setDirection(dir)
      setNote(null)
      setScreenIndex((i) =>
        Math.max(0, Math.min(i + (dir === 'fwd' ? 1 : -1), screens.length - 1)),
      )
    },
    [editable, flushSave, screens.length],
  )

  const pickOption = useCallback(
    (questionId: string, value: string) => {
      const q = screen?.kind === 'question' ? findQuestion(screen.chapterId, screen.questionId) : undefined
      if (!q || q.id !== questionId) return
      let patch = q.apply(answersRef.current, value)
      // L1 (C1, 10_06 00:13:55): a no on a note-on-yes card HIDES the note
      // panel, never deletes the stored note - re-picking yes restores it.
      // The note rides the in-card panel (note-on-yes-panel.tsx); Continue
      // enforces the J2 mandatory rule there.
      // I1 custom "Other": re-picking a listed option drops the typed text.
      if (customAllowed(q) && value !== CUSTOM_OTHER_VALUE) {
        const custom = answersRef.current.customAnswers
        if (custom && custom[q.id] != null) {
          const rest = { ...custom }
          delete rest[q.id]
          patch = { ...patch, customAnswers: rest }
        }
      }
      apply(patch)
      // J4 harness (09_30): no advance on any pick - the inline custom input
      // (Other), the yes-no-list editor, and option notes all reveal in
      // place; Continue is the only way forward.
      if (isCustomOtherPick(q, value) || q.type === 'yes-no-list') {
        setNote(null)
        return
      }
      const optionNote = q.options?.find((o) => o.value === value)?.note ?? null
      setNote(optionNote)
    },
    [apply, screen],
  )

  // J2 (E1-E3): the mandatory explanation note rides the in-card panel
  // (L1/C2, 10_06 00:12:26) - no wizard-level overlay state anymore.

  const jumpTo = useCallback(
    (chapterId: string, questionId: string) => {
      const question = findQuestion(chapterId, questionId)
      const targetId = (question ? questionGroupParent(question) : undefined) ?? questionId
      const target = screens.findIndex(
        (s) => s.kind === 'question' && s.chapterId === chapterId && s.questionId === targetId,
      )
      if (target < 0) return
      setDirection(target < idx ? 'back' : 'fwd')
      setNote(null)
      setScreenIndex(target)
    },
    [idx, screens],
  )

  // N3: a chapter-rail jump lands on the chapter's first visible question.
  // Answers ride form_data either way - the autosave flushes before the move
  // (the same guarantee Continue/Back make), and the resume point only ever
  // looks forward for unanswered REQUIRED questions, so jumping can never
  // rewind it past answered ones.
  const jumpToChapter = useCallback(
    (chapterId: string) => {
      const target = screens.findIndex((s) => s.kind === 'question' && s.chapterId === chapterId)
      if (target < 0 || target === idx) return
      setDirection(target < idx ? 'back' : 'fwd')
      setNote(null)
      setScreenIndex(target)
      if (editable) void flushSave()
    },
    [editable, flushSave, idx, screens],
  )

  // Branch changes preserve the current question when possible; when it
  // disappears, Previous/Next lands on the nearest preceding visible card.
  const previousScreensRef = useRef(screens)
  useEffect(() => {
    setScreenIndex((current) => reconcileScreenIndex(previousScreensRef.current, screens, current))
    previousScreensRef.current = screens
  }, [screens])

  // J4 (V1): review edits open the overlay, never the wizard. Closing flushes
  // the autosave so the edit is durable even if the intake is closed next.
  // L1 (G1): walk=true (the section-header Edit) steps through every question
  // in the chapter; row pencils open their single question.
  const openEditor = useCallback((chapterId: string, questionId: string, walk?: boolean) => {
    const q = findQuestion(chapterId, questionId)
    setEditTarget({ chapterId, questionId: (q ? questionGroupParent(q) : undefined) ?? questionId, walk })
  }, [])
  const closeEditor = useCallback(() => {
    setEditTarget(null)
    if (editable) void flushSave()
  }, [editable, flushSave])

  // L4 (G7, 10_06 01:16:53): the reconciliation factor editor - which
  // accounts count. Toggling an account writes reconExcludedAccounts; the
  // debounced re-quote reprices the line live.
  const toggleReconAccount = useCallback(
    (label: string, included: boolean) => {
      const current = answersRef.current.reconExcludedAccounts ?? []
      const fold = label.trim().toLowerCase()
      const next = included
        ? current.filter((n) => n.trim().toLowerCase() !== fold)
        : current.some((n) => n.trim().toLowerCase() === fold)
          ? current
          : [...current, label]
      apply({ reconExcludedAccounts: next })
    },
    [apply],
  )

  // Recurring lines edit the price at the selected calculation cadence.
  // One-time work keeps the legacy whole-project override behavior.
  const changeServicePrice = useCallback(
    (serviceKey: string, dollars: number | null) => {
      const line = quote?.lines.find((candidate) => candidate.service_key === serviceKey)
      const prices = { ...(answersRef.current.servicePrices ?? {}) }
      const discounts = { ...(answersRef.current.serviceDiscounts ?? {}) }
      if (line?.bucket !== 'one_time') {
        const all = { ...(answersRef.current.lineBilling ?? {}) }
        all[serviceKey] = { ...(all[serviceKey] ?? {}), calcUnitPrice: dollars }
        delete prices[serviceKey]
        delete discounts[serviceKey]
        apply({ lineBilling: all, servicePrices: prices, serviceDiscounts: discounts })
        return
      }
      if (dollars == null) {
        delete prices[serviceKey]
        delete discounts[serviceKey]
      } else {
        prices[serviceKey] = dollars
      }
      apply({ servicePrices: prices, serviceDiscounts: discounts })
    },
    [apply, quote],
  )

  // M3 (10_10, 01:03:54): the per-line billing model - calc frequency,
  // billing frequency, and the date selectors. Each write merges into the
  // line's override; the estimate recalcs live client-side.
  const changeLineBilling = useCallback(
    (serviceKey: string, patch: Partial<import('@/shared/lib/line-billing').LineBillingConfig>) => {
      const all = { ...(answersRef.current.lineBilling ?? {}) }
      all[serviceKey] = { ...(all[serviceKey] ?? {}), ...patch }
      apply({ lineBilling: all })
    },
    [apply],
  )

  // ── Progress header ──
  const chapters = useMemo(() => visibleChapters(answers).filter((chapter) => chapter.reviewOnly !== true), [answers])
  const position =
    screen?.kind === 'question' ? questionPosition(answers, screen) : null
  const currentChapterId = screen?.kind === 'question' ? screen.chapterId : null
  const currentChapterIndex = chapters.findIndex((c) => c.id === currentChapterId)

  // K1 (09_30 00:29:54 + 00:01:02): each rail tab's hover dropdown - the
  // chapter's visible questions in walk order for a direct jump ("if there's
  // multiple slides in one of these, a drop down pops up").
  const chapterQuestions = useMemo(() => {
    const map = new Map<string, { questionId: string; title: string }[]>()
    for (const s of screens) {
      if (s.kind !== 'question') continue
      const q = findQuestion(s.chapterId, s.questionId)
      if (!q) continue
      const list = map.get(s.chapterId) ?? []
      list.push({ questionId: s.questionId, title: q.title })
      map.set(s.chapterId, list)
    }
    return map
  }, [screens])

  // N3: landing on a chapter marks it reached (jumpable from the rail);
  // reaching the review screen unlocks every visible chapter - the walk
  // passed them all to get there.
  useEffect(() => {
    setReachedChapters((prev) => {
      if (screen?.kind === 'review') {
        return chapters.every((c) => prev.has(c.id))
          ? prev
          : new Set([...prev, ...chapters.map((c) => c.id)])
      }
      if (screen?.kind === 'question' && !prev.has(screen.chapterId)) {
        const next = new Set(prev)
        next.add(screen.chapterId)
        return next
      }
      return prev
    })
  }, [screen, chapters])

  const reviewStatus =
    liveStatus === 'pending_review'
      ? 'pending_review'
      : liveStatus === 'accepted'
        ? 'accepted'
        : liveStatus === 'completed'
          ? 'completed'
          : liveStatus === 'archived'
            ? 'archived'
            : 'draft'

  // Read-only intake (pending_review / completed / archived): review screen only.
  if (!editable) {
    return (
      <div className="mx-auto max-w-3xl pb-16">
        <ReviewScreen
          intakeId={intakeId}
          answers={answers}
          quote={quote}
          status={reviewStatus}
          canConvert={canConvert}
          managers={managers}
          bookkeepers={bookkeepers}
          clientId={clientId}
          onEdit={jumpTo}
        />
      </div>
    )
  }

  return (
    <div className="pb-24 lg:pb-10">
      <style>{`
        .fi-enter-fwd { animation: fi-slide-fwd 200ms ease-out both; }
        .fi-enter-back { animation: fi-slide-back 200ms ease-out both; }
        @keyframes fi-slide-fwd {
          from { opacity: 0; transform: translateX(24px); }
          to { opacity: 1; transform: none; }
        }
        @keyframes fi-slide-back {
          from { opacity: 0; transform: translateX(-24px); }
          to { opacity: 1; transform: none; }
        }
        @media (prefers-reduced-motion: reduce) {
          .fi-enter-fwd, .fi-enter-back { animation: none; }
        }
      `}</style>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        {/* J3: the routine-scheduler board gets more room than a question card. */}
        <div
          className={cn(
            'mx-auto w-full min-w-0',
            screen?.kind === 'question' && screen.questionId === 'routine-scheduler'
              ? 'max-w-4xl'
              : 'max-w-2xl',
          )}
        >
          {/* Progress header */}
          <div className="mb-5">
            <div className="flex items-center justify-between gap-4">
              <Link
                href="/intake"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
                All intakes
              </Link>
              <span
                className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
                role="status"
                data-testid="save-indicator"
              >
                {saveState === 'saving' && 'Saving…'}
                {saveState === 'saved' && (
                  <>
                    <Check className="h-3 w-3 text-status-on-track" aria-hidden />
                    Saved
                  </>
                )}
                {saveState === 'error' && (
                  <span className="font-medium text-status-overdue">Save failed - trying again on your next change</span>
                )}
              </span>
            </div>

            {/* N3 (meeting #3): the chapter rail doubles as direct section
                navigation. Reached chapters (and the current one) jump
                straight to the chapter's first question without losing
                answers; chapters the walk has not reached stay disabled
                (Continue is the only way forward). The visual meaning is
                unchanged: filled = completed, half = current, empty = upcoming. */}
            <nav aria-label="Intake sections" className="mt-3" data-testid="chapter-rail">
              <ol className="flex gap-1.5">
                {chapters.map((c, i) => {
                  const state =
                    screen?.kind === 'review' || i < currentChapterIndex
                      ? 'done'
                      : i === currentChapterIndex
                        ? 'current'
                        : 'upcoming'
                  const jumpable =
                    screen?.kind === 'review' || reachedChapters.has(c.id) || i === currentChapterIndex
                  const qList = chapterQuestions.get(c.id) ?? []
                  return (
                    <li key={c.id} className="group relative min-w-0 flex-1">
                      <button
                        type="button"
                        disabled={!jumpable}
                        onClick={() => jumpToChapter(c.id)}
                        aria-current={i === currentChapterIndex ? 'step' : undefined}
                        aria-label={
                          state === 'done'
                            ? `${c.label} (completed)`
                            : state === 'current'
                              ? `${c.label} (current)`
                              : jumpable
                                ? c.label
                                : `${c.label} (not reached yet)`
                        }
                        title={jumpable ? `Jump to ${c.label}` : `${c.label} - not reached yet`}
                        data-testid={`chapter-jump-${c.id}`}
                        data-state={state}
                        className="block w-full rounded-sm py-1.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed"
                      >
                        {/* K1: tabs grow on hover so they read as interactive. */}
                        <span
                          className={cn(
                            'block h-1.5 w-full rounded-full transition-all duration-300 group-hover:h-2.5',
                            state === 'done'
                              ? 'bg-firm-brand'
                              : state === 'current'
                                ? 'bg-firm-brand/50'
                                : 'bg-border',
                            jumpable && 'group-hover:bg-firm-brand-strong group-focus-visible:bg-firm-brand-strong',
                          )}
                        />
                      </button>
                      {/* K1 (A4/A2): hover/focus reveals the chapter name and
                          its slides ("Every card should be an option if
                          there's a name for the card") - a direct jump to
                          any reached slide, not just the chapter's first. */}
                      {jumpable && (
                        <div className="pointer-events-none absolute left-1/2 top-full z-30 w-56 -translate-x-1/2 pt-1 opacity-0 transition-opacity duration-150 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100">
                          <div
                            className="overflow-hidden rounded-lg border border-border bg-popover shadow-pop"
                            data-testid={`chapter-menu-${c.id}`}
                          >
                            <p className="border-b border-border px-3 py-2 text-xs font-semibold text-foreground">
                              {c.label}
                            </p>
                            <ul className="max-h-64 overflow-y-auto py-1">
                              {qList.map((item) => (
                                <li key={item.questionId}>
                                  <button
                                    type="button"
                                    onClick={() => jumpTo(c.id, item.questionId)}
                                    data-testid={`chapter-menu-item-${c.id}-${item.questionId}`}
                                    className="block w-full truncate px-3 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:text-foreground focus-visible:outline-none"
                                  >
                                    {item.title}
                                  </button>
                                </li>
                              ))}
                            </ul>
                          </div>
                        </div>
                      )}
                    </li>
                  )
                })}
              </ol>
            </nav>
            {position && (
              <p className="mt-2 text-xs text-muted-foreground" data-testid="progress-label">
                {position.chapterLabel}, {position.index} of {position.count}
              </p>
            )}
          </div>

          {/* Screen: one question or grouped flow per card on the cool-gray canvas
              (DESIGN-FRESHBOOKS §5 - carded steps). */}
          {screen?.kind === 'question' ? (
            <div
              key={`${screen.chapterId}.${screen.questionId}`}
              className={direction === 'fwd' ? 'fi-enter-fwd' : 'fi-enter-back'}
              data-testid="question-screen"
              data-question={screen.questionId}
            >
              {(() => {
                const q = findQuestion(screen.chapterId, screen.questionId)
                const chapter = findChapter(screen.chapterId)
                if (!q || !chapter) return null
                return (
                  <div className="rounded-xl border border-border bg-card p-6 shadow-card sm:p-8">
                    <QuestionHero q={q} answers={answers} />
                    <div className="mt-5">
                      <IntakeNavigationProvider onPrevious={idx > 0 ? () => go('back') : null}>
                        <QuestionScreen
                          key={`${screen.chapterId}.${screen.questionId}`}
                          q={q}
                          answers={answers}
                          onApply={apply}
                          onAdvance={() => go('fwd')}
                          onPickOption={(v) => pickOption(q.id, v)}
                          institutions={institutions}
                          onAddInstitution={addInstitution}
                          payrollProviders={payrollProviders}
                          onAddPayrollProvider={addPayrollProvider}
                          merchantProcessors={merchantProcessors}
                          onAddMerchantProcessor={addMerchantProcessor}
                          contactSearch={contactSearch}
                          optionLists={optionLists}
                          onAddOptionListValue={addOptionListValue}
                          servicesCatalog={servicesCatalog}
                          industrySuggestions={industrySuggestions}
                          onJumpTo={jumpTo}
                          onTagIndustry={tagIndustry}
                          intakeId={intakeId}
                          vendorCatalog={vendorCatalog}
                          sopTemplates={sopTemplates}
                          onAddVendor={addVendor}
                          onRenameVendor={renameVendor}
                          onVendorDefaults={saveVendorDefaults}
                          reportCatalog={reportCatalog}
                          onAddReportType={addReportType}
                          onRenameReportType={renameReportType}
                        />
                      </IntakeNavigationProvider>
                    </div>
                    {note && (
                      <p className="mt-4 rounded-lg border border-border bg-muted px-3.5 py-2.5 text-sm text-muted-foreground" role="note">
                        {note}
                      </p>
                    )}
                  </div>
                )
              })()}
            </div>
          ) : (
            <div key="review" className={direction === 'fwd' ? 'fi-enter-fwd' : 'fi-enter-back'}>
              <h1 className="mb-5 font-display text-2xl font-semibold tracking-tight text-foreground">
                Review and submit
              </h1>
              <ReviewScreen
                intakeId={intakeId}
                answers={answers}
                quote={quote}
                status="draft"
                canConvert={canConvert}
                managers={managers}
                bookkeepers={bookkeepers}
                clientId={clientId}
                onEdit={openEditor}
                onPriceChange={changeServicePrice}
                onToggleReconAccount={toggleReconAccount}
                onLineBilling={changeLineBilling}
                onRetroDiscountChange={(percent) => apply({ retroDiscountPercent: percent })}
                onRetroBillingChange={(frequency) => apply({ retroBillingFrequency: frequency })}
                onCustomWork={apply}
                customTaskCatalog={optionLists.custom_task_templates ?? []}
                onAddCustomTaskTitle={(name) => void addOptionListValue('custom_task_templates', name)}
                acceptedEstimateSnapshot={acceptedEstimateSnapshot}
                agreementTemplate={agreementTemplate}
              />
            </div>
          )}

          {screen?.kind === 'review' && (
            <button
              type="button"
              onClick={() => go('back')}
              data-testid="back-link"
              className="mt-6 inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden />
              Back to questions
            </button>
          )}
        </div>

        {/* October 28: the live-estimate rail is gone. Running notes remain
            sticky so notes stay available through the final review. */}
        <div
          className="space-y-4 lg:sticky lg:top-6 lg:max-h-[calc(100vh-3rem)] lg:overflow-y-auto"
          data-testid="wizard-rail"
        >
          <NotesRail notes={answers.runningNotes ?? []} onAdd={addRunningNote} />
        </div>
      </div>

      {/* J4 (V1): the review screen's edit overlay - the question's hero
          card in a dialog, writing through the same apply/autosave path. */}
      <EditQuestionDialog
        target={editTarget}
        answers={answers}
        onApply={apply}
        onClose={closeEditor}
        institutions={institutions}
        onAddInstitution={addInstitution}
        payrollProviders={payrollProviders}
        onAddPayrollProvider={addPayrollProvider}
        merchantProcessors={merchantProcessors}
        onAddMerchantProcessor={addMerchantProcessor}
        contactSearch={contactSearch}
        optionLists={optionLists}
        onAddOptionListValue={addOptionListValue}
        intakeId={intakeId}
        vendorCatalog={vendorCatalog}
        sopTemplates={sopTemplates}
        onAddVendor={addVendor}
        onRenameVendor={renameVendor}
        onVendorDefaults={saveVendorDefaults}
        reportCatalog={reportCatalog}
        onAddReportType={addReportType}
        onRenameReportType={renameReportType}
      />
    </div>
  )
}
