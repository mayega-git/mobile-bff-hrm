import { orgPath } from './read.routes.js';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { authenticateRequest, requirePermission, type BffDeps } from '../auth/guards.js';
import { apiFail, apiOk } from '../lib/errors.js';
import { describeAuditEntry, roleName, type AuditSource } from '../lib/audit-labels.js';
import {
  checkRoleCumulation,
  isExclusiveFunctionCode,
  isManagementFunctionCode,
  normalizeRoleCode,
} from '../lib/roles.js';
import {
  executeValidatedEmployeeInvite,
  type EmployeeInviteInput,
} from '../services/employee-invite.js';

type AdminRole = {
  id: string;
  code: string;
  name: string;
  scopeType: string;
  permissions: string[];
};

type AdminUser = {
  id: string;
  username: string;
  email: string;
  status: string;
  forcePasswordChange: boolean;
  createdAt: string;
};

type UserAssignment = {
  id: string;
  roleId: string;
};

export function registerInvitationsAndAdminRoutes(app: FastifyInstance, deps: BffDeps) {
  // Public endpoint for organization email invitation token acceptance
  const acceptSchema = z.object({ token: z.string().trim().min(1) });
  app.post('/api/org/invitations/accept', async (request, reply) => {
    const parsed = acceptSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send(apiFail(400, 'TOKEN_REQUIRED', "Jeton d'invitation manquant."));
    }
    const data = await deps.ksm.call(
      '/api/employees/invitations/accept',
      { method: 'POST', authenticated: false, body: { token: parsed.data.token } },
      null,
    );
    return apiOk(data);
  });

  // Role lookups are one call per account. A silently dropped failure would show a
  // held function as vacant (and let it be assigned twice): retry once, then fail.
  const userRoles = (userId: string, session: Parameters<typeof deps.ksm.call>[2]) => {
    const read = () => deps.ksm.call<UserAssignment[]>(`/api/administration/users/${userId}/roles`, {}, session);
    return read().catch(read);
  };

  app.get('/api/agencies', async (request, reply) => {
    const session = await authenticateRequest(request, reply, deps);
    if (!session) return;
    const orgId = session.workspace?.organizationId;
    if (!orgId) return apiOk([]);
    return apiOk(await deps.ksm.call(`/api/organizations/${orgId}/agencies`, {}, session));
  });

  // Same rules as the web routes /api/admin/employees/requests.
  app.get('/api/hrm/invitation-requests', async (request, reply) => {
    const session = await requirePermission(request, reply, deps, [
      'hrm:employee:create',
      'hrm:recruitment:create',
      'hrm:employee:read',
      'tenant:admin',
    ]);
    if (!session) return;
    return apiOk(await deps.ksm.call('/api/v1/hrm/employee-invitation-requests', {}, session));
  });

  app.delete('/api/hrm/invitation-requests/:requestId', async (request, reply) => {
    const session = await requirePermission(request, reply, deps, ['hrm:employee:create', 'hrm:recruitment:create', 'tenant:admin']);
    if (!session) return;
    const path = `/api/v1/hrm/employee-invitation-requests/${encodeURIComponent((request.params as { requestId: string }).requestId)}`;
    const existing = await deps.ksm.call<{ requestedByUserId?: string }>(path, {}, session);
    if (existing.requestedByUserId !== session.user.userId && !(session.user.permissions ?? []).includes('tenant:admin')) {
      return reply
        .status(403)
        .send(apiFail(403, 'FORBIDDEN', 'Seul le demandeur ou un administrateur peut annuler cette demande.'));
    }
    return apiOk(await deps.ksm.call(path, { method: 'DELETE' }, session));
  });

  app.get('/api/organization/services', async (request, reply) => {
    const session = await requirePermission(request, reply, deps, 'hrm:payroll:read');
    if (!session) return;
    const orgId = session.workspace?.organizationId;
    if (!orgId) {
      return reply.status(400).send(apiFail(400, 'ORGANIZATION_CONTEXT_REQUIRED', 'No organization in context'));
    }
    return apiOk(await deps.ksm.call(`/api/organizations/${orgId}/services`, {}, session));
  });

  // ── Admin Employees: Invitation Requests + Organization Memberships ─────
  app.get('/api/admin/employees', async (request, reply) => {
    const session = await requirePermission(request, reply, deps, 'tenant:admin');
    if (!session) return;
    const orgId = session.workspace?.organizationId;
    const [requests, memberships, employees] = await Promise.all([
      deps.ksm.call('/api/v1/hrm/employee-invitation-requests', {}, session),
      orgId
        ? deps.ksm.call(`/api/employees?organizationId=${encodeURIComponent(orgId)}`, {}, session)
        : Promise.resolve([]),
      deps.ksm.call(orgPath('/api/v1/hrm/employees', session), {}, session),
    ]);
    return apiOk({ requests, memberships, employees });
  });

  app.post('/api/admin/employees', async (request, reply) => {
    const session = await requirePermission(request, reply, deps, 'tenant:admin');
    if (!session) return;
    const idem = request.headers['idempotency-key'] as string | undefined;
    const result = await executeValidatedEmployeeInvite(
      deps.ksm,
      request.body as EmployeeInviteInput,
      session,
      idem,
    );
    return reply.status(201).send(apiOk(result));
  });

  app.post('/api/admin/employees/requests/:requestId/approve', async (request, reply) => {
    const session = await requirePermission(request, reply, deps, 'tenant:admin');
    if (!session) return;
    const { requestId } = request.params as { requestId: string };
    const req = await deps.ksm.call<{
      id: string;
      agencyId: string | null;
      managerId?: string | null;
      email: string;
      firstName: string | null;
      lastName: string | null;
      phoneNumber: string | null;
      cnpsNumber: string;
      matricule: string | null;
      requestedRoleCode: string | null;
      category: string | null;
      echelon: string | null;
      hireDate: string;
      department: string | null;
      paymentChannel: EmployeeInviteInput['modePaiement'] | null;
      iban: string | null;
      mobileNumber: string | null;
      mobileOperator: EmployeeInviteInput['operateurMm'] | null;
      contractType: string | null;
      jobTitle: string | null;
      baseSalary: number | null;
    }>(`/api/v1/hrm/employee-invitation-requests/${encodeURIComponent(requestId)}`, {}, session);

    const body = (request.body as { requestedRoleCode?: string | null } | undefined) ?? {};
    const cat = Number(req.category ?? '1');
    const idem = request.headers['idempotency-key'] as string | undefined;

    const result = await executeValidatedEmployeeInvite(
      deps.ksm,
      {
        requestId: req.id,
        agencyId: req.agencyId,
        managerId: req.managerId ?? undefined,
        email: req.email,
        firstName: req.firstName ?? '',
        lastName: req.lastName ?? '',
        phoneNumber: req.phoneNumber ?? undefined,
        numCnps: req.cnpsNumber,
        matricule: req.matricule ?? undefined,
        requestedRoleCode:
          body.requestedRoleCode !== undefined ? body.requestedRoleCode : req.requestedRoleCode,
        categorie: Number.isFinite(cat) && cat > 0 ? cat : 1,
        echelon: req.echelon ?? undefined,
        dateEmbauche: req.hireDate,
        departmentCode: req.department ?? undefined,
        modePaiement: req.paymentChannel ?? undefined,
        compteBancaire: req.iban ?? undefined,
        numMobileMoney: req.mobileNumber ?? undefined,
        operateurMm: req.mobileOperator ?? undefined,
        contractType: req.contractType ?? undefined,
        jobTitle: req.jobTitle ?? undefined,
        salaireBase: req.baseSalary ?? undefined,
      },
      session,
      idem,
    );
    return apiOk(result);
  });

  app.post('/api/admin/employees/requests/:requestId/reject', async (request, reply) => {
    const session = await requirePermission(request, reply, deps, 'tenant:admin');
    if (!session) return;
    const { requestId } = request.params as { requestId: string };
    const body = (request.body as { reason?: string } | undefined) ?? {};
    const updated = await deps.ksm.call(
      `/api/v1/hrm/employee-invitation-requests/${encodeURIComponent(requestId)}/reject`,
      { method: 'POST', body: { reason: body.reason ?? null } },
      session,
    );
    return apiOk(updated);
  });

  app.post('/api/admin/employees/:membershipId/resend-invitation', async (request, reply) => {
    const session = await requirePermission(request, reply, deps, 'tenant:admin');
    if (!session) return;
    const { membershipId } = request.params as { membershipId: string };
    const updated = await deps.ksm.call(
      `/api/employees/${encodeURIComponent(membershipId)}/resend-invitation`,
      { method: 'POST' },
      session,
    );
    return apiOk(updated);
  });

  app.delete('/api/admin/employees/:membershipId', async (request, reply) => {
    const session = await requirePermission(request, reply, deps, 'tenant:admin');
    if (!session) return;
    const { membershipId } = request.params as { membershipId: string };
    await deps.ksm.call(
      `/api/employees/${encodeURIComponent(membershipId)}`,
      { method: 'DELETE' },
      session,
    );
    return apiOk({ cancelled: true });
  });

  // ── Users (read-only), Management Accounts, Roles & Anti-Cumul ───────────
  app.get('/api/admin/users', async (request, reply) => {
    const session = await requirePermission(
      request,
      reply,
      deps,
      ['administration:users:read', 'administration:users:write'],
    );
    if (!session) return;
    return apiOk(await deps.ksm.call('/api/administration/users', {}, session));
  });

  app.get('/api/admin/management-accounts', async (request, reply) => {
    const session = await requirePermission(
      request,
      reply,
      deps,
      ['administration:roles:read', 'administration:roles:write'],
    );
    if (!session) return;
    const [roles, users] = await Promise.all([
      deps.ksm.call<AdminRole[]>('/api/administration/roles', {}, session),
      deps.ksm.call<AdminUser[]>('/api/administration/users', {}, session),
    ]);
    const mgmtRoles = new Map(
      roles.filter((r) => isManagementFunctionCode(r.code)).map((r) => [r.id, r]),
    );
    const results: Array<{
      id: string;
      username: string;
      email: string;
      status: string;
      forcePasswordChange: boolean;
      createdAt: string;
      functions: Array<{ roleId: string; code: string; name: string }>;
    }> = [];

    await Promise.all(
      users.map(async (u) => {
        const assigns = await userRoles(u.id, session);
        const fns = assigns
          .map((a) => mgmtRoles.get(a.roleId))
          .filter((r): r is AdminRole => Boolean(r))
          .map((r) => ({ roleId: r.id, code: r.code, name: r.name }));
        if (fns.length > 0) {
          results.push({ ...u, functions: fns });
        }
      }),
    );

    results.sort((a, b) => a.username.localeCompare(b.username));
    return apiOk(results);
  });

  app.get('/api/admin/role-assignments', async (request, reply) => {
    const session = await requirePermission(
      request,
      reply,
      deps,
      ['administration:roles:read', 'administration:roles:write'],
    );
    if (!session) return;
    const [roles, users] = await Promise.all([
      deps.ksm.call<AdminRole[]>('/api/administration/roles', {}, session),
      deps.ksm.call<AdminUser[]>('/api/administration/users', {}, session),
    ]);
    const userAssignments = await Promise.all(
      users.map(async (u) => ({
        user: u,
        assignments: await userRoles(u.id, session),
      })),
    );
    const functions = roles
      .filter((r) => isManagementFunctionCode(r.code))
      .map((r) => ({
        code: r.code,
        roleId: r.id,
        roleName: r.name,
        scopeType: r.scopeType,
        permissionCount: r.permissions.length,
        permissions: r.permissions,
        multiple: !isExclusiveFunctionCode(r.code),
        holders: userAssignments
          .flatMap(({ user, assignments }) =>
            assignments
              .filter((a) => a.roleId === r.id)
              .map((a) => ({
                userId: user.id,
                username: user.username,
                email: user.email,
                assignmentId: a.id,
              })),
          ),
      }));
    return apiOk({
      functions,
      accounts: users.map((u) => ({ id: u.id, username: u.username, email: u.email, status: u.status })),
    });
  });

  app.post('/api/admin/role-assignments', async (request, reply) => {
    const session = await requirePermission(request, reply, deps, 'administration:roles:write');
    if (!session) return;
    const body = (request.body as { roleId?: string; userId?: string | null; revokeUserId?: string }) ?? {};
    if (!body.roleId) {
      return reply.status(400).send(apiFail(400, 'BAD_REQUEST', 'roleId is required'));
    }

    const [roles, users] = await Promise.all([
      deps.ksm.call<AdminRole[]>('/api/administration/roles', {}, session),
      deps.ksm.call<AdminUser[]>('/api/administration/users', {}, session),
    ]);
    const role = roles.find((r) => r.id === body.roleId);
    if (!role) return reply.status(404).send(apiFail(404, 'NOT_FOUND', 'Unknown rôle'));

    if (body.userId) {
      const targetAssigns = await deps.ksm.call<UserAssignment[]>(
        `/api/administration/users/${encodeURIComponent(body.userId)}/roles`,
        {},
        session,
      );
      const roleById = new Map(roles.map((r) => [r.id, r]));
      const existingCodes = targetAssigns
        .map((a) => roleById.get(a.roleId)?.code)
        .filter((c): c is string => Boolean(c));
      const check = checkRoleCumulation(existingCodes, role.code);
      if (!check.allowed) {
        return reply.status(409).send(
          apiFail(
            409,
            'ROLE_CUMULATION_FORBIDDEN',
            `Impossible d attribuer "${role.name}" : ce compte occupe deja "${check.existingFunctionCode}".`,
            {
              userId: body.userId,
              targetRoleCode: check.candidateCode,
              existingFunctionCode: check.existingFunctionCode,
            },
          ),
        );
      }
    }

    const single = isExclusiveFunctionCode(role.code);
    for (const u of users) {
      const assigns = await userRoles(u.id, session);
      for (const a of assigns) {
        if (a.roleId !== body.roleId) continue;
        const shouldRevoke = single ? u.id !== body.userId : u.id === body.revokeUserId;
        if (shouldRevoke) {
          await deps.ksm.call(
            `/api/administration/users/${u.id}/roles/${a.id}`,
            { method: 'DELETE' },
            session,
          );
        }
      }
    }

    if (body.userId) {
      const scope =
        normalizeRoleCode(role.scopeType) === 'ORGANIZATION' && session.workspace?.organizationId
          ? `ORGANIZATION:${session.workspace.organizationId}`
          : role.scopeType;
      await deps.ksm.call(
        `/api/administration/users/${encodeURIComponent(body.userId)}/roles`,
        {
          method: 'POST',
          body: {
            roleId: role.id,
            scope,
            scopeType: role.scopeType,
            ...(session.workspace?.organizationId ? { scopeId: session.workspace.organizationId } : {}),
          },
        },
        session,
      );
    }

    return apiOk({ assigned: Boolean(body.userId) });
  });

  app.get('/api/admin/roles', async (request, reply) => {
    const session = await requirePermission(request, reply, deps, ['administration:roles:read', 'administration:roles:write']);
    if (!session) return;
    return apiOk(await deps.ksm.call('/api/administration/roles', {}, session));
  });

  app.post('/api/admin/roles/defaults', async (request, reply) => {
    const session = await requirePermission(request, reply, deps, 'administration:roles:write');
    if (!session) return;
    return apiOk(await deps.ksm.call('/api/administration/roles/defaults', { method: 'POST' }, session));
  });

  app.get('/api/admin/audit', async (request, reply) => {
    const session = await requirePermission(request, reply, deps, 'administration:audit:read');
    if (!session) return;
    const qs = new URLSearchParams(request.query as Record<string, string>).toString();
    const [entries, users, roles] = await Promise.all([
      deps.ksm.call<AuditSource[]>(`/api/administration/audit${qs ? `?${qs}` : ''}`, {}, session),
      deps.ksm.call<AdminUser[]>('/api/administration/users', {}, session).catch(() => []),
      deps.ksm.call<AdminRole[]>('/api/administration/roles', {}, session).catch(() => []),
    ]);
    const names = {
      users: new Map(users.map((user) => [user.id, user.email || user.username || 'Compte sans adresse'])),
      roles: new Map(roles.map((role) => [role.id, roleName(role.code, role.name)])),
    };
    return apiOk(entries.map((entry) => ({ ...entry, ...describeAuditEntry(entry, names) })));
  });

  app.get('/api/admin/organization', async (request, reply) => {
    const session = await authenticateRequest(request, reply, deps);
    if (!session) return;
    const orgId = session.workspace?.organizationId;
    if (!orgId) return reply.status(400).send(apiFail(400, 'ORGANIZATION_CONTEXT_REQUIRED', 'No organization'));
    return apiOk(await deps.ksm.call(`/api/organizations/${orgId}`, {}, session));
  });

  app.patch('/api/admin/organization', async (request, reply) => {
    const session = await requirePermission(request, reply, deps, 'organizations:write');
    if (!session) return;
    const orgId = session.workspace?.organizationId;
    if (!orgId) return reply.status(400).send(apiFail(400, 'ORGANIZATION_CONTEXT_REQUIRED', 'No organization'));
    return apiOk(
      await deps.ksm.call(`/api/organizations/${orgId}`, { method: 'PATCH', body: request.body }, session),
    );
  });

  for (const action of ['suspend', 'reopen', 'close'] as const) {
    app.post(`/api/admin/organization/${action}`, async (request, reply) => {
      const session = await requirePermission(request, reply, deps, 'organizations:manage');
      if (!session) return;
      const orgId = session.workspace?.organizationId;
      if (!orgId) return reply.status(400).send(apiFail(400, 'ORGANIZATION_CONTEXT_REQUIRED', 'No organization'));
      return apiOk(
        await deps.ksm.call(
          `/api/organizations/${orgId}/${action}`,
          { method: 'POST', body: request.body },
          session,
        ),
      );
    });
  }
}
