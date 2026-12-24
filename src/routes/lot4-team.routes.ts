import type { BffDeps } from '../auth/guards.js';
import { hasSessionPermission } from '../auth/guards.js';
import type { StoredMobileSession as BffSession } from '../auth/session-store.js';
import { apiOk } from '../lib/errors.js';
import {
  authorize,
  enc,
  findMyEmployee,
  ksmGet,
  listEmployees,
  orFallback,
  type Lot4Registrar,
} from './lot4-common.js';
import { orgPath } from './read.routes.js';

const HRM = '/api/v1/hrm';
const DAY_MS = 86_400_000;

type Leave = { employeeId: string; dateDebut: string; dateFin: string };
type Contract = {
  id: string;
  type?: string;
  status?: string;
  dateDebut: string;
  dateFin?: string | null;
  periodeEssai?: number | null;
};
type Fitness = { employeeId: string; prochaineEcheance?: string | null };

async function directReports(deps: BffDeps, session: BffSession) {
  const me = await findMyEmployee(deps, session);
  if (!me) return [];
  const all = await listEmployees(deps, session);
  return all.filter((employee) => employee.managerId === me.id);
}

/** Same rule as hrm-frontend shared/lib/contract-alerts. */
function isExpiringIn90Days(contract: Contract, now: number) {
  if (!contract.dateFin || contract.status !== 'ACTIVE') return false;
  if (!['CDD', 'STAGE', 'INTERIM'].includes(contract.type ?? '')) return false;
  const end = Date.parse(contract.dateFin);
  return end >= now && end <= now + 90 * DAY_MS;
}

function trialEndsThisMonth(contract: Contract, now: number) {
  if (!contract.periodeEssai || contract.status !== 'ACTIVE') return false;
  const trialEnd = new Date(Date.parse(contract.dateDebut) + contract.periodeEssai * DAY_MS);
  const today = new Date(now);
  return (
    trialEnd.getTime() >= now &&
    trialEnd.getUTCMonth() === today.getUTCMonth() &&
    trialEnd.getUTCFullYear() === today.getUTCFullYear()
  );
}

export const registerLot4Team: Lot4Registrar = (app, deps) => {
  app.get('/api/hrm/employees/team', async (request, reply) => {
    const session = await authorize(request, reply, deps, 'hrm:employee:read');
    if (!session) return;
    return apiOk(await directReports(deps, session));
  });

  app.get('/api/hrm/leaves/team', async (request, reply) => {
    const session = await authorize(request, reply, deps, 'hrm:leave:read');
    if (!session) return;
    const { month: requested } = request.query as { month?: string };
    const month = /^\d{4}-\d{2}$/.test(requested ?? '') ? requested! : new Date().toISOString().slice(0, 7);
    const [year, monthNumber] = month.split('-').map(Number);
    const monthStart = `${month}-01`;
    const monthEnd = new Date(Date.UTC(year!, monthNumber!, 0)).toISOString().slice(0, 10);

    const teamIds = new Set((await directReports(deps, session)).map((e) => e.id));
    if (teamIds.size === 0) return apiOk([]);
    const leaves = await ksmGet<Leave[]>(deps, session, orgPath(`${HRM}/leaves`, session));
    // ISO dates compare correctly as strings.
    return apiOk(
      leaves.filter((l) => teamIds.has(l.employeeId) && l.dateDebut <= monthEnd && l.dateFin >= monthStart),
    );
  });

  app.get('/api/hrm/manager/compliance', async (request, reply) => {
    const session = await authorize(request, reply, deps, 'hrm:contract:read');
    if (!session) return;
    const team = await directReports(deps, session);
    if (team.length === 0) return apiOk({ contractAlerts: [], medicalAlerts: [] });
    const now = Date.now();

    const perEmployee = await Promise.all(
      team.map(async (employee) => {
        const contracts = await orFallback(
          ksmGet<Contract[]>(deps, session, `${HRM}/employees/${enc(employee.id)}/contracts`),
          [],
        );
        return contracts
          .filter((c) => isExpiringIn90Days(c, now) || trialEndsThisMonth(c, now))
          .map((c) => ({ ...c, employeeName: employee.actorDisplayName ?? null }));
      }),
    );

    let medicalAlerts: Array<Fitness & { employeeName: string | null }> = [];
    if (hasSessionPermission(session, 'hrm:medical:fitness')) {
      const names = new Map(team.map((e) => [e.id, e.actorDisplayName ?? null]));
      const fitness = await orFallback(
        ksmGet<Fitness[]>(deps, session, orgPath(`${HRM}/medical/fitness`, session)),
        [],
      );
      medicalAlerts = fitness
        .filter(
          (v) =>
            names.has(v.employeeId) &&
            !!v.prochaineEcheance &&
            Math.floor((Date.parse(v.prochaineEcheance) - now) / DAY_MS) <= 30,
        )
        .map((v) => ({ ...v, employeeName: names.get(v.employeeId) ?? null }));
    }

    return apiOk({ contractAlerts: perEmployee.flat(), medicalAlerts });
  });
};
