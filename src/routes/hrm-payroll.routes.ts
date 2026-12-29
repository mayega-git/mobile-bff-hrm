import { findMyEmployee } from './lot4-common.js';
import { orgPath, registerReadRoutes } from './read.routes.js';
import type { FastifyInstance } from 'fastify';

import {
  authenticateRequest,
  hasSessionPermission,
  requirePermission,
  type BffDeps,
} from '../auth/guards.js';
import { apiFail, apiOk } from '../lib/errors.js';
import {
  initiateEmployeeInvitationRequest,
  type EmployeeInviteInput,
} from '../services/employee-invite.js';

type ProxyRule = {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  upstreamMethod?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  bffPath: string;
  upstreamPath: (
    params: Record<string, string>,
    query: URLSearchParams,
    orgId?: string,
  ) => string;
  permissions?: string | readonly string[];
  statusCode?: number;
};

function withQuery(base: string, params: URLSearchParams): string {
  const qs = params.toString();
  return qs ? `${base}${base.includes('?') ? '&' : '?'}${qs}` : base;
}

function withOrgQuery(base: string, params: URLSearchParams, orgId?: string): string {
  const merged = new URLSearchParams(params);
  if (orgId && !merged.has('organizationId')) merged.set('organizationId', orgId);
  return withQuery(base, merged);
}

/**
 * Table-driven domain proxy rules mapping BFF HRM/Payroll routes to KSM endpoints
 * with strict permission enforcement matching hrm-frontend & payroll-frontend.
 */
const PROXY_RULES: readonly ProxyRule[] = [
  {
    method: 'POST',
    bffPath: '/api/hrm/employees/:employeeId/contracts',
    upstreamPath: (p) => `/api/v1/hrm/employees/${encodeURIComponent(p.employeeId!)}/contracts`,
    permissions: 'hrm:contract:create',
    statusCode: 201,
  },
  {
    method: 'POST',
    bffPath: '/api/hrm/medical/convocations',
    upstreamPath: () => '/api/v1/hrm/medical/convocations',
    permissions: 'hrm:medical:create',
    statusCode: 201,
  },
  {
    method: 'POST',
    bffPath: '/api/hrm/medical/convocations/:id/honor',
    upstreamPath: (p) => `/api/v1/hrm/medical/convocations/${encodeURIComponent(p.id!)}/honor`,
    permissions: 'hrm:medical:create',
  },
  {
    method: 'POST',
    bffPath: '/api/hrm/medical/convocations/:id/cancel',
    upstreamPath: (p) => `/api/v1/hrm/medical/convocations/${encodeURIComponent(p.id!)}/cancel`,
    permissions: 'hrm:medical:create',
  },
  {
    method: 'POST',
    upstreamMethod: 'PUT',
    bffPath: '/api/hrm/mission-orders/:id/issue',
    upstreamPath: (p) => `/api/v1/hrm/mission-orders/${encodeURIComponent(p.id!)}/issue`,
    permissions: 'hrm:mission:manage',
  },
  {
    method: 'POST',
    upstreamMethod: 'PUT',
    bffPath: '/api/hrm/mission-orders/:id/complete',
    upstreamPath: (p) => `/api/v1/hrm/mission-orders/${encodeURIComponent(p.id!)}/complete`,
    permissions: 'hrm:mission:manage',
  },
  {
    method: 'POST',
    upstreamMethod: 'PUT',
    bffPath: '/api/hrm/mission-orders/:id/cancel',
    upstreamPath: (p) => `/api/v1/hrm/mission-orders/${encodeURIComponent(p.id!)}/cancel`,
    permissions: 'hrm:mission:manage',
  },
  {
    method: 'POST',
    bffPath: '/api/hrm/medical/certificates',
    upstreamPath: () => '/api/v1/hrm/medical/certificates',
    permissions: 'hrm:medical:create',
    statusCode: 201,
  },
  // Expense lines and submission
  {
    method: 'POST',
    bffPath: '/api/hrm/expenses/:id/lines',
    upstreamPath: (p) => `/api/v1/hrm/expenses/${encodeURIComponent(p.id!)}/lines`,
    permissions: 'hrm:expense:create',
    statusCode: 201,
  },
  {
    method: 'POST',
    upstreamMethod: 'PUT',
    bffPath: '/api/hrm/expenses/:id/submit',
    upstreamPath: (p) => `/api/v1/hrm/expenses/${encodeURIComponent(p.id!)}/submit`,
    permissions: 'hrm:expense:create',
  },
  // Contracts
  {
    method: 'POST',
    bffPath: '/api/hrm/employees/:employeeId/contracts/:contractId/renew',
    upstreamPath: (p) =>
      `/api/v1/hrm/employees/${encodeURIComponent(p.employeeId!)}/contracts/${encodeURIComponent(p.contractId!)}/renew`,
    permissions: 'hrm:contract:update',
  },
  {
    method: 'POST',
    upstreamMethod: 'PUT',
    bffPath: '/api/hrm/employees/:employeeId/contracts/:contractId/terminate',
    upstreamPath: (p) =>
      `/api/v1/hrm/employees/${encodeURIComponent(p.employeeId!)}/contracts/${encodeURIComponent(p.contractId!)}/terminate`,
    permissions: 'hrm:contract:update',
  },
  {
    method: 'GET',
    bffPath: '/api/hrm/employees/:employeeId',
    upstreamPath: (p) => `/api/v1/hrm/employees/${encodeURIComponent(p.employeeId!)}`,
    permissions: 'hrm:employee:read',
  },
  {
    method: 'POST',
    upstreamMethod: 'PUT',
    bffPath: '/api/hrm/employees/:employeeId/suspend',
    upstreamPath: (p) => `/api/v1/hrm/employees/${encodeURIComponent(p.employeeId!)}/suspend`,
    permissions: 'hrm:employee:suspend',
  },
  {
    method: 'POST',
    upstreamMethod: 'PUT',
    bffPath: '/api/hrm/employees/:employeeId/terminate',
    upstreamPath: (p) => `/api/v1/hrm/employees/${encodeURIComponent(p.employeeId!)}/terminate`,
    permissions: 'hrm:employee:terminate',
  },
  {
    method: 'POST',
    upstreamMethod: 'PUT',
    bffPath: '/api/hrm/employees/:employeeId/reactivate',
    upstreamPath: (p) => `/api/v1/hrm/employees/${encodeURIComponent(p.employeeId!)}/reactivate`,
    permissions: 'hrm:employee:reactivate',
  },
  {
    method: 'GET',
    bffPath: '/api/hrm/leaves',
    upstreamPath: (_p, qs, orgId) => withOrgQuery('/api/v1/hrm/leaves', qs, orgId),
    permissions: ['hrm:leave:read', 'hrm:leave:approve'],
  },
  {
    method: 'POST',
    bffPath: '/api/hrm/leaves',
    upstreamPath: () => '/api/v1/hrm/leaves',
    permissions: 'hrm:leave:create',
    statusCode: 201,
  },
  {
    method: 'POST',
    upstreamMethod: 'PUT',
    bffPath: '/api/hrm/leaves/:id/approve',
    upstreamPath: (p) => `/api/v1/hrm/leaves/${encodeURIComponent(p.id!)}/approve`,
    permissions: 'hrm:leave:approve',
  },
  {
    method: 'POST',
    upstreamMethod: 'PUT',
    bffPath: '/api/hrm/leaves/:id/reject',
    upstreamPath: (p) => `/api/v1/hrm/leaves/${encodeURIComponent(p.id!)}/reject`,
    permissions: 'hrm:leave:approve',
  },
  {
    method: 'POST',
    upstreamMethod: 'PUT',
    bffPath: '/api/hrm/leaves/:id/cancel',
    upstreamPath: (p) => `/api/v1/hrm/leaves/${encodeURIComponent(p.id!)}/cancel`,
    permissions: 'hrm:leave:create',
  },
  {
    method: 'GET',
    bffPath: '/api/hrm/timesheets',
    upstreamPath: (_p, qs, orgId) => {
      const merged = new URLSearchParams(qs);
      if (!merged.has('periode')) {
        const now = new Date();
        merged.set('periode', `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`);
      }
      return withOrgQuery('/api/v1/hrm/timesheets', merged, orgId);
    },
    permissions: ['hrm:timesheet:read', 'hrm:timesheet:validate'],
  },
  {
    method: 'POST',
    bffPath: '/api/hrm/timesheets',
    upstreamPath: () => '/api/v1/hrm/timesheets',
    permissions: 'hrm:timesheet:create',
    statusCode: 201,
  },
  {
    method: 'POST',
    upstreamMethod: 'PUT',
    bffPath: '/api/hrm/timesheets/:id/submit',
    upstreamPath: (p) => `/api/v1/hrm/timesheets/${encodeURIComponent(p.id!)}/submit`,
    permissions: 'hrm:timesheet:create',
  },
  {
    method: 'POST',
    upstreamMethod: 'PUT',
    bffPath: '/api/hrm/timesheets/:id/validate',
    upstreamPath: (p) => `/api/v1/hrm/timesheets/${encodeURIComponent(p.id!)}/validate`,
    permissions: 'hrm:timesheet:validate',
  },
  {
    method: 'POST',
    upstreamMethod: 'PUT',
    bffPath: '/api/hrm/timesheets/:id/reject',
    upstreamPath: (p) => `/api/v1/hrm/timesheets/${encodeURIComponent(p.id!)}/reject`,
    permissions: 'hrm:timesheet:validate',
  },
  {
    method: 'GET',
    bffPath: '/api/hrm/expenses',
    upstreamPath: (_p, qs, orgId) => withOrgQuery('/api/v1/hrm/expenses', qs, orgId),
    permissions: ['hrm:expense:read', 'hrm:expense:manage'],
  },
  {
    method: 'POST',
    bffPath: '/api/hrm/expenses',
    upstreamPath: () => '/api/v1/hrm/expenses',
    permissions: 'hrm:expense:create',
    statusCode: 201,
  },
  {
    method: 'POST',
    upstreamMethod: 'PUT',
    bffPath: '/api/hrm/expenses/:id/approve',
    upstreamPath: (p) => `/api/v1/hrm/expenses/${encodeURIComponent(p.id!)}/approve`,
    permissions: 'hrm:expense:manage',
  },
  {
    method: 'POST',
    upstreamMethod: 'PUT',
    bffPath: '/api/hrm/expenses/:id/reject',
    upstreamPath: (p) => `/api/v1/hrm/expenses/${encodeURIComponent(p.id!)}/reject`,
    permissions: 'hrm:expense:manage',
  },
  {
    method: 'POST',
    upstreamMethod: 'PUT',
    bffPath: '/api/hrm/expenses/:id/reimburse',
    upstreamPath: (p) => `/api/v1/hrm/expenses/${encodeURIComponent(p.id!)}/reimburse`,
    permissions: 'hrm:expense:manage',
  },
  {
    method: 'GET',
    bffPath: '/api/hrm/loans',
    upstreamPath: (_p, qs) => withQuery('/api/v1/hrm/loan-advances', qs),
    permissions: ['hrm:loan:read', 'hrm:loan:approve'],
  },
  {
    method: 'POST',
    bffPath: '/api/hrm/loans',
    upstreamPath: () => '/api/v1/hrm/loan-advances/mine',
    permissions: 'hrm:loan:read',
    statusCode: 201,
  },
  {
    method: 'POST',
    upstreamMethod: 'PUT',
    bffPath: '/api/hrm/loans/:id/approve',
    upstreamPath: (p) => `/api/v1/hrm/loan-advances/${encodeURIComponent(p.id!)}/approve`,
    permissions: 'hrm:loan:approve',
  },
  {
    method: 'POST',
    upstreamMethod: 'PUT',
    bffPath: '/api/hrm/loans/:id/reject',
    upstreamPath: (p) => `/api/v1/hrm/loan-advances/${encodeURIComponent(p.id!)}/reject`,
    permissions: 'hrm:loan:approve',
  },
  {
    method: 'GET',
    bffPath: '/api/hrm/mission-orders',
    upstreamPath: (_p, qs, orgId) => withOrgQuery('/api/v1/hrm/mission-orders', qs, orgId),
    permissions: ['hrm:mission:read', 'hrm:mission:manage'],
  },
  {
    method: 'POST',
    bffPath: '/api/hrm/mission-orders',
    upstreamPath: () => '/api/v1/hrm/mission-orders',
    permissions: 'hrm:mission:create',
    statusCode: 201,
  },
  {
    method: 'POST',
    upstreamMethod: 'PUT',
    bffPath: '/api/hrm/mission-orders/:id/accept',
    upstreamPath: (p) => `/api/v1/hrm/mission-orders/${encodeURIComponent(p.id!)}/accept`,
    permissions: 'hrm:mission:accept',
  },
  {
    method: 'POST',
    upstreamMethod: 'PUT',
    bffPath: '/api/hrm/mission-orders/:id/decline',
    upstreamPath: (p) => `/api/v1/hrm/mission-orders/${encodeURIComponent(p.id!)}/decline`,
    permissions: 'hrm:mission:accept',
  },
  {
    method: 'POST',
    bffPath: '/api/hrm/applications/:id/convert-to-employee',
    upstreamPath: (p) => `/api/v1/hrm/applications/${encodeURIComponent(p.id!)}/convert-to-employee`,
    permissions: ['hrm:recruitment:manage', 'hrm:employee:create'],
    statusCode: 201,
  },
  {
    method: 'POST',
    bffPath: '/api/hrm/payroll',
    upstreamPath: () => '/api/v1/payroll/runs',
    permissions: 'hrm:payroll:run',
    statusCode: 201,
  },
  {
    method: 'POST',
    upstreamMethod: 'PUT',
    bffPath: '/api/hrm/payroll/:id/validate',
    upstreamPath: (p) => `/api/v1/payroll/runs/${encodeURIComponent(p.id!)}/validate`,
    permissions: 'hrm:payroll:run',
  },
  {
    method: 'POST',
    upstreamMethod: 'PUT',
    bffPath: '/api/hrm/payroll/:id/approve',
    upstreamPath: (p) => `/api/v1/payroll/runs/${encodeURIComponent(p.id!)}/approve`,
    permissions: ['hrm:payroll:validate', 'accounting:post'],
  },
  {
    method: 'POST',
    upstreamMethod: 'PUT',
    bffPath: '/api/hrm/payroll/:id/initiate-payment',
    upstreamPath: (p) => `/api/v1/payroll/runs/${encodeURIComponent(p.id!)}/initiate-payment`,
    permissions: ['hrm:payroll:validate', 'accounting:post'],
  },
  {
    method: 'POST',
    upstreamMethod: 'PUT',
    bffPath: '/api/hrm/payroll/:id/close',
    upstreamPath: (p) => `/api/v1/payroll/runs/${encodeURIComponent(p.id!)}/close`,
    permissions: 'hrm:payroll:run',
  },
];

export function registerHrmAndPayrollRoutes(app: FastifyInstance, deps: BffDeps) {
  // Dual-mode employee roster (HRM or standalone payroll table)
  app.get('/api/hrm/employees', async (request, reply) => {
    const session = await requirePermission(request, reply, deps, [
      'hrm:employee:read',
      'hrm:payroll:read',
    ]);
    if (!session) return;
    if (hasSessionPermission(session, 'hrm:employee:read')) {
      return apiOk(await deps.ksm.call(orgPath('/api/v1/hrm/employees', session), {}, session));
    }
    return apiOk(await deps.ksm.call(orgPath('/api/v1/payroll/employees', session), {}, session));
  });

  // Step 1 of employee invitation flow (HR_ADMIN / HR_DIRECTOR / RECRUITER)
  app.post('/api/hrm/employees', async (request, reply) => {
    const session = await requirePermission(request, reply, deps, [
      'hrm:employee:create',
      'hrm:recruitment:create',
    ]);
    if (!session) return;
    const idem = request.headers['idempotency-key'] as string | undefined;
    const result = await initiateEmployeeInvitationRequest(
      deps.ksm,
      request.body as EmployeeInviteInput,
      session,
      idem,
    );
    return reply.status(201).send(apiOk(result));
  });

  app.get('/api/hrm/dashboard/me', async (request, reply) => {
    const session = await authenticateRequest(request, reply, deps);
    if (!session) return;
    const allEmps = await deps.ksm
      .call<Array<{ id: string; actorId?: string | null }>>(orgPath('/api/v1/hrm/employees', session), {}, session)
      .catch(() => []);
    const employee = allEmps.find((e) => e.actorId === session.user.actorId) ?? null;
    if (!employee) {
      return apiOk({ employee: null, annualLeaveBalance: 0, monthlyHours: 0 });
    }
    const year = new Date().getFullYear();
    const balances = await deps.ksm
      .call<Array<{ type?: string; soldeRestant?: number }>>(
        `/api/v1/hrm/employees/${encodeURIComponent(employee.id)}/leave-balances?annee=${year}`,
        {},
        session,
      )
      .catch(() => []);
    const annual = balances.find((b) => b.type === 'ANNUAL') ?? balances[0];
    return apiOk({
      employee,
      annualLeaveBalance: Number(annual?.soldeRestant ?? 0),
      monthlyHours: 0,
    });
  });

  // The backend has no notification route: the web counts them from three registers, so do we.
  app.get('/api/hrm/notifications', async (request, reply) => {
    const session = await authenticateRequest(request, reply, deps);
    if (!session) return;
    const owned = new Set(session.user.permissions ?? []);
    const rows = async (permission: string, path: () => Promise<string | null>) => {
      if (!owned.has(permission)) return [] as { status?: string }[];
      try {
        const target = await path();
        return target ? ((await deps.ksm.call<{ status?: string }[]>(target, {}, session)) ?? []) : [];
      } catch {
        return [];
      }
    };
    const [mine, declined, expenses] = await Promise.all([
      rows('hrm:mission:accept', async () => {
        const me = await findMyEmployee(deps, session);
        return me ? `/api/v1/hrm/mission-orders?employeeId=${encodeURIComponent(me.id)}` : null;
      }),
      rows('hrm:mission:manage', async () => orgPath('/api/v1/hrm/mission-orders/declined', session)),
      rows('hrm:expense:manage', async () => orgPath('/api/v1/hrm/expenses', session, { status: 'SUBMITTED' })),
    ]);
    const buckets = {
      pendingAcceptance: mine.filter((o) => o.status === 'PENDING_ACCEPTANCE').length,
      declined: declined.length,
      expensesToApprove: expenses.length,
    };
    return apiOk({ total: buckets.pendingAcceptance + buckets.declined + buckets.expensesToApprove, buckets });
  });

  app.get('/api/hrm/payroll/dashboard', async (request, reply) => {
    const session = await requirePermission(request, reply, deps, 'hrm:payroll:read');
    if (!session) return;
    const orgId = session.workspace?.organizationId;
    if (!orgId) {
      return reply.status(400).send(apiFail(400, 'NO_ORGANIZATION', 'No organization in context'));
    }
    const runs = await deps.ksm
      .call<Array<Record<string, unknown>>>(orgPath('/api/v1/payroll/runs', session), {}, session)
      .catch(() => []);
    return apiOk({
      organization: orgId,
      canRun: hasSessionPermission(session, 'hrm:payroll:run'),
      runsTotal: runs.length,
      recentRuns: runs.slice(0, 6),
    });
  });

  registerReadRoutes(app, deps);

  for (const rule of PROXY_RULES) {
    app.route({
      method: rule.method,
      url: rule.bffPath,
      handler: async (request, reply) => {
        const session = rule.permissions
          ? await requirePermission(request, reply, deps, rule.permissions)
          : await authenticateRequest(request, reply, deps);
        if (!session) return;

        const qs = new URLSearchParams(request.query as Record<string, string>);
        const path = rule.upstreamPath(
          (request.params as Record<string, string>) ?? {},
          qs,
          session.workspace?.organizationId,
        );
        const idem = request.headers['idempotency-key'] as string | undefined;
        const upstreamMethod = rule.upstreamMethod ?? rule.method;

        const data = await deps.ksm.call(
          path,
          {
            method: upstreamMethod,
            body: upstreamMethod !== 'GET' && upstreamMethod !== 'DELETE' ? request.body : undefined,
            idempotencyKey: idem,
          },
          session,
        );
        return reply.status(rule.statusCode ?? 200).send(apiOk(data));
      },
    });
  }
}
