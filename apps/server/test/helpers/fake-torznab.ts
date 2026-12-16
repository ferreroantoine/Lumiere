import type http from 'node:http';

/**
 * Faux Torznab de c411 : réponses RSS au format du tracker, dont les liens `.torrent`
 * embarquent la clé d'API (comme le vrai), pour vérifier qu'elle ne ressort jamais de Lumière.
 */

export const FAKE_KEY = 'cle-factice-0123456789abcdef';

export interface FakeTorrent {
  name: string;
  hash: string;
  size: number;
  seeders: number;
  tmdbId?: number;
  freeleech?: boolean;
  date?: string;
}

export function hashOf(seed: number): string {
  return seed.toString(16).padStart(40, '0');
}

/** `downloadBase` : adresse Torznab qui sert les .torrent (`?t=get&id=`), le faux tracker par défaut. */
export function torznabItem(
  torrent: FakeTorrent,
  downloadBase = 'https://tracker.test/api',
): string {
  return `  <item>
    <title>${torrent.name}</title>
    <guid>${torrent.hash}</guid>
    <link>https://tracker.test/torrents/${torrent.hash}</link>
    <pubDate>${torrent.date ?? 'Fri, 11 Dec 2026 01:28:14 +0000'}</pubDate>
    <size>${torrent.size}</size>
    <enclosure url="${downloadBase}?t=get&amp;id=${torrent.hash}&amp;apikey=${FAKE_KEY}" length="${torrent.size}" type="application/x-bittorrent" />
    <torznab:attr name="category" value="2030" />
    <torznab:attr name="size" value="${torrent.size}" />
    <torznab:attr name="seeders" value="${torrent.seeders}" />
    <torznab:attr name="peers" value="${torrent.seeders + 1}" />
    <torznab:attr name="infohash" value="${torrent.hash}" />
${torrent.tmdbId === undefined ? '' : `    <torznab:attr name="tmdbid" value="${torrent.tmdbId}" />\n`}    <torznab:attr name="downloadvolumefactor" value="${torrent.freeleech ? 0 : 1}" />
  </item>`;
}

export function torznabFeed(torrents: FakeTorrent[], downloadBase?: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:torznab="http://torznab.com/schemas/2015/feed">
  <channel>
    <title>Tracker test</title>
${torrents.map((torrent) => torznabItem(torrent, downloadBase)).join('\n')}
  </channel>
</rss>`;
}

export function sendXml(response: http.ServerResponse, status: number, body: string): void {
  response.writeHead(status, { 'content-type': 'application/xml; charset=utf-8' });
  response.end(body);
}

/**
 * Traite une requête Torznab : clé vérifiée, `search` renvoie les torrents dont le nom contient
 * la requête, `movie` et `tvsearch` ceux de l'identifiant TMDB demandé.
 */
export function handleTorznab(
  url: URL,
  response: http.ServerResponse,
  torrents: FakeTorrent[],
  downloadBase?: string,
): void {
  if (url.searchParams.get('apikey') !== FAKE_KEY) {
    sendXml(
      response,
      401,
      '<?xml version="1.0"?>\n<error code="100" description="Invalid API Key" />',
    );
    return;
  }
  const kind = url.searchParams.get('t');
  const tmdb = Number(url.searchParams.get('tmdbid'));
  const query = (url.searchParams.get('q') ?? '').toLowerCase();
  const limit = Number(url.searchParams.get('limit') ?? 25);
  let found: FakeTorrent[] = [];
  if (kind === 'movie' || kind === 'tvsearch') found = torrents.filter((t) => t.tmdbId === tmdb);
  else if (kind === 'search')
    found = torrents.filter((t) => t.name.toLowerCase().replace(/\./g, ' ').includes(query));
  sendXml(response, 200, torznabFeed(found.slice(0, limit), downloadBase));
}
