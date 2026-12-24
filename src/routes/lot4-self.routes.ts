import type { BffDeps } from '../auth/guards.js';
import type { StoredMobileSession as BffSession } from '../auth/session-store.js';
import { apiFail, apiOk } from '../lib/errors.js';
import {
  authorize,
  enc,
  findMyEmployee,
  ksmGet,
  orFallback,
  type Lot4Employee,
  type Lot4Registrar,
} from './lot4-common.js';
import { orgPath } from './read.routes.js';

/**
 * "My records" endpoints. Each mirrors the composition of the matching hrm-frontend
 * route so the mobile screens receive the same shape as the web ones.
 */

const HRM = '/api/v1/hrm';
const HISTORY_MONTHS = 6;

type Ctx = { deps: BffDeps; session: BffSession; employee: Lot4Employee };
type Query = Record<string, string | undefined>;
type Item = { id: string };
type Report = Item & { status?: string; totalMontant?: number | string; missionOrderId?: string | null };
type Mission = Item & { montantAvance?: number | string | null };

const list = <T = Item>(ctx: Ctx, path: string) => ksmGet<T[]>(ctx.deps, ctx.session, path);
const safeList = <T = Item>(ctx: Ctx, path: string) => orFallback(list<T>(ctx, path), [] as T[]);
const toNumber = (value: unknown) => (Number.isFinite(Number(value)) ? Number(value) : 0);

const currentPeriode = () => new Date().toISOString().slice(0, 7);

function periodWindow(periode: string, months: number) {
  const [year, month] = periode.split('-').map(Number);
  return Array.from({ length: months }, (_, i) =>
    new Date(Date.UTC(year!, month! - 1 - i, 1)).toISOString().slice(0, 7),
  );
}

/** Children of several records (expense lines, review objectives), failures ignored. */
async function childrenOf(ctx: Ctx, parents: Item[], path: (id: string) => string) {
  return Promise.all(parents.map((parent) => safeList(ctx, path(enc(parent.id)))));
}

const leaveBalances = (ctx: Ctx, year: number) =>
  safeList(ctx, `${HRM}/employees/${enc(ctx.employee.id)}/leave-balances?annee=${year}`);
const myLeaves = (ctx: Ctx) => list(ctx, `${HRM}/leaves/employee/${enc(ctx.employee.id)}`);
const myExpenses = (ctx: Ctx) => list<Report>(ctx, `${HRM}/expenses?employeeId=${enc(ctx.employee.id)}`);
const myMissions = (ctx: Ctx) => list<Mission>(ctx, `${HRM}/mission-orders?employeeId=${enc(ctx.employee.id)}`);
const myTimesheets = (ctx: Ctx, periode: string) =>
  list<Item>(ctx, `${HRM}/timesheets/employee/${enc(ctx.employee.id)}?periode=${enc(periode)}`);
const myReviews = (ctx: Ctx) => list(ctx, `${HRM}/reviews/employee/${enc(ctx.employee.id)}`);
const myEnrollments = (ctx: Ctx) => list(ctx, `${HRM}/trainings/enrollments/employee/${enc(ctx.employee.id)}`);
const myVisits = (ctx: Ctx) => list(ctx, `${HRM}/medical/employees/${enc(ctx.employee.id)}/visits`);
const myCertificates = (ctx: Ctx) => list(ctx, `${HRM}/medical/employees/${enc(ctx.employee.id)}/certificates`);

async function mySkills(ctx: Ctx) {
  const [own, referential] = await Promise.all([
    list<Item & { skillId: string }>(ctx, `${HRM}/skills/employees/${enc(ctx.employee.id)}/skills`),
    safeList<Item & { name?: string; categorie?: string }>(ctx, `${HRM}/skills`),
  ]);
  const byId = new Map(referential.map((skill) => [skill.id, skill]));
  return own.map((entry) => ({
    ...entry,
    skillName: byId.get(entry.skillId)?.name ?? entry.skillId.slice(0, 8),
    skillCategory: byId.get(entry.skillId)?.categorie ?? null,
  }));
}

type SelfRoute = {
  path: string;
  /** Payload when the account has no employee record. */
  empty: Record<string, unknown> | null;
  load: (ctx: Ctx, query: Query) => Promise<unknown>;
};

const SELF_ROUTES: readonly SelfRoute[] = [
  {
    path: '/api/hrm/employee/me',
    empty: { employee: null },
    load: async (ctx) => ({ employee: ctx.employee }),
  },
  {
    path: '/api/hrm/leaves/mine',
    empty: { employee: null, leaves: [], balances: [] },
    load: async (ctx, query) => {
      const year = Number(query.year) || new Date().getFullYear();
      const [leaves, balances] = await Promise.all([myLeaves(ctx), leaveBalances(ctx, year)]);
      return { employee: ctx.employee, leaves, balances, year };
    },
  },
  {
    path: '/api/hrm/timesheets/mine',
    empty: { employee: null, timesheets: [], history: [] },
    load: async (ctx, query) => {
      const periode = /^\d{4}-\d{2}$/.test(query.periode ?? '') ? query.periode! : currentPeriode();
      const results = await Promise.all(
        periodWindow(periode, HISTORY_MONTHS).map((p) =>
          orFallback(myTimesheets(ctx, p) as Promise<Array<Item & { periode?: string }>>, []),
        ),
      );
      const history = results.flat();
      return {
        employee: ctx.employee,
        periode,
        timesheets: history.filter((sheet) => sheet.periode === periode),
        history,
      };
    },
  },
  {
    path: '/api/hrm/expenses/mine',
    empty: { employee: null, reports: [], lines: [] },
    load: async (ctx) => {
      const reports = await myExpenses(ctx);
      const lines = await childrenOf(ctx, reports, (id) => `${HRM}/expenses/${id}/lines`);
      return { employee: ctx.employee, reports, lines: lines.flat() };
    },
  },
  {
    path: '/api/hrm/mission-orders/mine',
    empty: { employee: null, orders: [] },
    load: async (ctx) => {
      const [orders, reports] = await Promise.all([myMissions(ctx), myExpenses(ctx)]);
      const enriched = orders.map((order) => {
        const linked = reports.filter((report) => report.missionOrderId === order.id);
        const total = (...statuses: string[]) =>
          linked
            .filter((report) => statuses.includes(report.status ?? ''))
            .reduce((sum, report) => sum + toNumber(report.totalMontant), 0);
        const advance = toNumber(order.montantAvance);
        const approvedExpenses = total('APPROVED', 'REIMBURSED');
        return {
          ...order,
          reconciliation: {
            advance,
            approvedExpenses,
            pendingExpenses: total('SUBMITTED', 'DRAFT'),
            reportCount: linked.length,
            balance: approvedExpenses - advance,
          },
        };
      });
      return { employee: ctx.employee, orders: enriched };
    },
  },
  {
    path: '/api/hrm/reviews/mine',
    empty: { employee: null, reviews: [], objectives: {} },
    load: async (ctx) => {
      const reviews = await myReviews(ctx);
      const children = await childrenOf(ctx, reviews, (id) => `${HRM}/reviews/${id}/objectives`);
      const objectives = Object.fromEntries(reviews.map((review, i) => [review.id, children[i]]));
      return { employee: ctx.employee, reviews, objectives };
    },
  },
  {
    path: '/api/hrm/skills/mine',
    empty: { employee: null, skills: [] },
    load: async (ctx) => ({ employee: ctx.employee, skills: await mySkills(ctx) }),
  },
  {
    path: '/api/hrm/trainings/mine',
    empty: { employee: null, enrollments: [], requests: [], trainings: [] },
    load: async (ctx) => {
      const [enrollments, requests, trainings] = await Promise.all([
        myEnrollments(ctx),
        list(ctx, `${HRM}/trainings/requests?employeeId=${enc(ctx.employee.id)}`),
        list(ctx, orgPath(`${HRM}/trainings`, ctx.session)),
      ]);
      return { employee: ctx.employee, enrollments, requests, trainings };
    },
  },
  {
    path: '/api/hrm/medical/mine',
    empty: { employee: null, visits: [], certificates: [] },
    load: async (ctx) => {
      const [visits, certificates] = await Promise.all([myVisits(ctx), myCertificates(ctx)]);
      return { employee: ctx.employee, visits, certificates };
    },
  },
  {
    path: '/api/hrm/profile/me',
    empty: null,
    load: async (ctx) => {
      const base = `${HRM}/employees/${enc(ctx.employee.id)}`;
      const one = (path: string) => orFallback(ksmGet<unknown>(ctx.deps, ctx.session, path), null);
      const [profile, personalInfo, dependents, emergencyContacts, timeline, contracts, balances, skills] =
        await Promise.all([
          one(`${base}/profile`),
          one(`${base}/personal-info`),
          safeList(ctx, `${base}/dependents`),
          safeList(ctx, `${base}/emergency-contacts`),
          safeList(ctx, `${base}/timeline`),
          safeList(ctx, `${base}/contracts`),
          leaveBalances(ctx, new Date().getFullYear()),
          orFallback(mySkills(ctx), []),
        ]);
      return {
        employee: ctx.employee,
        profile,
        personalInfo,
        dependents,
        emergencyContacts,
        timeline,
        contracts,
        leaveBalances: balances,
        skills,
      };
    },
  },
  {
    // Raw records only: labels and pending actions are built by the app, in its own language.
    path: '/api/hrm/employee/dashboard',
    empty: { employee: null },
    load: async (ctx) => {
      const periode = currentPeriode();
      const safe = <T>(p: Promise<T[]>) => orFallback(p, [] as T[]);
      const [balances, leaves, expenses, timesheets, missions, enrollments, reviews, visits, certificates, payslips] =
        await Promise.all([
          leaveBalances(ctx, new Date().getFullYear()),
          safe(myLeaves(ctx)),
          safe(myExpenses(ctx)),
          safe(myTimesheets(ctx, periode)),
          safe(myMissions(ctx)),
          safe(myEnrollments(ctx)),
          safe(myReviews(ctx)),
          safe(myVisits(ctx)),
          safe(myCertificates(ctx)),
          safeList(ctx, '/api/v1/payroll/my-entries'),
        ]);
      return {
        employee: ctx.employee,
        currentPeriode: periode,
        leaveBalances: balances,
        leaves,
        expenses,
        timesheets,
        missions,
        enrollments,
        reviews,
        visits,
        certificates,
        payslips,
      };
    },
  },
];

export const registerLot4Self: Lot4Registrar = (app, deps) => {
  for (const route of SELF_ROUTES) {
    app.get(route.path, async (request, reply) => {
      const session = await authorize(request, reply, deps);
      if (!session) return;
      const employee = await findMyEmployee(deps, session);
      if (!employee) return apiOk(route.empty);
      return apiOk(await route.load({ deps, session, employee }, request.query as Query));
    });
  }

  app.get('/api/hrm/loans/mine', async (request, reply) => {
    const session = await authorize(request, reply, deps);
    if (!session) return;
    const [loans, employee] = await Promise.all([
      ksmGet<unknown[]>(deps, session, `${HRM}/loan-advances/mine`),
      orFallback(findMyEmployee(deps, session), null),
    ]);
    const contracts = employee
      ? await orFallback(
          ksmGet<Array<{ status?: string; salaireBase?: number | string }>>(
            deps,
            session,
            `${HRM}/employees/${enc(employee.id)}/contracts`,
          ),
          [],
        )
      : [];
    const salary = Number(contracts.find((c) => c.status === 'ACTIVE')?.salaireBase ?? Number.NaN);
    return apiOk({ loans, salaireBase: Number.isFinite(salary) ? salary : null });
  });

  app.post('/api/hrm/trainings/requests', async (request, reply) => {
    const session = await authorize(request, reply, deps, 'hrm:training:request');
    if (!session) return;
    const employee = await findMyEmployee(deps, session);
    if (!employee) {
      return reply.status(404).send(apiFail(404, 'NO_EMPLOYEE', 'No employee profile bound to this account.'));
    }
    const body = (request.body ?? {}) as { trainingId?: string; motivation?: string | null };
    if (!body.trainingId) {
      return reply.status(400).send(apiFail(400, 'VALIDATION_ERROR', 'trainingId is required'));
    }
    const data = await deps.ksm.call(
      `${HRM}/trainings/requests`,
      {
        method: 'POST',
        body: { trainingId: body.trainingId, employeeId: employee.id, motivation: body.motivation ?? null },
        idempotencyKey: request.headers['idempotency-key'] as string | undefined,
      },
      session,
    );
    return reply.status(201).send(apiOk(data));
  });
};
