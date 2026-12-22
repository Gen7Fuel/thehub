import { useState } from 'react'
import { createFileRoute, Outlet, useNavigate, useParams } from '@tanstack/react-router'
import { DocsEmpty, DocsItemPane } from '@/components/docs/DocsPane'
import { DocumentPreview } from '@/components/docs/DocsPreview'
import { collectionsPath, documentListPath, documentPermission, documentRoute, sectionListPath, useDocsList,
  useDocsPermissions, type Collection, type Document } from '@/components/docs/documentation'

export const Route = createFileRoute('/_navbarLayout/docs/$collectionId')({ component: CollectionWorkspace })

function CollectionWorkspace() {
  const { collectionId } = Route.useParams()
  const documentId = useParams({ from: '/_navbarLayout/docs/$collectionId/$documentId', shouldThrow: false })?.documentId
  const navigate = useNavigate()
  const [previewId, setPreviewId] = useState('')
  const path = documentListPath(collectionId)
  const collections = useDocsList<Collection>(collectionsPath, false)
  const collection = collections.data?.find((item) => item._id === collectionId)
  const can = useDocsPermissions()
  const canRead = can(documentPermission)
  const documents = useDocsList<Document>(path, canRead)
  const current = documents.data?.find((item) => item._id === documentId)
  const preview = documents.data?.find((item) => item._id === previewId)
  if (!canRead) return <DocsEmpty>You need document access to browse this collection.</DocsEmpty>
  return (
    <>
      <DocsItemPane key={collectionId} kind="document" path={path} items={documents.data ?? []}
        selectedId={documentId} loading={documents.isLoading} loadError={documents.error?.message}
        readOnly={Boolean(collection?.archivedAt)} parentArchivedAt={collection?.archivedAt}
        hubGuide={Boolean(collection?.isHubGuide)} onPreview={setPreviewId}
        onOpen={(id) => { void navigate({ to: documentRoute, params: { collectionId, documentId: id } }) }} />
      {current ? <Outlet /> : (
        <DocsEmpty>{documentId && documents.isSuccess ? 'Document not found.' : 'Select a document to open its section outline.'}</DocsEmpty>
      )}
      {preview && can(`${documentPermission}.preview`) && <DocumentPreview key={preview._id}
        archived={Boolean(collection?.archivedAt || preview.archivedAt)}
        path={sectionListPath(collectionId, preview._id)} onClose={() => setPreviewId('')} />}
    </>
  )
}
