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

describe('medical activity report', () => {
  it('relays the PDF bytes instead of wrapping them in JSON', async () => {
    const seen: string[] = [];
    const fetchImpl = vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = new URL(String(input));
      seen.push(`${url.pathname}${url.search}`);
      const accept = new Headers(init?.headers).get('accept') ?? '';
      if (accept.startsWith('application/json')) return new Response('', { status: 406 });
      return new Response('%PDF-1.4 report', { headers: { 'content-type': 'application/pdf' } });
    }) as unknown as typeof fetch;
    const store = new MemorySessionStore();
    const app = buildMobileBffApp({ env, store, fetchImpl, enableLogger: false });
    const { tokens } = await store.createSession({
      ksmAccessToken: 'ksm-at',
      ksmRefreshToken: 'ksm-rt',
      ksmExpiresAt: Math.floor(Date.now() / 1000) + 3600,
      user: { userId: 'u', actorId: 'a', tenantId: 't', email: 'a@b.cm', fullName: 'A', permissions: ['hrm:medical:read'], roles: [] },
      workspace: { tenantId: 't', organizationId: 'org-1' },
      forcePasswordChange: false,
    });
    const res = await app.inject({
      method: 'GET',
      url: '/api/hrm/medical/activity-report?year=2026',
      headers: { authorization: `Bearer ${tokens.accessToken}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/pdf');
    expect(res.body).toBe('%PDF-1.4 report');
    expect(seen).toEqual(['/api/v1/hrm/medical/activity-report?year=2026']);
    await app.close();
  });
});
