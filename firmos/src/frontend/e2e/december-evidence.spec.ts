import { mkdirSync, readFileSync } from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { eq, inArray } from 'drizzle-orm'

import { clientIntakes, clients, contacts, intakeOwners } from '../src/db/schema'
import type { IntakeFormData } from '../src/server/intake'
import { OWNER_COOKIES_FILE } from './global-setup'

const SHOTS = 'test-results/jason-review'
const DEMO_NAME = 'Harborview Property Group - Demo'

async function database() {
  process.env.DATABASE_URL ??= `postgres://${process.env.USER ?? 'postgres'}@localhost:5432/firmos`
  return (await import('../src/db')).db
}

async function shot(page: Page, name: string) {
  const dropdown = /^(01|03|04|06|10|11)-/.test(name)
  const sheet = /^(34|35)-/.test(name)
  const preserveInteraction = dropdown || name.startsWith('18-')
  if (!preserveInteraction) {
    if (!sheet) await page.keyboard.press('Escape')
    await page.mouse.move(0, 0)
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
      window.scrollTo(0, 0)
    })
  }
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: !dropdown, animations: 'disabled' })
}

async function elementShot(locator: Locator, name: string) {
  const page = locator.page()
  const viewport = page.viewportSize()
  await locator.scrollIntoViewIfNeeded()
  const box = await locator.boundingBox()
  if (viewport && box && box.height > viewport.height - 180) {
    await page.setViewportSize({ width: viewport.width, height: Math.ceil(box.height + 180) })
  }
  await locator.evaluate((element) => element.scrollIntoView({ block: 'start' }))
  await page.evaluate(() => window.scrollBy(0, -120))
  await page.waitForTimeout(250)
  await locator.screenshot({ path: `${SHOTS}/${name}.png`, animations: 'disabled' })
  if (viewport) await page.setViewportSize(viewport)
}

async function expectQuestion(page: Page, id: string) {
  await expect(page.getByTestId('question-screen')).toHaveAttribute('data-question', id)
}

async function jump(page: Page, chapter: string, question: string) {
  await page.getByTestId(`chapter-jump-${chapter}`).hover()
  const item = page.getByTestId(`chapter-menu-item-${chapter}-${question}`)
  await expect(item).toBeVisible()
  await item.click()
  await expectQuestion(page, question)
}

test.beforeEach(async ({ context, baseURL }) => {
  mkdirSync(SHOTS, { recursive: true })
  const storage = JSON.parse(readFileSync(OWNER_COOKIES_FILE, 'utf8'))
  await context.addCookies(storage.cookies.map((cookie: { name: string; value: string }) => ({
    name: cookie.name,
    value: cookie.value,
    url: baseURL ?? 'http://localhost:3200',
  })))
})

test('December 3 visual evidence: intake, schedules, review, and pricing', async ({ page }) => {
  test.setTimeout(240_000)
  await page.setViewportSize({ width: 1440, height: 1000 })
  const db = await database()
  const createIntake = async (patch: typeof clientIntakes.$inferInsert & { owners?: IntakeFormData['owners'] }) => {
    const { owners, ...values } = patch
    const [row] = await db.insert(clientIntakes).values({ ...values, status: 'in_progress' }).returning()
    if (owners?.length) {
      await db.insert(intakeOwners).values(owners.map((owner) => ({
        intakeId: row.id,
        name: owner.name,
        email: owner.email ?? null,
        ownershipPercent: owner.ownershipPercent == null ? null : String(owner.ownershipPercent),
      })))
    }
    return row
  }
  const deleteIntake = async (id: number) => {
    await db.delete(intakeOwners).where(eq(intakeOwners.intakeId, id))
    await db.delete(clientIntakes).where(eq(clientIntakes.id, id))
  }
  const [source, harborline, carlos] = await Promise.all([
    db.select().from(clientIntakes).where(eq(clientIntakes.legalName, 'Fern & Feather Floral Studio')).then((rows) => rows[0]),
    db.select().from(clients).where(eq(clients.legalName, 'Harborline Marine Supply')).then((rows) => rows[0]),
    db.select().from(contacts).where(eq(contacts.email, 'carlos@riverstonetax.com')).then((rows) => rows[0]),
  ])
  expect(source && harborline && carlos).toBeTruthy()
  const sourceForm = source.formData as IntakeFormData
  const formData = {
    ...sourceForm,
    legalName: DEMO_NAME,
    contactName: 'Wren Okafor',
    contactEmail: 'wren@harborview.example',
    contactPhone: '5035550182',
    industry: 'Real Estate',
    engagementType: 'bookkeeping',
    taxStructure: 'LLC',
    llcSubclass: 'llc_partnership',
    hasCpa: true,
    cpaName: 'Cascade Tax Group',
    cpaEmail: 'team@cascadetax.example',
    referralSource: 'CPA referral',
    referralWho: 'Cascade Tax Group',
    bookkeepingFrequency: 'monthly',
    monthlyCloseTier: '10',
    closeDeadlineChoice: '10',
    closeDeadlineDaysAfterEnd: 10,
    accountingMethod: 'accrual',
    bookkeepingStartDate: '2025-01-01',
    quickbooksStatus: 'existing',
    isRealEstateClient: true,
    realEstateProperties: [
      { name: 'Multi-family 1', propertyType: 'multi_family', assetBreakdown: ['building_value', 'improvements', 'depreciation'] },
      { name: 'Multi-family 2', propertyType: 'multi_family', assetBreakdown: ['building_value', 'appliances', 'furniture', 'depreciation'] },
      { name: 'Single-family 1', propertyType: 'single_family', assetBreakdown: ['land_value', 'building_value', 'depreciation'] },
    ],
    qboClassNames: ['Multi-family 1', 'Multi-family 2', 'Single-family 1'],
    accounts: (sourceForm.accounts ?? []).map((account) => ({ ...account, grantLoginAccess: true })),
    paymentMethods: ['card', 'check'],
    merchantAccounts: [{ name: 'Stripe', processor: 'Stripe' }, { name: 'Square', processor: 'Square' }],
    includeMerchantReconciliation: true,
    recordDeposits: true,
    hasPayroll: true,
    payrollProvider: 'Gusto',
    payrollFrequency: 'monthly',
    payrollSelfProcessed: true,
    recordBills: true,
    payBills: false,
    vendorAssignments: [{
      vendorId: 1,
      vendorName: 'GoDaddy',
      frequency: 'monthly',
      paymentMethod: 'vendor_website',
      defaultPortalUrl: 'https://www.godaddy.com',
      sopStatus: 'existing',
      sopTemplateId: 1,
    }],
    estimated1099Count: 5,
    include1099Collection: true,
    reportDefinitions: [
      { name: 'Monthly Financial Package', frequency: 'monthly' },
      { name: 'Quarterly Tax Summary', frequency: 'quarterly' },
      { name: 'Annual Board Summary', frequency: 'annual', unitPrice: 250 },
    ],
    serviceKeys: [...new Set([
      ...(sourceForm.serviceKeys ?? []),
      'class_tracking',
      'record_deposits',
      'record_bills',
      '1099_collection',
      '1099_per_filing',
      'retroactive_bookkeeping',
    ])],
    retroDiscountPercent: 20,
    equitySetup: 'breakdown',
    equityBreakdown: ['contributions', 'distributions', 'equity'],
    internalNotes: 'Monthly close by the 10th.\nSend draft reports with the owner summary.\nReview property classifications before conversion.',
  } as IntakeFormData
  const intake = await createIntake({
    legalName: DEMO_NAME,
    dbaName: 'Harborview Property Group',
    intakeMode: 'manual',
    taxStructure: 'LLC',
    industry: 'Real Estate',
    engagementType: 'bookkeeping',
    quickbooksStatus: 'existing',
    bookkeepingFrequency: 'monthly',
    monthlyCloseTier: '10',
    accountingMethod: 'accrual',
    payrollProvider: 'Gusto',
    bookkeepingStartDate: '2025-01-01',
    reportDefinitions: formData.reportDefinitions,
    customRecurringRules: formData.customRecurringRules,
    owners: formData.owners,
    formData,
  })

  try {
    await page.goto(`/intake/${intake.id}`)
    await expect(page.getByTestId('question-screen')).toBeVisible()

    await jump(page, 'entity', 'contacts')
    const contactPicker = page.getByTestId('contact-picker-input')
    await contactPicker.click()
    await expect(page.locator('[data-testid^="contact-picker-option-"]').first()).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId('contact-picker-listbox').first().locator(':scope > *').first()).toHaveAttribute('data-testid', 'contact-picker-add-toggle')
    await shot(page, '01-contact-search-and-pinned-add')
    await contactPicker.fill('Carlos Reyes')
    await page.getByTestId('contact-picker-add-toggle').click()
    await page.getByTestId('contact-picker-add-input').fill('Carlos Reyes')
    await page.getByTestId('contact-picker-add-submit').click()
    await expect(page.getByLabel('First name', { exact: true })).toBeVisible()
    await page.getByTestId('add-another').click()
    await expect(page.getByTestId('duplicate-contact-choice')).toBeVisible({ timeout: 15_000 })
    await shot(page, '02-duplicate-contact-link-or-create-distinct')
    await page.getByRole('button', { name: 'Merge with existing contact' }).click()

    await jump(page, 'entity', 'referral')
    await page.getByTestId('question-referral-input').click()
    await page.getByTestId('option-Existing client').click()
    await page.getByTestId('contact-picker-input').click()
    await expect(page.getByTestId(`contact-picker-option-client-${harborline.id}`)).toBeVisible({ timeout: 15_000 })
    await shot(page, '03-client-referral-search-and-add-new')
    await page.getByTestId(`contact-picker-option-client-${harborline.id}`).click()
    await expect(page.getByTestId('picker-linked-badge')).toBeVisible()
    await page.getByTestId('question-referral-input').click()
    await page.getByTestId('option-CPA referral').click()
    await page.getByTestId('contact-picker-input').click()
    await expect(page.getByTestId(`contact-picker-option-contact-${carlos.id}`)).toBeVisible({ timeout: 15_000 })
    await shot(page, '04-cpa-only-referral-search')
    await page.getByTestId(`contact-picker-option-contact-${carlos.id}`).click()

    await jump(page, 'entity', 'dba-industry')
    await page.getByRole('combobox', { name: 'Industry (optional)', exact: true }).fill('Web development')
    await expect(page.getByTestId('chapter-jump-real-estate')).toHaveCount(0)
    await shot(page, '05-real-estate-hidden-for-other-industries')
    await page.getByRole('combobox', { name: 'Industry (optional)', exact: true }).fill('Real Estate')
    await expect(page.getByTestId('chapter-jump-real-estate')).toBeVisible()

    await jump(page, 'balance', 'loans')
    await page.getByTestId('add-account').click()
    await page.getByLabel('Loan name 1').fill('Equipment loan')
    await page.getByTestId('lender-select-0').click()
    await expect(page.getByTestId('lender-listbox').first().locator(':scope > *').first()).toHaveAttribute('data-testid', 'lender-add-toggle-0')
    await shot(page, '06-lender-search-and-pinned-add')
    await page.getByRole('option', { name: 'Chase', exact: true }).first().click()

    await jump(page, 'balance', 'checking-accounts')
    await page.getByLabel('Opening date 1').fill('12/15/2025')
    await expect(page.getByLabel('Opening date 1')).toHaveValue('12/15/2025')
    await expect.poll(async () => {
      const [saved] = await db.select({ formData: clientIntakes.formData }).from(clientIntakes).where(eq(clientIntakes.id, intake.id))
      return (saved?.formData as IntakeFormData | undefined)?.accounts?.[0]?.openDate
    }, { timeout: 15_000 }).toBe('2025-12-15')
    await shot(page, '38-account-lifecycle-dates')
    await page.setViewportSize({ width: 390, height: 844 })
    await expect.poll(() => page.getByTestId('account-form-0').evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    await shot(page, '39-account-lifecycle-dates-mobile')
    await page.setViewportSize({ width: 1440, height: 1000 })

    await jump(page, 'real-estate', 're-yes')
    await expect(page.getByTestId('property-name-0')).toHaveValue('Multi-family 1')
    await expect(page.getByTestId('property-name-1')).toHaveValue('Multi-family 2')
    await expect(page.getByTestId('property-name-2')).toHaveValue('Single-family 1')
    await shot(page, '07-property-cards-and-asset-breakdown')
    await page.getByTestId('property-name-2').fill('Maple Street Rental')
    await shot(page, '08-property-name-edited-inline')
    await page.setViewportSize({ width: 390, height: 844 })
    await expect.poll(() => page.getByTestId('property-setup').evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    await shot(page, '09-property-cards-mobile')
    await page.setViewportSize({ width: 1440, height: 1000 })

    await jump(page, 'income', 'payment-methods')
    await page.getByTestId('processor-input').click()
    await expect(page.getByTestId('processor-popover')).toBeVisible()
    await shot(page, '10-processors-before-reconciliation')
    await page.keyboard.press('Escape')

    await jump(page, 'income', 'payroll')
    const periodEnd = page.getByRole('combobox', { name: 'Period end (optional)', exact: true })
    await periodEnd.click()
    await page.getByRole('option', { name: 'End of month', exact: true }).scrollIntoViewIfNeeded()
    await shot(page, '11-payroll-end-dates-28-plus-end-of-month')
    await page.keyboard.press('Escape')

    await jump(page, 'reporting', 'record-bills')
    await expect(page.getByTestId('record-vendor-list')).toContainText('GoDaddy')
    await shot(page, '12-vendor-sop-and-followup-workflow')

    await jump(page, 'services', 'services')
    const merchantLabel = page.getByText('Merchant reconciliation', { exact: true })
    await expect(merchantLabel).toBeVisible()
    await page.setViewportSize({ width: 768, height: 1000 })
    await expect.poll(() => merchantLabel.evaluate((element) => element.getBoundingClientRect().width)).toBeGreaterThanOrEqual(160)
    await page.setViewportSize({ width: 1440, height: 1000 })
    await shot(page, '13-services-wrapping-and-real-estate-reason')
    await page.setViewportSize({ width: 390, height: 844 })
    await expect.poll(() => page.getByTestId('services-later-addons').evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    await shot(page, '14-services-wrapping-mobile')
    await page.setViewportSize({ width: 1440, height: 1000 })

    await jump(page, 'recurring', 'routine-scheduler')
    await expect(page.getByTestId('schedule-summary-categorize_transactions')).toContainText('Day 10 of the month')
    await page.getByTestId('schedule-toggle-send_reports').click()
    await page.getByTestId('day-of-month-send_reports').fill('22')
    await page.keyboard.press('Escape')
    await shot(page, '15-schedule-before-close-change-custom-report-date')

    await jump(page, 'reporting', 'close-tier')
    await page.getByTestId('question-close-tier-input').click()
    await page.getByTestId('option-5').click()
    await shot(page, '16-close-target-changed-to-fifth')
    await page.getByTestId('continue').click()
    await expectQuestion(page, 'acct-method')
    await jump(page, 'recurring', 'routine-scheduler')
    await expect(page.getByTestId('schedule-summary-categorize_transactions')).toContainText('Day 5 of the month')
    await expect(page.getByTestId('schedule-summary-client_questions')).toContainText('Day 5 of the month')
    await expect(page.getByTestId('schedule-summary-send_reports')).toContainText('Day 22 of the month')
    await shot(page, '17-schedule-rebound-custom-date-preserved')

    const dragHandle = page.getByRole('button', { name: 'Drag Categorize Transactions to reorder or move' })
    const box = await dragHandle.boundingBox()
    expect(box).not.toBeNull()
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)
    await page.mouse.down()
    await page.mouse.move(box!.x + 90, box!.y + 130, { steps: 8 })
    await shot(page, '18-drag-overlay-pointer-alignment')
    await page.mouse.up()

    await page.getByTestId('continue').click()
    await expect(page.getByTestId('review-screen')).toBeVisible()
    await expect(page.getByTestId('estimate-recurring')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('review-section-balance')).not.toContainText('Net Investment')
    await shot(page, '19-full-review-desktop')
    await elementShot(page.getByTestId('review-section-balance'), '20-balance-sheet-equity-and-access')
    await elementShot(page.getByTestId('online-access-summary'), '21-online-access-summary')
    await elementShot(page.getByTestId('review-section-recurring'), '22-recurring-and-notes-formatting')
    await elementShot(page.getByTestId('estimate-recurring'), '23-separate-green-cadence-panels')

    const weeklyLine = page.getByTestId('estimate-line-record_deposits')
    await page.getByTestId('price-input-record_deposits').fill('250')
    await page.getByTestId('price-input-record_deposits').press('Enter')
    await expect(page.getByTestId('occurrence-math-record_deposits')).toBeVisible({ timeout: 15_000 })
    await elementShot(weeklyLine, '24-weekly-occurrence-calculation')
    await page.getByTestId('flat-monthly-record_deposits').check()
    await page.getByTestId('price-input-record_deposits').fill('1000')
    await page.getByTestId('price-input-record_deposits').press('Enter')
    await expect(page.getByTestId('price-input-record_deposits')).toHaveValue('1000')
    await expect(page.getByTestId('price-input-record_deposits')).toHaveAttribute('aria-label', 'Price for Record Deposits (per month)')
    await elementShot(weeklyLine, '25-flat-monthly-fee-alternative')
    await page.getByTestId('flat-monthly-record_deposits').uncheck()
    await page.getByTestId('price-input-record_deposits').fill('250')
    await page.getByTestId('price-input-record_deposits').press('Enter')

    await page.getByTestId('breakdown-toggle-account_reconciliations').click()
    const reconMath = page.getByTestId('estimate-math-account_reconciliations')
    const beforeRecon = await reconMath.textContent()
    await elementShot(page.getByTestId('estimate-line-account_reconciliations'), '26-reconciliation-pricing-before-exclusion')
    const firstFactor = page.getByTestId('breakdown-account_reconciliations').locator('[data-testid^="factor-toggle-"]').first()
    await firstFactor.click()
    await expect.poll(() => reconMath.textContent(), { timeout: 15_000 }).not.toBe(beforeRecon)
    await elementShot(page.getByTestId('estimate-line-account_reconciliations'), '27-reconciliation-pricing-after-exclusion')
    await firstFactor.click()
    await expect.poll(() => reconMath.textContent(), { timeout: 15_000 }).toBe(beforeRecon)

    await expect(page.getByTestId('estimated-filings')).toContainText('Estimated 1099 filings: 5')
    await expect(page.getByTestId('estimate-math-1099_per_filing')).toHaveText('5 filings × $10/filing = $50/year · billed each February')
    await expect(page.getByTestId('estimate-bucket-annual')).toContainText('$100/yr')
    await elementShot(page.getByTestId('estimate-bucket-annual'), '28-annual-1099-before-filing-edit')
    await page.getByTestId('edit-estimated-filings').click()
    await page.getByTestId('estimated-filings-input').fill('7')
    await page.getByTestId('save-estimated-filings').click()
    await expect(page.getByTestId('estimated-filings')).toContainText('Estimated 1099 filings: 7')
    await expect(page.getByTestId('estimate-math-1099_per_filing')).toHaveText('7 filings × $10/filing = $70/year · billed each February')
    await expect(page.getByTestId('estimate-bucket-annual')).toContainText('$120/yr')
    await elementShot(page.getByTestId('estimate-bucket-annual'), '29-annual-1099-after-filing-edit')

    await expect(page.locator('[data-testid^="retro-components-"]').first()).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('retro-total')).toHaveText('$28,392')
    await expect(page.getByTestId('breakdown-account_reconciliations')).toContainText('Opened Dec 15, 2025')
    await expect(page.getByTestId('one-time-math-retroactive_bookkeeping_2025')).toHaveText('12 months · 37 reconciliation account-months − 20%')
    await expect(page.getByTestId('one-time-math-retroactive_bookkeeping_2026')).toHaveText('11 months · 44 reconciliation account-months − 20%')
    await page.getByTestId('retro-services-toggle').click()
    const quickbooksRetro = page.getByTestId('retro-service-quickbooks_plus')
    await expect(quickbooksRetro).toBeChecked()
    await quickbooksRetro.uncheck()
    await expect(quickbooksRetro).not.toBeChecked()
    await expect(page.getByTestId('retro-service-summary')).toHaveText('9 of 10 services included')
    await expect(page.getByTestId('retro-total')).toHaveText('$26,736', { timeout: 15_000 })
    await expect.poll(async () => {
      const [saved] = await db.select({ formData: clientIntakes.formData }).from(clientIntakes).where(eq(clientIntakes.id, intake.id))
      return ((saved?.formData as IntakeFormData | undefined)?.retroExcludedServiceKeys ?? [])
    }, { timeout: 15_000 }).toContain('quickbooks_plus')
    await expect(page.getByTestId('price-input-retroactive_bookkeeping_2025')).toHaveValue('13844')
    await expect(page.getByTestId('price-input-retroactive_bookkeeping_2026')).toHaveValue('12892')
    await elementShot(page.getByTestId('estimate-retro'), '30-retroactive-itemization-by-year')
    await page.getByTestId('retro-split-quarter').click()
    for (const [period, amount] of [
      ['2025 Q1', '3456'], ['2025 Q2', '3456'], ['2025 Q3', '3456'], ['2025 Q4', '3476'],
      ['2026 Q1', '3516'], ['2026 Q2', '3516'], ['2026 Q3', '3516'], ['2026 Q4', '2344'],
    ] as const) {
      await expect(page.getByTestId(`price-input-retroactive_bookkeeping_${period}`)).toHaveValue(amount)
    }
    await elementShot(page.getByTestId('estimate-retro'), '31-retroactive-itemization-by-quarter')
    await expect(page.getByTestId('retro-total')).toHaveText('$26,736')

    await page.reload()
    await expect(page.getByTestId('question-screen')).toBeVisible()
    await jump(page, 'recurring', 'routine-scheduler')
    await page.getByTestId('continue').click()
    await expect(page.getByTestId('review-screen')).toBeVisible()
    await expect(page.getByTestId('retro-total')).toHaveText('$26,736', { timeout: 20_000 })
    await page.getByTestId('retro-services-toggle').click()
    await expect(quickbooksRetro).not.toBeChecked()
    await quickbooksRetro.check()
    await expect(page.getByTestId('retro-total')).toHaveText('$28,392', { timeout: 15_000 })
    await page.getByTestId('retro-split-year').click()
    await expect(page.getByTestId('price-input-retroactive_bookkeeping_2025')).toHaveValue('14708')
    await expect(page.getByTestId('price-input-retroactive_bookkeeping_2026')).toHaveValue('13684')

    await page.setViewportSize({ width: 390, height: 844 })
    await expect.poll(() => page.getByTestId('review-screen').evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    await shot(page, '32-full-review-mobile')
    await page.setViewportSize({ width: 1440, height: 1000 })
  } finally {
    await deleteIntake(intake.id)
  }
})

test('December 3 visual evidence: contact and client relationship management', async ({ page }) => {
  test.setTimeout(90_000)
  await page.setViewportSize({ width: 1440, height: 1000 })
  const db = await database()
  const [client] = await db.select().from(clients).where(eq(clients.legalName, 'Harborline Marine Supply'))
  const inserted = await db.insert(contacts).values([
    { firstName: 'Jordan', lastName: 'Ellis', email: 'jordan.ellis@example.com', phone: '5035557788', emails: ['jordan.ellis@example.com'], phones: ['5035557788'] },
    { firstName: 'Morgan', lastName: 'Ellis', email: 'morgan.ellis@example.com' },
  ]).returning()
  const [jordan, morgan] = inserted
  try {
    await page.goto('/contacts')
    await page.getByTestId('contact-directory-search').fill('7788')
    await expect(page.getByTestId('contact-row')).toHaveCount(1)
    await shot(page, '33-contact-filter-by-phone')
    await page.getByTestId(`manage-contact-${jordan.id}`).click()
    await page.getByTestId('contact-business-picker-input').click()
    await page.getByTestId(`contact-business-picker-option-${client.id}`).click()
    await page.getByTestId('assign-contact-business').click()
    await expect(page.getByTestId('contact-business-links')).toContainText(client.dbaName ?? client.legalName)
    const role = page.getByLabel(`Role for Jordan Ellis at ${client.dbaName ?? client.legalName}`, { exact: true })
    await role.fill('Owner')
    await expect(role).toHaveValue('Owner')
    await page.waitForTimeout(400)
    await shot(page, '34-contact-editor-business-link-and-role')
    await role.press('Escape')
    await page.setViewportSize({ width: 390, height: 844 })
    await shot(page, '35-contact-editor-mobile')
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.keyboard.press('Escape')

    await page.goto(`/clients/${client.id}`)
    await page.getByTestId('client-contact-picker-input').fill('Morgan Ellis')
    await page.getByTestId(`client-contact-picker-option-contact-${morgan.id}`).click()
    await expect(page.getByTestId('contact-row').filter({ hasText: 'Morgan Ellis' })).toBeVisible()
    await shot(page, '36-client-to-contact-reverse-assignment')
  } finally {
    await db.delete(contacts).where(inArray(contacts.id, inserted.map((contact) => contact.id)))
  }
})

test('December 3 visual evidence: admin-editable pricing defaults', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/admin/pricing')
  await expect(page.getByRole('heading').first()).toBeVisible()
  await shot(page, '37-admin-pricing-defaults')
})
