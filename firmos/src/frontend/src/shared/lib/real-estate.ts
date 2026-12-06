export const PROPERTY_TYPE_LABELS: Record<string, string> = {
  single_family: 'Single-family rental',
  multi_family: 'Multi-family',
  commercial: 'Commercial',
  land: 'Land',
  mixed_use: 'Mixed use',
}

const PROPERTY_NAME_PREFIX: Record<string, string> = {
  single_family: 'Single-family',
  multi_family: 'Multi-family',
  commercial: 'Commercial',
  land: 'Land',
  mixed_use: 'Mixed use',
}

export const PROPERTY_ASSET_OPTIONS = [
  { value: 'land_value', label: 'Land' },
  { value: 'building_value', label: 'Building' },
  { value: 'improvements', label: 'Improvements' },
  { value: 'appliances', label: 'Appliances' },
  { value: 'furniture', label: 'Furniture' },
  { value: 'depreciation', label: 'Depreciation' },
] as const

export type PropertyAssetKey = (typeof PROPERTY_ASSET_OPTIONS)[number]['value']

export interface RealEstatePropertyInput {
  id?: string
  name: string
  propertyType: string
  assetBreakdown: PropertyAssetKey[]
  nameCustomized?: boolean
}

export interface PropertyAnswersLike {
  industry?: string | null
  isRealEstateClient?: boolean | null
  realEstateProperties?: RealEstatePropertyInput[] | null
  propertyCount?: number | null
  propertyTypes?: string[] | null
  depreciationTracking?: string[] | null
}

export function isRealEstateIndustry(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const normalized = value.trim().toLocaleLowerCase().replace(/[^a-z0-9]/g, '')
  return normalized.startsWith('realestate')
}

export function propertyTypeLabel(value: string): string {
  return PROPERTY_TYPE_LABELS[value] ?? value
}

export function defaultPropertyName(propertyType: string, existing: RealEstatePropertyInput[]): string {
  const prefix = (PROPERTY_NAME_PREFIX[propertyType] ?? propertyType.trim()) || 'Property'
  const sameType = existing.filter((property) => property.propertyType === propertyType)
  const suffixes = sameType
    .map((property) => new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+(\\d+)$`, 'i').exec(property.name))
    .filter((match): match is RegExpExecArray => match != null)
    .map((match) => Number(match[1]))
  const next = Math.max(sameType.length, 0, ...suffixes) + 1
  return `${prefix} ${next}`
}

export function realEstatePropertiesFor(form: PropertyAnswersLike): RealEstatePropertyInput[] {
  if (Array.isArray(form.realEstateProperties)) {
    return form.realEstateProperties.map((property) => ({
      id: typeof property.id === 'string' ? property.id : undefined,
      name: typeof property.name === 'string' ? property.name : '',
      propertyType: typeof property.propertyType === 'string' ? property.propertyType : '',
      assetBreakdown: Array.isArray(property.assetBreakdown)
        ? property.assetBreakdown.filter((asset): asset is PropertyAssetKey =>
            PROPERTY_ASSET_OPTIONS.some((option) => option.value === asset))
        : [],
      nameCustomized: property.nameCustomized === true,
    }))
  }
  const count = Math.max(0, Math.min(500, Math.floor(Number(form.propertyCount ?? 0) || 0)))
  const types = (form.propertyTypes ?? []).filter((type): type is string => typeof type === 'string' && type.trim() !== '')
  const tracked = (form.depreciationTracking ?? []).flatMap((asset) => {
    if (asset === 'furniture_fixtures') return ['appliances', 'furniture'] as PropertyAssetKey[]
    if (PROPERTY_ASSET_OPTIONS.some((option) => option.value === asset)) return [asset as PropertyAssetKey]
    return []
  })
  const assets = [...new Set(tracked.length > 0 ? [...tracked, 'depreciation' as PropertyAssetKey] : [])]
  const properties: RealEstatePropertyInput[] = []
  for (let index = 0; index < count; index += 1) {
    const propertyType = types.length > 0 ? types[index % types.length] : ''
    properties.push({
      name: propertyType ? defaultPropertyName(propertyType, properties) : `Property ${index + 1}`,
      propertyType,
      assetBreakdown: [...assets],
      nameCustomized: false,
    })
  }
  return properties
}

export function propertyDepreciationPlan(property: RealEstatePropertyInput): {
  depreciation: Record<string, { value: null; known: false }> | null
  trackDepreciation: boolean
} {
  const fields = property.assetBreakdown.filter((asset) => asset !== 'depreciation')
  return {
    depreciation: fields.length > 0
      ? Object.fromEntries(fields.map((field) => [field, { value: null, known: false }]))
      : null,
    trackDepreciation: property.assetBreakdown.includes('depreciation'),
  }
}
