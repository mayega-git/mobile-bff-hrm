import { describe, expect, it, vi } from 'vitest';

import { MemorySessionStore } from '../src/auth/session-store.js';
import { finalizeSession } from '../src/routes/auth.routes.js';

const org = (organizationId: string, tenantId: string, name: string, role: string) => ({
  organizationId,
  tenantId,
  displayName: name,
  roleCodes: [role],
});

function open(chosen: { tenant: string; organizationId?: string }) {
  const contextual = {
    selectedTenantId: chosen.tenant,
    selectedOrganizationId: chosen.organizationId,
    session: {
      id: 'u',
      actorId: 'a',
      tenantId: 't-old',
      username: 'x',
      email: 'x@y.cm',
      accessToken: 'at',
      authorities: [],
      organizations: [org('o-old', 't-old', 'Ancienne', 'PAYROLL_ADMIN'), org('o-new', 't-new', 'Nouvelle', 'EMPLOYEE')],
    },
  };
  const call = vi.fn(async (path: string) => (path === '/api/organizations' ? [{ id: 'o-other', shortName: 'Choisie' }] : []));
  const deps = { env: { REFRESH_TOKEN_TTL_SECONDS: 100 }, store: new MemorySessionStore(), ksm: { call } };
  return finalizeSession(contextual as never, deps as never, { origin: 'login' });
}

describe('organisation of the session, as on the web', () => {
  it('takes the first organisation of the chosen space, not the first of the profile', async () => {
    const result = await open({ tenant: 't-new' });
    expect(result.workspace).toMatchObject({ organizationId: 'o-new', organizationName: 'Nouvelle' });
    expect(result.user.roles).toEqual(['EMPLOYEE']);
  });

  it('never borrows the name or the roles of another organisation', async () => {
    const result = await open({ tenant: 't-new', organizationId: 'o-other' });
    expect(result.workspace).toMatchObject({ organizationId: 'o-other', organizationName: 'Choisie' });
    expect(result.user.roles).toEqual([]);
  });
});
