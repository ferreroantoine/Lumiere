import { createHash } from 'node:crypto';
import { NotFoundError, UpstreamError } from '../../../core/errors';
import type { Logger } from '../../../core/logger';
import { nodeRequest } from '../node-http';
import type { SourceRelay } from '../source-relay';
import type { LinkSource } from '../source-client';
import { USER_AGENT, type SourceResponse } from '../transport';
import { isPlaylist, rewritePlaylist, type HlsResource } from './hls';

interface RelayTarget {
  /** Chemin du flux dans Lumière (lien, Referer). */
  path: string;
  /** Adresse d'une ressource de la playlist ; null pour la playlist principale (lien du flux). */
  url: string | null;
  resource: HlsResource;
}

export interface RelayedResource {
  status: number;
  contentType: string;
  /** Playlist réécrite, ou corps de la ressource relayée telle quelle. */
  body: string | ReadableStream<Uint8Array> | null;
  contentLength: number | null;
}

const REFUSED = [401, 403, 404, 410];
/** Ressources gardées en mémoire au plus (un film en compte quelques milliers). */
const MAX_TARGETS = 200_000;
const TIMEOUT_MS = 30_000;

function extensionFor(url: string, resource: HlsResource, fmp4: boolean): string {
  if (resource === 'playlist') return 'm3u8';
  if (resource === 'key') return 'key';
  if (resource === 'init') return 'mp4';
  if (fmp4) return 'mp4';
  let pathname = '';
  try {
    pathname = new URL(url).pathname.toLowerCase();
  } catch {
    // Extension par défaut.
  }
  if (/\.(aac|mp3|ac3|eac3)$/.test(pathname)) return pathname.split('.').pop() as string;
  if (/\.(m4s|mp4|m4a|m4v|cmfv|cmfa)$/.test(pathname)) return 'mp4';
  // Segments MPEG-TS, y compris ceux déguisés en images (.jpg, .png…) par certains hébergeurs.
  return 'ts';
}

/**
 * Relais HLS pour ffmpeg et ffprobe : la playlist d'un flux de site est demandée avec les
 * en-têtes attendus par son hébergeur (Referer de la page du lecteur), puis réécrite pour que
 * chaque ressource (variante, piste audio, segment, clé) passe aussi par le relais. Les
 * adresses relayées finissent par une extension que ffmpeg accepte (.m3u8, .ts, .mp4…), et ne
 * portent aucun paramètre : le jeton du relais fait partie du chemin.
 */
export class HlsRelay {
  private readonly targets = new Map<string, RelayTarget>();

  constructor(
    private readonly relay: SourceRelay,
    private readonly links: LinkSource,
    private readonly logger: Logger,
  ) {}

  /** Adresse locale de la playlist d'un flux (entrée de ffmpeg). */
  entryUrl(path: string): string {
    return this.register({ path, url: null, resource: 'playlist' }, false);
  }

  private register(target: RelayTarget, fmp4: boolean): string {
    const id = createHash('sha1')
      .update(`${target.path}\n${target.url ?? ''}\n${target.resource}`)
      .digest('hex')
      .slice(0, 24);
    if (!this.targets.has(id)) {
      if (this.targets.size >= MAX_TARGETS) {
        // Les plus anciennes d'abord (ordre d'insertion de la Map).
        for (const key of [...this.targets.keys()].slice(0, MAX_TARGETS / 4)) {
          this.targets.delete(key);
        }
      }
      this.targets.set(id, target);
    }
    return this.relay.hlsUrl(`${id}.${extensionFor(target.url ?? '', target.resource, fmp4)}`);
  }

  /** Ressource relayée (`<id>.<extension>`). */
  async serve(file: string, signal: AbortSignal): Promise<RelayedResource> {
    const id = file.replace(/\.[a-z0-9]+$/i, '');
    const target = this.targets.get(id);
    if (!target) throw new NotFoundError('Ressource HLS inconnue (relais redémarré ?).');
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]);
    let [link] = await this.links.links(target.path);
    if (!link) throw new UpstreamError('Aucun lien pour ce flux.');
    let response = await this.fetch(target.url ?? link.url, link.headers, timeout);
    if (target.url === null && REFUSED.includes(response.status)) {
      // Lien de la playlist expiré : redemandé au site.
      await response.body?.cancel().catch(() => undefined);
      [link] = await this.links.links(target.path, { refresh: true });
      if (!link) throw new UpstreamError('Aucun lien pour ce flux.');
      response = await this.fetch(link.url, link.headers, timeout);
    }
    if (target.resource !== 'playlist' || response.status >= 400) {
      return {
        status: response.status,
        contentType: response.headers.get('content-type') ?? 'application/octet-stream',
        body: response.body,
        contentLength:
          response.status === 200 ? Number(response.headers.get('content-length')) || null : null,
      };
    }
    const text = await response.text();
    if (!isPlaylist(text)) {
      throw new UpstreamError('Le flux ne renvoie plus de playlist HLS (lien expiré ?).');
    }
    const fmp4 = text.includes('#EXT-X-MAP');
    const rewritten = rewritePlaylist(
      text,
      response.url || (target.url ?? link.url),
      (url, resource) => this.register({ path: target.path, url, resource }, fmp4),
    );
    this.logger.debug({ path: target.path, resource: target.resource }, 'Playlist HLS relayée');
    return {
      status: 200,
      contentType: 'application/vnd.apple.mpegurl',
      body: rewritten,
      contentLength: null,
    };
  }

  private fetch(
    url: string,
    headers: Record<string, string>,
    signal: AbortSignal,
  ): Promise<SourceResponse> {
    return nodeRequest(url, {
      headers: {
        'user-agent': USER_AGENT,
        accept: '*/*',
        'accept-encoding': 'identity',
        ...headers,
      },
      signal,
    });
  }
}
