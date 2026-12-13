import { filesApi } from '@/api/files/files.api'
import { actionOptions } from '@/api/resources/action-options'
import { safesheetsApi } from './safesheets.api'

const permission = 'accounting.safesheet'
const read = (source: string, resourceType: string, message: string) =>
  actionOptions(permission, source, 'read', resourceType, message)
const update = (source: string, resourceType: string, message: string) =>
  actionOptions(permission, source, 'update', resourceType, message)
const remove = (source: string, resourceType: string, message: string) =>
  actionOptions('accounting.safesheet.deleteEntry', source, 'delete', resourceType, message)

function createSafesheetService(basePath: string, source: string) {
  return {
    get<T = unknown>(site: string, from: string, to: string, sortAssigned: boolean) {
      return safesheetsApi.get<T>(
        site,
        { from, to, sortAssigned },
        read(source, 'safesheet', `Safesheet viewed for ${site} from ${from} to ${to}`),
        basePath,
      )
    },

    addEntry<T = unknown>(site: string, input: { date: string; description?: string; cashIn?: number; cashExpenseOut?: number; cashDepositBank?: number }) {
      return safesheetsApi.addEntry<T>(
        site,
        input,
        update(source, 'safesheet-entry', `Safesheet entry addition requested for ${site}`),
        basePath,
      )
    },

    updateEntry<T = unknown>(site: string, entryId: string, input: Record<string, unknown>) {
      return safesheetsApi.updateEntry<T>(
        site,
        entryId,
        input,
        update(source, 'safesheet-entry', `Safesheet entry ${entryId} update requested for ${site}`),
        basePath,
      )
    },

    deleteEntry<T = unknown>(site: string, entryId: string) {
      return safesheetsApi.deleteEntry<T>(
        site,
        entryId,
        remove(source, 'safesheet-entry', `Safesheet entry ${entryId} deletion requested for ${site}`),
        basePath,
      )
    },

    uploadPhoto(file: File, site: string, entryId: string) {
      return filesApi.upload(file, {
        auth: false,
        actionContext: {
          action: 'create',
          resourceType: 'safesheet-photo',
          source,
          message: `Safesheet photo upload requested for entry ${entryId} at ${site}`,
        },
      })
    },
  }
}

export const safesheetService = createSafesheetService('/safesheets', 'safesheet.page')
export const safesheetPostgresService = createSafesheetService('/safesheet-postgres', 'safesheet-postgres.page')

export function runSafesheetBackfill(apply: boolean) {
  return safesheetsApi.backfill(apply, actionOptions(
    'settings.maintenance', 'settings.safesheet-backfill', apply ? 'create' : 'read', 'safesheet',
    apply ? 'Safe Sheet backfill requested' : 'Safe Sheet backfill preview requested',
  ))
}
