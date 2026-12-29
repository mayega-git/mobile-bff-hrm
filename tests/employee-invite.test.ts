import { describe, expect, it, vi } from 'vitest';

import type { BffEnv } from '../src/config/env.js';
import { KsmClient, type KsmSessionContext } from '../src/ksm/client.js';
import { executeValidatedEmployeeInvite } from '../src/services/employee-invite.js';

const session: KsmSessionContext = {
  ksmAccessToken: 'at',
  user: { userId: 'admin', actorId: 'a', tenantId: 't', email: 'a@b.cm', fullName: 'A', permissions: ['tenant:admin'], roles: [] },
  workspace: { tenantId: 't', organizationId: 'org-1', agencyId: 'agency-workspace' },
} as never;

const env = { KSM_BASE_URL: 'http://ksm.internal', KSM_CLIENT_ID: 'c', KSM_API_KEY: 'k' } as BffEnv;

type Sent = { method: string; path: string; body: Record<string, unknown> | undefined; agency: string | undefined };

function fakeKernel(options: { roles: { id: string; code: string }[]; refuseCreation?: boolean }) {
  const roles = [...options.roles];
  const sent: Sent[] = [];
  const fetchImpl = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    sent.push({ method, path: url.pathname, body, agency: (init?.headers as Record<string, string>)['X-Agency-Id'] });
    const answer = (data: unknown, status = 200) =>
      new Response(JSON.stringify(status < 400 ? { data } : data), { status, headers: { 'content-type': 'application/json' } });
    if (url.pathname === '/api/administration/roles') {
      if (method === 'GET') return answer(roles);
      if (options.refuseCreation) return answer({ message: 'droit manquant' }, 403);
      const role = { id: 'role-new', code: String(body?.code) };
      roles.push(role);
      return answer(role);
    }
    if (url.pathname.endsWith('/check-cnps')) return answer(true);
    if (url.pathname === '/api/employees/invite') return answer({ id: 'm1', userId: 'u1', actorId: 'actor-1', status: 'INVITED' });
    if (url.pathname === '/api/settings/document-sequences') return answer([{ documentType: 'HRM_MATRICULE' }]);
    if (url.pathname === '/api/v1/hrm/employees') return answer({ id: 'e1', matricule: 'EMP-1' });
    return answer({});
  }) as unknown as typeof fetch;
  return { ksm: new KsmClient(env, fetchImpl), sent };
}

const input = {
  firstName: 'N',
  lastName: 'E',
  email: 'n@exemple.test',
  numCnps: 'C1',
  categorie: 7,
  dateEmbauche: '2026-12-01',
  agencyId: 'agency-request',
  managerId: 'boss',
};

const assignments = (sent: Sent[]) => sent.filter((c) => c.method === 'POST' && c.path === '/api/administration/users/u1/roles');

describe('validated employee invitation, as on the web', () => {
  it('carries the EMPLOYEE role, whatever its scope suffix, and the agency and manager of the request', async () => {
    const { ksm, sent } = fakeKernel({ roles: [{ id: 'role-emp', code: 'EMPLOYEE#ORGANIZATION:org-1' }] });
    await executeValidatedEmployeeInvite(ksm, input, session);

    expect(sent.find((c) => c.path === '/api/employees/invite')?.body).toMatchObject({ roleId: 'role-emp' });
    const record = sent.find((c) => c.method === 'POST' && c.path === '/api/v1/hrm/employees');
    expect(record?.agency).toBe('agency-request');
    expect(record?.body).toMatchObject({ managerId: 'boss' });
    expect(assignments(sent)).toEqual([]);
  });

  it('creates the EMPLOYEE role of the organisation when it is missing', async () => {
    const { ksm, sent } = fakeKernel({ roles: [] });
    await executeValidatedEmployeeInvite(ksm, input, session);

    const creation = sent.find((c) => c.method === 'POST' && c.path === '/api/administration/roles');
    expect(creation?.body).toMatchObject({ code: 'EMPLOYEE', scopeType: 'ORGANIZATION' });
    expect(creation?.body?.permissions).toContain('hrm:leave:create');
    expect(creation?.body?.permissions).not.toContain('hrm:leave:approve');
    expect(sent.find((c) => c.path === '/api/employees/invite')?.body).toMatchObject({ roleId: 'role-new' });
  });

  it('invites nobody when the EMPLOYEE role cannot be created', async () => {
    const { ksm, sent } = fakeKernel({ roles: [], refuseCreation: true });
    await expect(executeValidatedEmployeeInvite(ksm, input, session)).rejects.toMatchObject({
      status: 409,
      errorCode: 'EMPLOYEE_ROLE_MISSING',
    });
    expect(sent.some((c) => c.path === '/api/employees/invite')).toBe(false);
  });

  it('assigns only the requested business function after the invitation, and warns when it cannot', async () => {
    const roles = [{ id: 'role-emp', code: 'EMPLOYEE' }, { id: 'role-mgr', code: 'MANAGER' }];
    const done = fakeKernel({ roles });
    await executeValidatedEmployeeInvite(done.ksm, { ...input, requestedRoleCode: 'MANAGER' }, session);
    expect(assignments(done.sent).map((c) => c.body?.roleId)).toEqual(['role-mgr']);

    const missing = fakeKernel({ roles: [roles[0]!] });
    const result = await executeValidatedEmployeeInvite(missing.ksm, { ...input, requestedRoleCode: 'MANAGER' }, session);
    expect(result.warnings.join(' ')).toContain('MANAGER');
  });
});
