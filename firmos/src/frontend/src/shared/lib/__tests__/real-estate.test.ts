import { describe, expect, it } from 'vitest'

import {
  defaultPropertyName,
  isRealEstateIndustry,
  propertyDepreciationPlan,
  realEstatePropertiesFor,
  type RealEstatePropertyInput,
} from '../real-estate'

describe('real estate intake property model', () => {
  it('requires an explicit real estate industry', () => {
    expect(isRealEstateIndustry('Real Estate')).toBe(true)
    expect(isRealEstateIndustry('real_estate')).toBe(true)
    expect(isRealEstateIndustry('Real estate investing')).toBe(true)
    expect(isRealEstateIndustry('Web development')).toBe(false)
    expect(isRealEstateIndustry(null)).toBe(false)
  })

  it('names properties sequentially by type without reusing an existing suffix', () => {
    const existing = [
      { name: 'Multi-family 1', propertyType: 'multi_family', assetBreakdown: [] },
      { name: 'Multi-family 3', propertyType: 'multi_family', assetBreakdown: [] },
      { name: 'Single-family 1', propertyType: 'single_family', assetBreakdown: [] },
    ] as RealEstatePropertyInput[]
    expect(defaultPropertyName('multi_family', existing)).toBe('Multi-family 4')
    expect(defaultPropertyName('single_family', existing)).toBe('Single-family 2')
    expect(defaultPropertyName('multi_family', [existing[0]])).toBe('Multi-family 2')
  })

  it('migrates legacy counts and combined furniture fixtures into editable properties', () => {
    const properties = realEstatePropertiesFor({
      propertyCount: 2,
      propertyTypes: ['multi_family', 'single_family'],
      depreciationTracking: ['land_value', 'furniture_fixtures'],
    })
    expect(properties.map((property) => property.name)).toEqual(['Multi-family 1', 'Single-family 1'])
    expect(properties[0].assetBreakdown).toEqual(['land_value', 'appliances', 'furniture', 'depreciation'])
    expect(realEstatePropertiesFor({ realEstateProperties: [], propertyCount: 4 })).toEqual([])
  })

  it('maps each property asset selection and depreciation setting independently', () => {
    expect(propertyDepreciationPlan({
      name: 'Lake House',
      propertyType: 'single_family',
      assetBreakdown: ['building_value', 'appliances', 'depreciation'],
    })).toEqual({
      depreciation: {
        building_value: { value: null, known: false },
        appliances: { value: null, known: false },
      },
      trackDepreciation: true,
    })
    expect(propertyDepreciationPlan({
      name: 'Land',
      propertyType: 'land',
      assetBreakdown: ['land_value'],
    })).toEqual({
      depreciation: { land_value: { value: null, known: false } },
      trackDepreciation: false,
    })
  })
})
