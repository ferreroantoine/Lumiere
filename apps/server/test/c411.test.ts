import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  C411Client,
  magnetLink,
  matchesTitle,
  parseScope,
  parseTorznab,
  releasesFor,
  toRelease,
  torznabError,
  type C411Title,
  type TorznabItem,
} from '../src/modules/source/c411/c411.client';
import { AppError } from '../src/core/errors';
import {
  FAKE_KEY,
  handleTorznab,
  hashOf,
  torznabFeed,
  type FakeTorrent,
} from './helpers/fake-torznab';
import { listen } from './helpers/fakes';

const DUNE: C411Title = {
  kind: 'movie',
  tmdbId: 438631,
  title: 'Dune',
  originalTitle: 'Dune',
  year: 2021,
};

const SITE = 'https://tracker.test';

function item(fields: Partial<TorznabItem> & { title: string }): TorznabItem {
  return {
    hash: hashOf(1),
    size: 1000,
    seeders: 10,
    peers: 11,
    freeleech: false,
    publishedAt: null,
    tmdbId: null,
    ...fields,
  };
}

function release(name: string, kind: C411Title['kind'], extra: Partial<TorznabItem> = {}) {
  const result = toRelease(item({ title: name, ...extra }), kind, SITE);
  if (!result) throw new Error('release illisible');
  return result;
}

describe('réponse Torznab', () => {
  const feed = torznabFeed([
    {
      name: 'Dune.2021.MULTi.VFF.2160p.WEB.DV.HDR10Plus.EAC3.5.1.Atmos.H265-BYOR',
      hash: hashOf(0xabc),
      size: 18838907238,
      seeders: 61,
      tmdbId: 438631,
      freeleech: true,
    },
    { name: 'Sans.empreinte', hash: 'pas-un-hash', size: 1, seeders: 0 },
  ]);

  it('lit titre, empreinte, taille, seeders, identifiant TMDB et freeleech', () => {
    const [first, second] = parseTorznab(feed);
    expect(first).toEqual({
      title: 'Dune.2021.MULTi.VFF.2160p.WEB.DV.HDR10Plus.EAC3.5.1.Atmos.H265-BYOR',
      hash: hashOf(0xabc),
      size: 18838907238,
      seeders: 61,
      peers: 62,
      freeleech: true,
      publishedAt: '2026-12-11T01:28:14.000Z',
      tmdbId: 438631,
    });
    expect(second?.hash).toBeNull();
  });

  it('décode les entités XML et les sections CDATA', () => {
    const xml = `<rss><channel><item><title><![CDATA[Tom & Jerry 2021 1080p]]></title>
      <torznab:attr name="infohash" value="${hashOf(2)}" /></item>
      <item><title>Love &amp; Death S01 1080p</title>
      <torznab:attr name="infohash" value="${hashOf(3)}" /></item></channel></rss>`;
    expect(parseTorznab(xml).map((entry) => entry.title)).toEqual([
      'Tom & Jerry 2021 1080p',
      'Love & Death S01 1080p',
    ]);
  });

  it('reconnaît l’erreur de clé invalide', () => {
    expect(torznabError('<error code="100" description="Invalid API Key" />')).toEqual({
      code: 100,
      description: 'Invalid API Key',
    });
    expect(torznabError(feed)).toBeNull();
  });
});

describe('release c411', () => {
  it('ne garde ni lien .torrent ni clé : empreinte, taille, page et magnet reconstruits', () => {
    const [parsed] = parseTorznab(
      torznabFeed([
        {
          name: 'Dune.2021.MULTi.VFF.1080p.WEB.EAC3.5.1.Atmos.H264-BYOR',
          hash: hashOf(0xabc),
          size: 9749671601,
          seeders: 54,
          tmdbId: 438631,
        },
      ]),
    );
    const result = toRelease(parsed as TorznabItem, 'movie', SITE);
    expect(result).toMatchObject({
      id: hashOf(0xabc),
      scope: 'title',
      size: 9749671601,
      seeders: 54,
      info: { resolution: '1080p', videoCodec: 'H.264', group: 'BYOR' },
      pageUrl: `${SITE}/torrents/${hashOf(0xabc)}`,
      magnet: `magnet:?xt=urn:btih:${hashOf(0xabc)}&dn=Dune.2021.MULTi.VFF.1080p.WEB.EAC3.5.1.Atmos.H264-BYOR`,
    });
    expect(result?.info.languages).toContain('MULTi');
    expect(JSON.stringify(result)).not.toContain(FAKE_KEY);
    expect(JSON.stringify(result)).not.toContain('apikey');
  });

  it('écarte un résultat sans empreinte valide', () => {
    expect(toRelease(item({ title: 'X', hash: null }), 'movie', SITE)).toBeNull();
  });

  it('encode le nom dans le magnet', () => {
    expect(magnetLink(hashOf(1), 'Tom & Jerry (2021)')).toBe(
      `magnet:?xt=urn:btih:${hashOf(1)}&dn=Tom%20%26%20Jerry%20(2021)`,
    );
  });
});

describe('saison et épisodes déduits du nom', () => {
  const series = (name: string) => {
    const { scope, season, episodes } = parseScope(name, 'series');
    return { scope, season, episodes };
  };

  it('saison complète', () => {
    expect(series('Breaking.Bad.S01.MULTI.VFF.1080p.BluRay.x265-X')).toEqual({
      scope: 'season',
      season: 1,
      episodes: null,
    });
    expect(series('Le.Bureau.Saison.2.FRENCH.720p')).toMatchObject({ scope: 'season', season: 2 });
  });

  it('épisode et plage d’épisodes', () => {
    expect(series('Show.S02E05.MULTi.1080p')).toEqual({
      scope: 'episode',
      season: 2,
      episodes: '5',
    });
    expect(series('Show.S02E01-E06.MULTi.1080p')).toMatchObject({
      scope: 'episode',
      episodes: '1-6',
    });
    expect(series('Show.S02E01E02.MULTi.1080p')).toMatchObject({ episodes: '1-2' });
  });

  it('intégrale et plage de saisons : tout le titre', () => {
    expect(series('Breaking.Bad.INTEGRALE.MULTI.VFF.1080p.BLURAY.REMUX').scope).toBe('title');
    expect(series('Show.COMPLETE.SERIES.1080p').scope).toBe('title');
    expect(series('Show.S01-S05.MULTi.1080p').scope).toBe('title');
    expect(series('Show.S01.S05.MULTi.1080p').scope).toBe('title');
  });

  it('un film couvre tout le titre, même avec un « S » dans le nom', () => {
    expect(parseScope('Movie.S01.2021.1080p', 'movie')).toMatchObject({
      scope: 'title',
      season: null,
    });
  });

  it('repère le contenu bonus', () => {
    expect(parseScope('Breaking.Bad.S01.BONUS.VOSTFR.480p', 'series').bonus).toBe(true);
    expect(parseScope('Breaking.Bad.S01.MULTI.1080p', 'series').bonus).toBe(false);
  });
});

describe('choix par TMDB ou par titre', () => {
  it('même identifiant TMDB, ou autre identifiant écarté', () => {
    expect(matchesTitle(item({ title: 'Autre.Titre.2021', tmdbId: 438631 }), DUNE)).toBe(true);
    expect(matchesTitle(item({ title: 'Dune.2021.1080p', tmdbId: 841 }), DUNE)).toBe(false);
  });

  it('sans identifiant : même titre (accents, casse) et année à un an près', () => {
    expect(matchesTitle(item({ title: 'DÛNE.2022.1080p.WEB-X' }), DUNE)).toBe(true);
    expect(matchesTitle(item({ title: 'Dune.1984.1080p.BluRay-X' }), DUNE)).toBe(false);
    expect(matchesTitle(item({ title: 'Dune.Part.Two.2024.1080p-X' }), DUNE)).toBe(false);
  });

  it('une série ne dépend pas de l’année', () => {
    const wanted: C411Title = {
      ...DUNE,
      kind: 'series',
      title: 'Le Bureau',
      originalTitle: 'The Office',
      year: 2005,
    };
    expect(matchesTitle(item({ title: 'The.Office.S02.MULTi.1080p-X' }), wanted)).toBe(true);
  });
});

describe('releases d’une saison', () => {
  it('saisons complètes d’abord, puis intégrales, épisodes dans l’ordre, bonus à la fin', () => {
    const releases = [
      release('Show.S02E03.1080p', 'series'),
      release('Show.S01.1080p', 'series'),
      release('Show.S02E01.1080p', 'series'),
      release('Show.INTEGRALE.1080p', 'series'),
      release('Show.S02.BONUS.1080p', 'series'),
      release('Show.S02.720p', 'series', { seeders: 5 }),
      release('Show.S02.1080p', 'series', { seeders: 3 }),
    ];
    expect(releasesFor(releases, 2).map((entry) => entry.name)).toEqual([
      'Show.S02.1080p',
      'Show.S02.720p',
      'Show.INTEGRALE.1080p',
      'Show.S02E01.1080p',
      'Show.S02E03.1080p',
      'Show.S02.BONUS.1080p',
    ]);
    expect(releasesFor(releases, null)).toHaveLength(7);
  });

  it('film : meilleure résolution d’abord, puis le plus de seeders', () => {
    const releases = [
      release('Dune.2021.1080p.WEB-X', 'movie', { hash: hashOf(1), seeders: 5 }),
      release('Dune.2021.2160p.WEB-X', 'movie', { hash: hashOf(2), seeders: 1 }),
      release('Dune.2021.1080p.BluRay-X', 'movie', { hash: hashOf(3), seeders: 50 }),
    ];
    expect(releasesFor(releases, null).map((entry) => entry.id)).toEqual([
      hashOf(2),
      hashOf(3),
      hashOf(1),
    ]);
  });
});

describe('client c411 (faux Torznab)', () => {
  const TORRENTS: FakeTorrent[] = [
    {
      name: 'Dune.2021.MULTi.VFF.2160p.WEB.H265-BYOR',
      hash: hashOf(1),
      size: 100,
      seeders: 61,
      tmdbId: 438631,
    },
    {
      name: 'Dune.2021.MULTi.VFF.1080p.WEB.H264-BYOR',
      hash: hashOf(2),
      size: 50,
      seeders: 54,
      tmdbId: 438631,
    },
    { name: 'Dune.1984.1080p.BluRay-X', hash: hashOf(3), size: 40, seeders: 3, tmdbId: 841 },
    {
      name: 'Breaking.Bad.S01.MULTI.VFF.1080p.BluRay.x265-X',
      hash: hashOf(4),
      size: 60,
      seeders: 300,
      tmdbId: 1396,
    },
    {
      name: 'Breaking.Bad.S02.MULTI.VFF.1080p.BluRay.x265-X',
      hash: hashOf(5),
      size: 60,
      seeders: 200,
      tmdbId: 1396,
    },
    {
      name: 'Breaking.Bad.INTEGRALE.MULTI.1080p-X',
      hash: hashOf(6),
      size: 600,
      seeders: 24,
      tmdbId: 1396,
    },
    // Pas d'identifiant TMDB : trouvé seulement par le titre.
    { name: 'Le.Bureau.S02.FRENCH.720p.HDTV-X', hash: hashOf(7), size: 20, seeders: 2 },
    { name: 'The.Office.US.S02.720p-X', hash: hashOf(8), size: 20, seeders: 2 },
  ];
  let server: http.Server;
  let apiUrl: string;
  let key: string | null = FAKE_KEY;
  const requests: string[] = [];

  function clientFor(apiKey: () => string | null, url = apiUrl) {
    return new C411Client({ apiUrl: url, apiKey });
  }

  beforeAll(async () => {
    server = http.createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://localhost');
      requests.push(
        [...url.searchParams]
          .filter(([name]) => name !== 'apikey')
          .map(([n, v]) => `${n}=${v}`)
          .join('&'),
      );
      if (url.pathname === '/boom') {
        response.writeHead(500, { 'content-type': 'text/plain' });
        response.end(`oups ${url.searchParams.get('apikey')}`);
        return;
      }
      if (url.pathname === '/erreur') {
        response.writeHead(200, { 'content-type': 'application/xml' });
        response.end(
          `<error code="900" description="requête ${url.searchParams.get('apikey')} refusée" />`,
        );
        return;
      }
      handleTorznab(url, response, TORRENTS);
    });
    apiUrl = `${await listen(server)}/api/torznab`;
  });

  afterAll(() => {
    server.close();
  });

  it('film : recherche par identifiant TMDB, meilleure résolution d’abord', async () => {
    requests.length = 0;
    const releases = await clientFor(() => key).releases(DUNE, null);
    expect(releases.map((entry) => entry.id)).toEqual([hashOf(1), hashOf(2)]);
    expect(requests).toEqual(['limit=100&t=movie&tmdbid=438631']);
  });

  it('série : demande la saison, garde sa saison et les intégrales', async () => {
    requests.length = 0;
    const releases = await clientFor(() => key).releases(
      {
        kind: 'series',
        tmdbId: 1396,
        title: 'Breaking Bad',
        originalTitle: 'Breaking Bad',
        year: 2008,
      },
      2,
    );
    expect(releases.map((entry) => entry.id)).toEqual([hashOf(5), hashOf(6)]);
    expect(requests).toEqual(['limit=100&t=tvsearch&tmdbid=1396&season=2']);
  });

  it('sans résultat par identifiant : repli sur le titre, résultats triés sur le nom', async () => {
    requests.length = 0;
    const releases = await clientFor(() => key).releases(
      { kind: 'series', tmdbId: 2316, title: 'Le Bureau', originalTitle: 'The Office', year: 2005 },
      2,
    );
    expect(releases.map((entry) => entry.id)).toEqual([hashOf(7)]);
    expect(requests).toEqual([
      'limit=100&t=tvsearch&tmdbid=2316&season=2',
      'limit=100&t=search&q=Le Bureau',
    ]);
  });

  it('source désactivée sans clé : aucune requête', async () => {
    requests.length = 0;
    const client = clientFor(() => null);
    expect(client.configured).toBe(false);
    await expect(client.releases(DUNE, null)).rejects.toMatchObject({
      code: 'C411_NOT_CONFIGURED',
      statusCode: 503,
    });
    expect(requests).toEqual([]);
  });

  it('clé refusée : message clair, sans la clé', async () => {
    const wrong = 'mauvaise-cle-secrete';
    const error = await clientFor(() => wrong)
      .releases(DUNE, null)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).message).toMatch(/refusé la clé/);
    expect((error as AppError).message).not.toContain(wrong);
  });

  it('aucune erreur ne contient la clé', async () => {
    for (const path of ['/boom', '/erreur']) {
      const error = await clientFor(() => FAKE_KEY, `${apiUrl.replace('/api/torznab', '')}${path}`)
        .releases(DUNE, null)
        .catch((caught: unknown) => caught);
      expect((error as AppError).message).toBeTruthy();
      expect((error as AppError).message).not.toContain(FAKE_KEY);
    }
  });

  it('serveur injoignable : erreur sans la clé', async () => {
    const error = await clientFor(() => FAKE_KEY, 'http://127.0.0.1:1/api/torznab')
      .releases(DUNE, null)
      .catch((caught: unknown) => caught);
    expect((error as AppError).message).toMatch(/c411 injoignable/);
    expect((error as AppError).message).not.toContain(FAKE_KEY);
  });

  it('test d’une clé : valide ou refusée', async () => {
    await expect(clientFor(() => null).test(FAKE_KEY)).resolves.toBeUndefined();
    await expect(clientFor(() => null).test('autre')).rejects.toMatchObject({
      code: 'UPSTREAM_ERROR',
    });
  });
});
