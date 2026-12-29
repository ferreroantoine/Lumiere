import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Container } from '../../container';
import { AppError } from '../../core/errors';
import { proxyRemoteFile } from '../playback/streaming';
import { normalizeRemotePath } from './remote-path';

/** Relais interne réservé à ffmpeg/ffprobe (voir SourceRelay). */
export function registerSourceRoutes(server: FastifyInstance, container: Container): void {
  const { relay, source, hlsRelay } = container;
  const app = server.withTypeProvider<ZodTypeProvider>();

  app.route({
    method: ['GET', 'HEAD'],
    url: '/internal/source',
    schema: {
      querystring: z.object({
        path: z.string().min(1).max(4000),
        token: z.string().max(200),
      }),
    },
    handler: async (request, reply) => {
      if (!relay.isValidToken(request.query.token)) {
        throw new AppError(403, 'FORBIDDEN', 'Accès réservé au serveur.');
      }
      const remotePath = normalizeRemotePath(request.query.path);
      return proxyRemoteFile(request, reply, source, remotePath, 'application/octet-stream');
    },
  });

  /** Relais HLS des flux de sites (playlists réécrites, segments), réservé à ffmpeg. */
  app.get(
    '/internal/hls/:token/:file',
    {
      schema: {
        params: z.object({
          token: z.string().max(200),
          file: z.string().regex(/^[a-f0-9]{24}\.[a-z0-9]{1,5}$/),
        }),
      },
    },
    async (request, reply) => {
      if (!relay.isValidToken(request.params.token)) {
        throw new AppError(403, 'FORBIDDEN', 'Accès réservé au serveur.');
      }
      const controller = new AbortController();
      reply.raw.on('close', () => controller.abort());
      const resource = await hlsRelay.serve(request.params.file, controller.signal);
      reply.code(resource.status).header('content-type', resource.contentType);
      if (resource.contentLength !== null) reply.header('content-length', resource.contentLength);
      if (resource.body === null || typeof resource.body === 'string') {
        return reply.send(resource.body ?? '');
      }
      return reply.send(
        Readable.fromWeb(resource.body as unknown as NodeReadableStream<Uint8Array>),
      );
    },
  );
}
