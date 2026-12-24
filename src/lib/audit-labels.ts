/** Turns a technical audit entry into a sentence: who did what, to whom. */
const ROLE_NAMES: Record<string, string> = {
  SUPER_ADMIN: 'Administrateur système',
  TENANT_ADMIN: 'Administrateur de l’organisation',
  HR_ADMIN: 'Administrateur des Ressources Humaines',
  HR_DIRECTOR: 'Directeur des Ressources Humaines',
  HR_CONTROLLER: 'Contrôleur de gestion des Ressources Humaines',
  HR_MANAGER: 'Responsable des Ressources Humaines',
  PAYROLL_MANAGER: 'Gestionnaire de paie',
  PAYROLL_ADMIN: 'Administrateur de paie',
  PAYROLL_EMPLOYEE: 'Salarié en paie',
  ACCOUNTANT: 'Comptable',
  MANAGER: 'Responsable d’équipe',
  EMPLOYEE: 'Employé',
  OCCUPATIONAL_DOCTOR: 'Médecin du travail',
  RECRUITER: 'Chargé de recrutement',
};

export function roleName(code: string, fallback?: string): string {
  const bare = code.split('#')[0] ?? code;
  return ROLE_NAMES[bare] ?? fallback ?? bare;
}

export type AuditSource = {
  action: string;
  targetId?: string | null;
  actorUserId?: string | null;
  payloadSummary?: string | null;
};

export type AuditNames = { users: ReadonlyMap<string, string>; roles: ReadonlyMap<string, string> };

/** Payloads look like {@code userId=…, roleId=…}. */
function fields(summary: string | null | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  for (const part of (summary ?? '').split(',')) {
    const [key, value] = part.split('=');
    if (key && value) result[key.trim()] = value.trim();
  }
  return result;
}

export function describeAuditEntry(entry: AuditSource, names: AuditNames) {
  const data = fields(entry.payloadSummary);
  const account = data.userId ? (names.users.get(data.userId) ?? 'un compte supprimé') : 'un compte';
  const role =
    names.roles.get(data.roleId ?? entry.targetId ?? '') ??
    (data.code ? roleName(data.code) : (data.name ?? 'inconnu'));
  const sentences: Record<string, string> = {
    ROLE_ASSIGNED: `Rôle « ${role} » attribué à ${account}`,
    ROLE_REVOKED: `Rôle « ${role} » retiré à ${account}`,
    ROLE_CREATED: `Rôle « ${role} » créé`,
    ROLE_CLONED: `Rôle « ${role} » créé à partir d’un rôle existant`,
    ROLE_UPDATED: `Rôle « ${role} » modifié`,
    ROLE_DELETED: `Rôle « ${role} » supprimé`,
    ROLE_PERMISSIONS_REPLACED: `Droits du rôle « ${role} » modifiés`,
    ROLE_TEMPLATE_PROVISIONED: `Rôle « ${role} » mis en place à partir d’un modèle`,
    ADMIN_PLATFORM_OPTIONS_UPDATED: 'Options de la plateforme modifiées',
    BUSINESS_ACTOR_MERGED: 'Deux fiches d’une même personne fusionnées',
  };
  return {
    summary: sentences[entry.action] ?? 'Action d’administration',
    actorName: entry.actorUserId
      ? (names.users.get(entry.actorUserId) ?? 'Compte supprimé')
      : 'Système',
  };
}
