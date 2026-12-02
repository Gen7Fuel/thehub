import { apiClient } from '@/api/core/clients'
import { isApiError } from '@/api/core/errors'
import { requestConfig } from '@/api/core/request-context'
import { actionOptions } from '@/api/resources/action-options'

export type CronRunStatus = 'queued' | 'running' | 'succeeded' | 'partial' | 'failed' | 'skipped' | 'interrupted'

export interface CronRun {
  id: string
  jobKey: string
  status: CronRunStatus
  trigger: string
  scheduledFor?: string | null
  requestedAt: string
  startedAt?: string | null
  finishedAt?: string | null
  interruptedAt?: string | null
  durationMs?: number | null
  reason?: string | null
  droppedLogs?: number | null
}

export interface CronRunDetail extends CronRun {
  logs: { seq: number; at: string; level: string; message: string; context?: unknown }[]
  params?: CronManualParameters
}

interface ManualFieldBase {
  name: string
  label: string
  description?: string
  required?: boolean
}

export type CronManualField = ManualFieldBase & (
  | { type: 'date'; defaultValue?: string; min?: string; max?: string }
  | { type: 'choice'; defaultValue?: string; choices: { value: string; label: string }[] }
  | { type: 'integer'; defaultValue?: number; min?: number; max?: number }
)

export interface CronManualAction {
  impact: string
  fields: CronManualField[]
}

export type CronManualParameters = Record<string, string | number>

export interface CronJob {
  key: string
  name: string
  description: string
  expression?: string | null
  timezone?: string | null
  registered: boolean
  trackingEnabled?: boolean
  manualEnabled: boolean
  manual?: CronManualAction | null
  nextRunAt?: string | null
  lastRun?: CronRun | null
}

interface CronRunPage {
  runs: CronRun[]
  nextCursor?: string | null
}

const base = '/cron-jobs'
const viewPermission = 'settings.cronJobs.view'
const runPermission = 'settings.cronJobs.run'
const runPath = (jobKey: string) => `${base}/${encodeURIComponent(jobKey)}/runs`

function readConfig(message: string, signal?: AbortSignal) {
  return requestConfig({ ...actionOptions(viewPermission, 'settings.cronJobs', 'read', 'cron-job', message), signal })
}

export const cronJobsApi = {
  async list(signal?: AbortSignal) {
    return (await apiClient.get<{ jobs: CronJob[] }>(base, readConfig('Cron job catalog viewed', signal))).data
  },

  async history(jobKey: string, cursor?: string, signal?: AbortSignal) {
    return (await apiClient.get<CronRunPage>(runPath(jobKey), {
      ...readConfig('Cron job run history viewed', signal), params: { cursor },
    })).data
  },

  async detail(jobKey: string, runId: string, signal?: AbortSignal) {
    return (await apiClient.get<{ run: CronRunDetail }>(`${runPath(jobKey)}/${encodeURIComponent(runId)}`,
      readConfig('Cron job run details viewed', signal))).data
  },

  async run({ jobKey, parameters }: { jobKey: string; parameters: CronManualParameters }) {
    return (await apiClient.post<{ run: CronRun }>(runPath(jobKey), parameters,
      requestConfig(actionOptions(runPermission, 'settings.cronJobs', 'create', 'cron-run', 'Manual cron job run requested')))).data
  },
}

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
