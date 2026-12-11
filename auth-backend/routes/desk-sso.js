const { randomBytes } = require('node:crypto');
const express = require('express');
const { createDeskSsoStore } = require('../config/desk-sso-store');

const mount = '/login-auth/sso';
const scope = 'openid email hub_api';

function httpsUrl(value, path) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.pathname !== path || url.username ||
      url.password || url.search || url.hash || url.href !== value) {
    throw new Error('Invalid TheHub–Desk SSO URL.');
  }
  return url;
}

function readDeskSsoConfig(env = process.env) {
  const { DESK_SSO_ISSUER, DESK_SSO_CLIENT_ID, DESK_SSO_CLIENT_SECRET,
    DESK_SSO_REDIRECT_URI, DESK_SSO_JWKS, DESK_SSO_COOKIE_KEYS } = env;
  if (![DESK_SSO_ISSUER, DESK_SSO_CLIENT_ID, DESK_SSO_CLIENT_SECRET,
    DESK_SSO_REDIRECT_URI, DESK_SSO_JWKS, DESK_SSO_COOKIE_KEYS].some(Boolean)) return null;
  if (!DESK_SSO_CLIENT_ID?.trim() || Buffer.byteLength(DESK_SSO_CLIENT_SECRET || '') < 32) {
    throw new Error('Desk SSO requires a client ID and a client secret of at least 32 bytes.');
  }
  const issuer = httpsUrl(DESK_SSO_ISSUER, mount);
  const redirectUri = httpsUrl(DESK_SSO_REDIRECT_URI, '/api/auth/sso/callback');
  const jwks = JSON.parse(DESK_SSO_JWKS);
  const cookieKeys = JSON.parse(DESK_SSO_COOKIE_KEYS);
  if (!Array.isArray(jwks?.keys) ||
      !jwks.keys.some(key => key.kty === 'RSA' && key.d && key.alg === 'RS256') ||
      !Array.isArray(cookieKeys) || !cookieKeys.length ||
      !cookieKeys.every(key => typeof key === 'string' && Buffer.byteLength(key) >= 32)) {
    throw new Error('Desk SSO requires an RS256 signing key and cookie signing keys.');
  }
  return { issuer, redirectUri, jwks, cookieKeys,
    clientId: DESK_SSO_CLIENT_ID, clientSecret: DESK_SSO_CLIENT_SECRET };
}

function sendInteractionPage(res) {
  const nonce = randomBytes(18).toString('base64');
  res.set('Content-Security-Policy', `default-src 'none'; script-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`);
  res.type('html').send(`<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Continue to Desk</title><main>
<h1>Continue to Desk</h1><p id="message" role="status">Checking your TheHub sign-in…</p>
<noscript>Enable JavaScript to continue to Desk.</noscript>
</main>
<script nonce="${nonce}">
(async () => {
  const token = localStorage.getItem('token');
  const response = await fetch(location.pathname, {
    method: 'POST',
    headers: token ? { Authorization: 'Bearer ' + token } : {},
    redirect: 'error'
  });
  if (!response.ok) throw new Error('Sign-in unavailable');
  const result = await response.json();
  const next = new URL(result.redirect, location.origin);
  if (next.origin !== location.origin) throw new Error('Invalid sign-in continuation');
  location.replace(next.href);
})().catch(() => {
  document.getElementById('message').textContent =
    'TheHub could not continue to Desk. Return to Desk and start sign-in again.';
});
</script></html>`);
}

async function createDeskSsoRouter({ settings, connection, adapter, auth }) {
  const { Provider, errors } = await import('oidc-provider');
  const { verifySession, findDeskSsoUser, issueToken } = auth;
  const provider = new Provider(settings.issuer.href, {
    adapter: adapter || await createDeskSsoStore(connection, errors.InvalidGrant),
    clients: [{
      client_id: settings.clientId,
      client_secret: settings.clientSecret,
      token_endpoint_auth_method: 'client_secret_basic',
      redirect_uris: [settings.redirectUri.href],
      response_types: ['code'],
      grant_types: ['authorization_code'],
      id_token_signed_response_alg: 'RS256',
    }],
    jwks: settings.jwks,
    cookies: {
      keys: settings.cookieKeys,
      names: { session: '_desk_oidc_session', interaction: '_desk_oidc_interaction', resume: '_desk_oidc_resume' },
      short: { httpOnly: true, secure: true, sameSite: 'lax' },
      long: { httpOnly: true, secure: true, sameSite: 'lax' },
    },
    features: {
      devInteractions: { enabled: false },
      rpInitiatedLogout: { enabled: false },
    },
    pkce: { required: () => true },
    claims: { email: ['email'], hub_api: ['hub_access_token'] },
    scopes: scope.split(' '),
    ttl: { AccessToken: 60, AuthorizationCode: 60, Grant: 600, IdToken: 60, Interaction: 600, Session: 600 },
    interactions: { url: (_ctx, interaction) => `${mount}/interaction/${interaction.uid}` },
    async findAccount(ctx, id) {
      const user = await findDeskSsoUser(id);
      if (!user) return undefined;
      return {
        accountId: id,
        async claims(use, grantedScope) {
          const profile = { sub: id, email: user.email };
          if (use === 'userinfo' && ctx.oidc.client.clientId === settings.clientId &&
              grantedScope.split(' ').includes('hub_api')) {
            profile.hub_access_token = await issueToken(user, 'compact');
          }
          return profile;
        },
      };
    },
  });
  // Use the configured public origin for URLs the provider builds.
  provider.proxy = true;

  const router = express.Router();
  router.use((req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    if (!req.secure) return res.status(400).json({ error: 'invalid_request' });
    req.headers['x-forwarded-host'] = settings.issuer.host;
    req.headers['x-forwarded-proto'] = 'https';
    next();
  });

  // Every authorization request must check the current Hub browser sign-in.
  router.all('/auth', (req, res, next) => {
    if (req.method !== 'GET' || req.query.prompt !== 'login' || req.query.scope !== scope) {
      return res.status(400).json({ error: 'invalid_request' });
    }
    next();
  });

  router.get('/interaction/:uid', async (req, res) => {
    try {
      const details = await provider.interactionDetails(req, res);
      if (details.uid === req.params.uid && details.prompt.name === 'login') return sendInteractionPage(res);
    } catch {
      // The browser must restart if its interaction cookie is missing or expired.
    }
    return res.status(400).send('This sign-in request has expired. Return to Desk and try again.');
  });

  router.post('/interaction/:uid', async (req, res) => {
    if (req.get('origin') !== settings.issuer.origin) return res.sendStatus(403);
    try {
      const { uid, params, prompt } = await provider.interactionDetails(req, res);
      if (uid !== req.params.uid || params.client_id !== settings.clientId || prompt.name !== 'login') {
        return res.sendStatus(400);
      }
      const session = verifySession(req);
      if (!session) return res.json({ redirect: `/login?deskSsoInteraction=${encodeURIComponent(uid)}` });
      const user = await findDeskSsoUser(session.id);
      if (!user) {
        const redirect = await provider.interactionResult(req, res, { error: 'access_denied' });
        return res.json({ redirect });
      }
      const grant = new provider.Grant({ accountId: session.id, clientId: settings.clientId });
      grant.addOIDCScope(scope);
      const redirect = await provider.interactionResult(req, res, {
        login: { accountId: session.id },
        consent: { grantId: await grant.save() },
      }, { mergeWithLastSubmission: false });
      return res.json({ redirect });
    } catch {
      return res.status(400).send('This sign-in request could not be completed.');
    }
  });

  router.use(provider.callback());
  return router;
}

module.exports = { createDeskSsoRouter, readDeskSsoConfig, mount };
