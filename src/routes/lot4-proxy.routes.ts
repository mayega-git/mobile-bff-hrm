import { apiOk } from '../lib/errors.js';
import { authorize, enc, type Lot4Registrar } from './lot4-common.js';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

type Rule = {
  method: Method;
  path: string;
  /** Same guard as the matching hrm-frontend route. Absent means any signed-in user. */
  permissions?: string;
  upstream: (params: Record<string, string>) => string;
  upstreamMethod?: Method;
  statusCode?: number;
};

const HRM = '/api/v1/hrm';
const PAYROLL = '/api/v1/payroll';

const get = (path: string, permissions: string | undefined, upstream: Rule['upstream']): Rule => ({
  method: 'GET',
  path,
  permissions,
  upstream,
});

const write = (
  method: Method,
  path: string,
  permissions: string | undefined,
  upstream: Rule['upstream'],
  extra: Partial<Rule> = {},
): Rule => ({ method, path, permissions, upstream, ...extra });

/** Self-service only: the shared HRM routes (details and actions) belong to the socle. */
const RULES: readonly Rule[] = [
  get('/api/hrm/payroll/mine/:entryId/payslip', undefined, (p) => `${PAYROLL}/my-entries/${enc(p.entryId!)}/payslip`),
  write('POST', '/api/hrm/payroll/mine/:entryId/document', undefined, (p) => `${PAYROLL}/my-entries/${enc(p.entryId!)}/payslip`, { statusCode: 201 }),
  write('POST', '/api/hrm/reviews/:id/acknowledge-mine', undefined, (p) => `${HRM}/reviews/me/${enc(p.id!)}/acknowledge`, { upstreamMethod: 'PUT' }),
  write('POST', '/api/hrm/loans/mine', undefined, () => `${HRM}/loan-advances/mine`, { statusCode: 201 }),
  write('POST', '/api/hrm/medical/mine', undefined, () => `${HRM}/medical/me/certificates`, { statusCode: 201 }),
  write('POST', '/api/hrm/trainings/requests/:id/cancel', 'hrm:training:request', (p) => `${HRM}/trainings/requests/${enc(p.id!)}/cancel`, { upstreamMethod: 'PUT' }),
  write('PUT', '/api/hrm/profile/me/photo', undefined, () => `${HRM}/employees/me/photo`),
  write('PUT', '/api/hrm/profile/me/personal-info', undefined, () => `${HRM}/employees/me/personal-info`),
  write('POST', '/api/hrm/profile/me/emergency-contacts', undefined, () => `${HRM}/employees/me/emergency-contacts`, { statusCode: 201 }),
  write('PATCH', '/api/hrm/profile/me/emergency-contacts/:id', undefined, (p) => `${HRM}/employees/me/emergency-contacts/${enc(p.id!)}`),
  write('DELETE', '/api/hrm/profile/me/emergency-contacts/:id', undefined, (p) => `${HRM}/employees/me/emergency-contacts/${enc(p.id!)}`),
];

export const registerLot4Proxy: Lot4Registrar = (app, deps) => {
  for (const rule of RULES) {
    app.route({
      method: rule.method,
      url: rule.path,
      handler: async (request, reply) => {
        const session = await authorize(request, reply, deps, rule.permissions);
        if (!session) return;

        const method = rule.upstreamMethod ?? rule.method;
        const data = await deps.ksm.call(
          rule.upstream(request.params as Record<string, string>),
          {
            method,
            body: method === 'GET' || method === 'DELETE' ? undefined : request.body,
            idempotencyKey: request.headers['idempotency-key'] as string | undefined,
          },
          session,
        );
        return reply.status(rule.statusCode ?? 200).send(apiOk(data));
      },
    });
  }
};
