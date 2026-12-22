import { documentationService } from '@/api/documentation/documentation.service'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { SectionDraft } from './SectionEditor'
import { useAuth } from '@/context/AuthContext'
import { DateTime } from 'luxon'

export function archiveDeletionDate(...archivedDates: (string | null | undefined)[]) {
  const dates = archivedDates.filter((date): date is string => Boolean(date))
    .map((date) => DateTime.fromISO(date, { zone: 'America/Toronto' })).filter((date) => date.isValid)
    .map((date) => date.plus({ months: 1 }).set({ day: date.day < 15 ? 1 : 15 }))
    .sort((a, b) => a.toMillis() - b.toMillis())
  return dates[0]?.toLocaleString(DateTime.DATE_FULL)
}

export const collectionsPath = '/documentation/collections'
export const collectionRoute = '/docs/$collectionId'
export const documentRoute = '/docs/$collectionId/$documentId'
export const sectionRoute = '/docs/$collectionId/$documentId/$sectionId'
export const listKey = (path: string) => ['docs', path]
export const documentListPath = (collectionId: string) => `${collectionsPath}/${collectionId}/documents`
export const sectionListPath = (collectionId: string, documentId: string) => `${documentListPath(collectionId)}/${documentId}/sections`
export const collectionPermission = 'docManager.collections'
export const documentPermission = `${collectionPermission}.documents`
export const sectionPermission = `${documentPermission}.sections`
export const documentVisibility = `${documentPermission}.edit.visibility`
export const sectionVisibility = `${sectionPermission}.edit.visibility`
export const sectionLink = `${sectionPermission}.edit.linkPage`
export const documentPublish = `${documentPermission}.preview.publish`
export const documentHistory = `${documentPermission}.preview.viewPreviousVersion`
export const sectionHistory = `${sectionPermission}.preview.viewPreviousVersion`
export const docsHeaders = (permission: string) => ({ 'X-Required-Permission': permission })

type AccessNode = boolean | { [key: string]: AccessNode | undefined }
export function useDocsPermissions() {
  const { user } = useAuth()
  return (path: string) => {
    let node = user?.access as AccessNode | undefined
    for (const key of path.split('.')) {
      node = typeof node === 'object' && node ? node[key] : undefined
      if (node !== true && (typeof node !== 'object' || !node || node.value !== true)) return false
    }
    return true
  }
}

function listPermission(path: string) {
  if (path === collectionsPath) return collectionPermission
  if (path.endsWith('/documents')) return documentPermission
  return sectionPermission
}

export function useDocsList<T>(path: string, enabled = true, permission = listPermission(path)) {
  return useQuery({
    queryKey: listKey(path), enabled,
    queryFn: async ({ signal }) => (await documentationService.listDrafts<T[]>(path, { signal, headers: docsHeaders(permission) })).data,
  })
}

export function useDocsWrite(path: string) {
  const cache = useQueryClient()
  return useMutation({
    mutationFn: async ({ method, id, data, permission }: {
      method: 'post' | 'patch' | 'delete'; id?: string; data?: object; permission?: string
    }) => {
      const action = method === 'delete' || id?.endsWith('/restore') ? 'archive' : method === 'post' ? 'add' : 'edit'
      return (await documentationService.writeDraft<{ _id: string }>({
        method, url: id ? `${path}/${id}` : path, data,
        headers: docsHeaders(permission ?? `${listPermission(path)}.${action}`),
      })).data
    },
    onSuccess: async (_, { data, id }) => {
      await cache.invalidateQueries({ queryKey: listKey(path), exact: true })
      if (data && ['visibilityMode', 'permissionIds', 'audienceRestriction', 'defaultAudience', 'isHubGuide'].some((key) => Object.hasOwn(data, key))) {
        await cache.invalidateQueries({ queryKey: ['docs', 'visibility-options'] })
      }
      if (path.endsWith('/sections')) {
        await cache.invalidateQueries({ queryKey: listKey(path.replace(/\/sections$/, '/preview')), exact: true })
        await cache.invalidateQueries({ queryKey: listKey(path.replace(/\/[^/]+\/sections$/, '')), exact: true })
        await cache.invalidateQueries({ queryKey: ['docs', 'section-versions'] })
      } else {
        await cache.invalidateQueries({ queryKey: ['docs', 'copy-sources'] })
        if (path.endsWith('/documents') && id && !id.includes('/')) {
          await cache.invalidateQueries({ queryKey: listKey(`${path}/${id}/preview`), exact: true })
          await cache.invalidateQueries({ queryKey: ['docs', 'section-versions'] })
        }
      }
    },
  })
}

export interface Collection {
  _id: string; name: string; archivedAt: string | null; isHubGuide?: boolean
  defaultAudience?: VisibilityRestriction['audienceRestriction']
}
export type VisibilityMode = 'hubPermissions' | 'rolesAndUsers'
export interface VisibilityRestriction {
  permissionIds?: number[]
  permissionPaths?: Record<string, string>
  audienceRestriction?: { roleIds?: string[]; userIds?: string[]; explicitUsers?: boolean }
  stationIds?: string[]
}
export interface Document extends VisibilityRestriction {
  _id: string; title: string; archivedAt: string | null; applicablePageLink?: string | null; visibilityMode?: VisibilityMode
  draftRestoreGeneration?: number
  hasDraft?: boolean
}
export interface Section extends SectionDraft, VisibilityRestriction {
  _id: string; parentSectionId: string | null; archivedAt: string | null; applicablePageLink?: string | null
  draftRestoreGeneration?: number
  hasDraft?: boolean
}
export function editablePageLink(link?: string | null) {
  if (link?.startsWith('/') && !link.startsWith('//')) return `https://app.gen7fuel.com${link}`
  return link ?? ''
}

export function orderedSections(sections: Section[], documentReadOnly = false) {
  const counters = new Map<string | null, number>()
  const labels = new Map<string, string>()
  const archived = new Set<string>()
  return sections.map((section) => {
    const parent = section.parentSectionId
    const readOnly = Boolean(section.archivedAt || (parent && archived.has(parent)))
    if (readOnly) {
      archived.add(section._id)
      return { ...section, number: '', readOnly }
    }
    const index = (counters.get(parent) ?? 0) + 1
    counters.set(parent, index)
    const number = parent ? labels.get(parent) + '.' + index : String(index)
    labels.set(section._id, number)
    return { ...section, number, readOnly: documentReadOnly }
  })
}

export type OutlineSection = ReturnType<typeof orderedSections>[number]

export function inheritedStationIds(document: Document, outline: OutlineSection[], parentId: string | null) {
  let allowed = document.stationIds?.length ? document.stationIds : undefined
  const records = new Map(outline.map((item) => [item._id, item]))
  while (parentId) {
    const parent = records.get(parentId)
    if (!parent) return []
    const stations = parent.stationIds
    if (stations?.length) allowed = allowed ? allowed.filter((id) => stations.includes(id)) : stations
    parentId = parent.parentSectionId
  }
  return allowed
}
