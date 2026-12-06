'use client'

import { useState } from 'react'
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  closestCenter,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
  type Modifier,
} from '@dnd-kit/core'
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS, getEventCoordinates } from '@dnd-kit/utilities'
import { ArrowDown, ArrowUp, ChevronDown, GripVertical, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { NativeSelect } from '@/components/ui/native-select'
import {
  ROUTINE_BUCKET_LABELS,
  ROUTINE_BUCKETS,
  ROUTINE_WEEKDAYS,
  formatFiscalYearEnd,
  moveRoutineTask,
  parseFiscalYearEnd,
  resolveRoutineEntries,
  routineBucketOrder,
  routineEntrySummary,
  type RoutineBucket,
  type RoutineSchedule,
  type RoutineScheduleEntry,
  type RoutineTaskDef,
} from '@/shared/lib/routine-schedule'
import { cn } from '@/shared/lib/utils'

import { inputCls } from './account-screens'
import { RoutineCalendar } from './routine-calendar'
import { closeTierDay, deriveRoutineTasks, findQuestion, removeRoutineTaskSync, type QuestionDef, type WizardAnswers } from './registry'
import { CardNavigation } from './navigation'
import { ConfirmDeleteDialog } from './confirm-delete-dialog'

/**
 * J3 (meeting #3, R1-R5, 00:39:26-00:54:05): the "Routine order and
 * frequency" screen - the intake's final content screen. Five cadence
 * buckets; every card is a recurring task the engagement seeds at
 * conversion. Drag-and-drop reorders within a bucket and moves between
 * buckets (@dnd-kit); the same moves are available from the keyboard via
 * each card's up/down buttons and bucket picker. Schedule controls are
 * bucket-specific (R4): daily = weekday multi-select, weekly = weekday +
 * every-N-weeks, monthly = day of month (default = the close tier day),
 * quarterly = days after the calendar-quarter end, annual = calendar vs
 * fiscal year-end + days following (R5: due dates settle during intake).
 *
 * The persisted truth is form_data.routineSchedule; every edit commits
 * through the wizard's apply path so autosave and resume behave like any
 * other screen. The visible list always derives from the current answers -
 * stored entries for tasks the answers no longer produce are dropped on the
 * next commit.
 */

// ── Small controlled inputs ───────────────────────────────────────────────

/** Number entry with a local typing buffer; only in-range integers commit. */
function ScheduleNumberInput({
  label,
  value,
  min,
  max,
  onCommit,
  testid,
}: {
  label: string
  value: number
  min: number
  max: number
  onCommit: (n: number) => void
  testid?: string
}) {
  const [text, setText] = useState(String(value))
  const [focused, setFocused] = useState(false)
  return (
    <input
      aria-label={label}
      data-testid={testid}
      className={cn(inputCls, 'tnum h-9 w-20 px-2')}
      type="number"
      inputMode="numeric"
      min={min}
      max={max}
      value={focused ? text : String(value)}
      onFocus={() => {
        setText(String(value))
        setFocused(true)
      }}
      onBlur={() => setFocused(false)}
      onChange={(e) => {
        setText(e.target.value)
        const n = Number(e.target.value)
        if (Number.isInteger(n) && n >= min && n <= max) onCommit(n)
      }}
    />
  )
}

/** Fiscal year-end as MM/DD text (stored canonical "MM-DD"). */
function FiscalYearEndInput({
  value,
  onCommit,
  testid,
}: {
  value: string | null | undefined
  onCommit: (mmdd: string | null) => void
  testid?: string
}) {
  const parsed = parseFiscalYearEnd(value)
  const [text, setText] = useState(parsed ? `${String(parsed.month).padStart(2, '0')}/${String(parsed.day).padStart(2, '0')}` : '')
  const [invalid, setInvalid] = useState(false)
  return (
    <span className="inline-flex flex-col gap-1">
      <input
        aria-label="Fiscal year-end (MM/DD)"
        data-testid={testid}
        aria-invalid={invalid}
        className={cn(inputCls, 'tnum h-9 w-24 px-2')}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        placeholder="06/30"
        value={text}
        onChange={(e) => {
          const digits = e.target.value.replace(/\D/g, '').slice(0, 4)
          const masked = digits.length > 2 ? `${digits.slice(0, 2)}/${digits.slice(2)}` : digits
          setText(masked)
          if (digits.length < 4) {
            setInvalid(false)
            onCommit(null)
            return
          }
          const candidate = `${digits.slice(0, 2)}-${digits.slice(2)}`
          const ok = parseFiscalYearEnd(candidate) != null
          setInvalid(!ok)
          onCommit(ok ? candidate : null)
        }}
      />
      {invalid && (
        <span className="text-xs font-medium text-status-overdue" role="alert">
          Use a real date as MM/DD.
        </span>
      )}
    </span>
  )
}

// ── Weekday chips ─────────────────────────────────────────────────────────

/** Sunday-first weekday chips (R4); multi (daily) or single-pick (weekly). */
function WeekdayChips({
  label,
  selected,
  single,
  onChange,
  testidPrefix,
}: {
  label: string
  selected: number[]
  single: boolean
  onChange: (days: number[]) => void
  testidPrefix: string
}) {
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label={label}>
      {ROUTINE_WEEKDAYS.map((d) => {
        const on = selected.includes(d.value)
        return (
          <button
            key={d.value}
            type="button"
            aria-pressed={on}
            data-testid={`${testidPrefix}-${d.value}`}
            data-selected={on || undefined}
            onClick={() => {
              if (single) {
                onChange([d.value])
              } else {
                onChange(
                  on ? selected.filter((v) => v !== d.value) : [...selected, d.value].sort((a, b) => a - b),
                )
              }
            }}
            className={cn(
              'h-8 min-w-11 rounded-md border px-2 text-xs font-semibold transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
              on
                ? 'border-firm-brand bg-accent text-accent-foreground'
                : 'border-border bg-card text-muted-foreground hover:border-firm-brand/60 hover:text-foreground',
            )}
          >
            {d.short}
          </button>
        )
      })}
    </div>
  )
}

// ── Per-bucket schedule controls ──────────────────────────────────────────

function ScheduleControls({
  task,
  entry,
  tierDay,
  onPatch,
}: {
  task: RoutineTaskDef
  entry: RoutineScheduleEntry
  tierDay?: number
  onPatch: (patch: Partial<RoutineScheduleEntry>) => void
}) {
  if (entry.keepSourceSchedule) {
    return (
      <p className="text-xs text-muted-foreground" role="note" data-testid={`keep-schedule-${task.key}`}>
        Runs on its own {entry.bucket === 'annual' ? 'twice-a-year or anchored' : 'anchored'} cadence
        {task.detail ? ` (${task.detail})` : ''} - move it to another bucket to set a new schedule.
      </p>
    )
  }
  switch (entry.bucket) {
    case 'daily':
      return (
        <WeekdayChips
          label={`Days of the week for ${task.title}`}
          selected={entry.weekdays ?? []}
          single={false}
          onChange={(days) => onPatch({ weekdays: days })}
          testidPrefix={`weekday-${task.key}`}
        />
      )
    case 'weekly':
      return (
        <div className="space-y-2.5">
          <WeekdayChips
            label={`Weekday for ${task.title}`}
            selected={entry.weekdays ?? []}
            single
            onChange={(days) => onPatch({ weekdays: days })}
            testidPrefix={`weekday-${task.key}`}
          />
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <span>every</span>
            <ScheduleNumberInput
              label={`Every N weeks for ${task.title}`}
              value={entry.everyNWeeks ?? 1}
              min={1}
              max={8}
              onCommit={(n) => onPatch({ everyNWeeks: n })}
              testid={`every-n-weeks-${task.key}`}
            />
            <span>{(entry.everyNWeeks ?? 1) === 1 ? 'week' : 'weeks'}</span>
          </div>
        </div>
      )
    case 'monthly': {
      if (entry.daysAfterPeriodEnd != null) {
        const days = entry.daysAfterPeriodEnd
        return (
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <ScheduleNumberInput
              label={`Days after the month ends for ${task.title}`}
              value={days}
              min={1}
              max={365}
              onCommit={(n) => onPatch({ daysAfterPeriodEnd: n })}
              testid={`days-after-${task.key}`}
            />
            <span>days after the month ends</span>
            {days === tierDay && (
              <span className="rounded bg-accent px-2 py-1 text-xs font-medium text-accent-foreground" data-testid={`close-target-${task.key}`}>
                Close target: {tierDay} days after period end
              </span>
            )}
          </div>
        )
      }
      const selectedDay = entry.dayOfMonth ?? tierDay ?? 15
      return (
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <span>Day</span>
          <NativeSelect
            aria-label={`Day of the month for ${task.title}`}
            data-testid={`day-of-month-${task.key}`}
            optionOrder="source"
            className={cn('h-9', selectedDay === tierDay && 'border-firm-brand bg-accent text-accent-foreground')}
            value={selectedDay}
            onChange={(event) => onPatch({ dayOfMonth: Number(event.target.value) })}
          >
            {Array.from({ length: 31 }, (_, index) => index + 1).map((day) => (
              <option
                key={day}
                value={day}
                data-close-target={day === tierDay || undefined}
                className={day === tierDay ? 'bg-accent text-accent-foreground' : undefined}
              >
                {day}{day === tierDay ? ' — close target' : ''}
              </option>
            ))}
            <option value={0}>End of month</option>
          </NativeSelect>
          {tierDay != null && (
            <span className="rounded bg-accent px-2 py-1 text-xs font-medium text-accent-foreground" data-testid={`close-target-${task.key}`}>
              Close target: {tierDay}
            </span>
          )}
        </div>
      )
    }
    case 'quarterly':
      return (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <ScheduleNumberInput
            label={`Days after the quarter ends for ${task.title}`}
            value={entry.daysAfterPeriodEnd ?? 15}
            min={1}
            max={365}
            onCommit={(n) => onPatch({ daysAfterPeriodEnd: n })}
            testid={`days-after-${task.key}`}
          />
          <span>days after the calendar quarter ends</span>
        </div>
      )
    case 'annual': {
      const fiscal = parseFiscalYearEnd(entry.fiscalYearEnd)
      return (
        <div className="space-y-2.5">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={`Year-end basis for ${task.title}`}>
            {[
              { value: 'calendar', label: 'Calendar year-end (Dec 31)' },
              { value: 'fiscal', label: 'Fiscal year-end' },
            ].map((o) => {
              const on = o.value === 'fiscal' ? fiscal != null : fiscal == null
              return (
                <button
                  key={o.value}
                  type="button"
                  aria-pressed={on}
                  data-testid={`yearend-${o.value}-${task.key}`}
                  data-selected={on || undefined}
                  onClick={() =>
                    onPatch({
                      // Switching to fiscal starts at the common June 30.
                      fiscalYearEnd: o.value === 'fiscal' ? formatFiscalYearEnd(6, 30) : null,
                    })
                  }
                  className={cn(
                    'rounded-full border px-3 py-1.5 text-xs font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                    on
                      ? 'border-firm-brand bg-accent text-accent-foreground'
                      : 'border-border bg-card text-foreground hover:border-firm-brand/60 hover:bg-accent/50',
                  )}
                >
                  {o.label}
                </button>
              )
            })}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            {fiscal != null && (
              <FiscalYearEndInput
                value={entry.fiscalYearEnd}
                onCommit={(mmdd) => onPatch({ fiscalYearEnd: mmdd })}
                testid={`fiscal-yearend-${task.key}`}
              />
            )}
            <ScheduleNumberInput
              label={`Days after the year end for ${task.title}`}
              value={entry.daysAfterPeriodEnd ?? 15}
              min={1}
              max={365}
              onCommit={(n) => onPatch({ daysAfterPeriodEnd: n })}
              testid={`days-after-${task.key}`}
            />
            <span>days after the {fiscal ? 'fiscal' : 'calendar'} year ends</span>
          </div>
        </div>
      )
    }
  }
}

// ── The task card ─────────────────────────────────────────────────────────

/** L2 (H5): the drop-down naming the hero card that qualified this task. */
function QualifierDropDown({
  taskKey,
  answers,
  onJumpTo,
}: {
  taskKey: string
  answers: WizardAnswers
  onJumpTo?: (chapterId: string, questionId: string) => void
}) {
  const qualifier = qualifierFor(taskKey)
  if (qualifier === 'standard') {
    return (
      <p className="mt-1.5 rounded-lg border border-dashed border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground" data-testid={`qualifier-${taskKey}`}>
        Included in every bookkeeping engagement - it is a standard, not an answer.
      </p>
    )
  }
  const question = findQuestion(qualifier.chapterId, qualifier.questionId)
  if (!question) return null
  const help = typeof question.help === 'function' ? question.help(answers) : question.help
  return (
    <div className="mt-1.5 rounded-lg border border-firm-brand/40 bg-accent/30 px-3 py-2" data-testid={`qualifier-${taskKey}`}>
      <p className="text-xs font-semibold text-foreground">{question.title}</p>
      {help && <p className="mt-0.5 text-[11px] text-muted-foreground">{help}</p>}
      {onJumpTo && (
        <button
          type="button"
          data-testid={`qualifier-jump-${taskKey}`}
          onClick={() => onJumpTo(qualifier.chapterId, qualifier.questionId)}
          className="mt-1.5 text-xs font-medium text-firm-brand-strong transition-colors hover:text-firm-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          Go to the card →
        </button>
      )}
    </div>
  )
}

function RoutineTaskCard({
  task,
  entry,
  index,
  bucketKeys,
  dragging,
  controlsOpen,
  removable,
  qualifierOpen,
  answers,
  onToggleControls,
  onMove,
  onRemove,
  onPatch,
  onToggleQualifier,
  onJumpTo,
}: {
  task: RoutineTaskDef
  entry: RoutineScheduleEntry
  index: number
  bucketKeys: string[]
  dragging: boolean
  controlsOpen: boolean
  /** Only the four standard routines un-seed from here (B21 exclusions). */
  removable: boolean
  /** L2 (H5): the qualifier drop-down state + the wizard's chapter jump. */
  qualifierOpen: boolean
  answers: WizardAnswers
  onToggleControls: () => void
  onMove: (bucket: RoutineBucket, index: number) => void
  onRemove: () => void
  onPatch: (patch: Partial<RoutineScheduleEntry>) => void
  onToggleQualifier: () => void
  onJumpTo?: (chapterId: string, questionId: string) => void
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: task.key,
  })
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      data-testid={`routine-card-${task.key}`}
      data-bucket={entry.bucket}
      className={cn(
        'rounded-xl border border-border bg-card px-3.5 py-3 shadow-card transition-opacity',
        (isDragging || dragging) && 'opacity-60',
      )}
    >
      <div className="flex items-start gap-2">
        {/* The drag handle; the same moves are on the buttons beside it. */}
        <button
          type="button"
          aria-label={`Drag ${task.title} to reorder or move`}
          className="mt-0.5 cursor-grab touch-none rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring active:cursor-grabbing"
          {...attributes}
          {...listeners}
        >
          <GripVertical className="h-4 w-4" aria-hidden />
        </button>
        <div className="min-w-0 flex-1">
          {/* L2 (H5, 10_06 00:43:56): the title opens the qualifier
              drop-down - "it should just drop down… the same hero card that
              qualified record bills." */}
          <button
            type="button"
            aria-expanded={qualifierOpen}
            data-testid={`qualifier-toggle-${task.key}`}
            onClick={onToggleQualifier}
            className="rounded text-left text-sm font-medium text-foreground transition-colors hover:text-firm-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {task.title}
          </button>
          {qualifierOpen && <QualifierDropDown taskKey={task.key} answers={answers} onJumpTo={onJumpTo} />}
          {/* K1 (E7, 09_30 00:57:44): full descriptions - "all of those are
              cut off and truncated... we need to be able to see what those
              are" for the team AND onboarding clients. */}
          <p className="mt-0.5 text-xs" data-testid={`schedule-summary-${task.key}`}>
            <span className="font-medium text-firm-brand-strong">
              {entry.keepSourceSchedule
                ? `${task.detail ?? ROUTINE_BUCKET_LABELS[entry.bucket]} cadence`
                : routineEntrySummary(entry)}
            </span>
            <span className="text-muted-foreground">
              {' '}
              · {task.assignee === 'manager' ? 'Manager' : 'Bookkeeper'}
              {task.detail && !entry.keepSourceSchedule ? ` · ${task.detail}` : ''}
            </span>
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            aria-label={`Move ${task.title} up`}
            disabled={index === 0}
            onClick={() => onMove(entry.bucket, index - 1)}
            data-testid={`move-up-${task.key}`}
            className="rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"
          >
            <ArrowUp className="h-3.5 w-3.5" aria-hidden />
          </button>
          <button
            type="button"
            aria-label={`Move ${task.title} down`}
            disabled={index === bucketKeys.length - 1}
            onClick={() => onMove(entry.bucket, index + 1)}
            data-testid={`move-down-${task.key}`}
            className="rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"
          >
            <ArrowDown className="h-3.5 w-3.5" aria-hidden />
          </button>
          <NativeSelect
            aria-label={`Move ${task.title} to another bucket`}
            data-testid={`move-bucket-${task.key}`}
            className="h-8 px-1.5 text-xs"
            value={entry.bucket}
            onChange={(e) => onMove(e.target.value as RoutineBucket, Number.MAX_SAFE_INTEGER)}
          >
            {ROUTINE_BUCKETS.map((b) => (
              <option key={b} value={b}>
                {ROUTINE_BUCKET_LABELS[b]}
              </option>
            ))}
          </NativeSelect>
          <button
            type="button"
            aria-label={`${controlsOpen ? 'Close' : 'Set'} the schedule for ${task.title}`}
            aria-expanded={controlsOpen}
            data-testid={`schedule-toggle-${task.key}`}
            onClick={onToggleControls}
            className={cn(
              'rounded p-1.5 transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
              controlsOpen ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <ChevronDown
              className={cn('h-3.5 w-3.5 transition-transform', controlsOpen && 'rotate-180')}
              aria-hidden
            />
          </button>
          {removable && (
            <button
              type="button"
              aria-label={`Remove ${task.title} from the schedule`}
              data-testid={`remove-${task.key}`}
              onClick={onRemove}
              className="rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-status-overdue focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          )}
        </div>
      </div>
      {controlsOpen && (
        <div
          // Remount on a bucket move so buffered inputs never show stale text.
          key={entry.bucket}
          className="mt-3 rounded-lg border border-border bg-muted/40 px-3.5 py-3"
          data-testid={`schedule-controls-${task.key}`}
        >
          <ScheduleControls task={task} entry={entry} tierDay={closeTierDay(answers)} onPatch={onPatch} />
        </div>
      )}
    </li>
  )
}

// ── The screen ────────────────────────────────────────────────────────────

/**
 * K1 (E2, 09_30 00:51:38): the drag overlay tracks the pointer grab point -
 * "when you click and drag to drop it, the category drops significantly far
 * from the right side of the mouse pointer." dnd-kit anchors DragOverlay to
 * the dragged CARD's rect; because these cards are full-width, the clone
 * floated wide of the cursor. This modifier shifts the overlay so its
 * top-left sits a small margin up-left of the cursor (where the handle is),
 * and the overlay content is width-locked to the source card, so the card
 * visually follows the pointer 1:1 no matter where it was grabbed.
 */
export const OVERLAY_CURSOR_MARGIN_X = 20
export const OVERLAY_CURSOR_MARGIN_Y = 12

/**
 * L2 (H5, 10_06 00:43:56-00:44:37): "it should just drop down… it should be
 * the same hero card that qualified record bills." Every scheduled task
 * links back to the question whose answer qualified it; standards explain
 * themselves instead (they are in every bookkeeping engagement).
 */
export type TaskQualifier = { chapterId: string; questionId: string } | 'standard'

const TASK_QUALIFIER_STATIC: Record<string, TaskQualifier> = {
  categorize_transactions: 'standard',
  reconcile_accounts: 'standard',
  client_questions: 'standard',
  send_reports: 'standard',
  'eoy-tax-checklist': 'standard',
  'merchant-reconciliation': { chapterId: 'income', questionId: 'merchants' },
  'payroll-handling': { chapterId: 'income', questionId: 'payroll-services' },
  'record-bills': { chapterId: 'reporting', questionId: 'record-bills' },
  'pay-bills': { chapterId: 'reporting', questionId: 'pay-bills' },
  'record-deposits': { chapterId: 'income', questionId: 'record-deposits' },
  'deposits-non-business': { chapterId: 'income', questionId: 'deposits-non-business' },
  'personal-on-business': { chapterId: 'income', questionId: 'personal-on-business' },
  'personal-card': { chapterId: 'income', questionId: 'personal-card' },
  '1099-collection': { chapterId: 'reporting', questionId: 'ten99-services' },
  '1099-management': { chapterId: 'reporting', questionId: 'ten99-services' },
}

export function qualifierFor(key: string): TaskQualifier {
  const known = TASK_QUALIFIER_STATIC[key]
  if (known) return known
  if (key.startsWith('specialty:')) return { chapterId: 'reporting', questionId: 'reports' }
  if (key.startsWith('custom:')) return { chapterId: 'services', questionId: 'services' }
  return 'standard'
}

export function routineCollisionDetection(args: Parameters<typeof pointerWithin>[0]) {
  const collisions = pointerWithin(args)
  return collisions.length > 0 ? collisions : closestCenter(args)
}

export const snapOverlayToCursor: Modifier = ({ activatorEvent, draggingNodeRect, transform }) => {
  if (!draggingNodeRect || !activatorEvent) return transform
  const start = getEventCoordinates(activatorEvent)
  if (!start) return transform
  const grabOffsetX = start.x - draggingNodeRect.left
  const grabOffsetY = start.y - draggingNodeRect.top
  return {
    ...transform,
    x: transform.x + grabOffsetX - OVERLAY_CURSOR_MARGIN_X,
    y: transform.y + grabOffsetY - OVERLAY_CURSOR_MARGIN_Y,
    scaleX: 1,
    scaleY: 1,
  }
}

export function RoutineSchedulerScreen({
  q,
  answers,
  onApply,
  onAdvance,
  onJumpTo,
}: {
  q: QuestionDef
  answers: WizardAnswers
  onApply: (patch: Partial<WizardAnswers>) => void
  onAdvance: () => void
  /** L2 (H5): the wizard's chapter-rail jump for the qualifier drop-down. */
  onJumpTo?: (chapterId: string, questionId: string) => void
}) {
  const tierDay = closeTierDay(answers)
  const tasks = deriveRoutineTasks(answers)
  const entries = resolveRoutineEntries(tasks, answers.routineSchedule)
  const order = routineBucketOrder(tasks, entries)
  const [activeKey, setActiveKey] = useState<string | null>(null)
  const [overlayWidth, setOverlayWidth] = useState<number | null>(null)
  const [openControls, setOpenControls] = useState<Record<string, boolean>>({})
  const [openQualifiers, setOpenQualifiers] = useState<Record<string, boolean>>({})
  const [error, setError] = useState<string | null>(null)
  // L1 (H2/H3/H4): the pending schedule deletion - every X confirms first,
  // and the removal writes back to the answers (two-way sync, 00:42:51).
  const [pendingDelete, setPendingDelete] = useState<{ key: string; title: string } | null>(null)

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }))

  const commit = (next: RoutineSchedule) => onApply(q.apply(answers, next))

  const move = (key: string, bucket: RoutineBucket, index: number) => {
    setError(null)
    commit(moveRoutineTask(entries, key, bucket, index, tierDay))
  }

  const patchEntry = (key: string, patch: Partial<RoutineScheduleEntry>) => {
    const current = entries[key]
    if (!current) return
    const customizesDate = patch.followClose !== true && (
      Object.prototype.hasOwnProperty.call(patch, 'dayOfMonth') ||
      Object.prototype.hasOwnProperty.call(patch, 'daysAfterPeriodEnd')
    )
    const nextPatch = customizesDate ? { ...patch, followClose: false } : patch
    commit({ ...entries, [key]: { ...current, ...nextPatch } })
  }

  const removeTask = (key: string) => {
    // L1 (H2, 10_06 00:42:51): removal syncs BACK to the answers - derived
    // cards un-tick their qualifying answer (services screen + estimate
    // follow), standard routines persist as exclusions. The schedule entry
    // always drops here.
    const next = { ...entries }
    delete next[key]
    onApply({
      ...q.apply(answers, next),
      ...removeRoutineTaskSync(key, answers),
    })
  }

  /** L1 (H3, 00:41:21): every card is X-able, but never silently - "if one
   *  could be Xed, all of them could be Xed... it would give the same
   *  warning." The dialog names the consequence before Delete arms. */
  const askRemove = (key: string, title: string) => setPendingDelete({ key, title })

  const onDragStart = (e: DragStartEvent) => {
    setActiveKey(String(e.active.id))
    setOverlayWidth(e.active.rect.current.initial?.width ?? null)
  }

  const onDragEnd = (e: DragEndEvent) => {
    setActiveKey(null)
    setOverlayWidth(null)
    const key = String(e.active.id)
    const over = e.over
    if (!over || !entries[key]) return
    const overId = String(over.id)
    if (overId.startsWith('bucket:')) {
      // Dropped on a bucket's empty area: append to it (no-op when same).
      const bucket = overId.slice('bucket:'.length) as RoutineBucket
      if (entries[key].bucket !== bucket) move(key, bucket, order[bucket].length)
      return
    }
    if (overId === key || !entries[overId]) return
    const targetBucket = entries[overId].bucket
    const overIndex = order[targetBucket].indexOf(overId)
    // moveRoutineTask removes the card before splicing, which is exactly
    // arrayMove(from, overIndex) for same-bucket drops and "insert before
    // the target card" for cross-bucket drops.
    if (entries[key].bucket === targetBucket && order[targetBucket].indexOf(key) === overIndex) return
    move(key, targetBucket, overIndex)
  }

  const finish = () => {
    for (const t of tasks) {
      const entry = entries[t.key]
      if (!entry || entry.keepSourceSchedule) continue
      if ((entry.bucket === 'daily' || entry.bucket === 'weekly') && (entry.weekdays ?? []).length === 0) {
        setError(`Pick at least one day of the week for "${t.title}".`)
        return
      }
    }
    setError(null)
    commit(entries)
    onAdvance()
  }

  const activeTask = activeKey ? (tasks.find((t) => t.key === activeKey) ?? null) : null

  return (
    <div className="space-y-4" data-testid="routine-scheduler">
      <DndContext
        sensors={sensors}
        collisionDetection={routineCollisionDetection}
        autoScroll
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
      >
        {/* Buckets stack full-width: the per-card controls need the room.
            M2 (B6, 10_10 00:31:43-00:32:56): ONE scrollbar - the page's.
            The L1 inner container made two ("the scroll thing is still
            bugged") and let the wheel scroll the un-registered outer page
            mid-drag, separating the card from the cursor. On the document
            scroller, dnd-kit's autoScroll AND wheel scrolls both update the
            drag overlay, so the card stays glued to the pointer. */}
        <div className="space-y-3" data-testid="routine-bucket-scroll">
          {ROUTINE_BUCKETS.map((bucket) => (
            <BucketSection
              key={bucket}
              bucket={bucket}
              tasks={tasks}
              entries={entries}
              keys={order[bucket]}
              activeKey={activeKey}
              openControls={openControls}
              onToggleControls={(key) => setOpenControls((o) => ({ ...o, [key]: !o[key] }))}
              openQualifiers={openQualifiers}
              onToggleQualifier={(key) => setOpenQualifiers((o) => ({ ...o, [key]: !o[key] }))}
              answers={answers}
              onMove={move}
              onRemove={(key) => {
                const task = tasks.find((t) => t.key === key)
                askRemove(key, task?.title ?? key)
              }}
              onPatch={patchEntry}
              onJumpTo={onJumpTo}
            />
          ))}
        </div>
        <DragOverlay modifiers={[snapOverlayToCursor]}>
          {activeTask ? (
            /* K1 (E2): width-locked to the source card so the clone reads as
               the same card, positioned by snapOverlayToCursor. */
            <div
              className="rounded-xl border border-firm-brand bg-card px-3.5 py-3 shadow-pop"
              style={overlayWidth ? { width: overlayWidth } : undefined}
              data-testid="routine-drag-overlay"
            >
              <div className="flex items-start gap-2">
                <GripVertical className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground">{activeTask.title}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {ROUTINE_BUCKET_LABELS[entries[activeTask.key]?.bucket ?? 'monthly']}
                  </p>
                </div>
              </div>
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>

      {error && (
        <p className="text-sm font-medium text-status-overdue" role="alert">
          {error}
        </p>
      )}

      {/* K5 (E1, 09_30 00:50:15): the workload-vs-price calendar visual. */}
      <RoutineCalendar tasks={tasks} entries={entries} />

      <CardNavigation onClick={finish} data-testid="continue">
        Continue
      </CardNavigation>

      {/* L1 (H3/H4): every X on this board confirms before anything removes. */}
      <ConfirmDeleteDialog
        open={pendingDelete != null}
        itemName={pendingDelete?.title ?? ''}
        consequence={
          pendingDelete
            ? `This removes "${pendingDelete.title}" from the schedule, un-ticks it in the services answers, and reprices the estimate.`
            : undefined
        }
        confirmLabel="Remove"
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          if (pendingDelete) removeTask(pendingDelete.key)
          setPendingDelete(null)
        }}
      />
    </div>
  )
}

function BucketSection({
  bucket,
  tasks,
  entries,
  keys,
  activeKey,
  openControls,
  openQualifiers,
  answers,
  onToggleControls,
  onToggleQualifier,
  onMove,
  onRemove,
  onPatch,
  onJumpTo,
}: {
  bucket: RoutineBucket
  tasks: RoutineTaskDef[]
  entries: RoutineSchedule
  keys: string[]
  activeKey: string | null
  openControls: Record<string, boolean>
  openQualifiers: Record<string, boolean>
  answers: WizardAnswers
  onToggleControls: (key: string) => void
  onToggleQualifier: (key: string) => void
  onMove: (key: string, bucket: RoutineBucket, index: number) => void
  onRemove: (key: string) => void
  onPatch: (key: string, patch: Partial<RoutineScheduleEntry>) => void
  onJumpTo?: (chapterId: string, questionId: string) => void
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `bucket:${bucket}` })
  const byKey = new Map(tasks.map((t) => [t.key, t]))
  return (
    <section
      data-testid={`bucket-${bucket}`}
      aria-label={`${ROUTINE_BUCKET_LABELS[bucket]} bucket`}
      className={cn(
        'rounded-xl border border-border bg-muted/30 p-3 transition-colors',
        isOver && 'border-firm-brand/60 bg-accent/40',
      )}
    >
      <h2 className="flex items-baseline justify-between gap-2 px-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        {ROUTINE_BUCKET_LABELS[bucket]}
        <span className="font-normal normal-case tracking-normal" data-testid={`bucket-count-${bucket}`}>
          {keys.length === 0 ? 'empty' : `${keys.length} task${keys.length === 1 ? '' : 's'}`}
        </span>
      </h2>
      <SortableContext items={keys} strategy={verticalListSortingStrategy}>
        <ul ref={setNodeRef} className="mt-2 min-h-10 space-y-2" aria-label={`${ROUTINE_BUCKET_LABELS[bucket]} tasks`}>
          {keys.map((key, index) => {
            const task = byKey.get(key)
            const entry = entries[key]
            if (!task || !entry) return null
            return (
              <RoutineTaskCard
                key={key}
                task={task}
                entry={entry}
                index={index}
                bucketKeys={keys}
                dragging={activeKey === key}
                controlsOpen={openControls[key] === true}
                removable={true}
                qualifierOpen={openQualifiers[key] === true}
                answers={answers}
                onToggleControls={() => onToggleControls(key)}
                onMove={(b, i) => onMove(key, b, i)}
                onRemove={() => onRemove(key)}
                onPatch={(patch) => onPatch(key, patch)}
                onToggleQualifier={() => onToggleQualifier(key)}
                onJumpTo={onJumpTo}
              />
            )
          })}
          {keys.length === 0 && (
            <li className="rounded-lg border border-dashed border-border px-3 py-2.5 text-xs text-muted-foreground">
              Nothing {ROUTINE_BUCKET_LABELS[bucket].toLowerCase()} yet - drag a routine here.
            </li>
          )}
        </ul>
      </SortableContext>
    </section>
  )
}
