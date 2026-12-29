/**
 * Faux site de streaming pour la démonstration hors ligne des sites de streaming : la page
 * d'un film ou d'un épisode intègre un lecteur par vidéo (iframe d'un « hébergeur »), dont la
 * page contient la balise <video>. Lumière lit ces pages, trouve les vidéos et les propose à
 * regarder ou à télécharger. Comme chez les vrais hébergeurs, une vidéo n'est servie qu'avec
 * la page de son lecteur comme Referer.
 *
 *   GET /streaming-demo/film/<tmdb>                  page d'un film
 *   GET /streaming-demo/serie/<tmdb>/<saison>/<ép.>  page d'un épisode
 *   GET /streaming-demo/lecteur/<id>                 lecteur (iframe)
 *   GET /streaming-demo/video/<id>/<fichier>         la vidéo (Range)
 *
 * Paramètres → Sources → Sites de streaming :
 *   films  : http://127.0.0.1:8585/streaming-demo/film/{tmdb}
 *   séries : http://127.0.0.1:8585/streaming-demo/serie/{tmdb}/{saison}/{episode}
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { formatSize, walk } from './fake-stremio';
import { DEMO_TITLES } from './fake-tmdb';

const VIDEO = /\.(mkv|mp4|webm)$/i;
const MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
};

interface StreamingFile {
  id: string;
  file: string;
  tmdbId: number;
  season: number | null;
  episode: number | null;
}

function page(response: http.ServerResponse, title: string, body: string): void {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  response.end(
    `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`,
  );
}

export class FakeStreaming {
  private readonly files: StreamingFile[];

  constructor(root: string) {
    this.files = DEMO_TITLES.flatMap((title) => {
      if (!title.folder) return [];
      const section = title.kind === 'movie' ? 'movies' : 'tvs';
      return walk(path.join(root, section, title.folder))
        .filter((file) => VIDEO.test(file))
        .map((file) => {
          const code = /S(\d{1,2})E(\d{1,3})/i.exec(path.basename(file));
          return {
            id: createHash('sha1').update(path.relative(root, file)).digest('hex').slice(0, 12),
            file,
            tmdbId: title.id,
            season: code ? Number(code[1]) : null,
            episode: code ? Number(code[2]) : null,
          };
        });
    });
  }

  /**
   * true si la réponse est envoyée, le chemin d'une vidéo à servir, ou false si la route
   * n'est pas concernée.
   */
  handle(url: URL, request: http.IncomingMessage, response: http.ServerResponse): boolean | string {
    if (!url.pathname.startsWith('/streaming-demo/')) return false;
    const movie = /^\/streaming-demo\/film\/(\d+)$/.exec(url.pathname);
    const episode = /^\/streaming-demo\/serie\/(\d+)\/(\d+)\/(\d+)$/.exec(url.pathname);
    if (movie || episode) {
      const tmdbId = Number((movie ?? episode)?.[1]);
      const found = this.files.filter(
        (item) =>
          item.tmdbId === tmdbId &&
          (!episode || (item.season === Number(episode[2]) && item.episode === Number(episode[3]))),
      );
      const title = DEMO_TITLES.find((item) => item.id === tmdbId)?.title ?? 'Titre inconnu';
      page(
        response,
        title,
        found.length === 0
          ? `<h1>${title}</h1><p>Aucune vidéo pour ce titre.</p>`
          : `<h1>${title}</h1>${found
              .map(
                (item, index) =>
                  `<h2>Lecteur ${index + 1}</h2><iframe src="/streaming-demo/lecteur/${item.id}" width="640" height="360" allowfullscreen></iframe>`,
              )
              .join('')}`,
      );
      return true;
    }
    const player = /^\/streaming-demo\/lecteur\/([a-f0-9]+)$/.exec(url.pathname);
    const playerFile = player && this.files.find((item) => item.id === player[1]);
    if (playerFile) {
      const name = encodeURIComponent(path.basename(playerFile.file));
      const type = MIME[path.extname(playerFile.file).toLowerCase()] ?? 'video/mp4';
      page(
        response,
        'Lecteur',
        `<video controls width="100%"><source src="/streaming-demo/video/${playerFile.id}/${name}" type="${type}"></video><p>${formatSize(fs.statSync(playerFile.file).size)}</p>`,
      );
      return true;
    }
    const video = /^\/streaming-demo\/video\/([a-f0-9]+)\//.exec(url.pathname);
    const videoFile = video && this.files.find((item) => item.id === video[1]);
    if (videoFile) {
      // Comme un hébergeur : la vidéo n'est servie qu'à la page de son lecteur.
      if (!(request.headers.referer ?? '').includes(`/streaming-demo/lecteur/${videoFile.id}`)) {
        response.writeHead(403, { 'content-type': 'text/plain' }).end('Lecture hors du lecteur');
        return true;
      }
      return videoFile.file;
    }
    response.writeHead(404, { 'content-type': 'text/plain' }).end('Not Found');
    return true;
  }
}
