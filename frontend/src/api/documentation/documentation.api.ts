import type { AxiosRequestConfig } from 'axios'
import { apiClient } from '@/api/core/clients'

export const documentationApi = {
  listDrafts<T>(path: string, options: AxiosRequestConfig) {
    return apiClient.get<T>(path, options)
  },
  writeDraft<T>(options: AxiosRequestConfig) {
    return apiClient.request<T>(options)
  },
  preview<T>(path: string, options: AxiosRequestConfig) {
    return apiClient.get<T>(path, options)
  },
  changeVersion<T>(path: string, data: unknown, options: AxiosRequestConfig) {
    return apiClient.post<T>(path, data, options)
  },
  versionHistory<T>(path: string, options: AxiosRequestConfig) {
    return apiClient.get<T>(path, options)
  },
  visibilityOptions<T>(options: AxiosRequestConfig) {
    return apiClient.get<T>('/documentation/visibility-options', options)
  },
  uploadImage(path: string, body: FormData, options: AxiosRequestConfig) {
    return apiClient.post<{ imageId: string }>(path, body, options)
  },
  readImage(path: string, options: AxiosRequestConfig) {
    return apiClient.get<Blob>(path, { ...options, responseType: 'blob' })
  },
  previewWord<T>(path: string, body: FormData, options: AxiosRequestConfig) {
    return apiClient.post<T>(path + '/word-preview', body, options)
  },
  importWord<T>(path: string, body: FormData, options: AxiosRequestConfig) {
    return apiClient.post<T>(path + '/word-import', body, options)
  },
  guideUpdates<T>(options: AxiosRequestConfig) {
    return apiClient.get<T>('/documentation-reader/guides', options)
  },
  guideCatalog<T>(options: AxiosRequestConfig) {
    return apiClient.get<T>('/documentation-reader/catalog', options)
  },
  readPublished<T>(path: string, options: AxiosRequestConfig) {
    return apiClient.get<T>(path, options)
  },
  libraryCatalog<T>(signal?: AbortSignal) {
    return apiClient.get<T>('/documentation-reader/library', { signal })
  },
  libraryActivity<T>(signal?: AbortSignal) {
    return apiClient.get<T>('/documentation-reader/library/activity', { signal })
  },
  exportPdf(path: string) {
    return apiClient.get<Blob>(path + '/pdf', { responseType: 'blob' })
  },
}
