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

async function setup(permissions: string[], userId = 'requester') {
  const calls: string[] = [];
  const fetchImpl = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(`${init?.method ?? 'GET'} ${url.pathname}`);
    const row = { id: 'r1', requestedByUserId: 'requester', status: 'PENDING_ADMIN_VALIDATION' };
    const data = url.pathname.endsWith('/employee-invitation-requests') ? [row] : row;
    return new Response(JSON.stringify({ data }), { headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  const store = new MemorySessionStore();
  const app = buildMobileBffApp({ env, store, fetchImpl, enableLogger: false });
  const { tokens } = await store.createSession({
    ksmAccessToken: 'ksm-at',
    ksmRefreshToken: 'ksm-rt',
    ksmExpiresAt: Math.floor(Date.now() / 1000) + 3600,
    user: { userId, actorId: 'a', tenantId: 't', email: 'a@b.cm', fullName: 'A', permissions, roles: [] },
    workspace: { tenantId: 't', organizationId: 'org-1' },
    forcePasswordChange: false,
  });
  const headers = { authorization: `Bearer ${tokens.accessToken}` };
  return { app, headers, calls };
}

describe('pending invitation requests', () => {
  it('lists them for whoever may invite', async () => {
    const { app, headers } = await setup(['hrm:employee:create']);
    const res = await app.inject({ method: 'GET', url: '/api/hrm/invitation-requests', headers });
    expect(res.json().data).toHaveLength(1);
  });

  it('lets the requester cancel their own request', async () => {
    const { app, headers, calls } = await setup(['hrm:employee:create']);
    const res = await app.inject({ method: 'DELETE', url: '/api/hrm/invitation-requests/r1', headers });
    expect(res.statusCode).toBe(200);
    expect(calls).toContain('DELETE /api/v1/hrm/employee-invitation-requests/r1');
  });

  it('refuses another non-administrator', async () => {
    const { app, headers, calls } = await setup(['hrm:employee:create'], 'someone-else');
    const res = await app.inject({ method: 'DELETE', url: '/api/hrm/invitation-requests/r1', headers });
    expect(res.statusCode).toBe(403);
    expect(calls.some((call) => call.startsWith('DELETE'))).toBe(false);
  });
});
