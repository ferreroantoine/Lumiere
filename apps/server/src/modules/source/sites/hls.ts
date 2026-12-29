/**
 * Playlists HLS (m3u8) : lecture d'une playlist maîtresse (variantes, résolutions), durée
 * d'une playlist de segments, et réécriture des adresses pour le relais local.
 */

export interface HlsVariant {
  uri: string;
  bandwidth: number;
  width: number | null;
  height: number | null;
  /** Groupe des pistes audio séparées (EXT-X-MEDIA TYPE=AUDIO), sinon null. */
  audioGroup: string | null;
}

export type HlsPlaylist =
  | { type: 'master'; variants: HlsVariant[] }
  | { type: 'media'; duration: number; segments: number };

export function isPlaylist(text: string): boolean {
  return text.trimStart().startsWith('#EXTM3U');
}

/** Attributs d'une balise (`BANDWIDTH=1280000,RESOLUTION=1280x720,CODECS="…"`). */
export function parseAttributes(value: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const match of value.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)) {
    result[match[1] as string] = (match[2] as string).replace(/^"|"$/g, '');
  }
  return result;
}

export function parsePlaylist(text: string): HlsPlaylist {
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  const variants: HlsVariant[] = [];
  let duration = 0;
  let segments = 0;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] as string;
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const attributes = parseAttributes(line.slice('#EXT-X-STREAM-INF:'.length));
      const uri = lines.slice(index + 1).find((next) => next && !next.startsWith('#'));
      if (!uri) continue;
      const resolution = /^(\d+)x(\d+)$/.exec(attributes.RESOLUTION ?? '');
      variants.push({
        uri,
        bandwidth: Number(attributes.BANDWIDTH) || 0,
        width: resolution ? Number(resolution[1]) : null,
        height: resolution ? Number(resolution[2]) : null,
        audioGroup: attributes.AUDIO ?? null,
      });
    } else if (line.startsWith('#EXTINF:')) {
      duration += Number.parseFloat(line.slice('#EXTINF:'.length)) || 0;
      segments += 1;
    }
  }
  return variants.length > 0 ? { type: 'master', variants } : { type: 'media', duration, segments };
}

/** Meilleure variante : la plus haute résolution, puis le débit le plus élevé. */
export function bestVariant(variants: HlsVariant[]): HlsVariant | null {
  return (
    [...variants].sort(
      (a, b) => (b.height ?? 0) - (a.height ?? 0) || b.bandwidth - a.bandwidth,
    )[0] ?? null
  );
}

export type HlsResource = 'playlist' | 'segment' | 'init' | 'key';

/**
 * Réécrit une playlist pour le relais : chaque adresse (variantes, pistes audio, segments,
 * clés de chiffrement, segment d'initialisation) passe par `map`, qui reçoit l'adresse
 * absolue et la nature de la ressource. Une playlist maîtresse ne garde que la meilleure
 * variante et ses pistes audio : ffmpeg ne voit qu'une version du flux.
 */
export function rewritePlaylist(
  text: string,
  baseUrl: string,
  map: (url: string, resource: HlsResource) => string,
): string {
  const absolute = (uri: string) => new URL(uri, baseUrl).toString();
  const lines = text.split(/\r?\n/);
  const playlist = parsePlaylist(text);
  const keep = playlist.type === 'master' ? bestVariant(playlist.variants) : null;
  const keepIndex = keep && playlist.type === 'master' ? playlist.variants.indexOf(keep) : -1;
  const output: string[] = [];
  let variantIndex = -1;
  let pendingVariant: 'keep' | 'drop' | null = null;
  const replaceUri = (line: string, resource: HlsResource) =>
    line.replace(/URI="([^"]+)"/, (_, uri: string) => `URI="${map(absolute(uri), resource)}"`);

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      variantIndex += 1;
      const sameVariant = variantIndex === keepIndex;
      pendingVariant = sameVariant ? 'keep' : 'drop';
      if (sameVariant) output.push(line);
      continue;
    }
    if (line.startsWith('#EXT-X-I-FRAME-STREAM-INF') || line.startsWith('#EXT-X-SESSION-KEY')) {
      continue;
    }
    if (line.startsWith('#EXT-X-MEDIA:')) {
      const attributes = parseAttributes(line.slice('#EXT-X-MEDIA:'.length));
      // Seules les pistes audio de la variante gardée : pas de sous-titres WebVTT (que le MP4
      // ne sait pas recopier), pas de pistes des autres variantes.
      if (attributes.TYPE !== 'AUDIO' || attributes['GROUP-ID'] !== keep?.audioGroup) continue;
      output.push(replaceUri(line, 'playlist'));
      continue;
    }
    if (line.startsWith('#EXT-X-KEY:')) {
      output.push(replaceUri(line, 'key'));
      continue;
    }
    if (line.startsWith('#EXT-X-MAP:')) {
      output.push(replaceUri(line, 'init'));
      continue;
    }
    if (line.startsWith('#')) {
      output.push(line);
      continue;
    }
    // Adresse : variante (playlist maîtresse) ou segment.
    if (playlist.type === 'master') {
      if (pendingVariant === 'keep') output.push(map(absolute(line), 'playlist'));
      pendingVariant = null;
      continue;
    }
    output.push(map(absolute(line), 'segment'));
  }
  return `${output.join('\n')}\n`;
}

/** Qualité d'une variante pour l'affichage (« 1080p »), d'après sa hauteur. */
export function qualityLabel(height: number | null): string | null {
  if (!height) return null;
  if (height >= 2000) return '2160p';
  if (height >= 1000) return '1080p';
  if (height >= 700) return '720p';
  if (height >= 560) return '576p';
  if (height >= 460) return '480p';
  return `${height}p`;
}
