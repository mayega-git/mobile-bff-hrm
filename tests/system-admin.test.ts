import { describe, expect, it } from 'vitest';

import { readOnlyPermissions } from '../src/lib/roles.js';

describe('system administrator rights', () => {
  it('keeps reading rights only, and none on the medical module', () => {
    const rights = ['hrm:medical:read', 'hrm:leave:read', 'hrm:leave:approve'];
    expect(readOnlyPermissions(['SUPER_ADMIN#TENANT'], rights)).toEqual(['hrm:leave:read']);
    expect(readOnlyPermissions(['HR_ADMIN'], rights)).toEqual(rights);
  });
});
