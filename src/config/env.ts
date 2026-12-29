import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  CORS_ALLOWED_ORIGINS: z.string().default('*'),
  KSM_BASE_URL: z.string().url().default('http://127.0.0.1:8080'),
  KSM_CLIENT_ID: z.string().min(1),
  KSM_API_KEY: z.string().min(1),
  REDIS_HOST: z.string().min(1).default('127.0.0.1'),
  REDIS_PORT: z.coerce.number().int().min(1).max(65535).default(6379),
  REDIS_PASSWORD: z.string().optional(),
  SESSION_SECRET: z.string().min(32),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(86400).default(900),
  REFRESH_TOKEN_TTL_SECONDS: z.coerce.number().int().min(300).max(2592000).default(1209600),
  // Connexion par le portail Yowyob : les deux ou aucune.
  YOWAUTH_URL: z.string().url().optional(),
  YOWAUTH_REDIRECT_URI: z.string().url().optional(),
  // Essais avec Expo Go uniquement : accepte le retour vers une adresse exp://, même en production.
  SSO_ALLOW_EXPO_GO: z.enum(['true', 'false']).default('false'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

export type BffEnv = z.infer<typeof envSchema>;

const PORTAL = { url: 'https://auth-dev.yowyob.com', redirect: 'https://hrm.yowyob.com/hrm-api/auth/callback' };

export function parseBffEnv(raw: Record<string, string | undefined>): BffEnv {
  // Les noms KERNEL_* de la plateforme priment ; KSM_* reste lu (le .env du serveur les utilise).
  // L'identifiant et la cle forment une paire : ils viennent toujours du meme jeu de noms.
  const platformKey = Boolean(raw.KERNEL_API_KEY);
  const production = raw.NODE_ENV === 'production';
  const parsed = envSchema.safeParse({
    NODE_ENV: raw.NODE_ENV || undefined,
    HOST: raw.HOST || undefined,
    PORT: raw.PORT || undefined,
    CORS_ALLOWED_ORIGINS: raw.CORS_ALLOWED_ORIGINS || undefined,
    KSM_BASE_URL: raw.KERNEL_BASE_URL || raw.KSM_BASE_URL || undefined,
    KSM_CLIENT_ID: platformKey ? raw.KERNEL_CLIENT_ID : raw.KSM_CLIENT_ID,
    KSM_API_KEY: platformKey ? raw.KERNEL_API_KEY : raw.KSM_API_KEY,
    REDIS_HOST: raw.REDIS_HOST || undefined,
    REDIS_PORT: raw.REDIS_PORT || undefined,
    REDIS_PASSWORD: raw.REDIS_PASSWORD || undefined,
    SESSION_SECRET: raw.SESSION_SECRET,
    ACCESS_TOKEN_TTL_SECONDS: raw.ACCESS_TOKEN_TTL_SECONDS || undefined,
    REFRESH_TOKEN_TTL_SECONDS: raw.REFRESH_TOKEN_TTL_SECONDS || undefined,
    // A production server must offer the portal even when its .env says nothing or leaves them empty.
    YOWAUTH_URL: raw.YOWAUTH_URL || (production ? PORTAL.url : undefined),
    YOWAUTH_REDIRECT_URI: raw.YOWAUTH_REDIRECT_URI || (production ? PORTAL.redirect : undefined),
    SSO_ALLOW_EXPO_GO: raw.SSO_ALLOW_EXPO_GO || undefined,
    LOG_LEVEL: raw.LOG_LEVEL || undefined,
  });
  if (!parsed.success) {
    throw new Error(
      `Invalid mobile-bff configuration: ${JSON.stringify(parsed.error.flatten().fieldErrors)}`,
    );
  }
  return parsed.data;
}
