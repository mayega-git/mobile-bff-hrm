import { describe, expect, it, vi } from 'vitest';

import { buildMobileBffApp } from '../src/app.js';
import { MemorySessionStore } from '../src/auth/session-store.js';
import { parseBffEnv } from '../src/config/env.js';

const jwt = `h.${Buffer.from(JSON.stringify({ permissions: ['hrm:leave:read'] })).toString('base64url')}.s`;
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

function build(sso = true, redirect = 'http://localhost:4000/auth/callback', extra: Record<string, string> = {}) {
  const fetchImpl = vi.fn(async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith('/oauth2/token')) {
      return json({ access_token: jwt, refresh_token: 'r1', tenant_id: 't1', organization_id: 'o1', agency_id: 'ag1', expires_in: 900 });
    }
    return json({ success: true, data: { id: 'u1', actorId: 'a1', email: 'a@b.c', username: 'a', tenantId: 't1' } });
  });
  vi.stubGlobal('fetch', fetchImpl);
  const env = parseBffEnv({
    NODE_ENV: 'test',
    ...extra,
    KSM_BASE_URL: 'http://ksm.internal:8080',
    KSM_CLIENT_ID: 'client',
    KSM_API_KEY: 'key',
    SESSION_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef',
    LOG_LEVEL: 'silent',
    ...(sso ? { YOWAUTH_URL: 'http://portal.test', YOWAUTH_REDIRECT_URI: redirect } : {}),
  });
  return buildMobileBffApp({ env, store: new MemorySessionStore(), fetchImpl: fetchImpl as typeof fetch, enableLogger: false });
}

async function start(app: ReturnType<typeof build>) {
  const prepared = (
    await app.inject({ method: 'POST', url: '/api/auth/sso/prepare', payload: { appRedirect: 'yowyobhrm://sso' } })
  ).json().data;
  const url = new URL(prepared.url);
  const started = await app.inject({ method: 'GET', url: url.pathname + url.search });
  const target = new URL(started.headers.location as string);
  return { secret: prepared.secret as string, target, cookie: String(started.headers['set-cookie']).split(';')[0]! };
}

describe('portal login for the mobile app', () => {
  it('opens a session through the portal and hands it over once, to the holder of the secret', async () => {
    const app = build();
    const { secret, target, cookie } = await start(app);
    expect(target.origin + target.pathname).toBe('http://portal.test/authorize');

    const returned = await app.inject({
      method: 'GET',
      url: `/auth/callback?code=c1&state=${target.searchParams.get('state')}`,
      headers: { cookie },
    });
    const appUrl = new URL(returned.headers.location as string);
    expect(appUrl.protocol).toBe('yowyobhrm:');
    const code = appUrl.searchParams.get('code');

    const exchange = (value: string) =>
      app.inject({ method: 'POST', url: '/api/auth/sso/exchange', payload: { code, secret: value } });
    const first = await exchange(secret);
    expect(first.json().data.user.email).toBe('a@b.c');
    expect(first.json().data.accessToken).toBeTruthy();
    // The agency chosen on the portal is the agency of the session, as on the web.
    expect(first.json().data.workspace).toMatchObject({ organizationId: 'o1', agencyId: 'ag1' });
    expect((await exchange(secret)).statusCode).toBe(401);
    await app.close();
  });

  it('refuses a return from another browser and a foreign application address', async () => {
    const app = build();
    const { target } = await start(app);
    const forged = await app.inject({ method: 'GET', url: `/auth/callback?code=c1&state=${target.searchParams.get('state')}` });
    expect(forged.statusCode).toBe(400);
    const foreign = await app.inject({ method: 'POST', url: '/api/auth/sso/prepare', payload: { appRedirect: 'https://evil.test' } });
    expect(foreign.statusCode).toBe(400);
    await app.close();
  });

  it('closes the password login once the portal is configured, and only then', async () => {
    const withSso = build();
    expect((await withSso.inject({ method: 'POST', url: '/api/auth/login', payload: {} })).statusCode).toBe(403);
    const without = build(false);
    expect((await without.inject({ method: 'POST', url: '/api/auth/login', payload: {} })).statusCode).not.toBe(403);
    await withSso.close();
    await without.close();
  });

  it('keeps the proxy prefix of the public address', async () => {
    const app = build(true, 'https://hrm.example.com/hrm-api/auth/callback');
    const prepared = await app.inject({ method: 'POST', url: '/api/auth/sso/prepare', payload: { appRedirect: 'yowyobhrm://sso' } });
    const url = new URL(prepared.json().data.url);
    expect(url.pathname).toBe('/hrm-api/api/auth/sso/start');
    const started = await app.inject({ method: 'GET', url: `/api/auth/sso/start${url.search}` });
    expect(String(started.headers['set-cookie'])).toContain('Path=/hrm-api/auth/callback;');
    await app.close();
  });

  it('accepts Expo Go in production only when the setting is on', async () => {
    const prepare = async (extra: Record<string, string>) => {
      const app = build(true, 'https://hrm.example.com/hrm-api/auth/callback', { NODE_ENV: 'production', ...extra });
      const response = await app.inject({ method: 'POST', url: '/api/auth/sso/prepare', payload: { appRedirect: 'exp://192.168.1.2:8081/--/sso' } });
      await app.close();
      return response.statusCode;
    };
    expect(await prepare({})).toBe(400);
    expect(await prepare({ SSO_ALLOW_EXPO_GO: 'true' })).toBe(200);
  });
});
