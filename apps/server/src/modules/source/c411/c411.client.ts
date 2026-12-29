import type { C411Release, TitleKind } from '@lumiere/shared';
import {
  NotFoundError,
  ServiceUnavailableError,
  UpstreamError,
  errorMessage,
} from '../../../core/errors';
import { normalizeText } from '../../../core/text';
import { parseRelease, resolutionRank } from '../../../domain/release-parser';
import { TorrentFileError, readTorrentFile, type TorrentMeta } from '../../torrents/torrent-file';
import { USER_AGENT } from '../transport';

/**
 * Client de l'API Torznab de c411 (tracker BitTorrent privé), en lecture seule :
 *
 *   GET ?t=movie&tmdbid=      versions d'un film
 *   GET ?t=tvsearch&tmdbid=&season=   versions d'une série (d'une saison)
 *   GET ?t=search&q=          recherche par texte (repli quand l'identifiant TMDB ne donne rien)
 *
 * Chaque requête porte la clé d'API du compte (`apikey`). Les résultats contiennent des liens
 * `.torrent` qui embarquent cette clé : ils ne sortent jamais d'ici. L'interface ne reçoit que
 * l'empreinte, la taille, les seeders et le nom de la release ; quand on télécharge une release,
 * le serveur récupère lui-même son `.torrent` (on ne passe jamais par le site).
 */

const TIMEOUT_MS = 20_000;
const RESULTS = 100;
/** Un `.torrent` dépasse rarement quelques centaines de Kio (saison de nombreux fichiers). */
const MAX_TORRENT_BYTES = 20 * 1024 * 1024;
/** Liens `.torrent` gardés en mémoire (les plus anciens partent d'abord). */
const MAX_LINKS = 5000;
/** Remplace la clé dans les liens gardés en mémoire (remise au moment du téléchargement). */
const KEY_MARK = '\u0000cle\u0000';

export interface C411ClientOptions {
  /** Adresse de l'API Torznab (`https://c411.org/api/torznab`). */
  apiUrl: string;
  /** Clé d'API du compte (null : source désactivée). */
  apiKey: () => string | null;
}

/** Titre de Lumière cherché sur c411. */
export interface C411Title {
  kind: TitleKind;
  tmdbId: number | null;
  title: string;
  originalTitle: string | null;
  year: number | null;
}

/** Résultat Torznab (champs utiles) : tout ce qui sort d'un `<item>`, sans lien ni clé. */
export interface TorznabItem {
  title: string;
  hash: string | null;
  size: number | null;
  seeders: number | null;
  peers: number | null;
  freeleech: boolean;
  publishedAt: string | null;
  tmdbId: number | null;
  /** Lien du `.torrent` (porte la clé d'API : reste sur le serveur). */
  downloadUrl: string | null;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeXml(value: string): string {
  return value
    .replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1')
    .replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (whole, dec, hex, name) => {
      if (dec) return String.fromCodePoint(Number(dec));
      if (hex) return String.fromCodePoint(Number.parseInt(hex, 16));
      return ENTITIES[String(name).toLowerCase()] ?? whole;
    })
    .trim();
}

function tag(xml: string, name: string): string | null {
  const match = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(xml);
  return match?.[1] === undefined ? null : decodeXml(match[1]);
}

/** Attributs `<torznab:attr name="…" value="…" />` d'un résultat. */
function attributes(xml: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const match of xml.matchAll(/<(?:torznab|newznab):attr\s+([^>]*?)\/?>/gi)) {
    const name = /\bname="([^"]*)"/i.exec(match[1] ?? '')?.[1];
    const value = /\bvalue="([^"]*)"/i.exec(match[1] ?? '')?.[1];
    if (name !== undefined && value !== undefined) result.set(decodeXml(name), decodeXml(value));
  }
  return result;
}

function integer(value: string | null | undefined): number | null {
  if (value === null || value === undefined || !value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : null;
}

const HASH = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;

/** Message d'erreur d'une réponse Torznab (`<error code="100" description="…" />`), sinon null. */
export function torznabError(xml: string): { code: number | null; description: string } | null {
  const match = /<error\s+([^>]*?)\/?>/i.exec(xml);
  if (!match) return null;
  const attrs = match[1] ?? '';
  return {
    code: integer(/\bcode="([^"]*)"/i.exec(attrs)?.[1]),
    description: decodeXml(/\bdescription="([^"]*)"/i.exec(attrs)?.[1] ?? ''),
  };
}

/** Résultats d'une réponse Torznab (RSS). */
export function parseTorznab(xml: string): TorznabItem[] {
  const items: TorznabItem[] = [];
  for (const match of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const body = match[1] ?? '';
    const attrs = attributes(body);
    const title = tag(body, 'title');
    if (!title) continue;
    const hash = (attrs.get('infohash') ?? tag(body, 'guid') ?? '').toLowerCase();
    items.push({
      title,
      hash: HASH.test(hash) ? hash : null,
      size: integer(attrs.get('size') ?? tag(body, 'size')),
      seeders: integer(attrs.get('seeders')),
      peers: integer(attrs.get('peers')),
      // Un téléchargement offert ne compte pas dans le ratio (`downloadvolumefactor` à 0).
      freeleech: Number(attrs.get('downloadvolumefactor') ?? 1) === 0,
      publishedAt: dateOf(tag(body, 'pubDate')),
      tmdbId: integer(attrs.get('tmdbid')),
      downloadUrl: downloadUrlOf(body),
    });
  }
  return items;
}

/**
 * Lien du `.torrent` d'un résultat : `<enclosure url="…">` (Torznab), sinon `<link>` quand il
 * désigne un téléchargement plutôt que la page du torrent.
 */
function downloadUrlOf(xml: string): string | null {
  const enclosure = /<enclosure\s([^>]*?)\/?>/i.exec(xml)?.[1] ?? '';
  const url = /\burl="([^"]*)"/i.exec(enclosure)?.[1];
  if (url) return decodeXml(url);
  const link = tag(xml, 'link');
  if (link && /(?:[?&]t=get\b|apikey=|\/download\b|\.torrent(?:$|\?))/i.test(link)) return link;
  return null;
}

function dateOf(value: string | null): string | null {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

export interface ReleaseScope {
  scope: C411Release['scope'];
  season: number | null;
  episodes: string | null;
  bonus: boolean;
}

/**
 * Ce que couvre une release d'après son nom : un épisode (`S02E05`), une plage d'épisodes
 * (`S02E01-E06`), une saison (`S02`, `Saison 2`), ou tout le titre (film, `INTEGRALE`,
 * `S01-S05`, `COMPLETE`).
 */
export function parseScope(name: string, kind: TitleKind): ReleaseScope {
  const bonus = /(?<![a-z0-9])(?:bonus|extras?|featurettes?|making[ .-]?of)(?![a-z0-9])/i.test(
    name,
  );
  if (kind === 'movie') return { scope: 'title', season: null, episodes: null, bonus };

  const episode =
    /(?<![a-z0-9])S(\d{1,2})[ ._-]?E(\d{1,3})(?:[ ._-]?(?:E|-E?|à)[ ._-]?(\d{1,3}))?(?![a-z0-9])/i.exec(
      name,
    );
  if (episode?.[1] && episode[2]) {
    const start = Number(episode[2]);
    const end = episode[3] ? Number(episode[3]) : null;
    return {
      scope: 'episode',
      season: Number(episode[1]),
      episodes: end !== null && end !== start ? `${start}-${end}` : `${start}`,
      bonus,
    };
  }
  const range =
    /(?<![a-z0-9])S\d{1,2}(?:[ ._-]?(?:-|à|to)[ ._-]?S?\d{1,2}|[ ._]S\d{1,2})(?![a-z0-9])/i.test(
      name,
    );
  const complete =
    /(?<![a-z0-9])(?:int[ée]grale|complete[ .-]?(?:series|serie|collection)?|collection|toutes[ .-]les[ .-]saisons)(?![a-z0-9])/i.test(
      name,
    );
  if (range || (complete && !/(?<![a-z0-9])S\d{1,2}(?![a-z0-9])/i.test(name))) {
    return { scope: 'title', season: null, episodes: null, bonus };
  }
  const season =
    /(?<![a-z0-9])S(\d{1,2})(?![a-z0-9])/i.exec(name) ??
    /(?<![a-z0-9])saisons?[ ._-]?(\d{1,2})(?![a-z0-9])/i.exec(name);
  if (season?.[1]) {
    return { scope: 'season', season: Number(season[1]), episodes: null, bonus };
  }
  return { scope: 'title', season: null, episodes: null, bonus };
}

/** Release présentée par Lumière (ni lien ni clé : seulement ce qu'il faut pour choisir). */
export function toRelease(item: TorznabItem, kind: TitleKind): C411Release | null {
  if (!item.hash) return null;
  const { info } = parseRelease(item.title);
  return {
    id: item.hash,
    name: item.title,
    ...parseScope(item.title, kind),
    info,
    size: item.size,
    seeders: item.seeders,
    peers: item.peers,
    freeleech: item.freeleech,
    publishedAt: item.publishedAt,
  };
}

/**
 * Résultats retenus pour un titre : même identifiant TMDB quand le résultat en donne un ;
 * sinon (recherche par texte) même titre et même année, à un an près.
 */
export function matchesTitle(item: TorznabItem, wanted: C411Title): boolean {
  if (item.tmdbId !== null && wanted.tmdbId !== null) return item.tmdbId === wanted.tmdbId;
  const parsed = parseRelease(item.title);
  const names = new Set(
    [wanted.title, wanted.originalTitle].filter(Boolean).map((name) => normalizeText(name ?? '')),
  );
  if (!names.has(normalizeText(parsed.title))) return false;
  return (
    wanted.kind === 'series' ||
    wanted.year === null ||
    parsed.year === null ||
    Math.abs(parsed.year - wanted.year) <= 1
  );
}

const SCOPE_ORDER: Record<C411Release['scope'], number> = { season: 0, title: 1, episode: 2 };

/**
 * Releases d'une saison (série) : la saison complète, ses épisodes et les intégrales ; saisons
 * complètes d'abord, puis épisodes dans l'ordre, le bonus en dernier. Pour un film, toutes
 * les releases, la meilleure résolution d'abord. À égalité : le plus de seeders.
 */
export function releasesFor(releases: C411Release[], season: number | null): C411Release[] {
  const wanted =
    season === null
      ? releases
      : releases.filter((release) => release.scope === 'title' || release.season === season);
  return wanted
    .map((release, index) => ({ release, index }))
    .sort(
      (a, b) =>
        Number(a.release.bonus) - Number(b.release.bonus) ||
        SCOPE_ORDER[a.release.scope] - SCOPE_ORDER[b.release.scope] ||
        (Number.parseInt(a.release.episodes ?? '0', 10) || 0) -
          (Number.parseInt(b.release.episodes ?? '0', 10) || 0) ||
        resolutionRank(b.release.info.resolution) - resolutionRank(a.release.info.resolution) ||
        (b.release.seeders ?? 0) - (a.release.seeders ?? 0) ||
        a.index - b.index,
    )
    .map(({ release }) => release);
}

export class C411Client {
  /** Lien `.torrent` de chaque release vue (empreinte → lien, clé masquée). */
  private readonly links = new Map<string, string>();

  constructor(private readonly options: C411ClientOptions) {}

  /** Clé d'API présente : la source est active. */
  get configured(): boolean {
    return this.options.apiKey() !== null;
  }

  /**
   * `.torrent` d'une release, récupéré par le serveur avec la clé du compte : lien gardé lors de
   * la dernière recherche, sinon la recherche du titre est refaite. Le contenu est vérifié
   * (c'est un torrent, et c'est bien celui de cette empreinte).
   */
  async torrentFile(
    hash: string,
    title: C411Title,
    season: number | null,
  ): Promise<{ data: Buffer; meta: TorrentMeta }> {
    const id = hash.toLowerCase();
    if (!this.links.has(id)) await this.releases(title, season);
    const stored = this.links.get(id);
    if (!stored) {
      throw new NotFoundError('Cette release n’est plus proposée par c411 pour ce titre.');
    }
    const apiKey = this.requireKey();
    const clean = (text: string) => text.split(apiKey).join('…');
    let response: Response;
    try {
      response = await fetch(stored.split(KEY_MARK).join(encodeURIComponent(apiKey)), {
        headers: { accept: 'application/x-bittorrent, */*', 'user-agent': USER_AGENT },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new UpstreamError(`c411 injoignable : ${clean(errorMessage(error))}.`);
    }
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel().catch(() => undefined);
      throw new UpstreamError(
        'c411 a refusé le téléchargement du .torrent : vérifiez la clé dans Paramètres → Sources.',
        401,
      );
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new UpstreamError(`c411 a répondu HTTP ${response.status} pour le .torrent.`);
    }
    const length = Number(response.headers.get('content-length'));
    if (length > MAX_TORRENT_BYTES) {
      await response.body?.cancel().catch(() => undefined);
      throw new UpstreamError('Le .torrent renvoyé par c411 est anormalement gros.');
    }
    const data = Buffer.from(await response.arrayBuffer());
    if (data.length > MAX_TORRENT_BYTES) {
      throw new UpstreamError('Le .torrent renvoyé par c411 est anormalement gros.');
    }
    let meta: TorrentMeta;
    try {
      meta = readTorrentFile(data);
    } catch (error) {
      const failure = torznabError(data.toString('utf8', 0, 2000));
      if (failure) {
        throw new UpstreamError(`c411 a répondu : ${clean(failure.description) || 'erreur'}.`);
      }
      throw new UpstreamError(
        `c411 n’a pas renvoyé de .torrent valide (${error instanceof TorrentFileError ? error.message : errorMessage(error)}).`,
      );
    }
    if (id.length === 40 && meta.infoHash !== id) {
      throw new UpstreamError('c411 a renvoyé un autre torrent que la release choisie.');
    }
    return { data, meta };
  }

  private remember(items: TorznabItem[], apiKey: string): void {
    for (const item of items) {
      if (!item.hash || !item.downloadUrl) continue;
      this.links.delete(item.hash);
      this.links.set(item.hash, item.downloadUrl.split(apiKey).join(KEY_MARK));
    }
    for (const key of this.links.keys()) {
      if (this.links.size <= MAX_LINKS) break;
      this.links.delete(key);
    }
  }

  private requireKey(): string {
    const apiKey = this.options.apiKey();
    if (!apiKey) {
      throw new ServiceUnavailableError(
        'C411_NOT_CONFIGURED',
        'Ajoutez la clé d’API Torznab de votre compte c411 dans Paramètres → Sources.',
      );
    }
    return apiKey;
  }

  /** Releases d'un titre (d'une saison pour une série). */
  async releases(title: C411Title, season: number | null): Promise<C411Release[]> {
    const wantedSeason = title.kind === 'series' ? season : null;
    let items: TorznabItem[] = [];
    if (title.tmdbId !== null) {
      items =
        title.kind === 'movie'
          ? await this.search({ t: 'movie', tmdbid: String(title.tmdbId) })
          : await this.search({
              t: 'tvsearch',
              tmdbid: String(title.tmdbId),
              ...(wantedSeason !== null ? { season: String(wantedSeason) } : {}),
            });
    }
    // Rien par identifiant : repli sur le titre, avec un tri strict sur le nom et l'année.
    const byId = items.length > 0;
    if (!byId) {
      const queries = [...new Set([title.title, title.originalTitle].filter(Boolean))] as string[];
      for (const query of queries) {
        items = await this.search({ t: 'search', q: query });
        if (items.some((item) => matchesTitle(item, title))) break;
      }
    }
    const seen = new Set<string>();
    const releases = items
      // Résultats d'une recherche par identifiant : seul un autre identifiant TMDB les écarte
      // (le tracker peut nommer le titre autrement que TMDB).
      .filter((item) =>
        byId ? item.tmdbId === null || item.tmdbId === title.tmdbId : matchesTitle(item, title),
      )
      .map((item) => toRelease(item, title.kind))
      .filter((release): release is C411Release => release !== null)
      .filter((release) => !seen.has(release.id) && seen.add(release.id));
    return releasesFor(releases, wantedSeason);
  }

  /** Vérifie une clé d'API (saisie, ou enregistrée) par une recherche d'un seul résultat. */
  async test(apiKey: string): Promise<void> {
    await this.search({ t: 'search', q: 'a', limit: '1' }, apiKey);
  }

  private async search(
    query: Record<string, string>,
    apiKey = this.options.apiKey(),
  ): Promise<TorznabItem[]> {
    if (!apiKey) {
      throw new ServiceUnavailableError(
        'C411_NOT_CONFIGURED',
        'Ajoutez la clé d’API Torznab de votre compte c411 dans Paramètres → Sources.',
      );
    }
    // Aucun message d'erreur ne doit pouvoir contenir la clé (adresse de la requête, cause…).
    const clean = (text: string) => text.split(apiKey).join('…');
    const url = `${this.options.apiUrl}?${new URLSearchParams({
      limit: String(RESULTS),
      ...query,
      apikey: apiKey,
    }).toString()}`;
    let response: Response;
    try {
      response = await fetch(url, {
        headers: { accept: 'application/xml, text/xml', 'user-agent': USER_AGENT },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new UpstreamError(`c411 injoignable : ${clean(errorMessage(error))}.`);
    }
    const body = await response.text();
    const failure = torznabError(body);
    if (response.status === 401 || response.status === 403 || failure?.code === 100) {
      throw new UpstreamError(
        'c411 a refusé la clé d’API : vérifiez-la dans Paramètres → Sources.',
        401,
      );
    }
    if (failure) {
      throw new UpstreamError(`c411 a répondu : ${clean(failure.description) || 'erreur'}.`);
    }
    if (!response.ok) {
      throw new UpstreamError(`c411 a répondu HTTP ${response.status}.`, response.status);
    }
    if (!/<rss[\s>]/i.test(body)) throw new UpstreamError('c411 a renvoyé une réponse illisible.');
    const items = parseTorznab(body);
    // Un lien encodé dans l'adresse (%xx) garde la clé telle quelle : on masque les deux formes.
    this.remember(
      items.map((item) => ({
        ...item,
        downloadUrl: item.downloadUrl?.split(encodeURIComponent(apiKey)).join(apiKey) ?? null,
      })),
      apiKey,
    );
    return items;
  }
}
