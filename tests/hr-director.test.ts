import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';

import { MemorySessionStore } from '../src/auth/session-store.js';
import { parseBffEnv } from '../src/config/env.js';
import { KsmClient } from '../src/ksm/client.js';
import { registerHrDirectorRoutes } from '../src/routes/hr-director.routes.js';

const env = parseBffEnv({
  NODE_ENV: 'test',
  KSM_BASE_URL: 'http://ksm.internal:8080',
  KSM_CLIENT_ID: 'mobile-client-id',
  KSM_API_KEY: 'super-secret-ksm-api-key',
  SESSION_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef',
  LOG_LEVEL: 'silent',
});

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ data }), { status, headers: { 'content-type': 'application/json' } });

async function setup(permissions: string[], routes: Record<string, unknown>) {
  const calls: string[] = [];
  const fetchMock: typeof fetch = vi.fn(async (input) => {
    const { pathname } = new URL(String(input));
    calls.push(pathname);
    return pathname in routes ? json(routes[pathname]) : json(null, 500);
  });
  const store = new MemorySessionStore();
  const { tokens } = await store.createSession(
    {
      ksmAccessToken: 'at',
      ksmRefreshToken: 'rt',
      ksmExpiresAt: Math.floor(Date.now() / 1000) + 900,
      user: {
        userId: 'u1',
        actorId: 'a1',
        tenantId: 't1',
        email: 'director@example.test',
        fullName: 'Director',
        permissions,
        roles: ['HR_DIRECTOR'],
      },
      workspace: { tenantId: 't1', organizationId: 'org-1' },
      forcePasswordChange: false,
    },
    3600,
  );
  const app = Fastify();
  registerHrDirectorRoutes(app, { env, store, ksm: new KsmClient(env, fetchMock) });
  const get = () =>
    app.inject({
      method: 'GET',
      url: '/api/hrm/dashboard',
      headers: { authorization: `Bearer ${tokens.accessToken}` },
    });
  return { app, get, calls };
}

describe('GET /api/hrm/dashboard', () => {
  it('requires a bearer token', async () => {
    const { app } = await setup([], {});
    const res = await app.inject({ method: 'GET', url: '/api/hrm/dashboard' });
    expect(res.statusCode).toBe(401);
  });

  it('calls no source the session is not allowed to read', async () => {
    const { get, calls } = await setup([], {});
    const res = await get();
    expect(res.statusCode).toBe(200);
    expect(calls).toEqual([]);
    expect(res.json().data.todo.items).toEqual([]);
  });

  it('aggregates employees, contracts and recruitment like the web dashboard', async () => {
    const { get } = await setup(
      ['hrm:employee:read#ORGANIZATION:org-1', 'hrm:recruitment:read'],
      {
        '/api/v1/hrm/employees': [
          { id: 'e1', actorDisplayName: 'A', status: 'ACTIVE', departmentCode: 'RH', dateEmbauche: '2020-01-01' },
          { id: 'e2', actorDisplayName: 'B', status: 'TERMINATED' },
        ],
        '/api/v1/hrm/employees/e1/contracts': [{ id: 'c1', status: 'ACTIVE', type: 'CDI', salaireBase: '500000' }],
        '/api/v1/hrm/job-offers': [{ id: 'o1', poste: 'Comptable', status: 'PUBLISHED' }],
        '/api/v1/hrm/job-offers/o1/applications': [
          { id: 'p1', status: 'INTERVIEWING' },
          { id: 'p2', status: 'REJECTED' },
        ],
      },
    );
    const { data } = (await get()).json();
    expect(data.hero.effectif.active).toBe(1);
    expect(data.hero.masseSalariale.value).toBe(500000);
    expect(data.evolution.turnoverPct).toBe(50);
    expect(data.departments.items).toEqual([{ code: 'RH', count: 1 }]);
    expect(data.recruitment).toEqual({ openOffers: 1, activeApplications: 1, interviewing: 1, hires: 0 });
  });

  it('counts a failing source as empty instead of failing the whole page', async () => {
    const { get } = await setup(['hrm:employee:read', 'hrm:training:read'], {
      '/api/v1/hrm/trainings': [{ id: 't1', intitule: 'Paie', status: 'COMPLETED' }],
    });
    const res = await get();
    expect(res.statusCode).toBe(200);
    expect(res.json().data.hero.effectif.active).toBe(0);
    expect(res.json().data.activity).toHaveLength(1);
  });
});
