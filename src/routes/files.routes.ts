import type { FastifyInstance } from 'fastify';

import { authenticateRequest, type BffDeps } from '../auth/guards.js';
import { apiFail, apiOk } from '../lib/errors.js';

export function registerFilesRoutes(app: FastifyInstance, deps: BffDeps) {
  app.get('/api/files/:fileId', async (request, reply) => {
    const session = await authenticateRequest(request, reply, deps);
    if (!session) return;

    const { fileId } = request.params as { fileId: string };
    const upstream = await deps.ksm.call<Response>(
      `/api/files/${encodeURIComponent(fileId)}`,
      { method: 'GET', raw: true },
      session,
    );
    if (!upstream.ok) {
      return reply
        .status(upstream.status)
        .send(apiFail(upstream.status, 'FILE_FETCH_FAILED', `Upstream ${upstream.status}`));
    }

    const ct = upstream.headers.get('content-type');
    if (ct) reply.header('content-type', ct);
    const cd = upstream.headers.get('content-disposition');
    if (cd) reply.header('content-disposition', cd);
    const buffer = Buffer.from(await upstream.arrayBuffer());
    return reply.status(200).send(buffer);
  });

  app.post('/api/files/upload', async (request, reply) => {
    const session = await authenticateRequest(request, reply, deps);
    if (!session) return;

    const file = await request.file();
    if (!file) {
      return reply.status(400).send(apiFail(400, 'VALIDATION_ERROR', 'file is required'));
    }

    const bytes = await file.toBuffer();
    const formData = new FormData();
    formData.append(
      'file',
      new Blob([new Uint8Array(bytes)], { type: file.mimetype || 'application/octet-stream' }),
      file.filename || 'upload.bin',
    );

    const stored = await deps.ksm.call('/api/files/upload', { method: 'POST', body: formData }, session);
    return reply.status(201).send(apiOk(stored));
  });
}
