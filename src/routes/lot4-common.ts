import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { authenticateRequest, requirePermission, type BffDeps } from '../auth/guards.js';
import type { StoredMobileSession as BffSession } from '../auth/session-store.js';
import { orgPath } from './read.routes.js';

export type Lot4Employee = {
  id: string;
  actorId?: string | null;
  managerId?: string | null;
  actorDisplayName?: string | null;
};

export const enc = encodeURIComponent;

export const orFallback = <T>(promise: Promise<T>, fallback: T): Promise<T> =>
  promise.catch(() => fallback);

export function ksmGet<T>(deps: BffDeps, session: BffSession, path: string): Promise<T> {
  return deps.ksm.call<T>(path, {}, session);
}

export function listEmployees(deps: BffDeps, session: BffSession) {
  return ksmGet<Lot4Employee[]>(deps, session, orgPath('/api/v1/hrm/employees', session));
}

/** KSM keys HRM records by employeeId, the session only carries the actorId. */
export async function findMyEmployee(deps: BffDeps, session: BffSession) {
  const employees = await listEmployees(deps, session);
  return employees.find((employee) => employee.actorId === session.user.actorId) ?? null;
}

export async function authorize(
  request: FastifyRequest,
  reply: FastifyReply,
  deps: BffDeps,
  permissions?: string | string[],
) {
  return permissions
    ? requirePermission(request, reply, deps, permissions)
    : authenticateRequest(request, reply, deps);
}

export type Lot4Registrar = (app: FastifyInstance, deps: BffDeps) => void;
