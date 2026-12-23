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
