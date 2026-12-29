import { describe, expect, it } from 'vitest';

import { parseBffEnv } from '../src/config/env.js';

const session = { SESSION_SECRET: 'x'.repeat(32) };
const ksm = { KSM_BASE_URL: 'http://ksm.test', KSM_CLIENT_ID: 'ksm-id', KSM_API_KEY: 'ksm-key' };
const platform = {
  KERNEL_BASE_URL: 'http://platform.test',
  KERNEL_CLIENT_ID: 'plat-id',
  KERNEL_API_KEY: 'plat-key',
};

const kernelOf = (raw: Record<string, string>) => {
  const env = parseBffEnv({ ...session, ...raw });
  return [env.KSM_BASE_URL, env.KSM_CLIENT_ID, env.KSM_API_KEY];
};

describe('kernel variables', () => {
  it('reads KSM_* when the platform names are absent or empty', () => {
    const expected = ['http://ksm.test', 'ksm-id', 'ksm-key'];
    expect(kernelOf(ksm)).toEqual(expected);
    expect(kernelOf({ ...ksm, KERNEL_BASE_URL: '', KERNEL_CLIENT_ID: '', KERNEL_API_KEY: '' })).toEqual(expected);
  });

  it('prefers KERNEL_* when they are set', () => {
    expect(kernelOf({ ...ksm, ...platform })).toEqual(['http://platform.test', 'plat-id', 'plat-key']);
  });

  it('never pairs the client id of one set with the key of the other', () => {
    expect(kernelOf({ ...ksm, KERNEL_CLIENT_ID: 'plat-id' })).toEqual(['http://ksm.test', 'ksm-id', 'ksm-key']);
    expect(() => kernelOf({ ...ksm, KERNEL_API_KEY: 'plat-key' })).toThrow('KSM_CLIENT_ID');
  });
});

describe('portal addresses', () => {
  const base = { KSM_BASE_URL: 'http://ksm.test', KSM_CLIENT_ID: 'id', KSM_API_KEY: 'key', SESSION_SECRET: 'x'.repeat(40) };

  it('offers the portal in production even with empty variables', () => {
    const env = parseBffEnv({ ...base, NODE_ENV: 'production', YOWAUTH_URL: '', YOWAUTH_REDIRECT_URI: '' });
    expect([env.YOWAUTH_URL, env.YOWAUTH_REDIRECT_URI]).toEqual(['https://auth-dev.yowyob.com', 'https://hrm.yowyob.com/hrm-api/auth/callback']);
  });

  it('stays off outside production unless configured', () => {
    expect(parseBffEnv(base).YOWAUTH_URL).toBeUndefined();
  });
});
