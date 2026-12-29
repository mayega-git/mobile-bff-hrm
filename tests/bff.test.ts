import { describe, expect, it, vi } from 'vitest';

import { buildMobileBffApp } from '../src/app.js';
import { MemorySessionStore } from '../src/auth/session-store.js';
import { parseBffEnv } from '../src/config/env.js';

function testEnv() {
  return parseBffEnv({
    NODE_ENV: 'test',
    KSM_BASE_URL: 'http://ksm.internal:8080',
    KSM_CLIENT_ID: 'mobile-client-id',
    KSM_API_KEY: 'super-secret-ksm-api-key',
    SESSION_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef',
    LOG_LEVEL: 'silent',
  });
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('mobile-bff server contract tests', () => {
  it('serves health and ready endpoints without authentication', async () => {
    const app = buildMobileBffApp({
      env: testEnv(),
      store: new MemorySessionStore(),
      enableLogger: false,
    });

    const health = await app.inject({ method: 'GET', url: '/api/health' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({ ok: true, data: { status: 'up', service: 'mobile-bff' } });

    const ready = await app.inject({ method: 'GET', url: '/api/ready' });
    expect(ready.statusCode).toBe(200);
    expect(ready.json().data.redis).toBe(true);
    await app.close();
  });

  it('completes login + MFA flow, issues compact Bearer tokens and injects KSM headers only server-side', async () => {
    const ksmCalls: Array<{ url: string; headers: HeadersInit | undefined; body?: string }> = [];
    const fetchMock: typeof fetch = vi.fn(async (input, init) => {
      const url = String(input);
      ksmCalls.push({ url, headers: init?.headers, body: init?.body as string | undefined });

      if (url.endsWith('/api/auth/discover-contexts')) {
        return jsonResponse({
          data: {
            selectionToken: 'sel-tok-1',
            expiresInSeconds: 300,
            contexts: [
              {
                contextId: 'ctx-1',
                tenantId: 'tenant-1',
                userId: 'user-1',
                actorId: 'actor-1',
                organizations: [{ organizationId: 'org-1', tenantId: 'tenant-1', organizationName: 'Sotracam SA' }],
              },
            ],
          },
        });
      }
      if (url.endsWith('/api/auth/select-context')) {
        return jsonResponse({
          data: { nextStep: 'CONFIRM_MFA', mfaToken: 'ksm-mfa-tok', channel: 'EMAIL', expiresInSeconds: 300 },
        });
      }
      if (url.endsWith('/api/auth/login/mfa/confirm')) {
        return jsonResponse({
          data: {
            id: 'user-1',
            tenantId: 'tenant-1',
            actorId: 'actor-1',
            username: 'hr.admin',
            email: 'c.ngobassa@sotracam.cm',
            accessToken: 'header.' + Buffer.from(JSON.stringify({ tid: 'tenant-1', oid: 'org-1' })).toString('base64url') + '.sig',
            refreshToken: 'ksm-rt-1',
            expiresInSeconds: 900,
            authorities: ['hrm:employee:create#ORGANIZATION:org-1', 'hrm:employee:read#ORGANIZATION:org-1'],
            roleCodes: ['HR_ADMIN#ORGANIZATION:org-1'],
          },
        });
      }
      if (url.endsWith('/api/auth/logout')) {
        return new Response(null, { status: 204 });
      }
      return jsonResponse({ data: [] });
    });

    const app = buildMobileBffApp({
      env: testEnv(),
      store: new MemorySessionStore(),
      fetchImpl: fetchMock,
      enableLogger: false,
    });

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'c.ngobassa@sotracam.cm', password: 'Secret!' },
    });
    expect(loginRes.statusCode).toBe(200);
    expect(loginRes.json().data.step).toBe('mfa');

    const challengeId = loginRes.json().data.challengeId;
    const mfaRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login/mfa',
      payload: { challengeId, code: '123456' },
    });
    expect(mfaRes.statusCode).toBe(200);
    const body = mfaRes.json().data;
    expect(body.step).toBe('authenticated');
    expect(body.accessToken.length).toBeLessThan(2048);
    expect(body.refreshToken.length).toBeLessThan(2048);
    expect(JSON.stringify(body)).not.toContain('super-secret-ksm-api-key');
    expect(JSON.stringify(body)).not.toContain('ksm-rt-1');

    // Verify KSM headers carried server secrets
    const firstHeaders = ksmCalls[0]?.headers as Record<string, string>;
    expect(firstHeaders['X-Client-Id']).toBe('mobile-client-id');
    expect(firstHeaders['X-Api-Key']).toBe('super-secret-ksm-api-key');

    // Logout revokes upstream and clears local Bearer token
    const logoutRes = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { authorization: `Bearer ${body.accessToken}` },
    });
    expect(logoutRes.statusCode).toBe(200);

    const meAfterLogout = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${body.accessToken}` },
    });
    expect(meAfterLogout.statusCode).toBe(401);
    await app.close();
  });

  it('coalesces concurrent KSM refresh under lock on near-expiry token', async () => {
    const store = new MemorySessionStore();
    const { tokens } = await store.createSession({
      ksmAccessToken: 'old-ksm-at',
      ksmRefreshToken: 'old-ksm-rt',
      ksmExpiresAt: Math.floor(Date.now() / 1000) + 10, // expires in 10s (< 120s buffer)
      user: {
        userId: 'u-1',
        actorId: 'a-1',
        tenantId: 't-1',
        email: 'emp@sotracam.cm',
        fullName: 'Sandrine',
        permissions: ['hrm:payroll:read#ORGANIZATION:org-1'],
        roles: ['EMPLOYEE'],
      },
      workspace: { tenantId: 't-1', organizationId: 'org-1' },
      forcePasswordChange: false,
    });

    let refreshCount = 0;
    const fetchMock: typeof fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/auth/refresh')) {
        refreshCount += 1;
        await new Promise((r) => setTimeout(r, 25));
        return jsonResponse({ data: { accessToken: 'new-ksm-at', refreshToken: 'new-ksm-rt', expiresInSeconds: 900 } });
      }
      return jsonResponse({ data: [] });
    });

    const app = buildMobileBffApp({
      env: testEnv(),
      store,
      fetchImpl: fetchMock,
      enableLogger: false,
    });

    const [r1, r2] = await Promise.all([
      app.inject({ method: 'GET', url: '/api/hrm/payroll/mine', headers: { authorization: `Bearer ${tokens.accessToken}` } }),
      app.inject({ method: 'GET', url: '/api/hrm/payroll/mine', headers: { authorization: `Bearer ${tokens.accessToken}` } }),
    ]);

    expect(r1.statusCode).toBe(200);
    expect(r2.statusCode).toBe(200);
    expect(refreshCount).toBe(1);
    await app.close();
  });

  it('supports employee invitation flow and compensating rollback when HRM creation fails', async () => {
    const store = new MemorySessionStore();
    const { tokens: hrTokens } = await store.createSession({
      ksmAccessToken: 'ksm-hr',
      ksmRefreshToken: 'rt-hr',
      ksmExpiresAt: Math.floor(Date.now() / 1000) + 900,
      user: {
        userId: 'u-hr',
        actorId: 'a-hr',
        tenantId: 't-1',
        email: 'hr@sotracam.cm',
        fullName: 'HR Admin',
        permissions: ['hrm:employee:create#ORGANIZATION:org-1', 'hrm:employee:read#ORGANIZATION:org-1'],
        roles: ['HR_ADMIN'],
      },
      workspace: { tenantId: 't-1', organizationId: 'org-1' },
      forcePasswordChange: false,
    });

    const { tokens: adminTokens } = await store.createSession({
      ksmAccessToken: 'ksm-adm',
      ksmRefreshToken: 'rt-adm',
      ksmExpiresAt: Math.floor(Date.now() / 1000) + 900,
      user: {
        userId: 'u-adm',
        actorId: 'a-adm',
        tenantId: 't-1',
        email: 'admin@sotracam.cm',
        fullName: 'Super Admin',
        permissions: ['tenant:admin#TENANT', 'administration:roles:write'],
        roles: ['SUPER_ADMIN'],
      },
      workspace: { tenantId: 't-1', organizationId: 'org-1' },
      forcePasswordChange: false,
    });

    const cancelledMemberships: string[] = [];
    const fetchMock: typeof fetch = vi.fn(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/v1/hrm/employee-invitation-requests') && init?.method === 'POST') {
        return jsonResponse({ data: { id: 'req-1', status: 'PENDING_ADMIN_VALIDATION', cnpsNumber: 'CNPS-123' } }, 201);
      }
      if (url.endsWith('/api/v1/hrm/employee-invitation-requests/req-1')) {
        return jsonResponse({
          data: {
            id: 'req-1',
            email: 'marc@yowauth.cm',
            firstName: 'Marc',
            lastName: 'Kouam',
            cnpsNumber: 'CNPS-123',
            category: '7',
            hireDate: '2027-01-15',
            requestedRoleCode: 'MANAGER',
          },
        });
      }
      if (url.includes('/api/v1/hrm/employees/check-cnps')) {
        return jsonResponse({ data: true });
      }
      if (url.includes('/api/employees/invite')) {
        return jsonResponse({ data: { id: 'mem-rollback-1', actorId: 'actor-marc', status: 'PENDING' } });
      }
      if (url.endsWith('/api/v1/hrm/employees') && init?.method === 'POST') {
        return jsonResponse({ errorCode: 'HRM_ERROR', message: 'Boom HRM' }, 500);
      }
      if (url.endsWith('/api/employees/mem-rollback-1') && init?.method === 'DELETE') {
        cancelledMemberships.push('mem-rollback-1');
        return new Response(null, { status: 204 });
      }
      if (url.endsWith('/api/employees/invitations/accept')) {
        return jsonResponse({ data: { organizationId: 'org-1', email: 'marc@yowauth.cm' } });
      }
      return jsonResponse({ data: [] });
    });

    const app = buildMobileBffApp({
      env: testEnv(),
      store,
      fetchImpl: fetchMock,
      enableLogger: false,
    });

    // Step 1: HR requests invitation
    const initiateRes = await app.inject({
      method: 'POST',
      url: '/api/hrm/employees',
      headers: { authorization: `Bearer ${hrTokens.accessToken}`, 'idempotency-key': 'idem-invite-1' },
      payload: { firstName: 'Marc', lastName: 'Kouam', email: 'marc@yowauth.cm', numCnps: 'CNPS-123', categorie: 7, dateEmbauche: '2027-01-15' },
    });
    expect(initiateRes.statusCode).toBe(201);
    expect(initiateRes.json().data.mode).toBe('PENDING_ADMIN_VALIDATION');

    // Step 2: Admin approves -> HRM fails -> must compensate by cancelling membership
    const approveRes = await app.inject({
      method: 'POST',
      url: '/api/admin/employees/requests/req-1/approve',
      headers: { authorization: `Bearer ${adminTokens.accessToken}` },
      payload: {},
    });
    expect(approveRes.statusCode).toBe(500);
    expect(cancelledMemberships).toEqual(['mem-rollback-1']);

    // Step 3: Public invitation acceptance
    const acceptRes = await app.inject({
      method: 'POST',
      url: '/api/org/invitations/accept',
      payload: { token: 'inv-tok-123' },
    });
    expect(acceptRes.statusCode).toBe(200);
    expect(acceptRes.json().data.email).toBe('marc@yowauth.cm');
    await app.close();
  });

  it('rejects role cumulation with 409 ROLE_CUMULATION_FORBIDDEN', async () => {
    const store = new MemorySessionStore();
    const { tokens } = await store.createSession({
      ksmAccessToken: 'ksm-adm',
      ksmRefreshToken: 'rt-adm',
      ksmExpiresAt: Math.floor(Date.now() / 1000) + 900,
      user: {
        userId: 'u-adm',
        actorId: 'a-adm',
        tenantId: 't-1',
        email: 'admin@sotracam.cm',
        fullName: 'Super Admin',
        permissions: ['administration:roles:write'],
        roles: ['SUPER_ADMIN'],
      },
      workspace: { tenantId: 't-1', organizationId: 'org-1' },
      forcePasswordChange: false,
    });

    const fetchMock: typeof fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/administration/roles')) {
        return jsonResponse({
          data: [
            { id: 'r-hr', code: 'HR_ADMIN', name: 'Admin RH', scopeType: 'ORGANIZATION', permissions: [] },
            { id: 'r-payroll', code: 'PAYROLL_MANAGER', name: 'Resp. Paie', scopeType: 'ORGANIZATION', permissions: [] },
          ],
        });
      }
      if (url.endsWith('/api/administration/users')) {
        return jsonResponse({ data: [{ id: 'u-2', username: 'clarisse', email: 'c@s.cm', status: 'ACTIVE', forcePasswordChange: false, createdAt: '2026-01-01' }] });
      }
      if (url.endsWith('/api/administration/users/u-2/roles')) {
        return jsonResponse({ data: [{ id: 'assign-1', roleId: 'r-hr' }] });
      }
      return jsonResponse({ data: [] });
    });

    const app = buildMobileBffApp({
      env: testEnv(),
      store,
      fetchImpl: fetchMock,
      enableLogger: false,
    });

    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/role-assignments',
      headers: { authorization: `Bearer ${tokens.accessToken}` },
      payload: { roleId: 'r-payroll', userId: 'u-2' },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().errorCode).toBe('ROLE_CUMULATION_FORBIDDEN');
    await app.close();
  });

  it('never shows a held function as vacant when its role lookup fails', async () => {
    const store = new MemorySessionStore();
    const { tokens } = await store.createSession({
      ksmAccessToken: 'ksm-adm',
      ksmRefreshToken: 'rt-adm',
      ksmExpiresAt: Math.floor(Date.now() / 1000) + 900,
      user: {
        userId: 'u-adm',
        actorId: 'a-adm',
        tenantId: 't-1',
        email: 'admin@sotracam.cm',
        fullName: 'Super Admin',
        permissions: ['administration:roles:read'],
        roles: ['SUPER_ADMIN'],
      },
      workspace: { tenantId: 't-1', organizationId: 'org-1' },
      forcePasswordChange: false,
    });
    let lookups = 0;
    let broken = 1;
    const fetchMock: typeof fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/administration/roles')) {
        return jsonResponse({ data: [{ id: 'r-hr', code: 'HR_ADMIN', name: 'Admin RH', scopeType: 'ORGANIZATION', permissions: [] }] });
      }
      if (url.endsWith('/api/administration/users')) {
        return jsonResponse({ data: [{ id: 'u-2', username: 'clarisse', email: 'c@s.cm', status: 'ACTIVE' }] });
      }
      if (url.endsWith('/api/administration/users/u-2/roles')) {
        lookups += 1;
        if (lookups <= broken) throw new TypeError('fetch failed');
        return jsonResponse({ data: [{ id: 'assign-1', roleId: 'r-hr' }] });
      }
      return jsonResponse({ data: [] });
    });
    const app = buildMobileBffApp({ env: testEnv(), store, fetchImpl: fetchMock, enableLogger: false });
    const get = () => app.inject({ method: 'GET', url: '/api/admin/role-assignments', headers: { authorization: `Bearer ${tokens.accessToken}` } });

    // One failure: retried, the holder is still there.
    const recovered = await get();
    expect(recovered.statusCode).toBe(200);
    expect(recovered.json().data.functions[0].holders).toHaveLength(1);

    // Persistent failure: an error, not an empty holder list.
    lookups = 0;
    broken = 100;
    expect((await get()).statusCode).toBeGreaterThanOrEqual(500);
    await app.close();
  });

  it('reports an unreachable backend instead of an internal error', async () => {
    const app = buildMobileBffApp({
      env: testEnv(),
      store: new MemorySessionStore(),
      enableLogger: false,
      fetchImpl: vi.fn().mockRejectedValue(new TypeError('fetch failed')),
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'user@example.test', password: 'x' },
    });
    expect(res.statusCode).toBe(502);
    expect(res.json().errorCode).toBe('UPSTREAM_UNREACHABLE');
    await app.close();
  });

  it.each([
    ['name@yowyob.com', ['name@yowyob.com', 'name']],
    ['name@example.test', ['name@example.test']],
  ])('retries only a yowyob identity with the username (%s)', async (email, expected) => {
    const tried: string[] = [];
    const app = buildMobileBffApp({
      env: testEnv(),
      store: new MemorySessionStore(),
      enableLogger: false,
      fetchImpl: vi.fn().mockImplementation(async (_url: string, init: { body: string }) => {
        tried.push((JSON.parse(init.body) as { principal: string }).principal);
        return new Response(JSON.stringify({ success: false, errorCode: 'AUTH_INVALID_CREDENTIALS' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        });
      }),
    });
    const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'x' } });
    expect(res.statusCode).toBe(401);
    expect(tried).toEqual(expected);
    await app.close();
  });
});

describe('login organisation chooser', () => {
  it('lists only the actor organisations, named, and drops tenant-only contexts', async () => {
    const fetchMock: typeof fetch = vi.fn(async (input) => {
      if (String(input).endsWith('/api/auth/discover-contexts')) {
        return jsonResponse({
          data: {
            selectionToken: 'sel-tok-2',
            expiresInSeconds: 300,
            contexts: [
              { contextId: 'ctx-t1', tenantId: 'tenant-1', userId: 'u', actorId: 'a', organizations: [] },
              {
                contextId: 'ctx-o',
                tenantId: 'tenant-2',
                userId: 'u',
                actorId: 'a',
                organizations: [
                  { organizationId: 'org-1', tenantId: 'tenant-2', displayName: 'Sotracam SA' },
                  { organizationId: 'org-2', tenantId: 'tenant-2', longName: 'Filiale Nord', organizationCode: 'FN' },
                ],
              },
              { contextId: 'ctx-t2', tenantId: 'tenant-3', userId: 'u', actorId: 'a', organizations: [] },
            ],
          },
        });
      }
      return jsonResponse({ data: [] });
    });
    const app = buildMobileBffApp({ env: testEnv(), store: new MemorySessionStore(), fetchImpl: fetchMock, enableLogger: false });

    const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'a@b.cm', password: 'x' } });
    const data = res.json().data;
    expect(data.step).toBe('select_context');
    expect(data.contexts).toHaveLength(1);
    expect(data.contexts[0].organizations.map((o: { organizationName?: string }) => o.organizationName)).toEqual([
      'Sotracam SA',
      'Filiale Nord',
    ]);
    await app.close();
  });

  it('names the signed-in person from their actor record, as the web does', async () => {
    const fetchMock: typeof fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/actors/me')) return jsonResponse({ data: { name: 'Jean Dupont' } });
      if (url.endsWith('/api/auth/discover-contexts')) {
        return jsonResponse({
          data: {
            selectionToken: 'sel-tok-3',
            expiresInSeconds: 300,
            contexts: [{ contextId: 'ctx-1', tenantId: 'tenant-1', userId: 'u-1', actorId: 'actor-1', organizations: [{ organizationId: 'org-1', tenantId: 'tenant-1' }] }],
          },
        });
      }
      if (url.endsWith('/api/auth/select-context')) {
        return jsonResponse({
          data: {
            selectedTenantId: 'tenant-1',
            session: {
              id: 'u-1',
              tenantId: 'tenant-1',
              actorId: 'actor-1',
              username: 'employee',
              email: 'employee@test.cm',
              accessToken: 'header.' + Buffer.from(JSON.stringify({ tid: 'tenant-1' })).toString('base64url') + '.sig',
              refreshToken: 'ksm-rt-1',
              expiresInSeconds: 900,
              roleCodes: ['EMPLOYEE#ORGANIZATION:org-1'],
            },
          },
        });
      }
      return jsonResponse({ data: [] });
    });
    const app = buildMobileBffApp({ env: testEnv(), store: new MemorySessionStore(), fetchImpl: fetchMock, enableLogger: false });

    const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'employee', password: 'Secret!' } });

    expect({ status: res.statusCode, user: res.json().data?.user, error: res.json().errorCode }).toMatchObject({ status: 200, user: { firstName: 'Jean', fullName: 'Jean Dupont' } });
    await app.close();
  });
});
