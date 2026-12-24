import type { FastifyReply, FastifyRequest } from 'fastify';

import type { BffEnv } from '../config/env.js';
import type { KsmClient, KsmSessionContext } from '../ksm/client.js';
import { apiFail } from '../lib/errors.js';
import { refusedToSystemAdmin } from '../lib/roles.js';
import { hashToken, type SessionStore, type StoredMobileSession } from './session-store.js';

const ADMINISTRATION_SUPERSETS = ['tenant:admin', 'iam:admin', 'system:admin'];

export type BffDeps = {
  env: BffEnv;
  ksm: KsmClient;
  store: SessionStore;
};

export type RefreshResult = {
  accessToken: string;
  refreshToken?: string;
  expiresInSeconds?: number;
};

export function extractBearerToken(request: FastifyRequest): string | null {
  const auth = request.headers.authorization;
  if (!auth || !auth.toLowerCase().startsWith('bearer ')) return null;
  const token = auth.slice(7).trim();
  return token || null;
}

export async function refreshKsmIfNeeded(
  session: StoredMobileSession,
  deps: BffDeps,
  force = false,
): Promise<StoredMobileSession> {
  const nowSec = Math.floor(Date.now() / 1000);
  if (!force && session.ksmExpiresAt - 120 > nowSec) {
    return session;
  }

  return deps.store.withRefreshLock(session.sessionId, async () => {
    const latest = (await deps.store.getSessionById(session.sessionId)) ?? session;
    const latestNow = Math.floor(Date.now() / 1000);
    if (!force && latest.ksmExpiresAt - 120 > latestNow) {
      return latest;
    }

    if (!latest.ksmRefreshToken) return latest;

    const refreshed = await deps.ksm.call<RefreshResult>(
      '/api/auth/refresh',
      {
        method: 'POST',
        authenticated: false,
        body: { refreshToken: latest.ksmRefreshToken },
      },
      null,
    );

    const ttl = refreshed.expiresInSeconds ?? 900;
    const rotated = await deps.store.rotateTokens(
      latest,
      {
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken ?? latest.ksmRefreshToken,
        expiresAt: Math.floor(Date.now() / 1000) + ttl,
      },
      deps.env.REFRESH_TOKEN_TTL_SECONDS,
    );
    return rotated.session;
  });
}

export function stripScope(code: string): string {
  const idx = code.indexOf('#');
  return idx === -1 ? code : code.slice(0, idx);
}

export function hasSessionPermission(
  session: StoredMobileSession | KsmSessionContext,
  required: string | readonly string[],
): boolean {
  const owned = new Set((session.user.permissions ?? []).map(stripScope));
  const list = Array.isArray(required) ? required : [required];
  const accepted = list.some((perm) => perm.startsWith('administration:'))
    ? [...list, ...ADMINISTRATION_SUPERSETS]
    : list;
  return accepted.some((perm) => owned.has(perm));
}

export async function authenticateRequest(
  request: FastifyRequest,
  reply: FastifyReply,
  deps: BffDeps,
): Promise<StoredMobileSession | null> {
  const token = extractBearerToken(request);
  if (!token) {
    await reply.status(401).send(apiFail(401, 'UNAUTHORIZED', 'Bearer token required.'));
    return null;
  }

  // Validate hash format early cleanly without leaking lookup details
  if (!hashToken(token)) {
    await reply.status(401).send(apiFail(401, 'UNAUTHORIZED', 'Invalid token.'));
    return null;
  }

  const session = await deps.store.getByAccessToken(token);
  if (!session) {
    await reply.status(401).send(apiFail(401, 'UNAUTHORIZED', 'Session expired or revoked.'));
    return null;
  }

  if (refusedToSystemAdmin(session.user.roles, request.method, request.url)) {
    await reply.status(403).send(apiFail(403, 'FORBIDDEN', 'Accès en lecture seule, hors module médical.'));
    return null;
  }

  try {
    return await refreshKsmIfNeeded(session, deps, false);
  } catch {
    await deps.store.deleteSession(session.sessionId);
    await reply.status(401).send(apiFail(401, 'UNAUTHORIZED', 'Session refresh failed.'));
    return null;
  }
}

export async function requirePermission(
  request: FastifyRequest,
  reply: FastifyReply,
  deps: BffDeps,
  required: string | readonly string[],
): Promise<StoredMobileSession | null> {
  const session = await authenticateRequest(request, reply, deps);
  if (!session) return null;

  if (!hasSessionPermission(session, required)) {
    const list = Array.isArray(required) ? required : [required];
    await reply
      .status(403)
      .send(apiFail(403, 'FORBIDDEN', `Missing one of: ${list.join(', ')}`));
    return null;
  }

  return session;
}
