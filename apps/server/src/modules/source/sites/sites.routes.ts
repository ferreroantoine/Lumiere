import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { SiteStreams as SiteStreamsResponse, StreamingSiteTestResult } from '@lumiere/shared';
import { z } from 'zod';
import type { Container } from '../../../container';
import { BadRequestError, NotFoundError, errorMessage } from '../../../core/errors';
import { toRemoteFile } from '../../catalog/catalog.service';
import { displayTitle } from '../../catalog/presenters';
import type { TitleRow } from '../../catalog/titles.repository';
import { normalizeStreamingSites } from '../../settings/settings.service';
import { IdParams } from '../../shared-schemas';
import { needsImdb, type SiteTarget } from './site-url';

const StreamingSiteSchema = z.object({
  id: z.string().max(100),
  name: z.string().max(100),
  movieUrl: z.string().max(2000),
  seriesUrl: z.string().max(2000),
});

export function registerSiteRoutes(server: FastifyInstance, container: Container): void {
  const { siteStreams, metadata, availability, titles, tmdb, db, logger } = container;
  const app = server.withTypeProvider<ZodTypeProvider>();

  /** Titre cherché sur un site (identifiant IMDb demandé à TMDB si l'adresse en a besoin). */
  const targetFor = async (
    row: TitleRow,
    template: string,
    season: number | null,
    episode: number | null,
  ): Promise<SiteTarget> => {
    if (row.tmdb_id === null) throw new BadRequestError('Ce titre n’a pas d’identifiant TMDB.');
    let imdb = row.imdb_id;
    if (!imdb && needsImdb(template)) {
      try {
        const ids = await tmdb.externalIds(row.kind === 'movie' ? 'movie' : 'tv', row.tmdb_id);
        imdb = ids.imdb_id?.trim() || null;
        if (imdb) titles.setImdbId(row.id, imdb);
      } catch (error) {
        logger.debug({ err: errorMessage(error) }, 'Identifiant IMDb indisponible');
      }
    }
    return {
      kind: row.kind,
      tmdbId: row.tmdb_id,
      imdbId: imdb,
      title: displayTitle(row),
      originalTitle: row.original_title,
      year: row.year ?? (Number(row.release_date?.slice(0, 4)) || null),
      season: row.kind === 'series' ? season : null,
      episode: row.kind === 'series' ? episode : null,
    };
  };

  /** Flux d'un film (ou d'un épisode, `season` et `episode`) sur un site de streaming. */
  app.get(
    '/titles/:id/sites/:siteId',
    {
      schema: {
        params: IdParams.extend({ siteId: z.string().min(1).max(100) }),
        querystring: z.object({
          season: z.coerce.number().int().min(0).optional(),
          episode: z.coerce.number().int().min(0).optional(),
          refresh: z.enum(['0', '1']).optional(),
        }),
      },
    },
    async (request): Promise<SiteStreamsResponse> => {
      const site = siteStreams.site(request.params.siteId);
      if (!site) throw new NotFoundError('Site de streaming inconnu (retiré des paramètres ?).');
      const row = await metadata.ensureById(request.params.id);
      if (!row) throw new NotFoundError('Titre introuvable.');
      const { season = null, episode = null } = request.query;
      if (row.kind === 'series' && (season === null || episode === null)) {
        throw new BadRequestError('Précisez la saison et l’épisode.');
      }
      const template = row.kind === 'movie' ? site.movieUrl : site.seriesUrl;
      const target = await targetFor(row, template, season, episode);
      const result = await siteStreams.find(site, target, { force: request.query.refresh === '1' });
      const states = availability.forRemotePaths(result.streams.map((stream) => stream.path));
      const ref =
        row.kind === 'series' && season !== null && episode !== null
          ? { season, episode, episodeEnd: null }
          : undefined;
      return {
        pageUrl: result.pageUrl,
        notice: result.notice,
        files: result.streams.map((stream) =>
          toRemoteFile(
            { name: stream.fileName, path: stream.path, size: stream.size, label: stream.label },
            states.get(stream.path),
            ref,
          ),
        ),
      };
    },
  );

  /**
   * Essai d'un site (valeurs saisies, pas encore enregistrées) sur le film le plus populaire
   * du catalogue, ou le premier épisode de la série la plus populaire.
   */
  app.post(
    '/settings/test-streaming-site',
    { schema: { body: z.object({ site: StreamingSiteSchema }) } },
    async (request): Promise<StreamingSiteTestResult> => {
      let site;
      try {
        [site] = normalizeStreamingSites([request.body.site]);
      } catch (error) {
        return { ok: false, message: errorMessage(error), pageUrl: null };
      }
      if (!site) return { ok: false, message: 'Site invalide.', pageUrl: null };
      const kind = site.movieUrl ? 'movie' : 'series';
      const row = db
        .prepare(
          `SELECT * FROM titles WHERE kind = ? AND tmdb_id IS NOT NULL
           ORDER BY popularity IS NULL, popularity DESC LIMIT 1`,
        )
        .get(kind) as TitleRow | undefined;
      if (!row) {
        return {
          ok: false,
          message: 'Catalogue vide : ajoutez la clé TMDB pour avoir un titre à essayer.',
          pageUrl: null,
        };
      }
      const template = kind === 'movie' ? site.movieUrl : site.seriesUrl;
      const target = await targetFor(
        row,
        template,
        kind === 'series' ? 1 : null,
        kind === 'series' ? 1 : null,
      );
      const name = kind === 'movie' ? `« ${target.title} »` : `« ${target.title} », épisode 1×1,`;
      try {
        const result = await siteStreams.find(site, target, { force: true });
        if (result.streams.length === 0) {
          return {
            ok: false,
            message: `${name} : ${result.notice ?? 'aucun flux trouvé.'}`,
            pageUrl: result.pageUrl,
          };
        }
        const formats = [
          ...new Set(result.streams.map((stream) => (stream.format === 'hls' ? 'HLS' : 'MP4'))),
        ];
        return {
          ok: true,
          message: `${name} : ${result.streams.length} flux trouvé${result.streams.length > 1 ? 's' : ''} (${formats.join(', ')}).`,
          pageUrl: result.pageUrl,
        };
      } catch (error) {
        return { ok: false, message: `${name} : ${errorMessage(error)}`, pageUrl: null };
      }
    },
  );
}
