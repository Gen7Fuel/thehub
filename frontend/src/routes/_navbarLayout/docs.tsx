import { useLayoutEffect, useRef } from 'react'
import { createFileRoute, Outlet, useNavigate, useParams } from '@tanstack/react-router'
import { useAuth } from '@/context/AuthContext'
import { DocsEmpty, DocsItemPane } from '@/components/docs/DocsPane'
import { collectionPermission, collectionRoute, collectionsPath, useDocsList, useDocsPermissions, type Collection } from '@/components/docs/documentation'

export const Route = createFileRoute('/_navbarLayout/docs')({ component: DocsLayout })

function DocsLayout() {
  const { user } = useAuth()
  return user?.access?.docManager?.value === true
    ? <CollectionsWorkspace />
    : <p className="p-6">Doc Manager access is required.</p>
}

function CollectionsWorkspace() {
  const collectionId = useParams({ from: '/_navbarLayout/docs/$collectionId', shouldThrow: false })?.collectionId
  const navigate = useNavigate()
  const canRead = useDocsPermissions()(collectionPermission)
  const collections = useDocsList<Collection>(collectionsPath, canRead)
  const current = collections.data?.find((item) => item._id === collectionId)
  const workspace = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = workspace.current
    if (!element) return
    const fit = () => {
      const top = element.getBoundingClientRect().top + window.scrollY
      element.style.height = `calc(100dvh - ${Math.max(0, top)}px)`
    }
    // The shared navbar can add banners above the workspace after it loads.
    const observer = new ResizeObserver(fit)
    for (let block: HTMLElement | null = element; block && block !== document.body; block = block.parentElement) {
      observer.observe(block)
    }
    fit()
    return () => observer.disconnect()
  }, [])

  return (
    <div ref={workspace} className="flex h-[calc(100dvh-80px)] min-h-0 w-full flex-col overflow-hidden bg-background">
      <h1 className="sr-only">Doc Manager</h1>
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {canRead ? <>
        <DocsItemPane kind="collection" path={collectionsPath} items={collections.data ?? []}
          selectedId={collectionId} loading={collections.isLoading} loadError={collections.error?.message}
          onOpen={(id) => { void navigate({ to: collectionRoute, params: { collectionId: id } }) }} />
        {current ? <Outlet /> : <DocsEmpty>{collectionId && collections.isSuccess ? 'Collection not found.' : 'Select a collection to browse its documents.'}</DocsEmpty>}
        </> : <DocsEmpty>You have access to Doc Manager. Collection access is required to browse drafts.</DocsEmpty>}
      </div>
    </div>
  )
}
