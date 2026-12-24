import type { FastifyInstance } from 'fastify';

import { apiOk } from '../lib/errors.js';
import { authenticateRequest, requirePermission, type BffDeps } from '../auth/guards.js';
import type { StoredMobileSession as BffSession } from '../auth/session-store.js';

/** Appends the session organization, which every organization-wide KSM listing requires. */
export function orgPath(
  path: string,
  session: BffSession,
  extra: Record<string, string> = {},
  orgKey: 'organizationId' | 'orgId' = 'organizationId',
): string {
  const params = new URLSearchParams(extra);
  const organizationId = session.workspace?.organizationId;
  if (organizationId) params.set(orgKey, organizationId);
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

type Query = Record<string, string>;

interface ReadRoute {
  path: string;
  permissions?: string | string[];
  upstream: (session: BffSession, query: Query) => string;
}

/** Review periods are quarters, as on the web (`2026-Q4`). */
const currentQuarter = (now = new Date()) => `${now.getFullYear()}-Q${Math.floor(now.getMonth() / 3) + 1}`;

const READ_ROUTES: readonly ReadRoute[] = [
  { path: '/api/hrm/skills', permissions: 'hrm:skill:read', upstream: () => '/api/v1/hrm/skills' },
  { path: '/api/hrm/job-offers', permissions: 'hrm:recruitment:read', upstream: (s, q) => orgPath('/api/v1/hrm/job-offers', s, q) },
  { path: '/api/hrm/trainings', permissions: 'hrm:training:read', upstream: (s, q) => orgPath('/api/v1/hrm/trainings', s, q) },
  {
    path: '/api/hrm/training-budgets',
    permissions: 'hrm:budget:read',
    upstream: (s, q) => orgPath('/api/v1/hrm/training-budgets', s, { annee: String(new Date().getFullYear()), ...q }),
  },
  {
    path: '/api/hrm/reviews',
    permissions: 'hrm:review:read',
    upstream: (s, q) => orgPath('/api/v1/hrm/reviews', s, { periode: currentQuarter(), ...q }),
  },
  { path: '/api/hrm/declarations', permissions: 'hrm:declaration:read', upstream: (s, q) => orgPath('/api/v1/hrm/declarations', s, q, 'orgId') },
  { path: '/api/hrm/kpi', permissions: 'hrm:kpi:read', upstream: (s, q) => orgPath('/api/v1/hrm/kpi', s, q, 'orgId') },
  { path: '/api/hrm/medical/visits', permissions: 'hrm:medical:read', upstream: (s, q) => orgPath('/api/v1/hrm/medical/visits', s, q) },
  { path: '/api/hrm/medical/convocations', permissions: 'hrm:medical:read', upstream: (s, q) => orgPath('/api/v1/hrm/medical/convocations', s, q) },
  { path: '/api/hrm/payroll/runs', permissions: 'hrm:payroll:read', upstream: (s) => orgPath('/api/v1/payroll/runs', s) },
  { path: '/api/hrm/payroll', permissions: 'hrm:payroll:read', upstream: (s) => orgPath('/api/v1/payroll/runs', s) },
  { path: '/api/hrm/payroll/mine', upstream: () => '/api/v1/payroll/my-entries' },
  { path: '/api/hrm/payroll/employees', permissions: 'hrm:payroll:read', upstream: (s) => orgPath('/api/v1/payroll/employees', s) },
];

interface Employee {
  id: string;
  actorId?: string | null;
  managerId?: string | null;
  matricule?: string | null;
  actorDisplayName?: string | null;
}

interface Contract {
  id: string;
  status?: string;
  dateFin?: string | null;
  endDate?: string | null;
}

const DAY_MS = 86_400_000;

export function registerReadRoutes(app: FastifyInstance, deps: BffDeps) {
  for (const route of READ_ROUTES) registerRead(app, deps, route);

  const listEmployees = (session: BffSession) =>
    deps.ksm.call<Employee[]>(orgPath('/api/v1/hrm/employees', session), {}, session);

  // KSM has no organization-wide contract listing: aggregate per employee, as the web BFF does.
  const listContracts = async (session: BffSession, employees: Employee[]) => {
    const perEmployee = await Promise.all(
      employees.map(async (employee) => {
        const contracts = await deps.ksm
          .call<Contract[]>(`/api/v1/hrm/employees/${encodeURIComponent(employee.id)}/contracts`, {}, session)
          .catch(() => [] as Contract[]);
        return contracts.map((contract) => ({
          ...contract,
          employeeId: employee.id,
          employeeMatricule: employee.matricule ?? null,
          employeeName: employee.actorDisplayName ?? null,
          employeeDisplayName: employee.actorDisplayName ?? null,
        }));
      }),
    );
    return perEmployee.flat();
  };

  app.get('/api/hrm/contracts', async (request, reply) => {
    const session = await requirePermission(request, reply, deps, 'hrm:contract:read');
    if (!session) return;
    return apiOk(await listContracts(session, await listEmployees(session)));
  });

  // Contracts of the caller's direct reports that end within 90 days.
  app.get('/api/hrm/team/compliance', async (request, reply) => {
    const session = await requirePermission(request, reply, deps, 'hrm:contract:read');
    if (!session) return;
    const employees = await listEmployees(session);
    const me = employees.find((employee) => employee.actorId === session.user.actorId);
    if (!me) return apiOk([]);
    const contracts = await listContracts(session, employees.filter((e) => e.managerId === me.id));
    const now = Date.now();
    return apiOk(
      contracts.flatMap((contract) => {
        const end = contract.dateFin ?? contract.endDate;
        const days = end ? Math.ceil((Date.parse(end) - now) / DAY_MS) : Number.NaN;
        if (!(days >= 0 && days <= 90)) return [];
        return [{
          id: contract.id,
          category: 'CONTRACT_EXPIRY',
          severity: days <= 30 ? 'HIGH' : 'MEDIUM',
          employeeName: contract.employeeName,
          dueDate: end,
          detail: `Fin de contrat dans ${days} jours`,
        }];
      }),
    );
  });
}

function registerRead(app: FastifyInstance, deps: BffDeps, route: ReadRoute) {
  app.get(route.path, async (request, reply) => {
    const session = route.permissions
      ? await requirePermission(request, reply, deps, route.permissions)
      : await authenticateRequest(request, reply, deps);
    if (!session) return;
    return apiOk(await deps.ksm.call(route.upstream(session, request.query as Query), {}, session));
  });
}
