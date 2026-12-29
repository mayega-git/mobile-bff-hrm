import type { FastifyInstance } from 'fastify';

import { authenticateRequest, requirePermission, type BffDeps } from '../auth/guards.js';
import type { StoredMobileSession as BffSession } from '../auth/session-store.js';
import { apiFail, apiOk } from '../lib/errors.js';
import { orgPath } from './read.routes.js';

/**
 * Shared HR endpoints: same paths, verbs and permissions as the hrm-frontend BFF.
 * The mobile always POSTs/PUTs; `upstream` carries the verb KSM expects.
 */
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Params = Record<string, string>;
type Ctx = { params: Params; query: Params; session: BffSession; body: Record<string, unknown> };

type Rule = {
  method: Method;
  path: string;
  /** Absent means any signed-in user (KSM still enforces ownership). */
  permissions?: string | string[];
  upstream: (ctx: Ctx) => string;
  upstreamMethod?: Method;
  body?: (ctx: Ctx) => unknown;
  /** Extra upstream calls once the main one succeeded. */
  after?: (data: unknown, ctx: Ctx, call: (path: string, body: unknown) => Promise<unknown>) => Promise<unknown>;
  statusCode?: number;
};

const HRM = '/api/v1/hrm';
const enc = encodeURIComponent;

const rule = (
  method: Method,
  path: string,
  permissions: Rule['permissions'],
  upstream: Rule['upstream'],
  extra: Partial<Rule> = {},
): Rule => ({ method, path, permissions, upstream, ...extra });

const get = (path: string, permissions: Rule['permissions'], upstream: Rule['upstream']) =>
  rule('GET', path, permissions, upstream);

const create = (path: string, permissions: string, upstream: Rule['upstream'], extra: Partial<Rule> = {}) =>
  rule('POST', path, permissions, upstream, { statusCode: 201, ...extra });

/** A state transition: POST on the BFF, PUT on KSM. */
const transition = (path: string, permissions: Rule['permissions'], upstream: Rule['upstream']) =>
  rule('POST', path, permissions, upstream, { upstreamMethod: 'PUT' });

/** KSM expects the organization inside the body of these creations. */
const withOrganization = ({ body, session }: Ctx) => ({
  ...body,
  organizationId: session.workspace?.organizationId,
});

const employee = ({ params }: Ctx, tail = '') => `${HRM}/employees/${enc(params.employeeId!)}${tail}`;
const contract = (ctx: Ctx, tail = '') => employee(ctx, `/contracts/${enc(ctx.params.contractId!)}${tail}`);
const item = (base: string, { params }: Ctx, tail = '') => `${HRM}/${base}/${enc(params.id!)}${tail}`;

/**
 * Required participants, as the web BFF does. A failed enrolment never blocks the created training.
 * The web also emails each participant; the mobile BFF has no mailer.
 */
async function enrollParticipants(data: unknown, { body }: Ctx, call: (path: string, body: unknown) => Promise<unknown>) {
  const ids = Array.isArray(body.participantEmployeeIds) ? (body.participantEmployeeIds as string[]) : [];
  const { id } = data as { id: string };
  const participants: { employeeId: string; enrolled: boolean }[] = [];
  for (const employeeId of ids) {
    const enrolled = await call(`${HRM}/trainings/${enc(id)}/enrollments`, { employeeId }).then(
      () => true,
      () => false,
    );
    participants.push({ employeeId, enrolled });
  }
  return { ...(data as object), participants };
}

const EMPLOYEE_RULES: readonly Rule[] = [
  get('/api/hrm/employees/check-cnps', ['hrm:employee:create', 'tenant:admin'], ({ query }) => `${HRM}/employees/check-cnps?value=${enc(query.value ?? '')}`),
  rule('PUT', '/api/hrm/employees/:employeeId', 'hrm:employee:update', (c) => employee(c)),
  rule('PUT', '/api/hrm/employees/:employeeId/photo', 'hrm:employee:update', (c) => employee(c, '/photo')),
  get('/api/hrm/employees/:employeeId/profile', 'hrm:employee:read', (c) => employee(c, '/profile')),
  get('/api/hrm/employees/:employeeId/timeline', 'hrm:employee:read', (c) => employee(c, '/timeline')),
  get('/api/hrm/employees/:employeeId/personal-info', 'hrm:employee:read', (c) => employee(c, '/personal-info')),
  rule('PUT', '/api/hrm/employees/:employeeId/personal-info', 'hrm:employee:update', (c) => employee(c, '/personal-info')),
  get('/api/hrm/employees/:employeeId/dependents', 'hrm:dependent:read', (c) => employee(c, '/dependents')),
  create('/api/hrm/employees/:employeeId/dependents', 'hrm:dependent:create', (c) => employee(c, '/dependents')),
  get('/api/hrm/employees/:employeeId/documents', undefined, ({ params }) => `/api/document-hub/targets/EMPLOYEE/${enc(params.employeeId!)}`),
  // The bytes go through /api/files/upload first; this only attaches the stored file.
  rule('POST', '/api/hrm/employees/:employeeId/documents', 'hrm:employee:update', () => '/api/document-hub/links', {
    statusCode: 201,
    body: ({ params, body }) => ({
      targetType: 'EMPLOYEE',
      targetId: params.employeeId,
      fileId: body.fileId,
      documentCategory: body.category || 'GENERAL',
      label: body.label,
    }),
  }),
  get('/api/hrm/employees/:employeeId/enrollments', 'hrm:training:read', ({ params }) => `${HRM}/trainings/enrollments/employee/${enc(params.employeeId!)}`),
  get('/api/hrm/employees/:employeeId/leave-balances', 'hrm:leave:read', (c) => employee(c, `/leave-balances?annee=${enc(c.query.annee ?? String(new Date().getFullYear()))}`)),
  get('/api/hrm/employees/:employeeId/leaves', 'hrm:leave:read', ({ params }) => `${HRM}/leaves/employee/${enc(params.employeeId!)}`),
  get('/api/hrm/employees/:employeeId/reviews', 'hrm:review:read', ({ params }) => `${HRM}/reviews/employee/${enc(params.employeeId!)}`),
  get('/api/hrm/employees/:employeeId/skills', 'hrm:skill:read', ({ params }) => `${HRM}/skills/employees/${enc(params.employeeId!)}/skills`),
  get('/api/hrm/employees/:employeeId/contracts', 'hrm:contract:read', (c) => employee(c, '/contracts')),
  get('/api/hrm/employees/:employeeId/contracts/:contractId', 'hrm:contract:read', (c) => contract(c)),
  rule('PUT', '/api/hrm/employees/:employeeId/contracts/:contractId', 'hrm:contract:update', (c) => contract(c)),
];

const ACTIVITY_RULES: readonly Rule[] = [
  get('/api/hrm/leaves/:id', 'hrm:leave:read', (c) => item('leaves', c)),
  get('/api/hrm/timesheets/:id', 'hrm:timesheet:read', (c) => item('timesheets', c)),
  get('/api/hrm/mission-orders/:id', 'hrm:mission:read', (c) => item('mission-orders', c)),
  rule('POST', '/api/hrm/mission-orders/:id/amend', 'hrm:mission:manage', (c) => item('mission-orders', c, '/amend')),
  transition('/api/hrm/mission-orders/:id/start', 'hrm:mission:manage', (c) => item('mission-orders', c, '/start')),
  get('/api/hrm/expenses/:id', 'hrm:expense:read', (c) => item('expenses', c)),
  get('/api/hrm/expenses/:id/lines', 'hrm:expense:read', (c) => item('expenses', c, '/lines')),
  get('/api/hrm/loans/:id/repayments', undefined, (c) => `${HRM}/loan-advances/mine/${enc(c.params.id!)}/repayments`),
];

const TALENT_RULES: readonly Rule[] = [
  create('/api/hrm/job-offers', 'hrm:recruitment:create', () => `${HRM}/job-offers`),
  get('/api/hrm/job-offers/:id', 'hrm:recruitment:read', (c) => item('job-offers', c)),
  transition('/api/hrm/job-offers/:id/publish', 'hrm:recruitment:manage', (c) => item('job-offers', c, '/publish')),
  transition('/api/hrm/job-offers/:id/close', 'hrm:recruitment:manage', (c) => item('job-offers', c, '/close')),
  get('/api/hrm/job-offers/:id/applications', 'hrm:recruitment:read', (c) => item('job-offers', c, '/applications')),
  create('/api/hrm/applications', 'hrm:recruitment:create', () => `${HRM}/applications`),
  get('/api/hrm/applications/:id', 'hrm:recruitment:read', (c) => item('applications', c)),
  ...['shortlist', 'interview', 'offer', 'reject', 'hire'].map((step) =>
    transition(`/api/hrm/applications/:id/${step}`, 'hrm:recruitment:manage', (c) => item('applications', c, `/${step}`)),
  ),
  get('/api/hrm/applications/:id/interviews', 'hrm:recruitment:read', (c) => item('applications', c, '/interviews')),
  create('/api/hrm/interviews', 'hrm:recruitment:manage', () => `${HRM}/interviews`),
  transition('/api/hrm/interviews/:id/complete', 'hrm:recruitment:manage', (c) => item('interviews', c, '/complete')),
  get('/api/hrm/onboarding-tasks/employee/:employeeId', 'hrm:onboarding:read', ({ params }) => `${HRM}/onboarding-tasks/employee/${enc(params.employeeId!)}`),
  create('/api/hrm/onboarding-tasks', 'hrm:onboarding:create', () => `${HRM}/onboarding-tasks`),
  transition('/api/hrm/onboarding-tasks/:id/start', 'hrm:onboarding:manage', (c) => item('onboarding-tasks', c, '/start')),
  transition('/api/hrm/onboarding-tasks/:id/complete', 'hrm:onboarding:manage', (c) => item('onboarding-tasks', c, '/complete')),

  create('/api/hrm/reviews', 'hrm:review:create', () => `${HRM}/reviews`),
  get('/api/hrm/reviews/:id', 'hrm:review:read', (c) => item('reviews', c)),
  ...['submit', 'acknowledge', 'finalize'].map((step) =>
    transition(`/api/hrm/reviews/:id/${step}`, 'hrm:review:manage', (c) => item('reviews', c, `/${step}`)),
  ),
  get('/api/hrm/reviews/:id/objectives', 'hrm:review:read', (c) => item('reviews', c, '/objectives')),
  create('/api/hrm/reviews/:id/objectives', 'hrm:review:manage', (c) => item('reviews', c, '/objectives')),
  transition('/api/hrm/reviews/objectives/:id/evaluate', 'hrm:review:manage', (c) => `${HRM}/reviews/objectives/${enc(c.params.id!)}/evaluate`),

  create('/api/hrm/skills', 'hrm:skill:create', () => `${HRM}/skills`),
  get('/api/hrm/skills/employee-skills', 'hrm:skill:read', ({ session }) => orgPath(`${HRM}/skills/employee-skills`, session)),
  create('/api/hrm/skills/employee-skills', 'hrm:skill:create', () => `${HRM}/skills/employee-skills`),
  get('/api/hrm/skills/:id', 'hrm:skill:read', (c) => item('skills', c)),
  get('/api/hrm/skills/:id/employee-skills', 'hrm:skill:read', (c) => item('skills', c, '/employee-skills')),

  create('/api/hrm/trainings', 'hrm:training:create', () => `${HRM}/trainings`, {
    body: ({ body }) => ({ ...body, participantEmployeeIds: undefined }),
    after: enrollParticipants,
  }),
  get('/api/hrm/trainings/requests', ['hrm:training:manage', 'tenant:admin'], ({ session, query }) => orgPath(`${HRM}/trainings/requests`, session, query)),
  transition('/api/hrm/trainings/requests/:id/approve', 'hrm:training:manage', (c) => `${HRM}/trainings/requests/${enc(c.params.id!)}/approve`),
  transition('/api/hrm/trainings/requests/:id/reject', 'hrm:training:manage', (c) => `${HRM}/trainings/requests/${enc(c.params.id!)}/reject`),
  transition('/api/hrm/trainings/enrollments/:id/complete', 'hrm:training:manage', (c) => `${HRM}/trainings/enrollments/${enc(c.params.id!)}/complete`),
  transition('/api/hrm/trainings/enrollments/:id/cancel', 'hrm:training:manage', (c) => `${HRM}/trainings/enrollments/${enc(c.params.id!)}/cancel`),
  get('/api/hrm/trainings/:id', 'hrm:training:read', (c) => item('trainings', c)),
  ...['start', 'complete', 'cancel'].map((step) =>
    transition(`/api/hrm/trainings/:id/${step}`, 'hrm:training:manage', (c) => item('trainings', c, `/${step}`)),
  ),
  get('/api/hrm/trainings/:id/enrollments', 'hrm:training:read', (c) => item('trainings', c, '/enrollments')),
  create('/api/hrm/trainings/:id/enrollments', 'hrm:training:manage', (c) => item('trainings', c, '/enrollments')),

  create('/api/hrm/training-budgets', 'hrm:budget:create', () => `${HRM}/training-budgets`, { body: withOrganization }),
  transition('/api/hrm/training-budgets/:id/engage', 'hrm:budget:manage', (c) => item('training-budgets', c, '/engage')),
  transition('/api/hrm/training-budgets/:id/realiser', 'hrm:budget:manage', (c) => item('training-budgets', c, '/realiser')),
];

const COMPLIANCE_RULES: readonly Rule[] = [
  create('/api/hrm/medical/visits', 'hrm:medical:create', () => `${HRM}/medical/visits`),
  get('/api/hrm/medical/visits/:id', 'hrm:medical:read', (c) => `${HRM}/medical/visits/${enc(c.params.id!)}`),
  get('/api/hrm/medical/certificates', 'hrm:medical:read', ({ session }) => orgPath(`${HRM}/medical/certificates`, session)),
  get('/api/hrm/medical/certificates/:id', 'hrm:medical:read', (c) => `${HRM}/medical/certificates/${enc(c.params.id!)}`),
  get('/api/hrm/medical/fitness', 'hrm:medical:fitness', ({ session }) => orgPath(`${HRM}/medical/fitness`, session)),
  create('/api/hrm/declarations', 'hrm:declaration:create', () => `${HRM}/declarations`, { body: withOrganization }),
  get('/api/hrm/declarations/:id', 'hrm:declaration:read', (c) => item('declarations', c)),
  transition('/api/hrm/declarations/:id/generate', 'hrm:declaration:manage', (c) => item('declarations', c, '/generate')),
  transition('/api/hrm/declarations/:id/submit', 'hrm:declaration:manage', (c) => item('declarations', c, '/submit')),
  transition('/api/hrm/declarations/:id/acknowledge', 'hrm:declaration:manage', (c) => item('declarations', c, '/acknowledge')),
  create('/api/hrm/kpi', 'hrm:kpi:create', () => `${HRM}/kpi`, { body: withOrganization }),
];

export function registerHrRoutes(app: FastifyInstance, deps: BffDeps) {
  for (const r of [...EMPLOYEE_RULES, ...ACTIVITY_RULES, ...TALENT_RULES, ...COMPLIANCE_RULES]) {
    app.route({
      method: r.method,
      url: r.path,
      handler: async (request, reply) => {
        const session = r.permissions
          ? await requirePermission(request, reply, deps, r.permissions)
          : await authenticateRequest(request, reply, deps);
        if (!session) return;

        const ctx: Ctx = {
          params: (request.params ?? {}) as Params,
          query: (request.query ?? {}) as Params,
          body: (request.body ?? {}) as Record<string, unknown>,
          session,
        };
        const method = r.upstreamMethod ?? r.method;
        const hasBody = method !== 'GET' && method !== 'DELETE';
        const data = await deps.ksm.call(
          r.upstream(ctx),
          {
            method,
            body: hasBody ? (r.body ? r.body(ctx) : request.body) : undefined,
            idempotencyKey: request.headers['idempotency-key'] as string | undefined,
          },
          session,
        );
        const result = r.after
          ? await r.after(data, ctx, (path, body) => deps.ksm.call(path, { method: 'POST', body }, session))
          : data;
        return reply.status(r.statusCode ?? 200).send(apiOk(result));
      },
    });
  }

  // Server-rendered PDFs: relayed as bytes, not wrapped in the JSON envelope.
  const relayPdf = (route: string, upstreamPath: (params: { id?: string }, query: { year?: string }) => string) =>
    app.get(route, async (request, reply) => {
      const session = await requirePermission(request, reply, deps, 'hrm:medical:read');
      if (!session) return;
      const upstream = await deps.ksm.call<Response>(
        upstreamPath(request.params as { id?: string }, request.query as { year?: string }),
        { method: 'GET', raw: true },
        session,
      );
      if (!upstream.ok) {
        return reply.status(upstream.status).send(apiFail(upstream.status, 'FILE_FETCH_FAILED', `Upstream ${upstream.status}`));
      }
      reply.header('content-type', upstream.headers.get('content-type') ?? 'application/pdf');
      return reply.send(Buffer.from(await upstream.arrayBuffer()));
    });

  relayPdf('/api/hrm/medical/visits/:id/fitness-certificate', (p) => `${HRM}/medical/visits/${enc(p.id!)}/fitness-certificate`);
  relayPdf(
    '/api/hrm/medical/activity-report',
    (_p, q) => `${HRM}/medical/activity-report?year=${enc(q.year ?? String(new Date().getFullYear()))}`,
  );
}
