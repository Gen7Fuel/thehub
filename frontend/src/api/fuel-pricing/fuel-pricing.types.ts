export type FuelPricingSource =
  | 'fuel-pricing.dashboard'
  | 'fuel-pricing.desktop'
  | 'fuel-pricing.mobile'
  | 'fuel-pricing.verification'

export interface FuelPriceSubmission {
  locationId: string
  stationName: string
  prices: Record<string, number>
  isScheduled: boolean
  scheduledDateTime: string | null
}

export interface FuelScheduleUpdate {
  locationId: string
  prices: Record<string, number>
  scheduledDateTime: string
}

export interface FuelPriceVerification {
  locationId: string
  filename: string
  infonetFilename?: string | null
}

export interface FuelPriceVerificationGrade {
  gradeId: string
  label: string
  color?: string
  legacyCode?: string | null
  oldPrice: number | null
  newPrice: number
}

export interface FuelPriceVerificationPayload {
  stationName: string
  site?: string
  locationId: string
  changedGrades: FuelPriceVerificationGrade[]
  unchangedGrades: FuelPriceVerificationGrade[]
  hasStructuralChanges: boolean
  hasInfonet?: boolean
  batchTimestamp?: string
}

export interface PendingFuelPriceVerification {
  requiresVerification: boolean
  payload?: FuelPriceVerificationPayload
}

interface FuelPricingLogUser {
  id: string
  fullName: string
  email: string
}

export interface FuelPricingLog {
  id: number
  dateSK: string
  dayName: string
  fuelGrade: string
  fuelGradeColor?: string
  currentPrice: number
  previousPrice: number | null
  imageUrl: string | null
  infonetImageUrl: string | null
  postedBy: FuelPricingLogUser | null
  receivedBy: FuelPricingLogUser | null
  postedAt: string | null
  receivedAt: string | null
}

export interface FuelPricingMutationResponse {
  success?: boolean
  message?: string
  autoDeferred?: boolean
  isScheduled?: boolean
  updatesApplied?: number
}
export interface DashboardPricingGrade {
  gradeId: string
  marketGradeCode: string
  name: string
  color: string
}

export interface FuelTickerGrade {
  grade: string
  gradeId?: string | null
  marketGradeCode?: string | null
  color?: string | null
  sortOrder?: number | null
  price: string
  updatedAt: string
}

export interface FuelTickerStation {
  stationName: string
  site?: string
  grades: FuelTickerGrade[]
}
export interface PricingGradeInput {
  name: string
  shortName: string
  color: string
  active: boolean
  dashboardVisibility: boolean
}

export interface PricingGrade extends PricingGradeInput {
  gradeId: string
  marketGradeCode: string | null
  sortOrder: number
  createdAt: string
  updatedAt: string
}

export interface PricingGradeStore {
  _id: string
  stationName: string
  site?: string
  availableGradeIds?: string[]
}
