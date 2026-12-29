import type { KsmClient, KsmSessionContext } from '../ksm/client.js';
import { BffHttpError } from '../lib/errors.js';
import { normalizeRoleCode } from '../lib/roles.js';

/**
 * Self-service rights of the EMPLOYEE role, same list as the web
 * (hrm-frontend/src/shared/server/orchestration/employee-role.ts): read one's own record and create
 * one's own requests, never validate.
 */
const EMPLOYEE_ROLE_PERMISSIONS = [
  'hrm:employee:read',
  'hrm:contract:read',
  'hrm:dependent:read',
  'hrm:leave:create',
  'hrm:leave:read',
  'hrm:loan:create',
  'hrm:loan:read',
  'hrm:expense:create',
  'hrm:expense:read',
  'hrm:timesheet:create',
  'hrm:timesheet:read',
  'hrm:mission:read',
  'hrm:mission:accept',
  'hrm:training:read',
  'hrm:training:request',
  'hrm:review:read',
  'hrm:medical:read',
  'hrm:payroll:read',
  'hrm:skill:read',
  'hrm:onboarding:read',
];

export type AdministrationRole = { id: string; code: string };

export const listRoles = (ksm: KsmClient, session: KsmSessionContext) =>
  ksm.call<AdministrationRole[]>('/api/administration/roles', {}, session);

/**
 * The invitation carries this role, so the person has rights as soon as they accept. The kernel only
 * seeds it for its demo tenant: create it when the organisation has none.
 */
export async function resolveEmployeeRoleId(ksm: KsmClient, session: KsmSessionContext): Promise<string> {
  const find = async () => (await listRoles(ksm, session)).find((r) => normalizeRoleCode(r.code) === 'EMPLOYEE');
  let role = await find();
  let creationError: string | null = null;
  if (!role) {
    try {
      role = await ksm.call<AdministrationRole>(
        '/api/administration/roles',
        {
          method: 'POST',
          body: { code: 'EMPLOYEE', name: 'Employee', scopeType: 'ORGANIZATION', permissions: EMPLOYEE_ROLE_PERMISSIONS },
        },
        session,
      );
    } catch (cause) {
      // Refused, or created meanwhile by another invitation: read again before giving up.
      creationError = cause instanceof Error ? cause.message : String(cause);
      role = await find();
    }
  }
  if (!role) {
    throw new BffHttpError({
      status: 409,
      errorCode: 'EMPLOYEE_ROLE_MISSING',
      message:
        'Le rôle EMPLOYEE est introuvable et n’a pas pu être créé dans l’organisation : l’invitation n’a pas été envoyée.' +
        (creationError ? ` Cause : ${creationError}` : ''),
    });
  }
  return role.id;
}
