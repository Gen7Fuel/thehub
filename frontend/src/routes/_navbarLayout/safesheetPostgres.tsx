import { createFileRoute } from '@tanstack/react-router'
import { SafesheetPage } from '@/components/custom/SafesheetPage'
import { safesheetPostgresService } from '@/api/safesheets/safesheets.service'

export const Route = createFileRoute('/_navbarLayout/safesheetPostgres')({
  component: RouteComponent,
  validateSearch: (search) =>
  ({
    site: (search as any).site ?? '',
    from: (search as any).from ?? '',
    to: (search as any).to ?? '',
  } as {
    site: string
    from: string
    to: string
  }),
  loaderDeps: ({ search: { site, from, to } }) => ({ site, from, to }),
})

export default function RouteComponent() {
  return <SafesheetPage search={Route.useSearch()} routePath={Route.fullPath} service={safesheetPostgresService} postgres />
}
