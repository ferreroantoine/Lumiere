/**
 * Chemins des flux trouvés sur un site de streaming.
 *
 * Comme pour les extensions Stremio (stremio/virtual-path.ts), le lien d'un flux change d'une
 * visite à l'autre (jetons, signatures) : chaque flux reçoit un chemin stable, que le reste de
 * l'application manipule comme un fichier. Le format du flux en fait partie : un flux HLS ne se
 * lit pas par plages d'octets, il passe par ffmpeg (lecture et téléchargement).
 *
 *   /@site/<site>/direct/movie/<tmdb>/<fichier>.mp4
 *   /@site/<site>/hls/series/<tmdb>/1x3/<fichier>.mp4
 */

export const SITE_ROOT = '/@site/';

export type StreamFormat = 'direct' | 'hls';
export type SiteKind = 'movie' | 'series';

export interface SiteRef {
  siteId: string;
  format: StreamFormat;
  kind: SiteKind;
  tmdbId: number;
  season: number | null;
  episode: number | null;
  fileName: string;
}

export function isSitePath(path: string): boolean {
  return path.startsWith(SITE_ROOT);
}

export function sitePath(ref: SiteRef): string {
  const episode =
    ref.kind === 'series' && ref.season !== null ? `${ref.season}x${ref.episode ?? 0}/` : '';
  return `${SITE_ROOT}${ref.siteId}/${ref.format}/${ref.kind}/${ref.tmdbId}/${episode}${ref.fileName}`;
}

export function parseSitePath(path: string): SiteRef | null {
  if (!isSitePath(path)) return null;
  const parts = path.slice(SITE_ROOT.length).split('/');
  const [siteId, format, kind, tmdb] = parts;
  if (!siteId || (format !== 'direct' && format !== 'hls')) return null;
  if ((kind !== 'movie' && kind !== 'series') || !/^\d+$/.test(tmdb ?? '')) return null;
  const tmdbId = Number(tmdb);
  if (kind === 'movie') {
    const fileName = parts[4];
    if (!fileName) return null;
    return { siteId, format, kind, tmdbId, season: null, episode: null, fileName };
  }
  const code = /^(\d+)x(\d+)$/.exec(parts[4] ?? '');
  const fileName = parts[5];
  if (!code || !fileName) return null;
  return {
    siteId,
    format,
    kind,
    tmdbId,
    season: Number(code[1]),
    episode: Number(code[2]),
    fileName,
  };
}

/** Flux HLS (playlist m3u8) : lu par ffmpeg, jamais par plages d'octets. */
export function isHlsSitePath(path: string): boolean {
  return parseSitePath(path)?.format === 'hls';
}
