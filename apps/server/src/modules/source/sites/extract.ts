import { normalizeText, type SiteTarget } from './site-url';

/**
 * Lecture d'une page de site de streaming, sans navigateur : flux vidéo qu'elle contient,
 * lecteurs intégrés (iframes) à ouvrir, liens à suivre pour arriver au titre ou à l'épisode.
 *
 * Les lecteurs cachent souvent l'adresse du flux : JSON échappé (`https:\/\/…`), script
 * « packé » (`eval(function(p,a,c,k,e,d)…)`), chaîne en base64 (`atob("…")`). Ces formes sont
 * décodées avant la recherche.
 */

export type MediaHint = 'hls' | 'file';

export interface MediaCandidate {
  url: string;
  /** Format supposé d'après l'adresse ou la balise (vérifié ensuite par une requête). */
  hint: MediaHint | null;
}

export interface PageLink {
  url: string;
  /** Texte du lien (et son attribut title), sans balises. */
  text: string;
}

const MEDIA_EXTENSIONS = 'm3u8|mp4|m4v|webm|mkv';
/** Adresse absolue d'un fichier vidéo ou d'une playlist HLS. */
const ABSOLUTE_MEDIA = new RegExp(
  `(?:https?:)?\\/\\/[^\\s"'<>\\\\()]+?\\.(?:${MEDIA_EXTENSIONS})(?:\\?[^\\s"'<>\\\\()]*)?(?=["'\\s<>\\\\)]|$)`,
  'gi',
);
/** Adresse relative entre guillemets (`"/video/master.m3u8"`). */
const RELATIVE_MEDIA = new RegExp(
  `["'](\\/?[a-z0-9_\\-./%]+\\.(?:${MEDIA_EXTENSIONS})(?:\\?[^"'\\s<>]*)?)["']`,
  'gi',
);
/** Clés des lecteurs courants (JW Player, Plyr, Clappr, Video.js…) suivies d'une adresse. */
const PLAYER_KEYS =
  /["']?\b(?:file|hls|hlsUrl|source|src|video_url|videoUrl|stream_url|streamUrl|playlist|url)["']?\s*[:=]\s*["']((?:https?:)?\/\/[^"'\s<>]+)["']/gi;
/** Balises <video>/<source> : leur adresse est un flux, quelle que soit sa forme. */
const VIDEO_TAG = /<(?:video|source)\b[^>]*?\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi;

/** Domaines jamais suivis : bandes-annonces, mesure d'audience, réseaux sociaux, publicité. */
const IGNORED_HOSTS =
  /(^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be|google\.com|googletagmanager\.com|google-analytics\.com|doubleclick\.net|googlesyndication\.com|facebook\.com|facebook\.net|twitter\.com|x\.com|instagram\.com|disqus\.com|tiktok\.com|cloudflareinsights\.com|recaptcha\.net|gstatic\.com|addthis\.com|sharethis\.com)$/i;
/** Fichiers vidéo qui ne sont pas le film : bandes-annonces, aperçus, publicités. */
const IGNORED_MEDIA = /(trailer|bande[-_]?annonce|preview|teaser|\/ads?\/|vast|preroll|sample)/i;

/** Décode les entités HTML courantes d'une valeur d'attribut. */
export function decodeEntities(value: string): string {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#x2F;|&#47;/gi, '/')
    .replace(/&nbsp;/gi, ' ');
}

/** `https:\/\/a.b\/c&d` → `https://a.b/c&d` (adresses écrites dans du JSON ou du JS). */
export function unescapeJs(value: string): string {
  return value
    .replace(/\\u([0-9a-f]{4})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\x([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\\//g, '/');
}

const PACKER_DIGITS = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

function unbase(word: string, radix: number): number {
  if (radix <= 36) return parseInt(word, radix);
  let value = 0;
  for (const char of word) {
    const digit = PACKER_DIGITS.indexOf(char);
    if (digit < 0 || digit >= radix) return NaN;
    value = value * radix + digit;
  }
  return value;
}

/**
 * Scripts « packés » de Dean Edwards (`eval(function(p,a,c,k,e,d){…}('…',62,120,'…'.split('|')…`),
 * courants chez les hébergeurs vidéo : rendus lisibles.
 */
export function unpackScripts(content: string): string[] {
  const results: string[] = [];
  const pattern =
    /\}\s*\(\s*'((?:[^'\\]|\\.)*)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'((?:[^'\\]|\\.)*)'\s*\.split\(\s*'\|'\s*\)/g;
  for (const match of content.matchAll(pattern)) {
    const payload = (match[1] ?? '').replace(/\\'/g, "'").replace(/\\\\/g, '\\');
    const radix = Number(match[2]);
    const count = Number(match[3]);
    const words = (match[4] ?? '').split('|');
    if (!radix || radix > 62 || words.length < Math.min(count, 1)) continue;
    results.push(
      payload.replace(/\b\w+\b/g, (word) => {
        const index = unbase(word, radix);
        return Number.isFinite(index) && words[index] ? (words[index] as string) : word;
      }),
    );
    if (results.length >= 10) break;
  }
  return results;
}

/** Chaînes base64 (`atob("…")`, attributs `data-…`) qui contiennent une adresse. */
function decodeBase64Strings(content: string): string[] {
  const results: string[] = [];
  for (const match of content.matchAll(/["']([A-Za-z0-9+/]{24,}={0,2})["']/g)) {
    const encoded = match[1] as string;
    if (encoded.length > 4000) continue;
    let decoded: string;
    try {
      decoded = Buffer.from(encoded, 'base64').toString('utf8');
    } catch {
      continue;
    }
    if (/^(?:https?:)?\/\//.test(decoded) || /https?:\/\/[^\s"'<>]+/.test(decoded)) {
      results.push(decoded);
    }
    if (results.length >= 40) break;
  }
  return results;
}

/** Contenu d'une page avec ses formes cachées décodées (scripts packés, base64, JSON). */
export function expandContent(html: string): string {
  const parts = [html];
  for (const script of unpackScripts(html)) parts.push(script);
  const joined = parts.join('\n');
  parts.push(...decodeBase64Strings(joined).map((value) => `"${value}"`));
  return unescapeJs(parts.join('\n'));
}

export function resolveUrl(value: string, base: string): string | null {
  const raw = decodeEntities(value.trim());
  if (!raw || /^(?:javascript|data|blob|mailto|about):/i.test(raw) || raw.startsWith('#')) {
    return null;
  }
  try {
    const url = new URL(raw, base);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    url.hash = '';
    return url.toString();
  } catch {
    return null;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

function isIgnoredHost(url: string): boolean {
  return IGNORED_HOSTS.test(hostOf(url));
}

/** Adresse de flux à garder (ni publicité, ni bande-annonce, ni hôte ignoré). */
export function isUsableMedia(url: string): boolean {
  return !isIgnoredHost(url) && !IGNORED_MEDIA.test(url);
}

export function hintFor(url: string, type?: string | null): MediaHint | null {
  if (type && /mpegurl/i.test(type)) return 'hls';
  if (/\.m3u8(\?|$)/i.test(url)) return 'hls';
  if (new RegExp(`\\.(?:${MEDIA_EXTENSIONS})(\\?|$)`, 'i').test(url)) return 'file';
  if (type && /^video\//i.test(type)) return 'file';
  return null;
}

/**
 * Flux vidéo d'une page (contenu déjà décodé par `expandContent`) : adresses de fichiers
 * vidéo et de playlists HLS, balises <video>/<source>, clés des lecteurs JavaScript.
 */
export function extractMedia(content: string, baseUrl: string): MediaCandidate[] {
  const found = new Map<string, MediaCandidate>();
  const add = (value: string, type?: string | null) => {
    const url = resolveUrl(value, baseUrl);
    if (!url || isIgnoredHost(url) || IGNORED_MEDIA.test(url)) return;
    const hint = hintFor(url, type);
    const existing = found.get(url);
    if (!existing) found.set(url, { url, hint });
    else if (!existing.hint && hint) existing.hint = hint;
  };
  for (const match of content.matchAll(VIDEO_TAG)) {
    const type = /\btype\s*=\s*["']([^"']+)["']/i.exec(match[0])?.[1] ?? null;
    add(match[1] as string, type ?? 'video/');
  }
  for (const match of content.matchAll(ABSOLUTE_MEDIA)) add(match[0]);
  for (const match of content.matchAll(RELATIVE_MEDIA)) add(match[1] as string);
  for (const match of content.matchAll(PLAYER_KEYS)) {
    const value = match[1] as string;
    // Une clé « url » ou « src » désigne souvent une page : seules les adresses qui ont l'air
    // d'un flux sont gardées (les autres sont essayées comme lecteurs intégrés).
    if (hintFor(value) || /\b(?:file|hls|hlsUrl|stream_?url|video_?url)\b/i.test(match[0])) {
      add(value);
    }
  }
  return [...found.values()];
}

/**
 * Lecteurs intégrés à ouvrir : iframes (y compris chargées plus tard, `data-src`), boutons
 * de choix du lecteur (`data-url`, `data-embed`…), adresses de lecteurs dans les scripts.
 */
export function extractEmbeds(content: string, baseUrl: string): string[] {
  const found = new Set<string>();
  const add = (value: string) => {
    const url = resolveUrl(value, baseUrl);
    if (!url || url === baseUrl || isIgnoredHost(url) || hintFor(url)) return;
    found.add(url);
  };
  for (const match of content.matchAll(/<iframe\b[^>]*>/gi)) {
    const tag = match[0];
    for (const attr of tag.matchAll(/\b(?:src|data-src|data-lazy-src)\s*=\s*["']([^"']+)["']/gi)) {
      add(attr[1] as string);
    }
  }
  for (const match of content.matchAll(
    /\bdata-(?:url|link|embed|iframe|player|video|src|href)\s*=\s*["']((?:https?:)?\/\/[^"']+)["']/gi,
  )) {
    add(match[1] as string);
  }
  // Adresses de lecteurs écrites dans les scripts (« https://hebergeur/e/abc123 »).
  for (const match of content.matchAll(
    /["']((?:https?:)?\/\/[^"'\s<>]+?\/(?:e|v|embed|embed-[^/"'\s]+|player|iframe|video)\/?[^"'\s<>]*)["']/gi,
  )) {
    const value = match[1] as string;
    if (/\.(?:js|css|png|jpe?g|gif|svg|webp|ico|woff2?)(\?|$)/i.test(value)) continue;
    add(value);
  }
  return [...found].slice(0, 30);
}

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

/** Liens d'une page (adresse absolue, texte), dans l'ordre, sans doublon. */
export function extractLinks(html: string, baseUrl: string): PageLink[] {
  const links = new Map<string, PageLink>();
  for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]{0,2000}?)<\/a>/gi)) {
    const attributes = match[1] ?? '';
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(attributes)?.[1];
    if (!href) continue;
    const url = resolveUrl(href, baseUrl);
    if (!url || isIgnoredHost(url)) continue;
    const title = /\btitle\s*=\s*["']([^"']*)["']/i.exec(attributes)?.[1] ?? '';
    const alt = /\balt\s*=\s*["']([^"']*)["']/i.exec(match[2] ?? '')?.[1] ?? '';
    const text = [stripTags(match[2] ?? ''), decodeEntities(title), decodeEntities(alt)]
      .filter(Boolean)
      .join(' ');
    const existing = links.get(url);
    if (existing) existing.text = `${existing.text} ${text}`.trim();
    else links.set(url, { url, text });
  }
  return [...links.values()];
}

function words(value: string): string[] {
  return normalizeText(value)
    .split(' ')
    .filter((word) => word.length > 0);
}

/** Mots sans rapport avec le titre, courants dans les liens des sites de streaming. */
const GENERIC_WORDS = new Set(
  (
    'film films movie movies serie series tv show saison season episode ep voir regarder ' +
    'streaming stream complet complete gratuit hd fhd uhd 4k vf vff vfq vostfr vo multi french ' +
    'francais truefrench en le la les de du des un une et a the of html php htm watch online ' +
    'full free fr'
  ).split(' '),
);

/** Ressemblance d'un texte (texte du lien ou fin de son adresse) avec un titre. */
function titleMatch(text: string, name: string, year: number | null): number {
  const titleWords = words(name);
  const textWords = words(text);
  if (titleWords.length === 0 || textWords.length === 0) return 0;
  const present = titleWords.filter((word) => textWords.includes(word)).length;
  const ratio = present / titleWords.length;
  if (ratio < 1 && (titleWords.length < 3 || ratio < 0.75)) return 0;
  let score = 10 * ratio;
  // Mots en trop (« Dune » face à « Dune : Deuxième partie ») : sans doute un autre titre.
  const extra = textWords.filter(
    (word) => !titleWords.includes(word) && !GENERIC_WORDS.has(word) && !/^\d+$/.test(word),
  ).length;
  score -= Math.max(0, extra - 1) * 3;
  const years = textWords.filter((word) => /^(19|20)\d{2}$/.test(word));
  if (year && years.includes(String(year))) score += 3;
  else if (year && years.length > 0 && !titleWords.some((word) => years.includes(word))) score -= 3;
  return score;
}

/**
 * Ressemblance d'un lien avec le titre cherché (0 : aucune), d'après son texte ou la fin de
 * son adresse : tous les mots du titre, peu d'autres mots, la bonne année.
 */
export function scoreTitleLink(link: PageLink, target: SiteTarget, siteHost: string): number {
  if (hostOf(link.url) !== siteHost) return 0;
  let segment = '';
  try {
    const parts = new URL(link.url).pathname.split('/').filter(Boolean);
    segment = decodeURIComponent(parts.at(-1) ?? '');
  } catch {
    // Adresse illisible : seul le texte compte.
  }
  let best = 0;
  for (const name of new Set([target.title, target.originalTitle ?? ''].filter(Boolean))) {
    best = Math.max(
      best,
      titleMatch(link.text, name, target.year),
      titleMatch(segment.replace(/\.[a-z]{2,4}$/i, ''), name, target.year),
    );
  }
  return Math.max(0, best);
}

/** Le lien mène-t-il à l'épisode cherché (« saison-2-episode-5 », « S02E05 », « 2x05 ») ? */
export function scoreEpisodeLink(link: PageLink, season: number, episode: number): number {
  let path = link.url;
  try {
    path = decodeURIComponent(new URL(link.url).pathname + new URL(link.url).search);
  } catch {
    // Adresse gardée telle quelle.
  }
  const text = ` ${normalizeText(`${link.text} ${path}`)} `;
  const s = String(season);
  const e = String(episode);
  const patterns: Array<[RegExp, number]> = [
    [new RegExp(` s0*${s} ?e0*${e} `), 10],
    [new RegExp(` 0*${s} ?x ?0*${e} `), 9],
    [new RegExp(` (?:saison|season) 0*${s} (?:episode|ep|épisode) 0*${e} `), 10],
    [new RegExp(` (?:episode|ep) 0*${e} `), 5],
  ];
  let score = 0;
  for (const [pattern, value] of patterns) {
    if (pattern.test(text)) score = Math.max(score, value);
  }
  // « Épisode 5 » seul n'est sûr que si la saison apparaît aussi (ou sur une page de saison).
  if (score === 5 && new RegExp(` (?:saison|season|s) ?0*${s} `).test(text)) score += 3;
  return score;
}

/** Le lien mène-t-il à la saison cherchée (« saison-2 », « season 2 ») ? */
export function scoreSeasonLink(link: PageLink, season: number): number {
  let path = link.url;
  try {
    path = decodeURIComponent(new URL(link.url).pathname);
  } catch {
    // Adresse gardée telle quelle.
  }
  const text = ` ${normalizeText(`${link.text} ${path}`)} `;
  if (new RegExp(` (?:saison|season) 0*${season} `).test(text)) return 6;
  if (new RegExp(` s0*${season} `).test(text)) return 4;
  return 0;
}

/** Page de vérification anti-robot (Cloudflare, DDoS-Guard…) plutôt que le site. */
export function looksLikeChallenge(status: number, html: string): boolean {
  if (status !== 403 && status !== 503 && status !== 429 && status !== 200) return false;
  return /cf-chl-|challenge-platform|just a moment\.\.\.|checking your browser|ddos-guard|attention required! \| cloudflare|cf_chl_opt/i.test(
    html.slice(0, 20_000),
  );
}
