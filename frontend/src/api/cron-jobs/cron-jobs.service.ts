import { isApiError } from '@/api/core/errors'
import { cronJobsApi } from './cron-jobs.api'
export type { CronJob, CronRun, CronRunStatus, CronManualAction, CronManualField, CronManualParameters } from './cron-jobs.api'

export const cronJobsService = cronJobsApi

export function cronJobErrorMessage(error: unknown, fallback: string) {
  if (isApiError(error)) {
    if (error.status === 401) return 'Your session has expired. Sign in again to use Cron Jobs.'
    if (error.status === 403) return 'You don’t have permission to perform this action.'
    if (error.status === 400 || error.status === 404 || error.status === 409 || error.status === 503) return error.message
  }
  return fallback
}

export function cronRunFromError(error: unknown) {
  if (!isApiError(error) || (error.status !== 409 && error.status !== 503)) return undefined
  const details = error.details as { runId?: unknown } | undefined
  return typeof details?.runId === 'string' && details.runId ? details.runId : undefined
}
