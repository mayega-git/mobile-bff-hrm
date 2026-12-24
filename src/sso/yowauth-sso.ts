/**
 * Client SSO Yowyob — à copier dans le serveur (BFF) de chaque front. Node 18+, aucune dépendance.
 *
 * Contrat complet : docs/SSO-CONTRAT.md. Ce module ne s'exécute QUE côté serveur : il manipule la
 * clé du front (clientSecret) et le vérificateur PKCE, qui ne doivent jamais atteindre le navigateur.
 *
 * Parcours :
 *   1. startLogin()      → URL du portail + {state, verifier} à garder dans un cookie HttpOnly ;
 *   2. le portail renvoie le navigateur sur redirectUri?code=…&state=… ;
 *   3. handleCallback()  → vérifie state, échange le code → jetons du noyau ;
 *   4. logoutUrl()       → à la déconnexion, après avoir fermé la session locale.
 *
 * Changer d'organisation ou d'agence (personnes qui travaillent dans plusieurs), sans mot de passe :
 *   - en un clic dans l'application : listWorkContexts() puis switchWorkContext() (côté serveur,
 *     avec le jeton de l'utilisateur) → nouveaux jetons, à substituer à la session locale ;
 *   - ou par le portail : startLogin(config, { prompt: "select_account" }) → écran de choix.
 * Le noyau ne propose et n'accepte que les organisations qui OUVRENT l'application (abonnées à son
 * service d'accès) et les agences de la personne.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export type YowAuthSsoConfig = {
  /** Portail d'authentification, ex. https://auth-dev.yowyob.com (variable d'environnement). */
  portalUrl: string;
  /** Noyau, ex. http://kernel-core-kernel-layer-1:8080 ou https://kernel-core-dev.yowyob.com. */
  kernelUrl: string;
  /** Identifiant et clé de l'application cliente du front (jamais exposés au navigateur). */
  clientId: string;
  clientSecret: string;
  /** Adresse de retour DÉCLARÉE au noyau pour ce client, ex. https://stockman-dev.yowyob.com/auth/callback. */
  redirectUri: string;
};

export type PendingLogin = {
  /** À comparer au `state` du retour (anti-falsification de requête). */
  state: string;
  /** Vérificateur PKCE : reste sur le serveur, envoyé seulement à l'échange. */
  verifier: string;
};

export type SsoTokens = {
  accessToken: string;
  expiresIn: number;
  refreshToken: string | null;
  refreshExpiresIn: number | null;
  tenantId: string;
  organizationId: string | null;
  /** Agence de la session (null : toute l'organisation). */
  agencyId: string | null;
  userId: string;
};

export class SsoError extends Error {
  readonly code: string;
  readonly status?: number;

  constructor(code: string, message: string, status?: number) {
    super(message);
    this.name = "SsoError";
    this.code = code;
    this.status = status;
  }
}

const base64url = (bytes: Buffer) => bytes.toString("base64url");

/** Étape 1 : URL vers laquelle rediriger le navigateur (boutons « Connexion » et « Créer un compte »). */
export function startLogin(
  config: YowAuthSsoConfig,
  options: {
    prompt?: "login" | "create" | "select_account";
    /** Ouvrir directement cette organisation / agence si la personne y a accès (sinon : choix). */
    organizationId?: string;
    agencyId?: string;
  } = {},
): { url: string; pending: PendingLogin } {
  const verifier = base64url(randomBytes(32)); // 43 caractères, RFC 7636 §4.1
  const challenge = base64url(createHash("sha256").update(verifier, "ascii").digest());
  const state = base64url(randomBytes(24));
  const url = new URL("/authorize", config.portalUrl);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("scope", "openid");
  if (options.prompt) url.searchParams.set("prompt", options.prompt);
  if (options.organizationId) url.searchParams.set("organization_id", options.organizationId);
  if (options.agencyId) url.searchParams.set("agency_id", options.agencyId);
  return { url: url.toString(), pending: { state, verifier } };
}

/** Étape 3 : à appeler sur la route de redirectUri, avec les paramètres reçus et le cookie de l'étape 1. */
export async function handleCallback(
  config: YowAuthSsoConfig,
  params: URLSearchParams,
  pending: PendingLogin | null,
): Promise<SsoTokens> {
  const code = params.get("code");
  const state = params.get("state");
  if (!pending) throw new SsoError("login_expired", "Aucune connexion en cours : recommencez.");
  if (!code || !state || !sameText(state, pending.state)) {
    throw new SsoError("invalid_state", "Retour de connexion invalide : recommencez.");
  }
  const response = await fetch(new URL("/oauth2/token", config.kernelUrl), {
    method: "POST",
    // client_secret_post : identifiant et clé dans le corps. Le noyau ne décode pas l'encodage
    // URL du Basic : une clé contenant « + », « / » ou « = » y échouerait.
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      grant_type: "authorization_code",
      code,
      redirect_uri: config.redirectUri,
      code_verifier: pending.verifier,
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new SsoError(String(body.error ?? "token_error"),
      "La connexion n'a pas pu être finalisée : recommencez.", response.status);
  }
  return {
    accessToken: String(body.access_token),
    expiresIn: Number(body.expires_in ?? 0),
    refreshToken: typeof body.refresh_token === "string" ? body.refresh_token : null,
    refreshExpiresIn: typeof body.refresh_expires_in === "number" ? body.refresh_expires_in : null,
    tenantId: String(body.tenant_id),
    organizationId: typeof body.organization_id === "string" ? body.organization_id : null,
    agencyId: typeof body.agency_id === "string" ? body.agency_id : null,
    userId: String(body.user_id),
  };
}

/** Étape 4 : après avoir détruit la session du front, renvoyer le navigateur ici. */
export function logoutUrl(config: YowAuthSsoConfig, returnTo?: string): string {
  const url = new URL("/logout", config.portalUrl);
  if (returnTo) url.searchParams.set("post_logout_redirect_uri", returnTo);
  return url.toString();
}

export type WorkContext = {
  tenantId: string;
  organizationId: string | null;
  organizationName: string | null;
  organizationCode: string | null;
  /** Peut ouvrir sa session sur toute l'organisation ; sinon choisir l'une de `agencies`. */
  organizationWide: boolean;
  agencies: Array<{ agencyId: string; code: string | null; name: string | null; headquarter: boolean }>;
  /** Ouvre CETTE application (organisation abonnée) ; sinon `reason` dit pourquoi. */
  eligible: boolean;
  reason: string | null;
  current: boolean;
};

export type SwitchedSession =
  | (Omit<SsoTokens, "userId"> & { mfaRequired: false })
  | { mfaRequired: true; mfaToken: string };

/** Organisations et agences de l'utilisateur, marquées selon qu'elles ouvrent cette application. */
export async function listWorkContexts(config: YowAuthSsoConfig, accessToken: string): Promise<WorkContext[]> {
  const response = await fetch(new URL("/api/auth/me/contexts", config.kernelUrl), {
    headers: kernelHeaders(config, accessToken),
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await response.json().catch(() => ({}))) as { data?: { contexts?: WorkContext[] }; errorCode?: string };
  if (!response.ok) {
    throw new SsoError(body.errorCode ?? "contexts_error", "Impossible de lister vos organisations.", response.status);
  }
  return body.data?.contexts ?? [];
}

/**
 * Change d'organisation ou d'agence avec la session en cours, sans mot de passe. Refusé (403) si
 * le choix n'appartient pas à l'utilisateur ou n'ouvre pas cette application. Si le contexte visé
 * exige un second facteur que la session n'a pas prouvé : `mfaRequired` (renvoyer alors
 * l'utilisateur vers startLogin(config, { prompt: "select_account" }), le portail le demandera).
 */
export async function switchWorkContext(
  config: YowAuthSsoConfig,
  accessToken: string,
  choice: { tenantId: string; organizationId: string | null; agencyId?: string | null },
): Promise<SwitchedSession> {
  const response = await fetch(new URL("/api/auth/switch-context", config.kernelUrl), {
    method: "POST",
    headers: { ...kernelHeaders(config, accessToken), "Content-Type": "application/json" },
    body: JSON.stringify({ tenantId: choice.tenantId, organizationId: choice.organizationId, agencyId: choice.agencyId ?? null }),
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await response.json().catch(() => ({}))) as {
    data?: {
      nextStep?: string;
      mfaToken?: string;
      selectedTenantId?: string;
      selectedOrganizationId?: string | null;
      selectedAgencyId?: string | null;
      session?: { accessToken?: string; expiresInSeconds?: number; refreshToken?: string | null; refreshExpiresInSeconds?: number | null };
    };
    message?: string;
    errorCode?: string;
  };
  if (!response.ok) {
    throw new SsoError(body.errorCode ?? "switch_error",
      response.status === 403 ? (body.message ?? "Organisation ou agence non accessible.") : "Changement impossible.",
      response.status);
  }
  const data = body.data ?? {};
  if (data.nextStep === "CONFIRM_MFA") return { mfaRequired: true, mfaToken: String(data.mfaToken) };
  return {
    mfaRequired: false,
    accessToken: String(data.session?.accessToken),
    expiresIn: Number(data.session?.expiresInSeconds ?? 0),
    refreshToken: data.session?.refreshToken ?? null,
    refreshExpiresIn: data.session?.refreshExpiresInSeconds ?? null,
    tenantId: String(data.selectedTenantId),
    organizationId: data.selectedOrganizationId ?? null,
    agencyId: data.selectedAgencyId ?? null,
  };
}

function kernelHeaders(config: YowAuthSsoConfig, accessToken: string): Record<string, string> {
  return {
    Authorization: `Bearer ${accessToken}`,
    "X-Client-Id": config.clientId,
    "X-Api-Key": config.clientSecret,
  };
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
