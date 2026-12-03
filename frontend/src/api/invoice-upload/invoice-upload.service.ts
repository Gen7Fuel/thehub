import type { RequestOptions } from '@/api/core/types'
import { invoiceUploadApi } from './invoice-upload.api'

const ctx = (source: string, action: 'read' | 'create' | 'update', message: string, permission = 'uploadInvoice'): RequestOptions => ({
  permission, actionContext: { source, action, resourceType: 'invoice-upload', message },
})

export type InvoicePhotoCheck =
  | { quality: 'retake'; score: number }
  | { quality: 'warning' | 'clear'; score: number; checkToken: string }

type InvoicePhotoStatus =
  | { status: 'ready'; name: string; score: number }
  | { status: 'uploading' | 'failed' }

export type InvoicePhotoMode = 'create' | 'edit'
export type InvoicePage =
  | { preview: string; name: string }
  | { preview: string; uploadId: string }

const photoContext = (mode: InvoicePhotoMode, action: 'read' | 'create' | 'update', message: string) =>
  mode === 'edit'
    ? ctx('upload-invoice.detail', action === 'read' ? 'read' : 'update', message, 'uploadInvoice.list')
    : ctx('upload-invoice.form', action, message)

async function waitForPhoto(uploadId: string, mode: InvoicePhotoMode): Promise<{ uploadId: string; name: string }> {
  const signal = AbortSignal.timeout(120_000)
  const options = { ...photoContext(mode, 'read', 'Invoice photo upload checked'), signal }
  while (!signal.aborted) {
    const photo = await invoiceUploadApi.photoStatus<InvoicePhotoStatus>(uploadId, options)
    if (photo.status === 'ready') return { uploadId, name: photo.name }
    if (photo.status === 'failed') throw new Error('Photo upload failed. Open this page and retake it.')
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
  throw new Error('The photo is still uploading. Try submitting again shortly.')
}

export const invoiceUploadService = {
  checkPhoto(file: File, signal: AbortSignal, mode: InvoicePhotoMode) {
    return invoiceUploadApi.postPhoto<InvoicePhotoCheck>('photos/check', file, {
      ...photoContext(mode, 'create', 'Invoice photo checked'),
      signal,
    })
  },
  keepPhoto(file: File, checkToken: string, signal: AbortSignal, mode: InvoicePhotoMode) {
    return invoiceUploadApi.postPhoto<{ uploadId: string }>('photos', file, {
      ...photoContext(mode, 'create', 'Invoice photo queued'),
      signal,
    }, checkToken)
  },
  resolvePhotos(pages: InvoicePage[], mode: InvoicePhotoMode) {
    return Promise.all(pages.map(async (page, index) => {
      if ('name' in page) return page.name
      try {
        return await waitForPhoto(page.uploadId, mode)
      } catch (error) {
        throw new Error(`Page ${index + 1}: ${error instanceof Error ? error.message : 'Upload could not be checked.'}`)
      }
    }))
  },
  vendors<T>() { return invoiceUploadApi.vendors<T>(ctx('upload-invoice.form', 'read', 'Invoice vendor list loaded for invoice entry')) },
  list<T>(query: Record<string, unknown>, site: string, from?: string, to?: string) {
    const range = from || to ? ` from ${from || 'start'} to ${to || 'end'}` : ''
    return invoiceUploadApi.list<T>(query, ctx('upload-invoice.list', 'read', `Uploaded invoices viewed for ${site || 'all sites'}${range}`, 'uploadInvoice.list'))
  },
  get<T>(id: string) { return invoiceUploadApi.get<T>(id, ctx('upload-invoice.detail', 'read', `Uploaded invoice ${id} opened for editing`, 'uploadInvoice.list')) },
  create<T extends { siteName?: string; vendorName?: string; docNumber?: string }, R = unknown>(input: T) {
    return invoiceUploadApi.create<T, R>(input, ctx('upload-invoice.form', 'create', `Invoice ${input.docNumber || 'without document number'} from ${input.vendorName || 'selected vendor'} submitted for ${input.siteName || 'unknown site'}`))
  },
  update<T extends { siteName?: string; vendorName?: string; docNumber?: string }, R = unknown>(id: string, input: T) {
    return invoiceUploadApi.update<T, R>(id, input, ctx('upload-invoice.detail', 'update', `Invoice ${input.docNumber || id} from ${input.vendorName || 'selected vendor'} updated for ${input.siteName || 'unknown site'}`, 'uploadInvoice.list'))
  },
}
