export const MANAGEMENT_FUNCTION_CODES = [
  'HR_ADMIN',
  'HR_DIRECTOR',
  'ACCOUNTANT',
  'PAYROLL_MANAGER',
  'OCCUPATIONAL_DOCTOR',
  'MANAGER',
  'RECRUITER',
] as const;

export const SINGLE_HOLDER_FUNCTION_CODES: readonly string[] = [
  'HR_ADMIN',
  'HR_DIRECTOR',
  'ACCOUNTANT',
  'PAYROLL_MANAGER',
  'OCCUPATIONAL_DOCTOR',
];

export const ALLOWED_INVITE_BUSINESS_ROLES = new Set([
  'HR_ADMIN',
  'HR_DIRECTOR',
  'MANAGER',
  'PAYROLL_MANAGER',
]);

export function normalizeRoleCode(code: string): string {
  const idx = code.indexOf('#');
  return idx === -1 ? code : code.slice(0, idx);
}

export function isManagementFunctionCode(code: string): boolean {
  return (MANAGEMENT_FUNCTION_CODES as readonly string[]).includes(normalizeRoleCode(code));
}

export function isExclusiveFunctionCode(code: string): boolean {
  return SINGLE_HOLDER_FUNCTION_CODES.includes(normalizeRoleCode(code));
}

export function checkRoleCumulation(
  existingRoleCodes: readonly string[],
  candidateRoleCode: string,
): { allowed: true } | { allowed: false; existingFunctionCode: string; candidateCode: string } {
  const candidateCode = normalizeRoleCode(candidateRoleCode);
  if (!isManagementFunctionCode(candidateCode)) {
    return { allowed: true };
  }

  const existingFunctions = existingRoleCodes
    .map(normalizeRoleCode)
    .filter(isManagementFunctionCode);

  if (existingFunctions.includes(candidateCode)) {
    return { allowed: true };
  }

  const conflict = existingFunctions.find((code) => code !== candidateCode);
  if (conflict) {
    return { allowed: false, existingFunctionCode: conflict, candidateCode };
  }

  return { allowed: true };
}

/** The system administrator consults the HRM and payroll modules without changing any of them. */
export function isSystemAdmin(roles: readonly string[] | undefined | null): boolean {
  return (roles ?? []).some((role) => {
    const code = role.split('#')[0];
    return code === 'SUPER_ADMIN' || code === 'OWNER';
  });
}

/** The system administrator keeps HRM reading rights only, and none on the medical module. */
export function readOnlyPermissions(
  roles: readonly string[] | undefined | null,
  permissions: readonly string[],
  rolePermissions: readonly string[] = [],
): string[] {
  if (!isSystemAdmin(roles)) return [...permissions];
  const bare = (permission: string) => permission.split('#')[0] ?? permission;
  const writable = new Set(rolePermissions.map(bare));
  const doctor = writableRoleCodes(roles).includes('OCCUPATIONAL_DOCTOR');
  return permissions.filter((permission) => {
    const code = bare(permission);
    if (code.startsWith('hrm:medical:') && !doctor) return false;
    return !code.startsWith('hrm:') || code.endsWith(':read') || writable.has(code);
  });
}

/** Rôles dont l'administrateur système garde les droits d'écriture : employé et fonctions qu'il s'est données. */
export function writableRoleCodes(roles: readonly string[] | undefined | null): string[] {
  const held = (roles ?? [])
    .map((role) => role.split('#')[0] ?? role)
    .filter((code) => (MANAGEMENT_FUNCTION_CODES as readonly string[]).includes(code));
  return ['EMPLOYEE', ...held];
}
