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

const EMPLOYEES = [
  { id: 'emp-me', actorId: 'actor-me' },
  { id: 'emp-report', actorId: 'actor-2', managerId: 'emp-me', actorDisplayName: 'Report' },
  { id: 'emp-other', actorId: 'actor-3', managerId: 'someone' },
];

async function setup(permissions: string[], upstream: (url: URL) => unknown, actorId = 'actor-me') {
  const calls: Array<{ method: string; path: string; body?: string }> = [];
  const fetchImpl = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ method: init?.method ?? 'GET', path: url.pathname + url.search, body: init?.body as string });
    const data = url.pathname === '/api/v1/hrm/employees' ? EMPLOYEES : upstream(url);
    return new Response(JSON.stringify({ data }), { headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;

  const store = new MemorySessionStore();
  const app = buildMobileBffApp({ env, store, fetchImpl, enableLogger: false });

  const { tokens } = await store.createSession({
    ksmAccessToken: 'ksm-at',
    ksmRefreshToken: 'ksm-rt',
    ksmExpiresAt: Math.floor(Date.now() / 1000) + 3600,
    user: { userId: 'u', actorId, tenantId: 't', email: 'a@b.cm', fullName: 'A', permissions, roles: [] },
    workspace: { tenantId: 't', organizationId: 'org-1' },
    forcePasswordChange: false,
  });
  const headers = { authorization: `Bearer ${tokens.accessToken}` };
  return { app, calls, headers };
}

describe('lot 4 routes', () => {
  it('returns only the direct reports, and their leaves overlapping the month', async () => {
    const { app, headers } = await setup(['hrm:employee:read', 'hrm:leave:read'], () => [
      { employeeId: 'emp-report', dateDebut: '2026-11-28', dateFin: '2026-12-02' },
      { employeeId: 'emp-report', dateDebut: '2026-10-01', dateFin: '2026-10-05' },
      { employeeId: 'emp-other', dateDebut: '2026-12-10', dateFin: '2026-12-11' },
    ]);

    const team = await app.inject({ url: '/api/hrm/employees/team', headers });
    expect(team.json().data.map((e: { id: string }) => e.id)).toEqual(['emp-report']);

    const leaves = await app.inject({ url: '/api/hrm/leaves/team?month=2026-12', headers });
    expect(leaves.json().data).toEqual([
      { employeeId: 'emp-report', dateDebut: '2026-11-28', dateFin: '2026-12-02' },
    ]);
    await app.close();
  });

  it('serves the empty payload to an account without employee record', async () => {
    const { app, headers } = await setup([], () => [], 'actor-unknown');
    const res = await app.inject({ url: '/api/hrm/leaves/mine', headers });
    expect(res.json().data).toEqual({ employee: null, leaves: [], balances: [] });
    await app.close();
  });

  it('translates actions to the upstream verb and enforces the web permission', async () => {
    const { app, headers, calls } = await setup(['hrm:training:request'], () => ({}));

    const ok = await app.inject({ method: 'POST', url: '/api/hrm/trainings/requests/r1/cancel', headers });
    expect(ok.statusCode).toBe(200);
    expect(calls.at(-1)).toMatchObject({ method: 'PUT', path: '/api/v1/hrm/trainings/requests/r1/cancel' });

    const before = calls.length;
    const denied = await app.inject({ url: '/api/hrm/leaves/team', headers });
    expect(denied.statusCode).toBe(403);
    expect(calls).toHaveLength(before);
    await app.close();
  });

  it('files a training request under the caller employee id, not the one in the body', async () => {
    const { app, headers, calls } = await setup(['hrm:training:request'], () => ({}));
    const res = await app.inject({
      method: 'POST',
      url: '/api/hrm/trainings/requests',
      headers,
      payload: { trainingId: 'tr-1', employeeId: 'emp-other' },
    });
    expect(res.statusCode).toBe(201);
    expect(JSON.parse(calls.at(-1)!.body!)).toMatchObject({ trainingId: 'tr-1', employeeId: 'emp-me' });
    await app.close();
  });
});
