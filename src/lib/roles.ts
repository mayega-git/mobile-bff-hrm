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
  return (roles ?? []).some((role) => role.split('#')[0] === 'SUPER_ADMIN');
}

/** The system administrator keeps HRM reading rights only, and none on the medical module. */
export function readOnlyPermissions(
  roles: readonly string[] | undefined | null,
  permissions: readonly string[],
): string[] {
  if (!isSystemAdmin(roles)) return [...permissions];
  return permissions.filter((permission) => {
    const code = permission.split('#')[0] ?? permission;
    if (code.startsWith('hrm:medical:')) return false;
    return !code.startsWith('hrm:') || code.endsWith(':read');
  });
}

/** On business routes the system administrator may only send reads, and never to the medical module. */
export function refusedToSystemAdmin(
  roles: readonly string[] | undefined | null,
  method: string,
  url: string,
): boolean {
  if (!isSystemAdmin(roles)) return false;
  const path = url.split('?')[0] ?? url;
  // Their own password stays theirs to change.
  if (!/^\/api\/(hrm|payroll)\//.test(path) || path.startsWith('/api/payroll/account/')) return false;
  return (method !== 'GET' && method !== 'HEAD') || path.includes('/medical');
}
