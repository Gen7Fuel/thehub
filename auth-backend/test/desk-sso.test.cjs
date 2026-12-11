const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash, generateKeyPairSync, randomBytes } = require('node:crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const { createDeskSsoRouter, readDeskSsoConfig, mount } = require('../routes/desk-sso');
const { createDeskSsoStore } = require('../config/desk-sso-store');

class TestAdapter {
  static records = new Map();

  constructor(model) {
    this.model = model;
  }

  key(id) {
    return this.model + ':' + id;
  }

  async upsert(id, payload) {
    TestAdapter.records.set(this.key(id), structuredClone(payload));
  }

  async find(id) {
    return structuredClone(TestAdapter.records.get(this.key(id)));
  }

  async findByUid(uid) {
    for (const [key, value] of TestAdapter.records) {
      if (key.startsWith(this.model + ':') && value.uid === uid) return structuredClone(value);
    }
  }

  async consume(id) {
    TestAdapter.records.get(this.key(id)).consumed = Math.floor(Date.now() / 1000);
  }

  async destroy(id) {
    TestAdapter.records.delete(this.key(id));
  }

  async revokeByGrantId(grantId) {
    for (const [key, value] of TestAdapter.records) {
      if (key.startsWith(this.model + ':') && value.grantId === grantId) TestAdapter.records.delete(key);
    }
  }
}

test('Desk provider delivers the bound profile and Hub API credential through the OIDC code flow', async (t) => {
  const issuer = new URL('https://hub.example.invalid' + mount);
  const redirectUri = new URL('https://desk.example.invalid/api/auth/sso/callback');
  const clientId = 'desk-test';
  const clientSecret = randomBytes(32).toString('hex');
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwks = { keys: [{ ...privateKey.export({ format: 'jwk' }), alg: 'RS256', kid: 'test' }] };
  const settings = { issuer, redirectUri, clientId, clientSecret, jwks, cookieKeys: [clientSecret] };
  const user = { _id: '65f000000000000000000001', email: 'staff@example.invalid' };
  const app = express();
  app.set('trust proxy', 'loopback');
  app.use(mount, await createDeskSsoRouter({ settings, adapter: TestAdapter, auth: {
    verifySession: req => {
      const token = req.get('Authorization');
      if (token === 'Bearer staff') return { id: user._id };
      if (token === 'Bearer ineligible') return { id: '65f000000000000000000002' };
      return null;
    },
    findDeskSsoUser: async id => id === user._id ? user : null,
    issueToken: async (account, format) => {
      assert.equal(account, user);
      assert.equal(format, 'compact');
      return 'synthetic-Hub-API-credential';
    },
  } }));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  t.after(async () => new Promise(resolve => server.close(resolve)));

  const cookies = new Map();
  async function request(target, options = {}) {
    const url = new URL(target, issuer.origin);
    const response = await fetch(`http://127.0.0.1:${server.address().port}${url.pathname}${url.search}`, {
      ...options,
      redirect: 'manual',
      headers: {
        cookie: [...cookies].map(([key, value]) => key + '=' + value).join('; '),
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'ignored.example.invalid',
        ...options.headers,
      },
    });
    for (const header of response.headers.getSetCookie()) {
      const [key, value] = header.split(';', 1)[0].split('=');
      if (value) cookies.set(key, value);
      else cookies.delete(key);
    }
    return response;
  }

  const discovery = await (await request(issuer.href + '/.well-known/openid-configuration')).json();
  assert.equal(discovery.issuer, issuer.href);
  assert.equal(new URL(discovery.authorization_endpoint).origin, issuer.origin);
  assert.deepEqual(discovery.code_challenge_methods_supported, ['S256']);

  const verifier = randomBytes(32).toString('base64url');
  const authorize = new URL(discovery.authorization_endpoint);
  for (const [key, value] of Object.entries({
    client_id: clientId, redirect_uri: redirectUri.href, response_type: 'code',
    scope: 'openid email hub_api', prompt: 'login', state: 'test-state', nonce: 'test-nonce',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  })) authorize.searchParams.set(key, value);

  const open = await request(authorize);
  assert.equal(open.status, 303);
  const interaction = open.headers.get('location');
  const page = await request(interaction);
  assert.equal(page.status, 200);
  assert.ok(page.headers.get('content-security-policy').includes("frame-ancestors 'none'"));
  const noSession = await request(interaction, { method: 'POST', headers: { origin: issuer.origin } });
  assert.match((await noSession.json()).redirect, /^\/login\?deskSsoInteraction=/);
  const otherOrigin = await request(interaction, { method: 'POST', headers: { origin: redirectUri.origin } });
  assert.equal(otherOrigin.status, 403);

  const approved = await request(interaction, {
    method: 'POST', headers: { origin: issuer.origin, authorization: 'Bearer staff' },
  });
  const completed = await request((await approved.json()).redirect);
  const callback = new URL(completed.headers.get('location'));
  assert.equal(callback.origin + callback.pathname, redirectUri.href);
  assert.equal(callback.searchParams.get('state'), 'test-state');
  const code = callback.searchParams.get('code');
  assert.ok(code);

  const redeem = () => request(discovery.token_endpoint, {
    method: 'POST', headers: { authorization: 'Basic ' + Buffer.from(clientId + ':' + clientSecret).toString('base64') },
    body: new URLSearchParams({
      grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri.href,
    }),
  });
  const response = await redeem();
  assert.equal(response.status, 200, await response.clone().text());
  const tokens = await response.json();
  const identity = jwt.verify(tokens.id_token, publicKey, {
    issuer: issuer.href, audience: clientId, algorithms: ['RS256'],
  });
  assert.equal(identity.sub, user._id);
  assert.equal(identity.nonce, 'test-nonce');
  assert.equal(identity.hub_access_token, undefined);

  const profile = await (await request(discovery.userinfo_endpoint, {
    headers: { authorization: 'Bearer ' + tokens.access_token },
  })).json();
  assert.deepEqual(profile, { sub: user._id, email: user.email, hub_access_token: 'synthetic-Hub-API-credential' });
  assert.equal((await redeem()).status, 400);

  const newAttempt = await request(authorize);
  const denied = await request(newAttempt.headers.get('location'), {
    method: 'POST', headers: { origin: issuer.origin, authorization: 'Bearer ineligible' },
  });
  const deniedCallback = await request((await denied.json()).redirect);
  assert.equal(new URL(deniedCallback.headers.get('location')).searchParams.get('error'), 'access_denied');
});

test('Mongo adapter rejects a second claim to an authorization code', async () => {
  let consumed = false;
  const connection = { db: { collection: () => ({
    createIndexes: async () => {},
    updateOne: async (filter, update) => {
      assert.equal(filter._id, 'AuthorizationCode:test-code');
      assert.equal(filter['payload.consumed'].$exists, false);
      assert.ok(filter.expiresAt.$gt instanceof Date);
      assert.equal(typeof update.$set['payload.consumed'], 'number');
      if (consumed) return { modifiedCount: 0 };
      consumed = true;
      return { modifiedCount: 1 };
    },
  }) } };
  const { errors } = await import('oidc-provider');
  const Store = await createDeskSsoStore(connection, errors.InvalidGrant);
  const store = new Store('AuthorizationCode');
  const claims = await Promise.allSettled([store.consume('test-code'), store.consume('test-code')]);
  assert.equal(claims[0].status, 'fulfilled');
  assert.ok(claims[1].reason instanceof errors.InvalidGrant);
});

test('Desk SSO stays disabled with empty configuration and rejects partial configuration', () => {
  assert.equal(readDeskSsoConfig({ DESK_SSO_ISSUER: '' }), null);
  assert.throws(() => readDeskSsoConfig({ DESK_SSO_CLIENT_ID: 'desk' }), /client secret/);
});
