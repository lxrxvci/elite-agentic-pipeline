import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { findQuestion, flattenScreens, type QuestionDef, type WizardAnswers } from '../registry'
import { QuestionScreen } from '../screens'

function Harness({ q, initial, onAdvance = () => {} }: {
  q: QuestionDef
  initial: WizardAnswers
  onAdvance?: () => void
}) {
  const [answers, setAnswers] = useState(initial)
  return (
    <>
      <QuestionScreen
        q={q}
        answers={answers}
        onApply={(patch) => setAnswers((current) => ({ ...current, ...patch }))}
        onAdvance={onAdvance}
        onPickOption={(value) => setAnswers((current) => ({ ...current, ...q.apply(current, value) }))}
        contactSearch={async () => ({ contacts: [], clients: [] })}
      />
      <output data-testid="answers">{JSON.stringify(answers)}</output>
    </>
  )
}

describe('inline intake follow-ups', () => {
  it('collects and validates CPA details on the qualifying question, without another slide', async () => {
    const onAdvance = vi.fn()
    render(<Harness q={findQuestion('entity', 'has-cpa')!} initial={{}} onAdvance={onAdvance} />)
    expect(screen.queryByLabelText('CPA name or firm')).toBeNull()
    fireEvent.click(screen.getByRole('option', { name: 'Yes' }))
    expect(screen.getByTestId('inline-followup-cpa-details')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('continue'))
    expect(onAdvance).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('CPA name or firm is required')
    fireEvent.click(screen.getByRole('combobox', { name: 'Search CPAs on file…' }))
    fireEvent.click(screen.getByTestId('contact-picker-add-toggle'))
    fireEvent.change(screen.getByTestId('contact-picker-add-input'), { target: { value: 'Cascade Tax Group' } })
    fireEvent.click(screen.getByTestId('contact-picker-add-submit'))
    expect(await screen.findByLabelText('CPA name or firm')).toHaveValue('Cascade Tax Group')
    fireEvent.change(screen.getByLabelText('CPA email'), { target: { value: 'team@cascadetax.example' } })
    fireEvent.click(screen.getByTestId('continue'))
    await vi.waitFor(() => expect(onAdvance).toHaveBeenCalledTimes(1))
    expect(JSON.parse(screen.getByTestId('answers').textContent!)).toMatchObject({
      hasCpa: true,
      cpaName: 'Cascade Tax Group',
      cpaEmail: 'team@cascadetax.example',
    })
    const ids = flattenScreens({ hasCpa: true }).flatMap((item) => item.kind === 'question' ? [item.questionId] : [])
    expect(ids).toContain('has-cpa')
    expect(ids).not.toContain('cpa-details')
  })

  it('reveals equity options beneath the setup choice and keeps one Continue', () => {
    const onAdvance = vi.fn()
    render(<Harness q={findQuestion('balance', 'equity-setup')!} initial={{}} onAdvance={onAdvance} />)
    fireEvent.click(screen.getByRole('option', { name: /^Break it down/ }))
    expect(screen.getByTestId('inline-followup-equity-breakdown')).toBeInTheDocument()
    expect(screen.getAllByTestId('continue')).toHaveLength(1)
    fireEvent.click(screen.getByTestId('continue'))
    expect(onAdvance).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('combobox', { name: 'Choices' }))
    fireEvent.click(screen.getByRole('option', { name: 'Owner Contributions' }))
    expect(screen.getByRole('option', { name: 'Owner Contributions' })).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(screen.getByTestId('continue'))
    expect(onAdvance).toHaveBeenCalledTimes(1)
    expect(JSON.parse(screen.getByTestId('answers').textContent!)).toMatchObject({
      equitySetup: 'breakdown',
      equityBreakdown: ['contributions'],
    })
    expect(flattenScreens({ equitySetup: 'breakdown' })).not.toContainEqual({
      kind: 'question', chapterId: 'balance', questionId: 'equity-breakdown',
    })
  })

  it('adds named properties with individual asset breakdowns on one card', () => {
    const onAdvance = vi.fn()
    render(<Harness q={findQuestion('real-estate', 're-yes')!} initial={{ industry: 'Real Estate' }} onAdvance={onAdvance} />)
    expect(screen.getByTestId('property-setup')).toBeInTheDocument()
    expect(screen.getAllByTestId('continue')).toHaveLength(1)
    expect(screen.queryByTestId('property-list')).toBeNull()

    fireEvent.change(screen.getByTestId('property-tracking'), { target: { value: 'yes' } })
    fireEvent.click(screen.getByTestId('continue'))
    expect(onAdvance).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('Add at least one property')

    fireEvent.click(screen.getByTestId('add-property'))
    fireEvent.click(screen.getByTestId('property-type-0-input'))
    fireEvent.click(screen.getByRole('option', { name: 'Multi-family' }))
    expect(screen.getByTestId('property-name-0')).toHaveValue('Multi-family 1')
    fireEvent.click(screen.getByLabelText('Appliances for Multi-family 1'))
    fireEvent.click(screen.getByLabelText('Depreciation for Multi-family 1'))

    fireEvent.click(screen.getByTestId('add-property'))
    fireEvent.click(screen.getByTestId('property-type-1-input'))
    fireEvent.click(screen.getByRole('option', { name: 'Multi-family' }))
    expect(screen.getByTestId('property-name-1')).toHaveValue('Multi-family 2')
    fireEvent.change(screen.getByTestId('property-name-1'), { target: { value: 'Lake House' } })

    fireEvent.click(screen.getByTestId('continue'))
    expect(onAdvance).toHaveBeenCalledTimes(1)
    const saved = JSON.parse(screen.getByTestId('answers').textContent!)
    expect(saved.realEstateProperties.map((property: { name: string }) => property.name)).toEqual(['Multi-family 1', 'Lake House'])
    expect(saved.realEstateProperties[0].assetBreakdown).toEqual(['appliances', 'depreciation'])
    expect(saved.qboClassNames).toEqual(['Multi-family 1', 'Lake House'])
    const cards = flattenScreens(saved)
    expect(cards.filter((card) => card.kind === 'question' && card.chapterId === 'real-estate')).toEqual([
      { kind: 'question', chapterId: 'real-estate', questionId: 're-yes' },
    ])
  })

  it('migrates legacy property answers and hides them on No without deleting them', () => {
    const initial = {
      industry: 'Real Estate',
      isRealEstateClient: true,
      propertyCount: 2,
      propertyTypes: ['multi_family', 'single_family'],
      depreciationTracking: ['land_value'],
    }
    render(<Harness q={findQuestion('real-estate', 're-yes')!} initial={initial} />)
    expect(screen.getByTestId('property-name-0')).toHaveValue('Multi-family 1')
    expect(screen.getByTestId('property-name-1')).toHaveValue('Single-family 1')

    fireEvent.change(screen.getByTestId('property-tracking'), { target: { value: 'no' } })
    expect(screen.queryByTestId('property-list')).toBeNull()
    expect(JSON.parse(screen.getByTestId('answers').textContent!)).toMatchObject({ ...initial, isRealEstateClient: false })
  })
})

describe('approved grouped intake flows', () => {
  const cases: Array<{
    chapter: string
    parent: string
    children: string[]
    initial: WizardAnswers
  }> = [
    { chapter: 'entity', parent: 'tax-structure', children: ['llc-subclass'], initial: { taxStructure: 'LLC' } },
    { chapter: 'entity', parent: 'referral', children: ['referral-who'], initial: { referralSource: 'CPA referral' } },
    { chapter: 'income', parent: 'payment-methods', children: ['merchants'], initial: { paymentMethods: ['card'] } },
    { chapter: 'income', parent: 'record-deposits', children: ['make-deposits'], initial: { recordDeposits: true } },
    {
      chapter: 'income',
      parent: 'payroll',
      children: ['payroll-provider', 'payroll-frequency', 'payroll-pay-dates', 'payroll-services'],
      initial: { hasPayroll: true, payrollProvider: 'Gusto', payrollFrequency: 'weekly', payrollPayWeekday: 5 },
    },
    {
      chapter: 'reporting',
      parent: 'record-bills',
      children: ['pay-bills'],
      initial: {
        recordBills: true,
        payBills: true,
        vendorAssignments: [{ vendorId: 1, vendorName: 'SCP Distributors', frequency: 'monthly', paymentMethod: 'check' }],
      },
    },
    {
      chapter: 'software',
      parent: 'qbo-status',
      children: ['qbo-setup', 'qbo-users', 'qbo-tier'],
      initial: { quickbooksStatus: 'none' },
    },
  ]

  for (const { chapter, parent, children, initial } of cases) {
    it(`${parent} keeps its qualifying follow-ups inline with one navigation row`, () => {
      render(<Harness q={findQuestion(chapter, parent)!} initial={initial} />)
      expect(screen.getByTestId(`question-group-${parent}`)).toBeInTheDocument()
      for (const child of children) expect(screen.getByTestId(`inline-followup-${child}`)).toBeInTheDocument()
      expect(screen.getAllByTestId('continue')).toHaveLength(1)
      const cards = flattenScreens(initial)
      expect(cards).toContainEqual({ kind: 'question', chapterId: chapter, questionId: parent })
      for (const child of children) {
        expect(cards).not.toContainEqual({ kind: 'question', chapterId: chapter, questionId: child })
      }
    })
  }

  it('allows an unconfirmed monthly pay schedule without hiding payroll handling', () => {
    const onAdvance = vi.fn()
    render(<Harness
      q={findQuestion('income', 'payroll')!}
      initial={{ hasPayroll: true, payrollProvider: 'Gusto', payrollFrequency: 'monthly', payrollSelfProcessed: true }}
      onAdvance={onAdvance}
    />)
    expect(screen.getByTestId('inline-followup-payroll-pay-dates')).toBeInTheDocument()
    expect(screen.getByTestId('inline-followup-payroll-services')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('continue'))
    expect(onAdvance).toHaveBeenCalledTimes(1)
  })

  it('allows the processor group to continue with no processors', () => {
    const onAdvance = vi.fn()
    render(<Harness q={findQuestion('income', 'payment-methods')!} initial={{ paymentMethods: ['card'], includeMerchantReconciliation: false }} onAdvance={onAdvance} />)
    fireEvent.click(screen.getByTestId('continue'))
    expect(onAdvance).toHaveBeenCalledTimes(1)
  })

  it('keeps vendor validation inside the bill-payment group', () => {
    const onAdvance = vi.fn()
    render(<Harness q={findQuestion('reporting', 'record-bills')!} initial={{ recordBills: true, payBills: true }} onAdvance={onAdvance} />)
    fireEvent.click(screen.getByTestId('continue'))
    expect(screen.getByText('Select a vendor or add a one-off vendor before continuing.')).toBeInTheDocument()
    expect(onAdvance).not.toHaveBeenCalled()
  })
})
