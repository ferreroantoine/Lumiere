import type { StreamingSite } from '@lumiere/shared';
import { InFlight } from '../../../core/async';
import { NotFoundError, errorMessage } from '../../../core/errors';
import type { Logger } from '../../../core/logger';
import type { Db, KeyValueCache } from '../../../infra/database/database';
import type { SettingsService } from '../../settings/settings.service';
import { nodeRequest } from '../node-http';
import type { AddonLink } from '../stremio/stremio-addon';
import { safeFileName } from '../stremio/virtual-path';
import {
  BrowserTransport,
  CookieJar,
  USER_AGENT,
  looksBlocked,
  type SourceResponse,
  type Transport,
} from '../transport';
import type { PageSniffer } from './headless-browser';
import { bestVariant, isPlaylist, parsePlaylist, qualityLabel } from './hls';
import { scrapeSite, type FetchedPage, type FoundStream, type PageFetcher } from './site-scraper';
import { parseSitePath, sitePath, type StreamFormat } from './site-path';
import { fillSiteUrl, targetsEpisode, type SiteTarget } from './site-url';

/** Flux vérifié, gardé en base sous son chemin. */
export interface SiteStream {
  path: string;
  fileName: string;
  format: StreamFormat;
  size: number | null;
  /** Durée (secondes) d'un flux HLS, sinon null. */
  duration: number | null;
  label: string;
}

export interface SiteSearch {
  /** Page d'où viennent les flux (ou première page ouverte), null sans adresse pour ce type. */
  pageUrl: string | null;
  streams: SiteStream[];
  notice: string | null;
}

interface StreamRow {
  path: string;
  site_id: string;
  url: string;
  referer: string | null;
  format: StreamFormat;
  size: number | null;
  duration: number | null;
  label: string;
  target: string;
  updated_at: number;
}

interface CachedSearch {
  pageUrl: string | null;
  paths: string[];
  notice: string | null;
}

/** Vérification d'un flux : format, taille ou durée, qualité. */
interface VerifiedStream {
  found: FoundStream;
  format: StreamFormat;
  size: number | null;
  duration: number | null;
  quality: string | null;
}

export interface SiteStreamsOptions {
  /** Lecture des pages (remplaçable dans les tests). */
  fetchPage?: PageFetcher;
  /** Imitation de Chrome, chargée au premier refus d'une page. */
  loadBrowser?: (cookies: CookieJar) => Promise<Transport | null>;
  /** Navigateur sans interface, dernier recours pour les lecteurs en JavaScript. */
  sniffPage?: PageSniffer | null;
  /** Flux ignorés en dessous de ces seuils (bandes-annonces, publicités). */
  minDurationSeconds?: number;
  minFileBytes?: number;
}

/** Recherche réussie : gardée un moment (les liens des hébergeurs expirent). */
const SEARCH_TTL_MS = 30 * 60_000;
/** Rien trouvé : nouvel essai possible rapidement. */
const EMPTY_TTL_MS = 3 * 60_000;
/** Au-delà, le lien d'un flux est redemandé au site avant d'être utilisé. */
const LINK_MAX_AGE_MS = 3 * 3600_000;
const PAGE_TIMEOUT_MS = 15_000;
const SEARCH_TIMEOUT_MS = 180_000;
const MAX_PAGE_BYTES = 3 * 1024 * 1024;
const MAX_PLAYLIST_BYTES = 2 * 1024 * 1024;
/** Flux vérifiés par recherche. */
const MAX_CANDIDATES = 12;
/** En dessous : publicité, bande-annonce ou aperçu, pas le film. */
const MIN_FILE_BYTES = 20 * 1024 * 1024;
const MIN_DURATION_S = 240;

/** Lit au plus `limit` octets du corps d'une réponse (le reste est abandonné). */
export async function readLimited(response: SourceResponse, limit: number): Promise<Buffer> {
  const body = response.body;
  if (!body) return Buffer.alloc(0);
  const reader = body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (total < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value));
      total += value.byteLength;
    }
  } finally {
    if (total >= limit) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  return Buffer.concat(chunks).subarray(0, limit);
}

/** En-têtes qu'attend l'hébergeur d'un flux : la page du lecteur comme Referer et Origin. */
export function streamHeaders(referer: string | null): Record<string, string> {
  if (!referer) return {};
  try {
    return { referer, origin: new URL(referer).origin };
  } catch {
    return {};
  }
}

function hostLabel(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'lecteur';
  }
}

/** « 1 h 52 », « 42 min ». */
function formatRuntime(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`;
}

function qualityFromUrl(url: string): string | null {
  const match = /(?:^|[^0-9])(2160|1080|720|576|480|360)p?(?:[^0-9]|$)/i.exec(url);
  return match ? `${match[1]}p` : null;
}

function qualityRank(quality: string | null): number {
  return Number.parseInt(quality ?? '', 10) || 0;
}

function looksLikeVideo(bytes: Buffer, contentType: string): boolean {
  if (/^video\//i.test(contentType)) return true;
  if (bytes.length >= 8 && bytes.subarray(4, 8).toString('latin1') === 'ftyp') return true;
  if (bytes.length >= 4 && bytes.readUInt32BE(0) === 0x1a45dfa3) return true; // Matroska/WebM
  return bytes.length > 0 && bytes[0] === 0x47 && /octet-stream|mp2t/i.test(contentType);
}

function totalSize(response: SourceResponse): number | null {
  const range = /\/(\d+)$/.exec(response.headers.get('content-range') ?? '');
  if (range) return Number(range[1]);
  if (response.status !== 200) return null;
  return Number(response.headers.get('content-length')) || null;
}

/**
 * Sites de streaming : Lumière ouvre la page d'un film ou d'un épisode, en extrait les flux
 * (site-scraper.ts), les vérifie un par un (format, taille, durée, qualité) et les garde en
 * base sous un chemin stable (site-path.ts). Le lien d'un flux est redemandé au site s'il
 * est refusé ou trop ancien.
 */
export class SiteStreams {
  private readonly cookies = new CookieJar();
  private browser: Promise<Transport | null> | null = null;
  private readonly searches = new InFlight<string, SiteSearch>();
  private readonly fetchPage: PageFetcher;
  private readonly loadBrowser: (cookies: CookieJar) => Promise<Transport | null>;
  private readonly minDuration: number;
  private readonly minFileBytes: number;
  private readonly sniffPage: PageSniffer | null;

  constructor(
    private readonly db: Db,
    private readonly settings: SettingsService,
    private readonly cache: KeyValueCache,
    private readonly logger: Logger,
    options: SiteStreamsOptions = {},
  ) {
    this.fetchPage = options.fetchPage ?? ((url, init) => this.fetchHtml(url, init));
    this.loadBrowser = options.loadBrowser ?? BrowserTransport.load;
    this.minDuration = options.minDurationSeconds ?? MIN_DURATION_S;
    this.minFileBytes = options.minFileBytes ?? MIN_FILE_BYTES;
    this.sniffPage = options.sniffPage ?? null;
  }

  site(id: string): StreamingSite | null {
    return this.settings.get().streamingSites.find((site) => site.id === id) ?? null;
  }

  /** Flux d'un film ou d'un épisode sur un site (recherche gardée un moment, sauf `force`). */
  async find(
    site: StreamingSite,
    target: SiteTarget,
    options: { force?: boolean } = {},
  ): Promise<SiteSearch> {
    const template = target.kind === 'movie' ? site.movieUrl : site.seriesUrl;
    if (!template.trim()) {
      return {
        pageUrl: null,
        streams: [],
        notice: `${site.name} n’a pas d’adresse pour les ${target.kind === 'movie' ? 'films' : 'séries'} (Paramètres → Sources).`,
      };
    }
    const key = this.cacheKey(site, target, template);
    if (!options.force) {
      const cached = this.cache.get<CachedSearch>(key);
      const streams = cached?.paths.map((path) => this.stored(path)) ?? [];
      if (cached && streams.every((stream) => stream !== null)) {
        return { pageUrl: cached.pageUrl, streams: streams as SiteStream[], notice: cached.notice };
      }
    }
    return this.searches.run(key, async () => {
      const result = await this.search(site, target, template);
      this.cache.set(
        key,
        {
          pageUrl: result.pageUrl,
          paths: result.streams.map((stream) => stream.path),
          notice: result.notice,
        } satisfies CachedSearch,
        result.streams.length > 0 ? SEARCH_TTL_MS : EMPTY_TTL_MS,
      );
      return result;
    });
  }

  /** Lien actuel d'un flux (redemandé au site s'il est refusé ou trop ancien). */
  async links(path: string, options: { refresh?: boolean } = {}): Promise<AddonLink[]> {
    let row = this.row(path);
    if (!row) throw new NotFoundError(`Flux inconnu : ${path}. Rouvrez la fiche du titre.`);
    if (options.refresh || Date.now() - row.updated_at > LINK_MAX_AGE_MS) {
      row = (await this.refresh(row)) ?? row;
    }
    const site = this.site(row.site_id);
    return [
      {
        url: row.url,
        headers: streamHeaders(row.referer),
        addon: site?.name ?? hostLabel(row.url),
      },
    ];
  }

  /** Durée connue d'un flux HLS (progression de son téléchargement). */
  duration(path: string): number | null {
    return this.row(path)?.duration ?? null;
  }

  private cacheKey(site: StreamingSite, target: SiteTarget, template: string): string {
    const episode = target.kind === 'series' ? `:${target.season ?? 0}x${target.episode ?? 0}` : '';
    return `site:${site.id}:${template}:${target.kind}:${target.tmdbId}${episode}`;
  }

  private row(path: string): StreamRow | undefined {
    return this.db.prepare('SELECT * FROM site_streams WHERE path = ?').get(path) as
      StreamRow | undefined;
  }

  private stored(path: string): SiteStream | null {
    const row = this.row(path);
    const ref = parseSitePath(path);
    if (!row || !ref) return null;
    return {
      path,
      fileName: ref.fileName,
      format: row.format,
      size: row.size,
      duration: row.duration,
      label: row.label,
    };
  }

  /** Nouvelle recherche pour le titre d'un flux : son lien actuel, s'il existe encore. */
  private async refresh(row: StreamRow): Promise<StreamRow | null> {
    const site = this.site(row.site_id);
    if (!site) throw new NotFoundError('Ce site de streaming n’est plus configuré.');
    const target = JSON.parse(row.target) as SiteTarget;
    try {
      await this.find(site, target, { force: true });
    } catch (error) {
      this.logger.debug({ err: errorMessage(error) }, 'Flux non renouvelé');
      return null;
    }
    return this.row(row.path) ?? null;
  }

  private async search(
    site: StreamingSite,
    target: SiteTarget,
    template: string,
  ): Promise<SiteSearch> {
    const pageUrl = fillSiteUrl(template, target);
    const signal = AbortSignal.timeout(SEARCH_TIMEOUT_MS);
    const scraped = await scrapeSite(pageUrl, target, this.fetchPage, {
      signal,
      sniff: this.sniffPage,
    });
    this.logger.debug(
      { site: site.name, page: scraped.pageUrl, found: scraped.streams.length },
      'Page du site lue',
    );
    if (scraped.blocked) {
      return {
        pageUrl,
        streams: [],
        notice: `${site.name} demande une vérification anti-robot que Lumière ne peut pas passer : ouvrez le site dans votre navigateur.`,
      };
    }
    if (scraped.streams.length === 0) {
      const what =
        target.kind === 'movie'
          ? 'ce film'
          : `l’épisode ${target.season ?? '?'}×${target.episode ?? '?'}`;
      const hint =
        target.kind === 'series' && !targetsEpisode(template)
          ? ' Ajoutez {saison} et {episode} à l’adresse des séries si le site les accepte.'
          : '';
      return {
        pageUrl: scraped.pageUrl,
        streams: [],
        notice:
          scraped.error ??
          `Aucun flux vidéo trouvé pour ${what} sur ${site.name} (lecteur chargé autrement, ou titre absent).${hint}${
            this.sniffPage
              ? ''
              : ' Lumière n’a pas de navigateur sans interface pour les lecteurs en JavaScript : installez Chromium (ou indiquez CHROMIUM_PATH).'
          }`,
      };
    }
    const candidates = scraped.streams.slice(0, MAX_CANDIDATES);
    const verified = (
      await Promise.all(candidates.map((found) => this.verify(found, signal)))
    ).filter((stream): stream is VerifiedStream => stream !== null);
    verified.sort((a, b) => qualityRank(b.quality) - qualityRank(a.quality));
    const streams = this.save(site, target, verified);
    return {
      pageUrl: scraped.pageUrl,
      streams,
      notice:
        streams.length === 0
          ? `Les lecteurs de ${site.name} ont été trouvés, mais leurs flux sont refusés ou ne sont pas des vidéos.`
          : null,
    };
  }

  /** Requête sur un flux, avec les en-têtes attendus par son hébergeur. */
  private request(url: string, referer: string | null, signal: AbortSignal) {
    return nodeRequest(url, {
      headers: {
        'user-agent': USER_AGENT,
        accept: '*/*',
        'accept-encoding': 'identity',
        ...streamHeaders(referer),
      },
      signal: AbortSignal.any([signal, AbortSignal.timeout(PAGE_TIMEOUT_MS)]),
    });
  }

  /** Le flux répond-il, et qu'est-ce que c'est (HLS, fichier vidéo) ? */
  private async verify(found: FoundStream, signal: AbortSignal): Promise<VerifiedStream | null> {
    try {
      const response = await this.request(found.url, found.referer, signal);
      if (response.status >= 400) {
        await response.body?.cancel().catch(() => undefined);
        return null;
      }
      const contentType = response.headers.get('content-type') ?? '';
      const head = await readLimited(
        response,
        found.hint === 'file' ? 64 * 1024 : MAX_PLAYLIST_BYTES,
      );
      const text = head.toString('utf8');
      if (isPlaylist(text)) return await this.verifyPlaylist(found, response.url, text, signal);
      if (!looksLikeVideo(head, contentType)) return null;
      const size = totalSize(response);
      if (size !== null && size < this.minFileBytes) return null;
      return { found, format: 'direct', size, duration: null, quality: qualityFromUrl(found.url) };
    } catch (error) {
      if (signal.aborted) return null;
      this.logger.debug({ url: found.url, err: errorMessage(error) }, 'Flux injoignable');
      return null;
    }
  }

  private async verifyPlaylist(
    found: FoundStream,
    url: string,
    text: string,
    signal: AbortSignal,
  ): Promise<VerifiedStream | null> {
    const playlist = parsePlaylist(text);
    let quality = qualityFromUrl(found.url);
    let duration: number | null;
    if (playlist.type === 'master') {
      const variant = bestVariant(playlist.variants);
      if (!variant) return null;
      quality = qualityLabel(variant.height) ?? quality;
      const response = await this.request(
        new URL(variant.uri, url).toString(),
        found.referer,
        signal,
      );
      if (response.status >= 400) {
        await response.body?.cancel().catch(() => undefined);
        return null;
      }
      const media = (await readLimited(response, MAX_PLAYLIST_BYTES)).toString('utf8');
      const parsed = isPlaylist(media) ? parsePlaylist(media) : null;
      duration = parsed?.type === 'media' ? parsed.duration : null;
    } else {
      duration = playlist.duration;
    }
    if (duration !== null && duration > 0 && duration < this.minDuration) return null;
    return { found, format: 'hls', size: null, duration: duration || null, quality };
  }

  /** Garde les flux vérifiés (chemin stable par hébergeur et qualité). */
  private save(site: StreamingSite, target: SiteTarget, verified: VerifiedStream[]): SiteStream[] {
    const base =
      target.kind === 'movie'
        ? `${target.title}${target.year ? ` (${target.year})` : ''}`
        : `${target.title} S${String(target.season ?? 0).padStart(2, '0')}E${String(target.episode ?? 0).padStart(2, '0')}`;
    const names = new Map<string, number>();
    const now = Date.now();
    const insert = this.db.prepare(
      `INSERT INTO site_streams (path, site_id, url, referer, format, size, duration, label, target, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (path) DO UPDATE SET url = excluded.url, referer = excluded.referer,
         size = excluded.size, duration = excluded.duration, label = excluded.label,
         target = excluded.target, updated_at = excluded.updated_at`,
    );
    return verified.map((stream) => {
      const host = hostLabel(stream.found.referer);
      const stem = [base, '-', host, stream.quality, stream.format === 'hls' ? 'HLS' : null]
        .filter(Boolean)
        .join(' ');
      const seen = (names.get(stem) ?? 0) + 1;
      names.set(stem, seen);
      const fileName = safeFileName(`${stem}${seen > 1 ? ` (${seen})` : ''}.mp4`);
      const path = sitePath({
        siteId: site.id,
        format: stream.format,
        kind: target.kind,
        tmdbId: target.tmdbId,
        season: target.kind === 'series' ? (target.season ?? 0) : null,
        episode: target.kind === 'series' ? (target.episode ?? 0) : null,
        fileName,
      });
      const label = [
        site.name,
        host,
        stream.format === 'hls' ? 'HLS' : 'MP4',
        stream.quality,
        stream.duration ? formatRuntime(stream.duration) : null,
      ]
        .filter(Boolean)
        .join(' · ');
      insert.run(
        path,
        site.id,
        stream.found.url,
        stream.found.referer,
        stream.format,
        stream.size,
        stream.duration,
        label,
        JSON.stringify(target),
        now,
      );
      return {
        path,
        fileName,
        format: stream.format,
        size: stream.size,
        duration: stream.duration,
        label,
      };
    });
  }

  /** Imitation de Chrome (chargée une seule fois, au premier refus). */
  private browserTransport(): Promise<Transport | null> {
    this.browser ??= this.loadBrowser(this.cookies);
    return this.browser;
  }

  /** Page HTML d'un site (imitation de Chrome si la requête ordinaire est refusée). */
  private async fetchHtml(
    url: string,
    { referer, signal }: { referer: string | null; signal: AbortSignal },
  ): Promise<FetchedPage> {
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(PAGE_TIMEOUT_MS)]);
    const extra: Record<string, string> = referer ? { referer } : {};
    let response = await nodeRequest(url, {
      headers: {
        'user-agent': USER_AGENT,
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'fr-FR,fr;q=0.9,en;q=0.8',
        'accept-encoding': 'identity',
        ...extra,
      },
      signal: timeout,
    });
    if (looksBlocked(response)) {
      const browser = await this.browserTransport();
      if (browser) {
        await response.body?.cancel().catch(() => undefined);
        response = await browser.fetch(url, { kind: 'document', headers: extra, signal: timeout });
      }
    }
    const html = (await readLimited(response, MAX_PAGE_BYTES)).toString('utf8');
    return { url: response.url || url, status: response.status, html };
  }
}
