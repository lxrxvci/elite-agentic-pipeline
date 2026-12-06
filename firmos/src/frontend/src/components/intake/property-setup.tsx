'use client'

import { useState } from 'react'
import { Plus, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { NativeSelect } from '@/components/ui/native-select'
import { SearchSelect } from '@/components/ui/search-select'
import type { OptionListValueLite, QuestionDef, WizardAnswers } from './registry'
import {
  defaultPropertyName,
  PROPERTY_ASSET_OPTIONS,
  PROPERTY_TYPE_LABELS,
  realEstatePropertiesFor,
  type PropertyAssetKey,
  type RealEstatePropertyInput,
} from '@/shared/lib/real-estate'
import { CardNavigation } from './navigation'
import { ConfirmDeleteDialog } from './confirm-delete-dialog'
import { inputCls } from './account-screens'

let propertyId = 0
const nextPropertyId = () => globalThis.crypto?.randomUUID?.() ?? `property-${Date.now()}-${propertyId++}`

export function PropertySetupScreen({
  answers,
  onApply,
  onAdvance,
  showNavigation = true,
  optionLists,
  onAddOptionListValue,
}: {
  q: QuestionDef
  answers: WizardAnswers
  onApply: (patch: Partial<WizardAnswers>) => void
  onAdvance: () => void
  showNavigation?: boolean
  optionLists?: Record<string, OptionListValueLite[]>
  onAddOptionListValue?: (listKey: string, name: string) => Promise<OptionListValueLite | null>
}) {
  const [error, setError] = useState<string | null>(null)
  const [pendingDelete, setPendingDelete] = useState<number | null>(null)
  const properties = realEstatePropertiesFor(answers)
  const customTypes = (optionLists?.property_types ?? []).filter(
    (row) => !Object.values(PROPERTY_TYPE_LABELS).some((label) => label.toLocaleLowerCase() === row.name.toLocaleLowerCase()),
  )
  const typeOptions = [
    ...Object.entries(PROPERTY_TYPE_LABELS).map(([value, label]) => ({ id: value, label, data: value })),
    ...customTypes.map((row) => ({ id: row.name, label: row.name, data: row.name })),
  ]

  const commit = (next: RealEstatePropertyInput[]) => onApply({
    realEstateProperties: next,
    qboClassNames: next.map((property) => property.name.trim()).filter(Boolean),
  })

  const updateProperty = (index: number, patch: Partial<RealEstatePropertyInput>) => {
    setError(null)
    commit(properties.map((property, current) => current === index ? { ...property, ...patch } : property))
  }

  const changeType = (index: number, propertyType: string) => {
    const property = properties[index]
    if (!property) return
    updateProperty(index, {
      propertyType,
      name: property.nameCustomized
        ? property.name
        : defaultPropertyName(propertyType, properties.filter((_, current) => current !== index)),
      nameCustomized: property.nameCustomized === true,
    })
  }

  const finish = () => {
    if (answers.isRealEstateClient == null) {
      setError('Choose whether we need to track income, expenses, and assets by property.')
      return
    }
    if (answers.isRealEstateClient) {
      if (properties.length === 0) {
        setError('Add at least one property before continuing.')
        return
      }
      if (properties.some((property) => !property.propertyType || !property.name.trim())) {
        setError('Choose a property type and provide a name for every property.')
        return
      }
    }
    setError(null)
    onAdvance()
  }

  return (
    <div className="space-y-4" data-testid="property-setup">
      <NativeSelect
        aria-label="Track income, expenses, and assets by property"
        data-testid="property-tracking"
        value={answers.isRealEstateClient === true ? 'yes' : answers.isRealEstateClient === false ? 'no' : ''}
        onChange={(event) => {
          const value = event.target.value
          setError(null)
          if (value === 'yes') {
            const migrated = realEstatePropertiesFor(answers)
            onApply({
              isRealEstateClient: true,
              realEstateProperties: migrated,
              qboClassNames: migrated.map((property) => property.name.trim()).filter(Boolean),
            })
          } else {
            onApply({ isRealEstateClient: value === 'no' ? false : undefined })
          }
        }}
      >
        <option value="">Choose an answer…</option>
        <option value="yes">Yes</option>
        <option value="no">No</option>
      </NativeSelect>

      {answers.isRealEstateClient === true && (
        <div className="space-y-4" data-testid="property-list">
          {properties.map((property, index) => (
            <section key={property.id ?? index} className="rounded-xl border border-border bg-card p-4" data-testid={`property-card-${index}`}>
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-sm font-semibold text-foreground">{property.name || 'New property'}</h3>
                <button
                  type="button"
                  aria-label={`Remove ${property.name || `property ${index + 1}`}`}
                  data-testid={`remove-property-${index}`}
                  className="rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-status-overdue focus-visible:outline-2 focus-visible:outline-ring"
                  onClick={() => setPendingDelete(index)}
                >
                  <X className="h-4 w-4" aria-hidden />
                </button>
              </div>
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <label className="block text-xs font-medium text-muted-foreground">
                  Property type
                  <SearchSelect
                    ariaLabel={`Property type for ${property.name || `property ${index + 1}`}`}
                    options={typeOptions}
                    value={property.propertyType || null}
                    onChange={(value) => changeType(index, value)}
                    onAdd={onAddOptionListValue ? async (name) => {
                      const row = await onAddOptionListValue('property_types', name)
                      if (!row) throw new Error('Could not add the property type - try again.')
                      changeType(index, row.name)
                    } : undefined}
                    addLabel={(query) => `Add "${query || 'new'}" as a property type`}
                    placeholder="Choose a property type…"
                    testidPrefix={`property-type-${index}`}
                  />
                </label>
                <label className="block text-xs font-medium text-muted-foreground">
                  Property name
                  <input
                    className={`${inputCls} mt-1`}
                    data-testid={`property-name-${index}`}
                    value={property.name}
                    onChange={(event) => updateProperty(index, { name: event.target.value, nameCustomized: true })}
                  />
                </label>
              </div>
              <fieldset className="mt-4">
                <legend className="text-xs font-medium text-muted-foreground">Property breakdown by asset type</legend>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  {PROPERTY_ASSET_OPTIONS.map((option) => {
                    const checked = property.assetBreakdown.includes(option.value)
                    return (
                      <label
                        key={option.value}
                        className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-md border px-3 text-sm ${checked ? 'border-firm-brand bg-accent text-foreground' : 'border-border text-muted-foreground'}`}
                      >
                        <input
                          type="checkbox"
                          className="h-4 w-4 accent-[#007B7F]"
                          aria-label={`${option.label} for ${property.name || `property ${index + 1}`}`}
                          checked={checked}
                          onChange={() => {
                            const assetBreakdown = checked
                              ? property.assetBreakdown.filter((asset) => asset !== option.value)
                              : [...property.assetBreakdown, option.value as PropertyAssetKey]
                            updateProperty(index, { assetBreakdown })
                          }}
                        />
                        {option.label}
                      </label>
                    )
                  })}
                </div>
              </fieldset>
            </section>
          ))}
          <p className="text-xs text-muted-foreground">Choose a type to generate the next name automatically. You can edit it at any time.</p>
          <Button
            type="button"
            variant="outline"
            data-testid="add-property"
            onClick={() => {
              setError(null)
              commit([...properties, { id: nextPropertyId(), name: '', propertyType: '', assetBreakdown: [], nameCustomized: false }])
            }}
          >
            <Plus className="h-4 w-4" aria-hidden />
            Add property
          </Button>
        </div>
      )}

      {error && <p className="text-sm font-medium text-status-overdue" role="alert">{error}</p>}
      {showNavigation && <CardNavigation onClick={finish} data-testid="continue">Continue</CardNavigation>}
      <ConfirmDeleteDialog
        open={pendingDelete != null}
        itemName={pendingDelete != null ? properties[pendingDelete]?.name || `Property ${pendingDelete + 1}` : ''}
        consequence="This removes the property and its asset breakdown from this intake."
        confirmLabel="Remove property"
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          if (pendingDelete != null) commit(properties.filter((_, index) => index !== pendingDelete))
          setPendingDelete(null)
        }}
      />
    </div>
  )
}
