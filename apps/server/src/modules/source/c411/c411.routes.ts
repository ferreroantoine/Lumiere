import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { C411Releases, EnqueueResult, TorrentEngineStatus } from '@lumiere/shared';
import { z } from 'zod';
import type { Container } from '../../../container';
import { NotFoundError, ServiceUnavailableError } from '../../../core/errors';
import { displayTitle } from '../../catalog/presenters';
import type { TitleRow } from '../../catalog/titles.repository';
import { IdParams } from '../../shared-schemas';
import { parseScope, type C411Client, type C411Title } from './c411.client';

function c411Title(row: TitleRow): C411Title {
  return {
    kind: row.kind,
    tmdbId: row.tmdb_id,
    title: displayTitle(row),
    originalTitle: row.original_title,
    year: row.year ?? (Number(row.release_date?.slice(0, 4)) || null),
  };
}

function requireConfigured(c411: C411Client): void {
  if (!c411.configured) {
    throw new ServiceUnavailableError(
      'C411_NOT_CONFIGURED',
      'Ajoutez la clé d’API Torznab de votre compte c411 dans Paramètres → Sources.',
    );
  }
}

export function registerC411Routes(
  server: FastifyInstance,
  { c411, metadata, downloads, torrents }: Container,
): void {
  const app = server.withTypeProvider<ZodTypeProvider>();

  /** Releases d'un titre sur c411 (d'une saison pour une série), sans clé ni lien .torrent. */
  app.get(
    '/titles/:id/c411',
    {
      schema: {
        params: IdParams,
        querystring: z.object({ season: z.coerce.number().int().min(0).optional() }),
      },
    },
    async (request): Promise<C411Releases> => {
      requireConfigured(c411);
      const row = await metadata.ensureById(request.params.id);
      if (!row) throw new NotFoundError('Titre introuvable.');
      const releases = await c411.releases(c411Title(row), request.query.season ?? null);
      return { releases };
    },
  );

  /**
   * Téléchargement d'une release par Lumière : le serveur récupère le .torrent auprès de c411
   * (clé du compte) et le confie au moteur torrent. Rien ne passe par le site ni par le
   * navigateur.
   */
  app.post(
    '/titles/:id/c411/:hash/download',
    {
      schema: {
        params: IdParams.extend({
          hash: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i, 'Empreinte invalide'),
        }),
        body: z.object({ season: z.number().int().min(0).nullable().optional() }).optional(),
      },
    },
    async (request, reply): Promise<EnqueueResult> => {
      requireConfigured(c411);
      const engine = await torrents.status();
      if (!engine.available) {
        throw new ServiceUnavailableError('TORRENT_ENGINE_UNAVAILABLE', engine.message);
      }
      const row = await metadata.ensureById(request.params.id);
      if (!row) throw new NotFoundError('Titre introuvable.');
      const skipped = downloads.torrentSkipReason('c411', request.params.hash);
      if (skipped) {
        return reply
          .code(200)
          .send({ created: [], skipped: [{ path: request.params.hash, reason: skipped }] });
      }
      const season = row.kind === 'series' ? (request.body?.season ?? null) : null;
      const { data, meta } = await c411.torrentFile(request.params.hash, c411Title(row), season);
      const scope = parseScope(meta.name, row.kind);
      const result = await downloads.enqueueTorrent({
        source: 'c411',
        titleId: row.id,
        name: meta.name,
        torrentFile: data,
        meta,
        scope: scope.scope,
        season: scope.season ?? season,
        episode: scope.episodes ? Number.parseInt(scope.episodes, 10) || null : null,
      });
      return reply.code(201).send(result);
    },
  );

  /** Moteur torrent : qBittorrent lancé par Lumière, ou celui des paramètres. */
  app.get('/torrents/status', async (): Promise<TorrentEngineStatus> => torrents.status());
}
