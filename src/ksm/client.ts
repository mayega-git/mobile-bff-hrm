import { randomUUID } from 'node:crypto';

import type { BffEnv } from '../config/env.js';
import { BffHttpError } from '../lib/errors.js';

export type KsmSessionContext = {
  ksmAccessToken: string;
  user: {
    userId: string;
    actorId: string;
    tenantId: string;
    email: string;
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
};

export type KsmCallOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  body?: unknown;
  authenticated?: boolean;
  organizationId?: string | null;
  agencyId?: string | null;
  headers?: Record<string, string>;
  idempotencyKey?: string;
  raw?: boolean;
};

export class KsmClient {
  private readonly env: BffEnv;
  private readonly fetchImpl: typeof fetch;

  constructor(env: BffEnv, fetchImpl: typeof fetch = globalThis.fetch) {
    this.env = env;
    this.fetchImpl = fetchImpl;
  }

  async call<T>(
    path: string,
    options: KsmCallOptions = {},
    session?: KsmSessionContext | null,
  ): Promise<T> {
    const requestId = randomUUID();
    const method = options.method ?? 'GET';
    const baseUrl = this.env.KSM_BASE_URL.replace(/\/+$/, '');
    const cleanPath = path.startsWith('/') ? path : `/${path}`;
    const url = `${baseUrl}${cleanPath}`;

    const headers: Record<string, string> = {
      // A binary answer (PDF, uploaded file) is not negotiable as JSON: KSM would reply 406.
      Accept: options.raw ? '*/*' : 'application/json',
      'X-Client-Id': this.env.KSM_CLIENT_ID,
      'X-Api-Key': this.env.KSM_API_KEY,
      'X-Request-Id': requestId,
      ...(options.headers ?? {}),
    };

    const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
    if (options.body !== undefined && !isFormData && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }

    if (method !== 'GET' && options.idempotencyKey && !headers['Idempotency-Key']) {
      headers['Idempotency-Key'] = options.idempotencyKey;
    }

    const authenticated = options.authenticated ?? true;
    if (authenticated && session) {
      headers.Authorization = `Bearer ${session.ksmAccessToken}`;
      headers['X-Tenant-Id'] = session.workspace?.tenantId ?? session.user.tenantId;
      const orgId = options.organizationId ?? session.workspace?.organizationId;
      if (orgId) headers['X-Organization-Id'] = orgId;
      const agencyId = options.agencyId ?? session.workspace?.agencyId;
      if (agencyId) headers['X-Agency-Id'] = agencyId;
    }

    const init: RequestInit = { method, headers };
    if (options.body !== undefined) {
      init.body = isFormData
        ? (options.body as FormData)
        : typeof options.body === 'string'
          ? options.body
          : JSON.stringify(options.body);
    }

    let res: Response;
    try {
      res = await this.fetchImpl(url, init);
    } catch {
      // Network failure before any answer (server down, port filtered by the local network).
      throw new BffHttpError({
        status: 502,
        errorCode: 'UPSTREAM_UNREACHABLE',
        message: 'Le service est momentanément indisponible. Réessayez dans un instant.',
      });
    }
    if (options.raw) {
      return res as unknown as T;
    }

    const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok) {
      const code =
        (typeof payload?.errorCode === 'string' && payload.errorCode) ||
        (typeof payload?.code === 'string' && payload.code) ||
        `HTTP_${res.status}`;
      const message =
        (typeof payload?.message === 'string' && payload.message) ||
        'Une erreur inattendue est survenue. Réessayez ou contactez le support.';
      throw new BffHttpError({
        status: res.status,
        errorCode: code,
        message,
        details: payload ?? undefined,
      });
    }

    if (payload && typeof payload === 'object' && 'data' in payload) {
      return payload.data as T;
    }
    return payload as T;
  }
}
