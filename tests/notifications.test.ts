import { describe, expect, it, vi } from 'vitest';

import { buildMobileBffApp } from '../src/app.js';
import { MemorySessionStore } from '../src/auth/session-store.js';
import { parseBffEnv } from '../src/config/env.js';

const env = parseBffEnv({
  NODE_ENV: 'test',
  KSM_BASE_URL: 'http://ksm.internal:8080',
  KSM_CLIENT_ID: 'mobile-client-id',
  KSM_API_KEY: 'super-secret-ksm-api-key',
  SESSION_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef',
  LOG_LEVEL: 'silent',
});

async function setup(permissions: string[]) {
  const paths: string[] = [];
  const data = (url: URL) => {
    if (url.pathname === '/api/v1/hrm/employees') return [{ id: 'e1', actorId: 'a' }];
    if (url.pathname === '/api/v1/hrm/mission-orders') return [{ status: 'PENDING_ACCEPTANCE' }, { status: 'DRAFT' }];
    if (url.pathname === '/api/v1/hrm/mission-orders/declined') return [{}, {}];
    if (url.pathname === '/api/v1/hrm/expenses') return [{}, {}, {}];
    return null;
  };
  const fetchImpl = vi.fn(async (input: unknown) => {
    const url = new URL(String(input));
    paths.push(url.pathname);
    return new Response(JSON.stringify({ data: data(url) }), { headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  const store = new MemorySessionStore();
  const app = buildMobileBffApp({ env, store, fetchImpl, enableLogger: false });
  const { tokens } = await store.createSession({
    ksmAccessToken: 'ksm-at',
    ksmRefreshToken: 'ksm-rt',
    ksmExpiresAt: Math.floor(Date.now() / 1000) + 3600,
    user: { userId: 'u', actorId: 'a', tenantId: 't', email: 'a@b.cm', fullName: 'A', permissions, roles: [] },
    workspace: { tenantId: 't', organizationId: 'org-1' },
    forcePasswordChange: false,
  });
  const res = await app.inject({ method: 'GET', url: '/api/hrm/notifications', headers: { authorization: `Bearer ${tokens.accessToken}` } });
  await app.close();
  return { res, paths };
}

describe('notification counts', () => {
  it('counts from the same registers as the web, not from a missing backend route', async () => {
    const { res, paths } = await setup(['hrm:mission:accept', 'hrm:mission:manage', 'hrm:expense:manage']);
    expect(res.json().data).toEqual({ total: 6, buckets: { pendingAcceptance: 1, declined: 2, expensesToApprove: 3 } });
    expect(paths).not.toContain('/api/v1/hrm/notifications');
  });

  it('asks nothing for an account without the rights', async () => {
    const { res, paths } = await setup([]);
    expect(res.json().data.total).toBe(0);
    expect(paths).toEqual([]);
  });
});
