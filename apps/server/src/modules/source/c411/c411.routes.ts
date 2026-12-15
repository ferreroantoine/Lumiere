import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { C411Releases } from '@lumiere/shared';
import { z } from 'zod';
import type { Container } from '../../../container';
import { NotFoundError, ServiceUnavailableError } from '../../../core/errors';
import { displayTitle } from '../../catalog/presenters';
import { IdParams } from '../../shared-schemas';

export function registerC411Routes(server: FastifyInstance, { c411, metadata }: Container): void {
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
      if (!c411.configured) {
        throw new ServiceUnavailableError(
          'C411_NOT_CONFIGURED',
          'Ajoutez la clé d’API Torznab de votre compte c411 dans Paramètres → Sources.',
        );
      }
      const row = await metadata.ensureById(request.params.id);
      if (!row) throw new NotFoundError('Titre introuvable.');
      const releases = await c411.releases(
        {
          kind: row.kind,
          tmdbId: row.tmdb_id,
          title: displayTitle(row),
          originalTitle: row.original_title,
          year: row.year ?? (Number(row.release_date?.slice(0, 4)) || null),
        },
        request.query.season ?? null,
      );
      return { releases };
    },
  );
}
