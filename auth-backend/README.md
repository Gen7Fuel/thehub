# TheHub auth service

## Desk sign-in

The auth service can act as the OpenID Connect provider for Desk. It uses the current Hub browser session, or sends the user through the regular TheHub sign-in when that session has expired. Only active accounts with a staff role can complete the Desk authorization. Desk manages its own access and links the Hub user ID to an existing Desk account.

| Runtime variable | Value |
| --- | --- |
| `DESK_SSO_ISSUER` | This service's public HTTPS URL ending in `/login-auth/sso`, without a trailing slash |
| `DESK_SSO_CLIENT_ID` | The dedicated Desk client ID |
| `DESK_SSO_CLIENT_SECRET` | The same confidential client secret configured in Desk, at least 32 bytes |
| `DESK_SSO_REDIRECT_URI` | Desk's exact public HTTPS callback ending in `/api/auth/sso/callback` |
| `DESK_SSO_JWKS` | A private JSON JWK set containing an RSA signing key with `alg` set to `RS256` and a distinct `kid` |
| `DESK_SSO_COOKIE_KEYS` | JSON array of cookie signing keys, newest first, each at least 32 bytes |

Leave these variables unset to disable the provider. Supply signing and cookie keys from runtime secrets and use the same keys across replicas. The auth service creates and uses the `desk_oidc_state` collection and its expiry index in the configured Hub MongoDB database. The deployment proxy must forward the public HTTPS scheme. Keep authorization and callback query strings out of ingress logs.

Deploy the Hub auth service and Hub frontend together for the pilot. Confirm discovery at `/login-auth/sso/.well-known/openid-configuration` before enabling the Desk client. Run local verification with Node 24 and `npm test` from this directory.
