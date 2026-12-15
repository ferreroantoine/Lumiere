/**
 * Faux Torznab de c411 pour la démonstration hors ligne : mêmes réponses RSS que le tracker
 * (dont les liens .torrent qui embarquent la clé d'API, pour vérifier qu'elle ne ressort pas
 * de Lumière), avec des releases fictives pour chaque titre de démonstration.
 *
 *   GET /c411/api/torznab?t=movie&tmdbid=&apikey=demo
 *   GET /c411/api/torznab?t=tvsearch&tmdbid=&season=&apikey=demo
 *   GET /c411/api/torznab?t=search&q=&apikey=demo
 *
 * Les torrents n'existent pas : seule la liste des sources de la fiche est exercée.
 */
import { createHash } from 'node:crypto';
import type http from 'node:http';
import { DEMO_TITLES, type DemoTitle } from './fake-tmdb';

export const C411_DEMO_KEY = 'demo';

interface DemoTorrent {
  name: string;
  tmdbId: number;
  size: number;
  seeders: number;
}

const GB = 1024 ** 3;

function dotted(title: string): string {
  return title
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/gi, '.')
    .replace(/^\.|\.$/g, '');
}

function torrentsOf(title: DemoTitle): DemoTorrent[] {
  const year = title.date.slice(0, 4);
  const base = dotted(title.originalTitle);
  if (title.kind === 'movie') {
    return [
      {
        name: `${base}.${year}.MULTi.VFF.2160p.WEB.DV.HDR10Plus.EAC3.5.1.H265-DEMO`,
        size: 18 * GB,
        seeders: 61,
      },
      { name: `${base}.${year}.MULTi.VFF.1080p.WEB.EAC3.5.1.H264-DEMO`, size: 9 * GB, seeders: 54 },
      { name: `${base}.${year}.FRENCH.720p.BluRay.AC3.x264-DEMO`, size: 4 * GB, seeders: 7 },
    ].map((torrent) => ({ ...torrent, tmdbId: title.id }));
  }
  const seasons = Object.keys(title.seasons ?? {}).map(Number);
  return [
    ...seasons.flatMap((season) => {
      const code = `S${String(season).padStart(2, '0')}`;
      return [
        {
          name: `${base}.${code}.MULTi.VFF.1080p.WEB.EAC3.5.1.H265-DEMO`,
          size: 20 * GB,
          seeders: 120,
        },
        { name: `${base}.${code}.MULTi.VFF.720p.WEB.AAC.H264-DEMO`, size: 8 * GB, seeders: 40 },
        { name: `${base}.${code}E01.MULTi.1080p.WEB.H264-DEMO`, size: 2 * GB, seeders: 12 },
        { name: `${base}.${code}.BONUS.VOSTFR.1080p.BluRay-DEMO`, size: 1 * GB, seeders: 3 },
      ];
    }),
    { name: `${base}.INTEGRALE.MULTi.VFF.1080p.BluRay.x265-DEMO`, size: 90 * GB, seeders: 22 },
  ].map((torrent) => ({ ...torrent, tmdbId: title.id }));
}

function hashOf(name: string): string {
  return createHash('sha1').update(name).digest('hex');
}

function item(torrent: DemoTorrent): string {
  const hash = hashOf(torrent.name);
  return `  <item>
    <title>${torrent.name}</title>
    <guid>${hash}</guid>
    <link>http://tracker.demo/torrents/${hash}</link>
    <pubDate>Fri, 11 Dec 2026 01:28:14 +0000</pubDate>
    <size>${torrent.size}</size>
    <enclosure url="http://tracker.demo/api?t=get&amp;id=${hash}&amp;apikey=${C411_DEMO_KEY}" length="${torrent.size}" type="application/x-bittorrent" />
    <torznab:attr name="size" value="${torrent.size}" />
    <torznab:attr name="seeders" value="${torrent.seeders}" />
    <torznab:attr name="peers" value="${torrent.seeders + 1}" />
    <torznab:attr name="infohash" value="${hash}" />
    <torznab:attr name="tmdbid" value="${torrent.tmdbId}" />
    <torznab:attr name="downloadvolumefactor" value="1" />
  </item>`;
}

export class FakeTorznab {
  /** Traite une requête du faux tracker ; false si elle ne le concerne pas. */
  handle(url: URL, response: http.ServerResponse): boolean {
    if (url.pathname !== '/c411/api/torznab') return false;
    const send = (status: number, body: string) => {
      response.writeHead(status, { 'content-type': 'application/xml; charset=utf-8' });
      response.end(body);
    };
    if (url.searchParams.get('apikey') !== C411_DEMO_KEY) {
      send(401, '<?xml version="1.0"?>\n<error code="100" description="Invalid API Key" />');
      return true;
    }
    const type = url.searchParams.get('t');
    const query = (url.searchParams.get('q') ?? '').toLowerCase();
    const tmdbId = Number(url.searchParams.get('tmdbid'));
    const season = url.searchParams.get('season');
    const code = season === null ? null : `.S${season.padStart(2, '0')}`;
    let torrents: DemoTorrent[] = [];
    if (type === 'movie' || type === 'tvsearch') {
      torrents = DEMO_TITLES.filter((title) => title.id === tmdbId).flatMap(torrentsOf);
      // Comme le tracker : la saison demandée, plus les intégrales.
      if (code) {
        torrents = torrents.filter(
          (torrent) => torrent.name.includes(code) || torrent.name.includes('.INTEGRALE.'),
        );
      }
    } else if (type === 'search') {
      torrents = DEMO_TITLES.flatMap(torrentsOf).filter((torrent) =>
        torrent.name.toLowerCase().replace(/\./g, ' ').includes(query),
      );
    }
    send(
      200,
      `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:torznab="http://torznab.com/schemas/2015/feed">
  <channel>
    <title>Tracker de démonstration</title>
${torrents.map(item).join('\n')}
  </channel>
</rss>`,
    );
    return true;
  }
}
