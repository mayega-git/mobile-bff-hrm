import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';

export type StoredMobileSession = {
  sessionId: string;
  ksmAccessToken: string;
  ksmRefreshToken: string;
  ksmExpiresAt: number; // epoch seconds
  mobileAccessHash: string;
  mobileRefreshHash: string;
  user: {
    userId: string;
    actorId: string;
    tenantId: string;
    email: string;
    firstName?: string;
    lastName?: string;
    fullName: string;
    permissions: string[];
    roles: string[];
  };
  workspace?: {
    tenantId: string;
    organizationId: string;
    organizationName?: string;
    agencyId?: string;
    agencyName?: string;
  };
  forcePasswordChange: boolean;
};

export type PendingMfaState = {
  mfaToken: string;
  channel: string;
  principal?: string;
  clientOrgId?: string;
  selectionToken?: string;
  origin: 'login' | 'select';
};

export type IssuedMobileTokens = {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
};

export function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

export function generateOpaqueToken(): string {
  // 32 random bytes -> 43 base64url chars (well below 2048-byte SecureStore limit)
  return randomBytes(32).toString('base64url');
}

export interface SessionStore {
  createSession(
    input: Omit<StoredMobileSession, 'sessionId' | 'mobileAccessHash' | 'mobileRefreshHash'>,
    refreshTtlSeconds: number,
  ): Promise<{ session: StoredMobileSession; tokens: IssuedMobileTokens }>;
  getByAccessToken(rawAccessToken: string): Promise<StoredMobileSession | null>;
  getByRefreshToken(rawRefreshToken: string): Promise<StoredMobileSession | null>;
  getSessionById(sessionId: string): Promise<StoredMobileSession | null>;
  rotateTokens(
    session: StoredMobileSession,
    nextKsm: { accessToken: string; refreshToken: string; expiresAt: number },
    refreshTtlSeconds: number,
  ): Promise<{ session: StoredMobileSession; tokens: IssuedMobileTokens }>;
  deleteSession(sessionId: string): Promise<void>;
  savePendingMfa(state: PendingMfaState, ttlSeconds: number): Promise<string>;
  getPendingMfa(challengeId: string): Promise<PendingMfaState | null>;
  clearPendingMfa(challengeId: string): Promise<void>;
  /** Valeur courte, lue une seule fois. */
  saveOnce(key: string, value: string, ttlSeconds: number): Promise<void>;
  takeOnce(key: string): Promise<string | null>;
  withRefreshLock<T>(sessionId: string, fn: () => Promise<T>): Promise<T>;
  ping(): Promise<boolean>;
}

const SESSION_PREFIX = 'hrm:mob:session:';
const ACCESS_IDX_PREFIX = 'hrm:mob:at:';
const REFRESH_IDX_PREFIX = 'hrm:mob:rt:';
const MFA_PREFIX = 'hrm:mob:mfa:';
const LOCK_PREFIX = 'hrm:mob:lock:';

export class RedisSessionStore implements SessionStore {
  private readonly redis: Redis;

  constructor(redis: Redis) {
    this.redis = redis;
  }

  async createSession(
    input: Omit<StoredMobileSession, 'sessionId' | 'mobileAccessHash' | 'mobileRefreshHash'>,
    refreshTtlSeconds: number,
  ) {
    const sessionId = randomUUID();
    const accessToken = generateOpaqueToken();
    const refreshToken = generateOpaqueToken();
    const session: StoredMobileSession = {
      ...input,
      sessionId,
      mobileAccessHash: hashToken(accessToken),
      mobileRefreshHash: hashToken(refreshToken),
    };

    const tx = this.redis.multi();
    tx.set(`${SESSION_PREFIX}${sessionId}`, JSON.stringify(session), 'EX', refreshTtlSeconds);
    tx.set(`${ACCESS_IDX_PREFIX}${session.mobileAccessHash}`, sessionId, 'EX', refreshTtlSeconds);
    tx.set(`${REFRESH_IDX_PREFIX}${session.mobileRefreshHash}`, sessionId, 'EX', refreshTtlSeconds);
    await tx.exec();

    return {
      session,
      tokens: { accessToken, refreshToken, expiresAt: session.ksmExpiresAt },
    };
  }

  async getByAccessToken(rawAccessToken: string): Promise<StoredMobileSession | null> {
    const sid = await this.redis.get(`${ACCESS_IDX_PREFIX}${hashToken(rawAccessToken)}`);
    if (!sid) return null;
    const raw = await this.redis.get(`${SESSION_PREFIX}${sid}`);
    return raw ? (JSON.parse(raw) as StoredMobileSession) : null;
  }

  async getByRefreshToken(rawRefreshToken: string): Promise<StoredMobileSession | null> {
    const sid = await this.redis.get(`${REFRESH_IDX_PREFIX}${hashToken(rawRefreshToken)}`);
    if (!sid) return null;
    return this.getSessionById(sid);
  }

  async getSessionById(sessionId: string): Promise<StoredMobileSession | null> {
    const raw = await this.redis.get(`${SESSION_PREFIX}${sessionId}`);
    return raw ? (JSON.parse(raw) as StoredMobileSession) : null;
  }

  async rotateTokens(
    prev: StoredMobileSession,
    nextKsm: { accessToken: string; refreshToken: string; expiresAt: number },
    refreshTtlSeconds: number,
  ) {
    const accessToken = generateOpaqueToken();
    const refreshToken = generateOpaqueToken();
    const next: StoredMobileSession = {
      ...prev,
      ksmAccessToken: nextKsm.accessToken,
      ksmRefreshToken: nextKsm.refreshToken,
      ksmExpiresAt: nextKsm.expiresAt,
      mobileAccessHash: hashToken(accessToken),
      mobileRefreshHash: hashToken(refreshToken),
    };

    const tx = this.redis.multi();
    tx.del(`${ACCESS_IDX_PREFIX}${prev.mobileAccessHash}`);
    tx.del(`${REFRESH_IDX_PREFIX}${prev.mobileRefreshHash}`);
    tx.set(`${SESSION_PREFIX}${prev.sessionId}`, JSON.stringify(next), 'EX', refreshTtlSeconds);
    tx.set(`${ACCESS_IDX_PREFIX}${next.mobileAccessHash}`, prev.sessionId, 'EX', refreshTtlSeconds);
    tx.set(`${REFRESH_IDX_PREFIX}${next.mobileRefreshHash}`, prev.sessionId, 'EX', refreshTtlSeconds);
    await tx.exec();

    return {
      session: next,
      tokens: { accessToken, refreshToken, expiresAt: next.ksmExpiresAt },
    };
  }

  async deleteSession(sessionId: string): Promise<void> {
    const raw = await this.redis.get(`${SESSION_PREFIX}${sessionId}`);
    const tx = this.redis.multi();
    if (raw) {
      const parsed = JSON.parse(raw) as StoredMobileSession;
      tx.del(`${ACCESS_IDX_PREFIX}${parsed.mobileAccessHash}`);
      tx.del(`${REFRESH_IDX_PREFIX}${parsed.mobileRefreshHash}`);
    }
    tx.del(`${SESSION_PREFIX}${sessionId}`);
    await tx.exec();
  }

  async savePendingMfa(state: PendingMfaState, ttlSeconds: number): Promise<string> {
    const challengeId = randomUUID();
    await this.redis.set(`${MFA_PREFIX}${challengeId}`, JSON.stringify(state), 'EX', ttlSeconds);
    return challengeId;
  }

  async getPendingMfa(challengeId: string): Promise<PendingMfaState | null> {
    const raw = await this.redis.get(`${MFA_PREFIX}${challengeId}`);
    return raw ? (JSON.parse(raw) as PendingMfaState) : null;
  }

  async clearPendingMfa(challengeId: string): Promise<void> {
    await this.redis.del(`${MFA_PREFIX}${challengeId}`);
  }

  async saveOnce(key: string, value: string, ttlSeconds: number): Promise<void> {
    await this.redis.set(`hrm:mob:once:${key}`, value, 'EX', ttlSeconds);
  }

  async takeOnce(key: string): Promise<string | null> {
    return this.redis.getdel(`hrm:mob:once:${key}`);
  }

  async withRefreshLock<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
    const lockKey = `${LOCK_PREFIX}${sessionId}`;
    const lockVal = randomUUID();
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const acquired = await this.redis.set(lockKey, lockVal, 'PX', 10000, 'NX');
      if (acquired === 'OK') {
        try {
          return await fn();
        } finally {
          const current = await this.redis.get(lockKey);
          if (current === lockVal) await this.redis.del(lockKey);
        }
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    return fn();
  }

  async ping(): Promise<boolean> {
    const res = await this.redis.ping().catch(() => null);
    return res === 'PONG';
  }
}

export class MemorySessionStore implements SessionStore {
  private readonly sessions = new Map<string, StoredMobileSession>();
  private readonly accessIdx = new Map<string, string>();
  private readonly refreshIdx = new Map<string, string>();
  private readonly mfa = new Map<string, PendingMfaState>();
  private readonly locks = new Map<string, Promise<unknown>>();

  async createSession(
    input: Omit<StoredMobileSession, 'sessionId' | 'mobileAccessHash' | 'mobileRefreshHash'>,
  ) {
    const sessionId = randomUUID();
    const accessToken = generateOpaqueToken();
    const refreshToken = generateOpaqueToken();
    const session: StoredMobileSession = {
      ...input,
      sessionId,
      mobileAccessHash: hashToken(accessToken),
      mobileRefreshHash: hashToken(refreshToken),
    };
    this.sessions.set(sessionId, session);
    this.accessIdx.set(session.mobileAccessHash, sessionId);
    this.refreshIdx.set(session.mobileRefreshHash, sessionId);
    return {
      session,
      tokens: { accessToken, refreshToken, expiresAt: session.ksmExpiresAt },
    };
  }

  async getByAccessToken(rawAccessToken: string) {
    const sid = this.accessIdx.get(hashToken(rawAccessToken));
    return sid ? (this.sessions.get(sid) ?? null) : null;
  }

  async getByRefreshToken(rawRefreshToken: string) {
    const sid = this.refreshIdx.get(hashToken(rawRefreshToken));
    return sid ? (this.sessions.get(sid) ?? null) : null;
  }

  async getSessionById(sessionId: string) {
    return this.sessions.get(sessionId) ?? null;
  }

  async rotateTokens(
    prev: StoredMobileSession,
    nextKsm: { accessToken: string; refreshToken: string; expiresAt: number },
  ) {
    const accessToken = generateOpaqueToken();
    const refreshToken = generateOpaqueToken();
    this.accessIdx.delete(prev.mobileAccessHash);
    this.refreshIdx.delete(prev.mobileRefreshHash);
    const next: StoredMobileSession = {
      ...prev,
      ksmAccessToken: nextKsm.accessToken,
      ksmRefreshToken: nextKsm.refreshToken,
      ksmExpiresAt: nextKsm.expiresAt,
      mobileAccessHash: hashToken(accessToken),
      mobileRefreshHash: hashToken(refreshToken),
    };
    this.sessions.set(prev.sessionId, next);
    this.accessIdx.set(next.mobileAccessHash, prev.sessionId);
    this.refreshIdx.set(next.mobileRefreshHash, prev.sessionId);
    return {
      session: next,
      tokens: { accessToken, refreshToken, expiresAt: next.ksmExpiresAt },
    };
  }

  async deleteSession(sessionId: string) {
    const prev = this.sessions.get(sessionId);
    if (prev) {
      this.accessIdx.delete(prev.mobileAccessHash);
      this.refreshIdx.delete(prev.mobileRefreshHash);
    }
    this.sessions.delete(sessionId);
  }

  async savePendingMfa(state: PendingMfaState) {
    const id = randomUUID();
    this.mfa.set(id, state);
    return id;
  }

  async getPendingMfa(challengeId: string) {
    return this.mfa.get(challengeId) ?? null;
  }

  async clearPendingMfa(challengeId: string) {
    this.mfa.delete(challengeId);
  }

  private readonly once = new Map<string, { value: string; until: number }>();

  async saveOnce(key: string, value: string, ttlSeconds: number): Promise<void> {
    this.once.set(key, { value, until: Date.now() + ttlSeconds * 1000 });
  }

  async takeOnce(key: string): Promise<string | null> {
    const entry = this.once.get(key);
    this.once.delete(key);
    return entry && entry.until > Date.now() ? entry.value : null;
  }

  async withRefreshLock<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(sessionId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((res) => {
      release = res;
    });
    this.locks.set(sessionId, prev.then(() => gate));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  async ping() {
    return true;
  }
}
