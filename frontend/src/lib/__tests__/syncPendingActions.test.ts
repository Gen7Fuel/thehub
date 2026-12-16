import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ApiError } from '@/api/core/errors'

const {
  mockAxiosGet,
  mockAxiosPost,
  mockGetPendingActionEntries,
  mockDeletePendingAction,
  mockUpdatePendingAction,
  mockGetPayableRequestId,
  mockSaveOrderRec,
  mockIsActuallyOnline,
  mockResolveLocationAndCreate,
  mockCreatePurchaseOrder,
} = vi.hoisted(() => ({
  mockAxiosGet: vi.fn(),
  mockAxiosPost: vi.fn(),
  mockGetPendingActionEntries: vi.fn(),
  mockDeletePendingAction: vi.fn().mockResolvedValue(undefined),
  mockUpdatePendingAction: vi.fn().mockResolvedValue(undefined),
  mockGetPayableRequestId: vi.fn().mockResolvedValue('a1f76d55-c883-48b5-81ba-2a46dcb19c33'),
  mockSaveOrderRec: vi.fn().mockResolvedValue(undefined),
  mockIsActuallyOnline: vi.fn().mockResolvedValue(true),
  mockResolveLocationAndCreate: vi.fn().mockResolvedValue({ _id: 'payable-1' }),
  mockCreatePurchaseOrder: vi.fn().mockResolvedValue({ _id: 'txn-1' }),
}))

vi.mock('axios', () => ({
  default: {
    get: mockAxiosGet,
    post: mockAxiosPost,
    put: vi.fn(),
    patch: vi.fn(),
    isAxiosError: (err: any) => !!(err && err.isAxiosErr),
  },
  isAxiosError: (err: any) => !!(err && err.isAxiosErr),
}))

vi.mock('@/lib/orderRecIndexedDB', () => ({
  getPendingActionEntries: mockGetPendingActionEntries,
  deletePendingAction: mockDeletePendingAction,
  updatePendingAction: mockUpdatePendingAction,
  getPayableRequestId: mockGetPayableRequestId,
  saveOrderRec: mockSaveOrderRec,
}))

vi.mock('@/lib/network', () => ({
  isActuallyOnline: mockIsActuallyOnline,
}))

vi.mock('@/api/payables/payables.service', () => ({
  payablesService: { resolveLocationAndCreate: mockResolveLocationAndCreate },
}))

vi.mock('@/api/purchase-orders/purchase-orders.service', () => ({
  purchaseOrdersService: { create: mockCreatePurchaseOrder },
}))

vi.mock('@/api/order-rec/order-rec.service', () => ({
  orderRecService: {
    addComment: (order: any, input: unknown) => mockAxiosPost(
      `/api/order-rec/${order._id || order}/comments`, input, expect.anything(),
    ).then((response: any) => response.data),
    updateItem: vi.fn(), update: vi.fn(), updateNote: vi.fn(),
  },
}))

import { syncPendingActions, triggerBackgroundSync } from '../utils'

vi.mock('@/api/cdn/cdn.service', () => ({
  cdnService: {
    uploadBase64Image: (base64Data: string, fileName: string) =>
      mockAxiosPost('/cdn/upload-base64', { base64Data, fileName }).then((response: any) => response.data),
  },
}))

const poAction = (overrides: Record<string, any> = {}) => ({
  type: 'CREATE_PURCHASE_ORDER',
  receipt: 'data:image/png;base64,abc',
  payload: { source: 'PO', customerName: 'Jane Doe', date: '2026-01-01', stationName: 'Rankin' },
  queuedAt: 1,
  ...overrides,
})

const payableAction = (overrides: Record<string, any> = {}) => ({
  type: 'CREATE_PAYABLE',
  images: ['data:image/png;base64,abc'],
  payload: { vendorName: 'Shell Canada', location: 'Rankin', notes: '', paymentMethod: 'safe', amount: 100, date: '2026-01-01' },
  queuedAt: 1,
  ...overrides,
})

it.each([undefined, 408, 429, 500, 503])('keeps wrapped API failure %s queued for retry', async (status) => {
  const original = Object.assign(new Error('Temporary failure'), {
    isAxiosErr: true,
    response: status == null ? undefined : { status, data: { message: 'Temporary failure' } },
  })
  mockCreatePurchaseOrder.mockRejectedValue(new ApiError(original))
  mockGetPendingActionEntries.mockResolvedValue([{ key: 91, action: poAction() }])
  await syncPendingActions()
  expect(mockUpdatePendingAction).not.toHaveBeenCalledWith(91, expect.objectContaining({ failed: true }))
  expect(mockDeletePendingAction).not.toHaveBeenCalled()
})

beforeEach(() => {
  vi.clearAllMocks()
  mockIsActuallyOnline.mockResolvedValue(true)
  mockResolveLocationAndCreate.mockResolvedValue({ _id: 'payable-1' })
  mockCreatePurchaseOrder.mockResolvedValue({ _id: 'txn-1' })
  // Default: locations lookup resolves, and both the receipt/image upload
  // and the create-record POST succeed.
  mockAxiosGet.mockResolvedValue({ data: [{ _id: 'loc-1', stationName: 'Rankin' }] })
  mockAxiosPost.mockImplementation((url: string) => {
    if (url.includes('upload-base64')) return Promise.resolve({ data: { filename: 'uploaded.jpg' } })
    return Promise.resolve({ status: 201, data: { _id: 'txn-1' } })
  })
})

describe('syncPendingActions — per-key delete, no blanket clear', () => {
  it('deletes a successfully-synced action individually by its key', async () => {
    mockGetPendingActionEntries
      .mockResolvedValueOnce([{ key: 1, action: poAction() }])
      .mockResolvedValueOnce([]) // next pass: nothing left, loop terminates

    await syncPendingActions()

    expect(mockCreatePurchaseOrder).toHaveBeenCalledWith(
      expect.objectContaining({ receipt: 'uploaded.jpg' }),
      'po.offline-sync',
    )
    expect(mockDeletePendingAction).toHaveBeenCalledWith(1)
    expect(mockDeletePendingAction).toHaveBeenCalledTimes(1)
  })

  it('picks up an action added concurrently during a sync pass instead of losing it', async () => {
    // Simulates: item 1 exists at the start; item 2 gets queued by other
    // code (e.g. a second PO submitted) while item 1 is being processed.
    // A fresh read each pass means item 2 is picked up on the next pass
    // instead of being wiped by a blanket clear-the-whole-store call.
    mockGetPendingActionEntries
      .mockResolvedValueOnce([{ key: 1, action: poAction() }])
      .mockResolvedValueOnce([{ key: 2, action: poAction({ payload: { ...poAction().payload, customerName: 'Second' } }) }])
      .mockResolvedValueOnce([])

    await syncPendingActions()

    expect(mockDeletePendingAction).toHaveBeenCalledWith(1)
    expect(mockDeletePendingAction).toHaveBeenCalledWith(2)
    expect(mockCreatePurchaseOrder).toHaveBeenCalledTimes(2)
  })
})

describe('syncPendingActions — CREATE_PAYABLE (Payout module)', () => {
  it('uploads each attached image, resolves the station name to a location ObjectId, then posts the payable', async () => {
    mockGetPendingActionEntries
      .mockResolvedValueOnce([{ key: 1, action: payableAction({ images: ['data:image/png;base64,a', 'data:image/png;base64,b'] }) }])
      .mockResolvedValueOnce([])

    await syncPendingActions()

    expect(mockAxiosPost.mock.calls.filter(([url]) => url === '/cdn/upload-base64')).toHaveLength(2)
    expect(mockResolveLocationAndCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        vendorName: 'Shell Canada',
        location: 'Rankin',
        images: ['uploaded.jpg', 'uploaded.jpg'],
        requestId: 'a1f76d55-c883-48b5-81ba-2a46dcb19c33',
      })
    )
    expect(mockDeletePendingAction).toHaveBeenCalledWith(1)
  })

  it('reuses the queued request ID after the first response is lost', async () => {
    const requestId = 'dc32ed70-f3d8-430b-8896-e8585b53b03a'
    const queued = payableAction({ images: [], payload: { ...payableAction().payload, requestId } })
    mockGetPendingActionEntries.mockReset().mockResolvedValue([])
    mockGetPendingActionEntries.mockResolvedValueOnce([{ key: 5, action: queued }])
    mockResolveLocationAndCreate.mockRejectedValueOnce(new ApiError(Object.assign(new Error('Network error'), {
      isAxiosErr: true,
    })))

    await syncPendingActions()
    mockGetPendingActionEntries.mockResolvedValueOnce([{ key: 5, action: queued }])
    await syncPendingActions()

    expect(mockResolveLocationAndCreate.mock.calls.map(([input]) => input.requestId)).toEqual([requestId, requestId])
    expect(mockGetPayableRequestId).not.toHaveBeenCalled()
    expect(mockDeletePendingAction).toHaveBeenCalledTimes(1)
  })

  it('succeeds with no image uploads when the payable has no attachments', async () => {
    mockGetPendingActionEntries
      .mockResolvedValueOnce([{ key: 2, action: payableAction({ images: [] }) }])
      .mockResolvedValueOnce([])

    await syncPendingActions()

    expect(mockAxiosPost.mock.calls.filter(([url]) => url === '/cdn/upload-base64')).toHaveLength(0)
    expect(mockResolveLocationAndCreate).toHaveBeenCalledWith(expect.objectContaining({ images: [] }))
    expect(mockDeletePendingAction).toHaveBeenCalledWith(2)
  })

  it('permanently fails (does not retry) when the queued station name matches no location', async () => {
    mockResolveLocationAndCreate.mockRejectedValueOnce(new Error('Location "Rankin" not found'))
    mockGetPendingActionEntries
      .mockResolvedValueOnce([{ key: 3, action: payableAction() }])
      .mockResolvedValueOnce([])

    await syncPendingActions()

    expect(mockUpdatePendingAction).toHaveBeenCalledWith(3, expect.objectContaining({
      failed: true,
      failureReason: 'Location "Rankin" not found',
    }))
    expect(mockDeletePendingAction).not.toHaveBeenCalled()
    // Never reached the create-payable POST.
    expect(mockResolveLocationAndCreate).toHaveBeenCalledTimes(1)
  })
})

describe('syncPendingActions — retryable vs. permanent failure classification', () => {
  it('marks a 403 (permission denied) as permanently failed and does not retry it on a later call', async () => {
    const err403 = Object.assign(new Error('Forbidden'), {
      isAxiosErr: true,
      response: { status: 403, data: { message: 'Permission denied' } },
    })
    mockCreatePurchaseOrder.mockRejectedValue(err403)
    mockGetPendingActionEntries
      .mockResolvedValueOnce([{ key: 5, action: poAction() }])
      .mockResolvedValueOnce([]) // failed entries are excluded from "actionable" on the next pass

    await syncPendingActions()

    expect(mockUpdatePendingAction).toHaveBeenCalledWith(5, expect.objectContaining({
      failed: true,
      failureReason: 'Permission denied',
    }))
    expect(mockDeletePendingAction).not.toHaveBeenCalled()

    // A later call sees the entry already marked failed — it must be
    // excluded from "actionable" and never retried.
    mockGetPendingActionEntries.mockReset()
    mockGetPendingActionEntries.mockResolvedValue([{ key: 5, action: poAction({ failed: true }) }])
    mockCreatePurchaseOrder.mockClear()

    await syncPendingActions()

    expect(mockCreatePurchaseOrder).not.toHaveBeenCalled()
  })

  it('marks a 409 (duplicate PO number) as permanently failed', async () => {
    const err409 = Object.assign(new Error('Conflict'), {
      isAxiosErr: true,
      response: { status: 409, data: { message: 'PO number already exists.' } },
    })
    mockCreatePurchaseOrder.mockRejectedValue(err409)
    mockGetPendingActionEntries
      .mockResolvedValueOnce([{ key: 8, action: poAction() }])
      .mockResolvedValueOnce([])

    await syncPendingActions()

    expect(mockUpdatePendingAction).toHaveBeenCalledWith(8, expect.objectContaining({
      failed: true,
      failureReason: 'PO number already exists.',
    }))
  })

  it('leaves a network/timeout failure (no response at all) queued for retry', async () => {
    const networkErr = Object.assign(new Error('Network Error'), { isAxiosErr: true })
    mockAxiosPost.mockImplementation((url: string) => {
      if (url.includes('upload-base64')) return Promise.reject(networkErr)
      return Promise.resolve({ status: 201, data: {} })
    })
    mockGetPendingActionEntries.mockResolvedValue([{ key: 9, action: poAction() }])

    await syncPendingActions()

    // Marked syncing while the attempt was in flight, then cleared back to
    // plain "pending" on failure — never marked failed/deleted.
    expect(mockUpdatePendingAction).toHaveBeenCalledWith(9, { syncing: true })
    expect(mockUpdatePendingAction).toHaveBeenCalledWith(9, { syncing: false })
    expect(mockUpdatePendingAction).not.toHaveBeenCalledWith(9, expect.objectContaining({ failed: true }))
    expect(mockDeletePendingAction).not.toHaveBeenCalled()
  })

  it('leaves a 500 failure queued for retry, not marked permanently failed', async () => {
    const err500 = Object.assign(new Error('Server Error'), { isAxiosErr: true, response: { status: 500 } })
    mockCreatePurchaseOrder.mockRejectedValue(err500)
    mockGetPendingActionEntries.mockResolvedValue([{ key: 3, action: poAction() }])

    await syncPendingActions()

    expect(mockUpdatePendingAction).toHaveBeenCalledWith(3, { syncing: true })
    expect(mockUpdatePendingAction).toHaveBeenCalledWith(3, { syncing: false })
    expect(mockUpdatePendingAction).not.toHaveBeenCalledWith(3, expect.objectContaining({ failed: true }))
    expect(mockDeletePendingAction).not.toHaveBeenCalled()
  })
})

describe('syncPendingActions — "syncing" flag (drives the list page\'s "Sending…" status)', () => {
  it('marks the entry syncing before its network call starts, one at a time', async () => {
    mockGetPendingActionEntries
      .mockResolvedValueOnce([
        { key: 1, action: poAction({ payload: { ...poAction().payload, customerName: 'First' } }) },
        { key: 2, action: poAction({ payload: { ...poAction().payload, customerName: 'Second' } }) },
      ])
      .mockResolvedValueOnce([])

    await syncPendingActions()

    // Compare invocation order across the two mocks (a shared global call
    // counter, jest/vitest-compatible) without overriding either mock's
    // implementation — avoids leaking state into later tests.
    const syncStart = (key: number) => {
      const i = mockUpdatePendingAction.mock.calls.findIndex(([k, patch]) => k === key && patch?.syncing === true)
      return mockUpdatePendingAction.mock.invocationCallOrder[i]
    }
    const deleted = (key: number) => {
      const i = mockDeletePendingAction.mock.calls.findIndex(([k]) => k === key)
      return mockDeletePendingAction.mock.invocationCallOrder[i]
    }

    // Item 1 is fully synced (marked syncing, then deleted) strictly before
    // item 2 is even marked syncing — confirms one-at-a-time processing.
    expect(syncStart(1)).toBeLessThan(deleted(1))
    expect(deleted(1)).toBeLessThan(syncStart(2))
  })

  it('never sets syncing on a permanent failure without also clearing it', async () => {
    const err403 = Object.assign(new Error('Forbidden'), {
      isAxiosErr: true,
      response: { status: 403, data: { message: 'Permission denied' } },
    })
    mockCreatePurchaseOrder.mockRejectedValue(err403)
    mockGetPendingActionEntries
      .mockResolvedValueOnce([{ key: 6, action: poAction() }])
      .mockResolvedValueOnce([])

    await syncPendingActions()

    expect(mockUpdatePendingAction).toHaveBeenCalledWith(6, { syncing: true })
    expect(mockUpdatePendingAction).toHaveBeenCalledWith(6, expect.objectContaining({
      failed: true,
      syncing: false,
    }))
  })
})

describe('syncPendingActions — overlapping-call guard', () => {
  it('collapses a second concurrent call into a no-op instead of double-processing', async () => {
    let resolveEntries: (v: any) => void = () => {}
    const entriesPromise = new Promise((r) => { resolveEntries = r })
    mockGetPendingActionEntries.mockImplementation(() => entriesPromise)

    const p1 = syncPendingActions()
    const p2 = syncPendingActions() // should short-circuit immediately — syncInFlight is already true

    // p1's loop has its own internal 300ms delay before it calls
    // getPendingActionEntries() for the first time — wait for that to
    // actually happen before resolving, otherwise resolveEntries() would
    // still be the pre-assignment no-op and p1 would hang forever.
    await vi.waitFor(() => expect(mockGetPendingActionEntries).toHaveBeenCalled(), { timeout: 2000 })
    resolveEntries([])

    await Promise.all([p1, p2])

    expect(mockGetPendingActionEntries).toHaveBeenCalledTimes(1)
  }, 10000)
})

describe('triggerBackgroundSync', () => {
  it('does not attempt to sync when isActuallyOnline resolves false', async () => {
    mockIsActuallyOnline.mockResolvedValue(false)

    await triggerBackgroundSync()

    expect(mockGetPendingActionEntries).not.toHaveBeenCalled()
  })

  it('syncs when isActuallyOnline resolves true', async () => {
    mockIsActuallyOnline.mockResolvedValue(true)
    mockGetPendingActionEntries.mockResolvedValue([])

    await triggerBackgroundSync()

    expect(mockGetPendingActionEntries).toHaveBeenCalled()
  })
})

describe('syncPendingActions — ADD_ORDER_REC_COMMENT', () => {
  it('posts the queued message to the order rec and saves the refreshed record', async () => {
    mockAxiosPost.mockResolvedValue({ data: { _id: 'rec-1', comments: [{ text: 'Not on this order rec: GTIN 1, count: 2' }] } })
    mockGetPendingActionEntries
      .mockResolvedValueOnce([
        { key: 7, action: { type: 'ADD_ORDER_REC_COMMENT', orderId: 'rec-1', text: 'Not on this order rec: GTIN 1, count: 2' } },
      ])
      .mockResolvedValueOnce([])

    await syncPendingActions()

    expect(mockAxiosPost).toHaveBeenCalledWith(
      '/api/order-rec/rec-1/comments',
      { text: 'Not on this order rec: GTIN 1, count: 2', photos: [] },
      expect.anything(),
    )
    expect(mockSaveOrderRec).toHaveBeenCalledWith(expect.objectContaining({ id: 'rec-1' }))
    expect(mockDeletePendingAction).toHaveBeenCalledWith(7)
  }, 10000)
})
