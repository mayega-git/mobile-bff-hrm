import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';

import type { BffDeps } from '../auth/guards.js';
import { generateOpaqueToken, hashToken } from '../auth/session-store.js';
import { apiFail, apiOk } from '../lib/errors.js';
import { handleCallback, logoutUrl, startLogin, type PendingLogin, type YowAuthSsoConfig } from '../sso/yowauth-sso.js';
import { finalizeSession } from './auth.routes.js';

/**
 * Connexion par le portail Yowyob pour l'application mobile (contrat login/SSO-CONTRAT.md).
 * Ce serveur est le client SSO : la clé et le vérificateur PKCE ne quittent jamais le serveur.
 *   1. POST /api/auth/sso/prepare  : l'application reçoit une adresse à ouvrir et un secret ;
 *   2. GET  /api/auth/sso/start    : envoi vers le portail ;
 *   3. GET  /auth/callback         : retour du portail, puis retour dans l'application avec un code ;
 *   4. POST /api/auth/sso/exchange : code + secret contre la session.
 */

const APP_SCHEMES = ['yowyobhrm:', 'yowyobpayroll:'];
const PENDING_COOKIE = 'mobile_sso';
const PASSWORD_ROUTES = ['login', 'login/mfa', 'select-context', 'forgot-password', 'reset-password', 'change-password'].map(
  (path) => `/api/auth/${path}`,
);

function ssoConfig(env: BffDeps['env']): YowAuthSsoConfig | null {
  if (!env.YOWAUTH_URL || !env.YOWAUTH_REDIRECT_URI) return null;
  return {
    portalUrl: env.YOWAUTH_URL,
    kernelUrl: env.KSM_BASE_URL,
    clientId: env.KSM_CLIENT_ID,
    clientSecret: env.KSM_API_KEY,
    redirectUri: env.YOWAUTH_REDIRECT_URI,
  };
}

/** Adresse d'une route de ce serveur, préfixe du mandataire compris (ex. /hrm-api). */
const publicUrl = (config: YowAuthSsoConfig, path: string) => new URL(`..${path}`, config.redirectUri);

export function registerSsoRoutes(app: FastifyInstance, deps: BffDeps) {
  const production = deps.env.NODE_ENV === 'production';
  // Seules les adresses de l'application peuvent recevoir le code. Hors production : Expo Go et navigateur.
  // SSO_ALLOW_EXPO_GO ouvre aussi Expo Go en production : n'importe quel projet Expo pourrait alors
  // recevoir une connexion, à réserver aux comptes d'essai.
  const expoGo = !production || deps.env.SSO_ALLOW_EXPO_GO === 'true';
  const isAppAddress = (value: string) => {
    try {
      const url = new URL(value);
      if (APP_SCHEMES.includes(url.protocol)) return true;
      if (url.protocol === 'exp:') return expoGo;
      return !production && url.protocol === 'http:' && url.hostname === 'localhost';
    } catch {
      return false;
    }
  };
  const back = (reply: FastifyReply, address: string, params: Record<string, string>) => {
    const url = new URL(address);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return reply.header('cache-control', 'no-store').redirect(url.toString());
  };
  const cookiePath = deps.env.YOWAUTH_REDIRECT_URI ? new URL(deps.env.YOWAUTH_REDIRECT_URI).pathname : '/auth/callback';
  const cookie = (value: string, maxAge: number) =>
    `${PENDING_COOKIE}=${value}; Path=${cookiePath}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${production ? '; Secure' : ''}`;

  // Portail configuré : c'est la seule connexion.
  app.addHook('onRequest', async (request, reply) => {
    if (ssoConfig(deps.env) && PASSWORD_ROUTES.includes(request.url.split('?')[0] ?? '')) {
      return reply.status(403).send(apiFail(403, 'SSO_ONLY', 'Connectez-vous avec Yowyob.'));
    }
  });

  app.get('/api/auth/sso/config', async () => apiOk({ enabled: ssoConfig(deps.env) !== null }));

  const prepareSchema = z.object({ appRedirect: z.string().max(500), prompt: z.enum(['login', 'create']).optional() });
  app.post('/api/auth/sso/prepare', async (request, reply) => {
    const config = ssoConfig(deps.env);
    const parsed = prepareSchema.safeParse(request.body);
    if (!config || !parsed.success || !isAppAddress(parsed.data.appRedirect)) {
      return reply.status(400).send(apiFail(400, 'SSO_UNAVAILABLE', 'Connexion Yowyob indisponible.'));
    }
    const ticket = generateOpaqueToken();
    const secret = generateOpaqueToken();
    await deps.store.saveOnce(`ticket:${ticket}`, JSON.stringify({ ...parsed.data, secretHash: hashToken(secret) }), 600);
    const url = publicUrl(config, '/api/auth/sso/start');
    url.searchParams.set('ticket', ticket);
    return apiOk({ url: url.toString(), secret });
  });

  app.get('/api/auth/sso/start', async (request, reply) => {
    const config = ssoConfig(deps.env);
    const ticket = String((request.query as { ticket?: string }).ticket ?? '');
    const raw = config ? await deps.store.takeOnce(`ticket:${ticket}`) : null;
    if (!config || !raw) return reply.status(400).send(apiFail(400, 'SSO_EXPIRED', 'Relancez la connexion.'));
    const attempt = JSON.parse(raw) as { appRedirect: string; secretHash: string; prompt?: 'login' | 'create' };
    const { url, pending } = startLogin(config, { prompt: attempt.prompt });
    await deps.store.saveOnce(`state:${pending.state}`, JSON.stringify({ ...attempt, verifier: pending.verifier }), 600);
    // Le cookie lie le retour au navigateur qui a commencé.
    return reply.header('set-cookie', cookie(pending.state, 600)).header('cache-control', 'no-store').redirect(url);
  });

  app.get('/auth/callback', async (request, reply) => {
    const config = ssoConfig(deps.env);
    const query = new URLSearchParams(request.url.split('?')[1] ?? '');
    const state = new RegExp(`(?:^|; )${PENDING_COOKIE}=([^;]+)`).exec(request.headers.cookie ?? '')?.[1];
    const raw = config && state && state === query.get('state') ? await deps.store.takeOnce(`state:${state}`) : null;
    if (!config || !state || !raw) return reply.status(400).send(apiFail(400, 'SSO_EXPIRED', 'Relancez la connexion.'));
    const attempt = JSON.parse(raw) as { appRedirect: string; secretHash: string; verifier: string };
    reply.header('set-cookie', cookie('', 0));

    try {
      const pending: PendingLogin = { state, verifier: attempt.verifier };
      const tokens = await handleCallback(config, query, pending);
      const profile = await deps.ksm.call<Parameters<typeof finalizeSession>[0]['session']>('/api/users/me', {
        authenticated: false,
        headers: { Authorization: `Bearer ${tokens.accessToken}`, 'X-Tenant-Id': tokens.tenantId },
      });
      const claims = JSON.parse(Buffer.from(tokens.accessToken.split('.')[1] ?? '', 'base64url').toString('utf8')) as {
        permissions?: string[];
      };
      if (!profile?.id || !Array.isArray(claims.permissions)) throw new Error('profil ou droits absents');

      const result = await finalizeSession(
        {
          selectedTenantId: tokens.tenantId,
          selectedOrganizationId: tokens.organizationId,
          selectedAgencyId: tokens.agencyId,
          session: {
            ...profile,
            accessToken: tokens.accessToken,
            refreshToken: tokens.refreshToken ?? undefined,
            expiresInSeconds: tokens.expiresIn,
            authorities: claims.permissions,
          },
        },
        deps,
        { origin: 'login' },
      );
      const code = generateOpaqueToken();
      await deps.store.saveOnce(`code:${code}`, JSON.stringify({ secretHash: attempt.secretHash, result }), 60);
      return back(reply, attempt.appRedirect, { code });
    } catch (error) {
      request.log.warn({ cause: error instanceof Error ? error.message : String(error) }, 'sso_callback_failed');
      return back(reply, attempt.appRedirect, { error: 'sso' });
    }
  });

  const exchangeSchema = z.object({ code: z.string().min(1), secret: z.string().min(1) });
  app.post('/api/auth/sso/exchange', async (request, reply) => {
    const parsed = exchangeSchema.safeParse(request.body);
    const raw = parsed.success ? await deps.store.takeOnce(`code:${parsed.data.code}`) : null;
    const stored = raw ? (JSON.parse(raw) as { secretHash: string; result: unknown }) : null;
    if (!parsed.success || !stored || stored.secretHash !== hashToken(parsed.data.secret)) {
      return reply.status(401).send(apiFail(401, 'SSO_EXPIRED', 'Relancez la connexion.'));
    }
    return apiOk(stored.result);
  });

  // Déconnexion : adresse du portail à ouvrir, puis retour dans l'application.
  app.get('/api/auth/sso/logout-url', async (request) => {
    const config = ssoConfig(deps.env);
    const appRedirect = String((request.query as { appRedirect?: string }).appRedirect ?? '');
    if (!config || !isAppAddress(appRedirect)) return apiOk({ url: null });
    const returnTo = publicUrl(config, '/auth/signed-out');
    returnTo.searchParams.set('back', appRedirect);
    return apiOk({ url: logoutUrl(config, returnTo.toString()) });
  });

  app.get('/auth/signed-out', async (request, reply) => {
    const address = String((request.query as { back?: string }).back ?? '');
    return isAppAddress(address) ? reply.redirect(address) : reply.send('Vous êtes déconnecté.');
  });
}
