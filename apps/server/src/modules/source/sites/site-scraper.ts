import {
  expandContent,
  extractEmbeds,
  extractLinks,
  extractMedia,
  looksLikeChallenge,
  scoreEpisodeLink,
  scoreSeasonLink,
  scoreTitleLink,
  type MediaHint,
  type PageLink,
} from './extract';
import type { PageSniffer } from './headless-browser';
import type { SiteTarget } from './site-url';

/** Page obtenue (après redirections) : adresse finale, statut, contenu. */
export interface FetchedPage {
  url: string;
  status: number;
  html: string;
}

export type PageFetcher = (
  url: string,
  options: { referer: string | null; signal: AbortSignal },
) => Promise<FetchedPage>;

/** Flux repéré dans une page (pas encore vérifié). */
export interface FoundStream {
  url: string;
  hint: MediaHint | null;
  /** Page où le flux a été trouvé : envoyée comme Referer (les hébergeurs le vérifient). */
  referer: string;
}

export interface ScrapeResult {
  /** Page du titre (celle qui a donné les flux), sinon la première ouverte. */
  pageUrl: string;
  streams: FoundStream[];
  /** Le site a répondu par une vérification anti-robot. */
  blocked: boolean;
  /** Raison de l'échec (page introuvable, site injoignable…), sinon null. */
  error: string | null;
}

export interface ScrapeOptions {
  signal: AbortSignal;
  /** Pages ouvertes au plus (site et lecteurs intégrés). */
  maxPages?: number;
  /**
   * Navigateur sans interface, essayé quand la lecture des pages ne donne aucun flux
   * (lecteurs entièrement en JavaScript). Absent : pas de dernier recours.
   */
  sniff?: PageSniffer | null;
}

/** Pages essayées dans le navigateur, des plus profondes (titre, épisode) aux autres. */
const MAX_SNIFFED_PAGES = 2;

/** Profondeur des lecteurs intégrés (page → lecteur → lecteur du lecteur…). */
const MAX_EMBED_DEPTH = 3;
/** Lecteurs ouverts par page. */
const MAX_EMBEDS_PER_PAGE = 8;
/** Liens suivis pour arriver au titre (recherche → série → épisode). */
const MAX_NAVIGATION_HOPS = 3;

/**
 * Parcourt un site à partir de l'adresse d'un titre : la page est lue, ses lecteurs
 * intégrés ouverts (avec la page comme Referer), et les flux repérés à chaque niveau. Sans
 * flux, les liens qui ressemblent au titre cherché (page de recherche), puis à la saison et à
 * l'épisode (page d'une série), sont suivis.
 */
export async function scrapeSite(
  startUrl: string,
  target: SiteTarget,
  fetchPage: PageFetcher,
  options: ScrapeOptions,
): Promise<ScrapeResult> {
  let budget = options.maxPages ?? 24;
  const visited = new Set<string>();
  const result: ScrapeResult = { pageUrl: startUrl, streams: [], blocked: false, error: null };
  const siteHost = new URL(startUrl).hostname;
  /** Pages sans flux où la recherche s'est arrêtée (candidates pour le navigateur). */
  const deadEnds: { url: string; referer: string | null; hops: number }[] = [];

  const open = async (url: string, referer: string | null): Promise<FetchedPage | null> => {
    if (visited.has(url) || budget <= 0 || options.signal.aborted) return null;
    visited.add(url);
    budget -= 1;
    return fetchPage(url, { referer, signal: options.signal });
  };

  /** Flux d'une page et de ses lecteurs intégrés. */
  const collect = async (page: FetchedPage, depth: number): Promise<FoundStream[]> => {
    const content = expandContent(page.html);
    const streams: FoundStream[] = extractMedia(content, page.url).map((candidate) => ({
      ...candidate,
      referer: page.url,
    }));
    if (depth >= MAX_EMBED_DEPTH) return streams;
    for (const embed of extractEmbeds(content, page.url).slice(0, MAX_EMBEDS_PER_PAGE)) {
      let child: FetchedPage | null;
      try {
        child = await open(embed, page.url);
      } catch (error) {
        if (options.signal.aborted) throw error;
        continue;
      }
      if (!child || child.status >= 400 || looksLikeChallenge(child.status, child.html)) continue;
      streams.push(...(await collect(child, depth + 1)));
    }
    return streams;
  };

  const navigate = async (url: string, referer: string | null, hops: number): Promise<boolean> => {
    let page: FetchedPage | null;
    try {
      page = await open(url, referer);
    } catch (error) {
      if (options.signal.aborted) throw error;
      if (hops === 0) result.error = `Site injoignable : ${(error as Error).message}`;
      // Page trop lente ou refusée à une simple requête : le navigateur peut y arriver.
      deadEnds.push({ url, referer, hops });
      return false;
    }
    if (!page) return false;
    if (looksLikeChallenge(page.status, page.html)) {
      if (hops === 0) result.blocked = true;
      deadEnds.push({ url: page.url, referer, hops });
      return false;
    }
    if (page.status >= 400) {
      if (hops === 0) result.error = `Page introuvable sur le site (HTTP ${page.status}).`;
      return false;
    }
    const streams = await collect(page, 0);
    if (streams.length > 0) {
      result.pageUrl = page.url;
      result.streams = dedupe(streams);
      return true;
    }
    if (hops < MAX_NAVIGATION_HOPS) {
      const links = nextLinks(extractLinks(page.html, page.url), target, siteHost);
      for (const next of links) {
        if (await navigate(next, page.url, hops + 1)) return true;
      }
      // Liens suivis sans résultat : c'est eux qui seront essayés dans le navigateur.
      if (links.length > 0 && hops > 0) return false;
    }
    deadEnds.push({ url: page.url, referer, hops });
    return false;
  };

  await navigate(startUrl, null, 0);
  if (result.streams.length === 0 && options.sniff) await sniffDeadEnds();
  return result;

  /** Dernier recours : les pages où la recherche s'est arrêtée, ouvertes dans le navigateur. */
  async function sniffDeadEnds(): Promise<void> {
    const sniff = options.sniff;
    if (!sniff) return;
    const pages = deadEnds.sort((a, b) => b.hops - a.hops).slice(0, MAX_SNIFFED_PAGES);
    for (const page of pages) {
      if (options.signal.aborted) return;
      try {
        const streams = await sniff(page.url, { referer: page.referer, signal: options.signal });
        if (streams.length === 0) continue;
        result.pageUrl = page.url;
        result.streams = dedupe(streams);
        result.blocked = false;
        result.error = null;
        return;
      } catch (error) {
        if (options.signal.aborted) return;
        result.error ??= `Navigateur sans interface : ${(error as Error).message}`;
      }
    }
  }
}

function dedupe(streams: FoundStream[]): FoundStream[] {
  const seen = new Map<string, FoundStream>();
  for (const stream of streams) {
    const existing = seen.get(stream.url);
    if (!existing) seen.set(stream.url, stream);
    else if (!existing.hint && stream.hint) existing.hint = stream.hint;
  }
  return [...seen.values()];
}

function best(links: PageLink[], score: (link: PageLink) => number, min: number, count: number) {
  return links
    .map((link) => ({ link, score: score(link) }))
    .filter((item) => item.score >= min)
    .sort((a, b) => b.score - a.score)
    .slice(0, count)
    .map((item) => item.link.url);
}

/**
 * Liens à suivre depuis une page sans flux : l'épisode (puis la saison) d'une série, sinon
 * le titre lui-même (page de recherche, liste).
 */
function nextLinks(links: PageLink[], target: SiteTarget, siteHost: string): string[] {
  const sameSite = links.filter((link) => {
    try {
      return new URL(link.url).hostname === siteHost;
    } catch {
      return false;
    }
  });
  if (target.kind === 'series' && target.season !== null && target.episode !== null) {
    const { season, episode } = target;
    const episodes = best(sameSite, (link) => scoreEpisodeLink(link, season, episode), 8, 2);
    if (episodes.length > 0) return episodes;
    const seasons = best(sameSite, (link) => scoreSeasonLink(link, season), 4, 1);
    const titles = best(sameSite, (link) => scoreTitleLink(link, target, siteHost), 8, 2);
    return [...seasons, ...titles];
  }
  return best(sameSite, (link) => scoreTitleLink(link, target, siteHost), 8, 2);
}
