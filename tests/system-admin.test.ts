import { describe, expect, it } from 'vitest';

import { readOnlyPermissions, refusedToSystemAdmin } from '../src/lib/roles.js';

const admin = ['SUPER_ADMIN#TENANT', 'HR_ADMIN'];

describe('system administrator', () => {
  it('only reads business routes, never the medical module', () => {
    expect(refusedToSystemAdmin(admin, 'GET', '/api/hrm/leaves?page=1')).toBe(false);
    expect(refusedToSystemAdmin(admin, 'POST', '/api/hrm/employees')).toBe(true);
    expect(refusedToSystemAdmin(admin, 'PUT', '/api/payroll/runs/1/validate')).toBe(true);
    expect(refusedToSystemAdmin(admin, 'GET', '/api/hrm/medical/visits')).toBe(true);
    expect(refusedToSystemAdmin(admin, 'POST', '/api/admin/role-assignments')).toBe(false);
    expect(refusedToSystemAdmin(admin, 'POST', '/api/payroll/account/password')).toBe(false);
    expect(refusedToSystemAdmin(['HR_ADMIN'], 'POST', '/api/hrm/medical/visits')).toBe(false);
    expect(readOnlyPermissions(admin, ['hrm:medical:read', 'hrm:leave:read', 'hrm:leave:approve'])).toEqual([
      'hrm:leave:read',
    ]);
  });
});
