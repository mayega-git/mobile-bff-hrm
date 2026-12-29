import type { KsmClient, KsmSessionContext } from '../ksm/client.js';
import { BffHttpError } from '../lib/errors.js';
import { ALLOWED_INVITE_BUSINESS_ROLES, normalizeRoleCode } from '../lib/roles.js';
import { listRoles, resolveEmployeeRoleId } from './employee-role.js';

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

  const employeeRoleId = await resolveEmployeeRoleId(ksm, session);
  const membership = await ksm.call<OrganizationMembership>(
    `/api/employees/invite?organizationId=${encodeURIComponent(organizationId)}`,
    {
      method: 'POST',
      idempotencyKey,
      body: { email: input.email.trim(), roleId: employeeRoleId, matricule: input.matricule?.trim() || null },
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
        `/api/settings/document-sequences?organizationId=${encodeURIComponent(organizationId)}`,
        {},
        session,
      )
      .catch(() => []);
    if (!sequences.some((s) => s.documentType === 'HRM_MATRICULE')) {
      await ksm
        .call(
          '/api/settings/document-sequences',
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
        // The agency of the invitation request, otherwise the one of the session.
        agencyId: input.agencyId || undefined,
        body: {
          actorId: membership.actorId,
          ...(input.managerId?.trim() ? { managerId: input.managerId.trim() } : {}),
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

  // Secondary details, best effort once the record exists.
  try {
    await ksm.call(
      `/api/v1/hrm/employees/${employee.id}/personal-info`,
      {
        method: 'PUT',
        body: {
          situationMatrimoniale: input.situationMatrimoniale,
          telephoneDomicile: input.phoneNumber,
          emailPersonnel: input.email,
        },
      },
      session,
    );
  } catch (cause) {
    warnings.push(`Profil personnel non enregistré : ${cause instanceof Error ? cause.message : String(cause)}`);
  }
  for (const dependent of input.dependents ?? []) {
    try {
      await ksm.call(`/api/v1/hrm/employees/${employee.id}/dependents`, { method: 'POST', body: dependent }, session);
    } catch (cause) {
      warnings.push(`Ayant droit "${dependent.prenom}" non ajouté : ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }

  // The invitation carries one role only (EMPLOYEE): the business function is assigned when the
  // account is already known, otherwise it has to be done once the invitation is accepted.
  if (normalizedRole) {
    const later = `Fonction ${normalizedRole} à attribuer après l’acceptation de l’invitation.`;
    if (!membership.userId) {
      warnings.push(later);
    } else {
      try {
        const role = (await listRoles(ksm, session)).find((r) => normalizeRoleCode(r.code) === normalizedRole);
        if (!role) {
          warnings.push(`Rôle ${normalizedRole} introuvable dans l’organisation.`);
        } else {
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
        }
      } catch {
        warnings.push(later);
      }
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
    invitationRoleId: employeeRoleId,
    warnings,
  };
}
