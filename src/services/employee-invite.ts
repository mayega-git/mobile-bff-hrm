import type { KsmClient, KsmSessionContext } from '../ksm/client.js';
import { BffHttpError } from '../lib/errors.js';
import { ALLOWED_INVITE_BUSINESS_ROLES } from '../lib/roles.js';

export type EmployeeInviteInput = {
  requestId?: string;
  agencyId?: string | null;
  managerId?: string | null;
  firstName: string;
  lastName: string;
  email: string;
  phoneNumber?: string;
  numCnps: string;
  matricule?: string;
  requestedRoleCode?: string | null;
  categorie: number;
  echelon?: string;
  dateEmbauche: string;
  departmentCode?: string;
  modePaiement?: 'BANK_TRANSFER' | 'MOBILE_MONEY' | 'CASH';
  compteBancaire?: string;
  numMobileMoney?: string;
  operateurMm?: 'MTN' | 'ORANGE';
  contractType?: string;
  jobTitle?: string;
  salaireBase?: number;
  situationMatrimoniale?: string;
  dependents?: Array<{
    prenom: string;
    nom: string;
    dateNaissance: string;
    lienParente: string;
  }>;
};

export type OrganizationMembership = {
  id: string;
  organizationId: string;
  userId?: string | null;
  actorId?: string | null;
  email?: string | null;
  status: string;
};

export type EmployeeResponse = {
  id: string;
  matricule: string;
  actorId?: string | null;
};

function normalizeBusinessRole(code?: string | null): string | null {
  if (!code) return null;
  const trimmed = code.trim().toUpperCase();
  if (!trimmed || trimmed === 'EMPLOYEE') return null;
  if (!ALLOWED_INVITE_BUSINESS_ROLES.has(trimmed)) {
    throw new BffHttpError({
      status: 400,
      errorCode: 'INVALID_ROLE_CODE',
      message: `Rôle metier non autorise : ${trimmed}`,
    });
  }
  return trimmed;
}

/**
 * Step 1 (HR_ADMIN / HR_DIRECTOR / RECRUITER):
 * Submit an invitation request awaiting System Admin validation.
 */
export async function initiateEmployeeInvitationRequest(
  ksm: KsmClient,
  input: EmployeeInviteInput,
  session: KsmSessionContext,
  idempotencyKey?: string,
) {
  const cnpsNumber = input.numCnps?.trim() ?? '';
  if (!cnpsNumber) {
    throw new BffHttpError({
      status: 400,
      errorCode: 'VALIDATION_ERROR',
      message: 'Le numéro CNPS est obligatoire.',
    });
  }
  const normalizedRole = normalizeBusinessRole(input.requestedRoleCode);

  const managerId = input.managerId?.trim();
  const request = await ksm.call<{ status?: string }>(
    '/api/v1/hrm/employee-invitation-requests',
    {
      method: 'POST',
      idempotencyKey,
      body: {
        agencyId: input.agencyId ?? session.workspace?.agencyId ?? null,
        ...(managerId ? { managerId } : {}),
        email: input.email.trim(),
        firstName: input.firstName.trim(),
        lastName: input.lastName.trim(),
        phoneNumber: input.phoneNumber?.trim() || null,
        cnpsNumber,
        matricule: input.matricule?.trim() || null,
        requestedRoleCode: normalizedRole,
        hireDate: input.dateEmbauche,
        department: input.departmentCode?.trim() || null,
        jobTitle: input.jobTitle?.trim() || null,
        category: String(input.categorie),
        echelon: input.echelon?.trim() || null,
        contractType: input.contractType?.trim() || null,
        baseSalary: typeof input.salaireBase === 'number' ? input.salaireBase : null,
        paymentChannel: input.modePaiement ?? null,
        iban: input.compteBancaire?.trim() || null,
        mobileOperator: input.operateurMm ?? null,
        mobileNumber: input.numMobileMoney?.trim() || null,
      },
    },
    session,
  );

  if (request?.status === 'ACCOUNT_NOT_FOUND') {
    throw new BffHttpError({
      status: 409,
      errorCode: 'ACCOUNT_NOT_FOUND',
      message: `Aucun compte n’existe pour ${input.email.trim().toLowerCase()}. La personne doit d’abord créer son compte.`,
    });
  }

  return { mode: 'PENDING_ADMIN_VALIDATION' as const, request };
}

/**
 * Step 2 (System Admin):
 * 1) Verify CNPS availability
 * 2) Invite organization employee via /api/employees/invite
 * 3) Ensure matricule sequence + create HRM employee + mark request invited
 * 4) Compensatory cancellation of membership if HRM creation fails
 */
export async function executeValidatedEmployeeInvite(
  ksm: KsmClient,
  input: EmployeeInviteInput,
  session: KsmSessionContext,
  idempotencyKey?: string,
) {
  const organizationId = session.workspace?.organizationId;
  if (!organizationId) {
    throw new BffHttpError({
      status: 400,
      errorCode: 'ORGANIZATION_CONTEXT_REQUIRED',
      message: 'Aucune organisation active dans la session.',
    });
  }
  const cnpsNumber = input.numCnps?.trim() ?? '';
  if (!cnpsNumber) {
    throw new BffHttpError({
      status: 400,
      errorCode: 'VALIDATION_ERROR',
      message: 'Le numéro CNPS est obligatoire.',
    });
  }
  const normalizedRole = normalizeBusinessRole(input.requestedRoleCode);
  const warnings: string[] = [];

  const cnpsAvailable = await ksm.call<boolean>(
    `/api/v1/hrm/employees/check-cnps?value=${encodeURIComponent(cnpsNumber)}`,
    {},
    session,
  );
  if (!cnpsAvailable) {
    throw new BffHttpError({
      status: 409,
      errorCode: 'DUPLICATE_CNPS',
      message: 'Ce numéro CNPS est deja attribue a un employé.',
    });
  }

  const membership = await ksm.call<OrganizationMembership>(
    `/api/employees/invite?organizationId=${encodeURIComponent(organizationId)}`,
    {
      method: 'POST',
      idempotencyKey,
      body: { email: input.email.trim(), matricule: input.matricule?.trim() || null },
    },
    session,
  );

  if (!membership.actorId) {
    await ksm
      .call(`/api/employees/${membership.id}`, { method: 'DELETE' }, session)
      .catch(() => undefined);
    throw new BffHttpError({
      status: 409,
      errorCode: 'EMPLOYEE_ACCOUNT_REQUIRED',
      message: 'Aucun compte yowauth rattache a cet email.',
    });
  }

  let employee: EmployeeResponse;
  try {
    const sequences = await ksm
      .call<Array<{ documentType: string }>>(
        `/api/v1/hrm/document-sequences?organizationId=${encodeURIComponent(organizationId)}`,
        {},
        session,
      )
      .catch(() => []);
    if (!sequences.some((s) => s.documentType === 'HRM_MATRICULE')) {
      await ksm
        .call(
          '/api/v1/hrm/document-sequences',
          {
            method: 'POST',
            body: {
              organizationId,
              agencyId: null,
              documentType: 'HRM_MATRICULE',
              prefix: 'EMP',
              suffix: null,
              paddingWidth: 6,
              nextNumber: 1,
            },
          },
          session,
        )
        .catch(() => undefined);
    }

    employee = await ksm.call<EmployeeResponse>(
      '/api/v1/hrm/employees',
      {
        method: 'POST',
        body: {
          actorId: membership.actorId,
          numCnps: cnpsNumber,
          categorie: input.categorie,
          echelon: input.echelon?.trim() || undefined,
          dateEmbauche: input.dateEmbauche,
          departmentCode: input.departmentCode?.trim() || undefined,
          modePaiement: input.modePaiement,
          compteBancaire: input.compteBancaire?.trim() || undefined,
          numMobileMoney: input.numMobileMoney?.trim() || undefined,
          operateurMm: input.operateurMm,
        },
      },
      session,
    );

    if (input.requestId) {
      await ksm.call(
        `/api/v1/hrm/employee-invitation-requests/${input.requestId}/mark-invited`,
        {
          method: 'POST',
          body: { organizationMembershipId: membership.id, hrmEmployeeId: employee.id },
        },
        session,
      );
    }
  } catch (cause) {
    await ksm
      .call(`/api/employees/${membership.id}`, { method: 'DELETE' }, session)
      .catch(() => undefined);
    throw cause;
  }

  let rolesAssigned = 0;
  if (membership.userId) {
    try {
      const roles = await ksm.call<Array<{ id: string; code: string }>>(
        '/api/administration/roles',
        {},
        session,
      );
      const roleCodesToAssign = normalizedRole ? ['EMPLOYEE', normalizedRole] : ['EMPLOYEE'];
      for (const roleCode of roleCodesToAssign) {
        const role = roles.find((r) => r.code === roleCode);
        if (!role) {
          warnings.push(`Rôle ${roleCode} introuvable dans l organisation.`);
          continue;
        }
        await ksm.call(
          `/api/administration/users/${membership.userId}/roles`,
          {
            method: 'POST',
            body: {
              roleId: role.id,
              scope: `ORGANIZATION:${organizationId}`,
              scopeType: 'ORGANIZATION',
              scopeId: organizationId,
            },
          },
          session,
        );
        rolesAssigned += 1;
      }
    } catch (cause) {
      warnings.push(
        `Attribution des rôles incomplete : ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }
  }

  return {
    mode: 'INVITED' as const,
    membershipId: membership.id,
    actorId: membership.actorId,
    employeeId: employee.id,
    matricule: employee.matricule,
    invitationStatus: membership.status,
    employee,
    rolesAssigned,
    warnings,
  };
}
