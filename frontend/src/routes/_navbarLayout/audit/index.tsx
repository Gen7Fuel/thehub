import { createFileRoute } from '@tanstack/react-router'

// The parent route handles the redirect for all legacy audit URLs.
export const Route = createFileRoute('/_navbarLayout/audit/')({})
