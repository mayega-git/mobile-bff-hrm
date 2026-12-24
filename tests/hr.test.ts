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

async function setup(permissions: string[], upstream: (url: URL) => unknown = () => ({ id: 'new-id' })) {
  const calls: { method: string; path: string; body?: string }[] = [];
  const fetchImpl = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ method: init?.method ?? 'GET', path: url.pathname, body: init?.body as string | undefined });
    return new Response(JSON.stringify({ data: upstream(url) }), { headers: { 'content-type': 'application/json' } });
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
  return { app, calls, headers: { authorization: `Bearer ${tokens.accessToken}` } };
}

describe('shared HR routes', () => {
  it('sends state transitions to KSM with the verb it expects', async () => {
    const { app, calls, headers } = await setup(['hrm:recruitment:manage']);
    const res = await app.inject({ method: 'POST', url: '/api/hrm/job-offers/o1/publish', headers });
    expect(res.statusCode).toBe(200);
    expect(calls).toMatchObject([{ method: 'PUT', path: '/api/v1/hrm/job-offers/o1/publish' }]);
    await app.close();
  });

  it('refuses a write without the web permission and never reaches KSM', async () => {
    const { app, calls, headers } = await setup(['hrm:skill:read', 'hrm:employee:read']);
    for (const url of ['/api/hrm/skills', '/api/hrm/kpi', '/api/hrm/employees/e1/documents']) {
      const res = await app.inject({ method: 'POST', url, headers, payload: {} });
      expect(res.statusCode).toBe(403);
    }
    expect(calls).toEqual([]);
    await app.close();
  });

  it('plans a training then enrolls each required participant', async () => {
    const { app, calls, headers } = await setup(['hrm:training:create']);
    const res = await app.inject({
      method: 'POST',
      url: '/api/hrm/trainings',
      headers,
      payload: { intitule: 'Sécurité', participantEmployeeIds: ['e1', 'e2'] },
    });
    expect(res.statusCode).toBe(201);
    expect(calls.map((c) => c.path)).toEqual([
      '/api/v1/hrm/trainings',
      '/api/v1/hrm/trainings/new-id/enrollments',
      '/api/v1/hrm/trainings/new-id/enrollments',
    ]);
    expect(calls[0]!.body).not.toContain('participantEmployeeIds');
    await app.close();
  });

  it('forwards the manager of a new employee and reports a missing account', async () => {
    let status = 'PENDING_ADMIN_VALIDATION';
    const { app, calls, headers } = await setup(['hrm:employee:create'], () => ({ status }));
    const payload = { firstName: 'A', lastName: 'B', email: 'a@b.cm', numCnps: '1', categorie: 7, dateEmbauche: '2027-01-01', managerId: 'm1' };

    const created = await app.inject({ method: 'POST', url: '/api/hrm/employees', headers, payload });
    expect(created.statusCode).toBeLessThan(300);
    expect(JSON.parse(calls.at(-1)!.body!)).toMatchObject({ managerId: 'm1', category: '7' });

    status = 'ACCOUNT_NOT_FOUND';
    const missing = await app.inject({ method: 'POST', url: '/api/hrm/employees', headers, payload });
    expect(missing.statusCode).toBe(409);
    await app.close();
  });
});
