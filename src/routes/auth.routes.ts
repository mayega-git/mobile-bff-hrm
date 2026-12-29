import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import {
  authenticateRequest,
  extractBearerToken,
  refreshKsmIfNeeded,
  type BffDeps,
} from '../auth/guards.js';
import { apiFail, apiOk, BffHttpError } from '../lib/errors.js';
import { isSystemAdmin, readOnlyPermissions, writableRoleCodes } from '../lib/roles.js';

type KsmUserOrg = {
  organizationId: string;
  tenantId: string;
  organizationName?: string;
  organizationCode?: string;
  // Name fields actually returned by KSM (UserOrganizationAccessResponse).
  displayName?: string;
  longName?: string;
  shortName?: string;
  legalName?: string;
  agencyId?: string;
  agencyName?: string;
  roleCodes?: string[];
  authorities?: string[];
};

function orgLabel(o: KsmUserOrg | undefined): string | undefined {
  return (
    o?.organizationName ?? o?.displayName ?? o?.longName ?? o?.shortName ?? o?.legalName ?? o?.organizationCode
  );
}

// The chooser only offers the actor's organisations, named. A context without organisation is a
// bare tenant: dropped, unless it is all the account has (tenant-level accounts must still log in).
function chooserContexts(contexts: KsmDiscoveredContext[]): KsmDiscoveredContext[] {
  const withOrgs = contexts.filter((c) => c.organizations.length > 0);
  return (withOrgs.length > 0 ? withOrgs : contexts).map((c) => ({
    ...c,
    organizations: c.organizations.map((o) => ({ ...o, organizationName: orgLabel(o) })),
  }));
}

type KsmDiscoveredContext = {
  contextId: string;
  tenantId: string;
  userId: string;
  actorId: string;
  organizations: KsmUserOrg[];
};

type KsmDiscoverResponse = {
  selectionToken: string;
  expiresInSeconds: number;
  contexts: KsmDiscoveredContext[];
};

type KsmLoginPayload = {
  id: string;
  tenantId: string;
  actorId: string;
  username: string;
  email: string;
  forcePasswordChange?: boolean;
  accessToken: string;
  sessionToken?: string;
  refreshToken?: string;
  expiresInSeconds?: number;
  authorities?: string[];
  roleCodes?: string[];
  organizations?: KsmUserOrg[];
};

type KsmContextualLogin = {
  selectedTenantId: string;
  selectedOrganizationId?: string | null;
  /** Chosen on the portal. */
  selectedAgencyId?: string | null;
  session: KsmLoginPayload;
};

type KsmMfaChallenge = {
  nextStep: 'CONFIRM_MFA';
  mfaToken: string;
  channel?: string | null;
  expiresInSeconds: number;
};

function isMfaChallenge(val: unknown): val is KsmMfaChallenge {
  const v = val as Partial<KsmMfaChallenge> | null;
  return Boolean(v && v.nextStep === 'CONFIRM_MFA' && typeof v.mfaToken === 'string');
}

function readJwtClaims(token: string): Record<string, unknown> {
  try {
    const part = token.split('.')[1] ?? '';
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
}

const capitalize = (part: string) => part.charAt(0).toUpperCase() + part.slice(1);

/** Same naming as the web: the person's actor record, else a name derived from the login. */
async function displayName(
  deps: BffDeps,
  login: { username?: string; email?: string },
  headers: Record<string, string>,
): Promise<{ firstName?: string; fullName: string }> {
  const actor = await deps.ksm.call<{ name?: string }>('/api/actors/me', { headers }).catch(() => undefined);
  const name = actor?.name?.trim();
  if (name) return { firstName: name.split(/\s+/)[0], fullName: name };
  if (login.username && /\s/.test(login.username)) return { fullName: login.username };
  const local = login.email?.split('@')[0];
  return { fullName: local ? local.split(/[._-]/).map(capitalize).join(' ') : (login.username ?? 'User') };
}

export async function finalizeSession(
  contextual: KsmContextualLogin,
  deps: BffDeps,
  opts: { origin: 'login' | 'select'; clientOrgId?: string },
) {
  const login = contextual.session;
  const tenantId = contextual.selectedTenantId || login.tenantId;
  const permissions = login.authorities ?? [];

  // Same rule as the web (pickPrimaryOrganization): the chosen organisation, else the first one of the
  // chosen space. Another organisation of the profile never lends its name or its roles.
  const chosenId = contextual.selectedOrganizationId ?? opts.clientOrgId;
  const profile = (login.organizations ?? []) as (NonNullable<typeof login.organizations>[number] & { tenantId?: string })[];
  let orgId =
    chosenId ??
    profile.find((o) => !o.tenantId || !contextual.selectedTenantId || o.tenantId === contextual.selectedTenantId)
      ?.organizationId;
  if (!orgId && opts.origin === 'login') {
    const match = permissions.map((p) => /#ORGANIZATION:([0-9a-f-]{36})/i.exec(p)?.[1]).find(Boolean);
    if (match) orgId = match;
  }

  const orgMeta = login.organizations?.find((o) => o.organizationId === orgId);
  // Same precedence as the web BFF: login codes, organization codes, then ROLE_ authorities.
  const extra = login as { authorities?: string[] };
  const orgRoleCodes = (orgMeta as { roleCodes?: string[] } | undefined)?.roleCodes;
  const roleCodes = login.roleCodes?.length
    ? login.roleCodes
    : orgRoleCodes?.length
      ? orgRoleCodes
      : (extra.authorities ?? []).filter((a) => a.startsWith('ROLE_')).map((a) => a.slice(5));
  const ksmExpiresIn = login.expiresInSeconds ?? 900;
  const ksmExpiresAt = Math.floor(Date.now() / 1000) + ksmExpiresIn;

  // Administrateur système : consultation seule, sauf les rôles qu'il s'est donnés.
  let rolePermissions: string[] = [];
  if (isSystemAdmin(roleCodes)) {
    const wanted = writableRoleCodes(roleCodes);
    const roles = await deps.ksm
      .call<{ code: string; permissions?: string[] }[]>(
        '/api/administration/roles',
        { headers: { Authorization: `Bearer ${login.accessToken}`, 'X-Tenant-Id': tenantId, ...(orgId ? { 'X-Organization-Id': orgId } : {}) } },
      )
      .catch(() => []);
    rolePermissions = roles.filter((role) => wanted.includes(role.code)).flatMap((role) => role.permissions ?? []);
  }

  // Chosen organisation absent from the profile: its name comes from the catalogue.
  let organizationName = orgLabel(orgMeta);
  if (orgId && !orgMeta) {
    const catalogue = await deps.ksm
      .call<KsmUserOrg[]>('/api/organizations', {
        headers: { Authorization: `Bearer ${login.accessToken}`, 'X-Tenant-Id': tenantId },
      })
      .catch(() => [] as KsmUserOrg[]);
    const own = Array.isArray(catalogue)
      ? catalogue.find((o) => (o as { id?: string }).id === orgId || o.organizationId === orgId)
      : undefined;
    organizationName = orgLabel(own);
  }

  const name = await displayName(deps, login, {
    Authorization: `Bearer ${login.accessToken}`,
    'X-Tenant-Id': tenantId,
    ...(orgId ? { 'X-Organization-Id': orgId } : {}),
  });

  const { session, tokens } = await deps.store.createSession(
    {
      ksmAccessToken: login.accessToken,
      ksmRefreshToken: login.refreshToken ?? login.sessionToken ?? '',
      ksmExpiresAt,
      user: {
        userId: login.id,
        actorId: login.actorId,
        tenantId,
        email: login.email,
        ...name,
        permissions: readOnlyPermissions(roleCodes, permissions, rolePermissions),
        roles: roleCodes,
      },
      workspace: orgId
        ? {
            tenantId,
            organizationId: orgId,
            organizationName,
            agencyId: contextual.selectedAgencyId ?? orgMeta?.agencyId,
            agencyName:
              !contextual.selectedAgencyId || contextual.selectedAgencyId === orgMeta?.agencyId ? orgMeta?.agencyName : undefined,
          }
        : undefined,
      forcePasswordChange: Boolean(login.forcePasswordChange),
    },
    deps.env.REFRESH_TOKEN_TTL_SECONDS,
  );

  return {
    step: session.forcePasswordChange ? ('change_password' as const) : ('authenticated' as const),
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresAt: tokens.expiresAt,
    user: session.user,
    workspace: session.workspace,
    forcePasswordChange: session.forcePasswordChange,
  };
}

export function registerAuthRoutes(app: FastifyInstance, deps: BffDeps) {
  app.get('/api/health', async () => apiOk({ status: 'up', service: 'mobile-bff' }));

  app.get('/api/ready', async (_req, reply) => {
    const redisOk = await deps.store.ping();
    if (!redisOk) {
      return reply.status(503).send(apiFail(503, 'NOT_READY', 'Redis unavailable'));
    }
    return apiOk({ status: 'ready', redis: true });
  });

  const loginSchema = z.object({ email: z.string().min(1), password: z.string().min(1) });
  app.post('/api/auth/login', async (request, reply) => {
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send(apiFail(400, 'VALIDATION_ERROR', 'email and password are required'));
    }
    const principal = parsed.data.email.trim().toLowerCase();

    const discover = (login: string) =>
      deps.ksm.call<KsmDiscoverResponse>(
        '/api/auth/discover-contexts',
        { method: 'POST', authenticated: false, body: { principal: login, password: parsed.data.password } },
        null,
      );
    // KSM matches the username or the stored e-mail only. A « name@yowyob.com » identity whose
    // account keeps another address is retried with the username.
    const discovery = await discover(principal).catch((error: unknown) => {
      const [username, domain] = principal.split('@');
      if (domain !== 'yowyob.com' || !(error instanceof BffHttpError) || error.status !== 401) throw error;
      return discover(username!);
    });

    if (!discovery.contexts || discovery.contexts.length === 0) {
      return reply.status(403).send(apiFail(403, 'NO_ACCESSIBLE_CONTEXT', 'No accessible workspace found.'));
    }

    const contexts = chooserContexts(discovery.contexts);
    const totalChoices = contexts.reduce((sum, c) => sum + Math.max(1, c.organizations.length), 0);
    if (contexts.length > 1 || totalChoices > 1) {
      return apiOk({
        step: 'select_context' as const,
        selectionToken: discovery.selectionToken,
        contexts,
      });
    }

    const ctx = contexts[0]!;
    const selected = await deps.ksm.call<KsmContextualLogin | KsmMfaChallenge>(
      '/api/auth/select-context',
      {
        method: 'POST',
        authenticated: false,
        body: {
          selectionToken: discovery.selectionToken,
          contextId: ctx.contextId,
          ...(ctx.organizations[0]?.organizationId
            ? { organizationId: ctx.organizations[0].organizationId }
            : {}),
        },
      },
      null,
    );

    if (isMfaChallenge(selected)) {
      const challengeId = await deps.store.savePendingMfa(
        {
          mfaToken: selected.mfaToken,
          channel: (selected.channel ?? 'EMAIL').toUpperCase(),
          principal,
          selectionToken: discovery.selectionToken,
          origin: 'login',
        },
        selected.expiresInSeconds,
      );
      return apiOk({
        step: 'mfa' as const,
        challengeId,
        channel: (selected.channel ?? 'EMAIL').toUpperCase(),
        expiresInSeconds: selected.expiresInSeconds,
      });
    }

    return apiOk(await finalizeSession(selected, deps, { origin: 'login' }));
  });

  const selectCtxSchema = z.object({
    selectionToken: z.string().min(1),
    contextId: z.string().min(1),
    organizationId: z.string().optional(),
  });
  app.post('/api/auth/select-context', async (request, reply) => {
    const parsed = selectCtxSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send(apiFail(400, 'VALIDATION_ERROR', 'selectionToken and contextId are required'));
    }
    const selected = await deps.ksm.call<KsmContextualLogin | KsmMfaChallenge>(
      '/api/auth/select-context',
      {
        method: 'POST',
        authenticated: false,
        body: { selectionToken: parsed.data.selectionToken, contextId: parsed.data.contextId },
      },
      null,
    );
    if (isMfaChallenge(selected)) {
      const challengeId = await deps.store.savePendingMfa(
        {
          mfaToken: selected.mfaToken,
          channel: (selected.channel ?? 'EMAIL').toUpperCase(),
          clientOrgId: parsed.data.organizationId,
          origin: 'select',
        },
        selected.expiresInSeconds,
      );
      return apiOk({
        step: 'mfa' as const,
        challengeId,
        channel: (selected.channel ?? 'EMAIL').toUpperCase(),
        expiresInSeconds: selected.expiresInSeconds,
      });
    }
    return apiOk(
      await finalizeSession(selected, deps, {
        origin: 'select',
        clientOrgId: parsed.data.organizationId,
      }),
    );
  });

  const mfaSchema = z.object({ challengeId: z.string().min(1), code: z.string().min(1) });
  app.post('/api/auth/login/mfa', async (request, reply) => {
    const parsed = mfaSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send(apiFail(400, 'VALIDATION_ERROR', 'challengeId and code are required'));
    }
    const pending = await deps.store.getPendingMfa(parsed.data.challengeId);
    if (!pending) {
      return reply.status(410).send(apiFail(410, 'MFA_CHALLENGE_EXPIRED', 'MFA challenge expired.'));
    }

    const login = await deps.ksm.call<KsmLoginPayload>(
      '/api/auth/login/mfa/confirm',
      {
        method: 'POST',
        authenticated: false,
        body: { mfaToken: pending.mfaToken, code: parsed.data.code.replace(/\s+/g, '') },
      },
      null,
    );
    await deps.store.clearPendingMfa(parsed.data.challengeId);

    const claims = readJwtClaims(login.accessToken);
    const contextual: KsmContextualLogin = {
      selectedTenantId: typeof claims.tid === 'string' ? claims.tid : login.tenantId,
      selectedOrganizationId: typeof claims.oid === 'string' ? claims.oid : null,
      session: login,
    };

    return apiOk(
      await finalizeSession(contextual, deps, {
        origin: pending.origin,
        clientOrgId: pending.clientOrgId,
      }),
    );
  });

  const refreshSchema = z.object({ refreshToken: z.string().min(1) });
  app.post('/api/auth/refresh', async (request, reply) => {
    const parsed = refreshSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send(apiFail(400, 'VALIDATION_ERROR', 'refreshToken is required'));
    }
    const existing = await deps.store.getByRefreshToken(parsed.data.refreshToken);
    if (!existing) {
      return reply.status(401).send(apiFail(401, 'UNAUTHORIZED', 'Invalid refresh token.'));
    }

    const next = await refreshKsmIfNeeded(existing, deps, true);
    const rotated = await deps.store.rotateTokens(
      next,
      {
        accessToken: next.ksmAccessToken,
        refreshToken: next.ksmRefreshToken,
        expiresAt: next.ksmExpiresAt,
      },
      deps.env.REFRESH_TOKEN_TTL_SECONDS,
    );
    return apiOk({
      accessToken: rotated.tokens.accessToken,
      refreshToken: rotated.tokens.refreshToken,
      expiresAt: rotated.tokens.expiresAt,
      user: rotated.session.user,
      workspace: rotated.session.workspace,
    });
  });

  app.post('/api/auth/logout', async (request) => {
    const bearer = extractBearerToken(request);
    const body = (request.body as { refreshToken?: string } | undefined) ?? {};
    const session = bearer
      ? await deps.store.getByAccessToken(bearer)
      : body.refreshToken
        ? await deps.store.getByRefreshToken(body.refreshToken)
        : null;

    if (session) {
      await deps.ksm
        .call(
          '/api/auth/logout',
          {
            method: 'POST',
            authenticated: false,
            headers: { Authorization: `Bearer ${session.ksmAccessToken}` },
            body: session.ksmRefreshToken ? { refreshToken: session.ksmRefreshToken } : undefined,
          },
          null,
        )
        .catch(() => undefined);
      await deps.store.deleteSession(session.sessionId);
    }

    return apiOk({ loggedOut: true });
  });

  app.get('/api/auth/me', async (request, reply) => {
    const session = await authenticateRequest(request, reply, deps);
    if (!session) return;
    return apiOk({
      user: session.user,
      workspace: session.workspace,
      forcePasswordChange: session.forcePasswordChange,
    });
  });

  app.post('/api/auth/forgot-password', async (request) => {
    const body = request.body as Record<string, unknown>;
    if (typeof body?.selectionToken === 'string' && typeof body?.contextId === 'string') {
      const issued = await deps.ksm.call(
        '/api/auth/password-reset/issue',
        { method: 'POST', authenticated: false, body },
        null,
      );
      return apiOk(issued);
    }
    const discovered = await deps.ksm.call(
      '/api/auth/forgot-password',
      { method: 'POST', authenticated: false, body },
      null,
    );
    return apiOk(discovered);
  });

  app.post('/api/auth/reset-password', async (request) => {
    const res = await deps.ksm.call(
      '/api/auth/reset-password',
      { method: 'POST', authenticated: false, body: request.body },
      null,
    );
    return apiOk(res);
  });

  app.post('/api/auth/change-password', async (request, reply) => {
    const session = await authenticateRequest(request, reply, deps);
    if (!session) return;
    const res = await deps.ksm.call(
      '/api/auth/change-password',
      { method: 'POST', body: request.body },
      session,
    );
    return apiOk(res);
  });
}
