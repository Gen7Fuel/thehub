# Frontend API architecture

The API layer separates endpoint transport from feature behavior. The repository's [agent instructions](../../../AGENTS.md#frontend-api-calls) apply this structure to every change that adds, moves, or updates a frontend request.

## Resource APIs (`*.api.ts`)

Resource APIs mirror backend route domains such as `locations`, `users`,
`roles`, `permissions`, `safesheets`, `ar-customers`, `academy`, `atm`,
`accounting-reports`, `ai-customer`, `audit`, `bulletin`, `vendors`, `auth`, and
`maintenance`.

They own:

- endpoint paths and HTTP methods;
- request and response payload shapes;
- shared authentication/error behavior through `apiClient`;
- conversion of `RequestOptions` into headers through `requestConfig`.

An endpoint should be defined in exactly one resource API.

## Feature services (`*.service.ts`)

Feature services describe why a screen is calling one or more resources. They
may compose multiple resource APIs, but must not contain endpoint paths or call
Axios directly.

They own:

- required permission;
- action type and resource label;
- feature source such as `settings.users`;
- human-readable action messages;
- orchestration spanning multiple backend resources.

Pages and query definitions consume feature services. They should not call
`apiClient`, Axios, or resource APIs directly.

```text
route/component -> feature service -> resource API -> apiClient
```

## Adding or changing a request

1. Find the backend route and search `src/api/` for an existing method. Reuse it when it already owns the endpoint.
2. Add a typed method to the resource API when the endpoint is new. Use the shared client for the service you are calling and `requestConfig` for `RequestOptions`. Keep URL construction, binary response options, and multipart HTTP handling here.
3. Add or update the feature service method. Pass the required permission and action metadata there, and forward request cancellation where the caller provides an `AbortSignal`.
4. Call the feature service from React Query, loaders, hooks, and components. Keep query keys, cache invalidation, rendering, and user feedback with the feature UI.

For a working example, trace `myIssueCounts` from the home page through [the Audit Tracker service](audit-tracker/audit-tracker.service.ts) and [its resource API](audit-tracker/audit-tracker.api.ts). Existing shortcuts elsewhere in the codebase are legacy patterns. Use this guide for new and changed requests.

## Before handing off

Run this from `frontend` along with the affected feature tests.

```sh
npm test -- --run src/api/core/__tests__/api-architecture.test.ts
```

The architecture test checks both boundaries. UI code must call feature services, and feature services must delegate HTTP transport to resource APIs. The test rejects direct shared-client or Axios imports, `fetch`, and `XMLHttpRequest` in feature services. Review endpoint ownership and action metadata during code review. When the check fails, move the request into the correct layer and keep the guard in place.
