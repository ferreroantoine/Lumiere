import { describe, expect, it } from 'vitest';
import {
  expandContent,
  extractEmbeds,
  extractLinks,
  extractMedia,
  looksLikeChallenge,
  scoreEpisodeLink,
  scoreTitleLink,
  unpackScripts,
} from '../src/modules/source/sites/extract';
import { bestVariant, parsePlaylist, rewritePlaylist } from '../src/modules/source/sites/hls';
import { scrapeSite, type PageFetcher } from '../src/modules/source/sites/site-scraper';
import { isHlsSitePath, parseSitePath, sitePath } from '../src/modules/source/sites/site-path';
import { fillSiteUrl, slugify, type SiteTarget } from '../src/modules/source/sites/site-url';

const MOVIE: SiteTarget = {
  kind: 'movie',
  tmdbId: 438631,
  imdbId: 'tt1160419',
  title: 'Dune',
  originalTitle: 'Dune',
  year: 2021,
  season: null,
  episode: null,
};

const EPISODE: SiteTarget = {
  kind: 'series',
  tmdbId: 1396,
  imdbId: 'tt0903747',
  title: 'L’Été où…',
  originalTitle: 'The Summer I',
  year: 2022,
  season: 2,
  episode: 5,
};

/** Script packé de la même forme que ceux des hébergeurs (p,a,c,k,e,d). */
function pack(source: string): string {
  const words = [...new Set(source.match(/\b\w+\b/g) ?? [])];
  const encode = (index: number): string => index.toString(36);
  const payload = source.replace(/\b\w+\b/g, (word) => encode(words.indexOf(word)));
  return `eval(function(p,a,c,k,e,d){e=function(c){return c.toString(36)};if(!''.replace(/^/,String)){while(c--){d[c.toString(a)]=k[c]||c.toString(a)}k=[function(e){return d[e]}];e=function(){return'\\\\w+'};c=1};while(c--){if(k[c]){p=p.replace(new RegExp('\\\\b'+e(c)+'\\\\b','g'),k[c])}}return p}('${payload.replace(/'/g, "\\'")}',36,${words.length},'${words.join('|')}'.split('|'),0,{}))`;
}

describe('adresses des sites', () => {
  it('remplace les repères (titre encodé, slug, saison et épisode sur deux chiffres)', () => {
    expect(fillSiteUrl('https://s.example/movie/{tmdb}?t={titre}&y={annee}', MOVIE)).toBe(
      'https://s.example/movie/438631?t=Dune&y=2021',
    );
    expect(fillSiteUrl('https://s.example/{slug}/s{saison2}e{episode2}/{imdb}', EPISODE)).toBe(
      'https://s.example/l-ete-ou/s02e05/tt0903747',
    );
    expect(slugify('Spider-Man : Across the Spider-Verse')).toBe(
      'spider-man-across-the-spider-verse',
    );
  });

  it('chemins des flux : format, titre et épisode retrouvés', () => {
    const path = sitePath({
      siteId: 'abc',
      format: 'hls',
      kind: 'series',
      tmdbId: 1396,
      season: 2,
      episode: 5,
      fileName: 'Show S02E05 - host 720p HLS.mp4',
    });
    expect(path).toBe('/@site/abc/hls/series/1396/2x5/Show S02E05 - host 720p HLS.mp4');
    expect(parseSitePath(path)).toMatchObject({ siteId: 'abc', season: 2, episode: 5 });
    expect(isHlsSitePath(path)).toBe(true);
    expect(isHlsSitePath('/@site/abc/direct/movie/1/x.mp4')).toBe(false);
    expect(parseSitePath('/@stremio/movie/tt1/x.mkv')).toBeNull();
  });
});

describe('extraction des flux', () => {
  it('trouve les flux écrits en clair, échappés ou en balise <video>', () => {
    const html = `
      <video><source src="/media/film-1080p.mp4" type="video/mp4"></video>
      <script>var player = jwplayer('p').setup({ sources: [{ file: "https:\\/\\/cdn.host\\/hls\\/master.m3u8?token=a\\u0026e=1" }] });</script>
      <script>var trailer = "https://cdn.host/trailer.mp4";</script>`;
    const media = extractMedia(expandContent(html), 'https://site.example/film/1');
    expect(media).toEqual(
      expect.arrayContaining([
        { url: 'https://site.example/media/film-1080p.mp4', hint: 'file' },
        { url: 'https://cdn.host/hls/master.m3u8?token=a&e=1', hint: 'hls' },
      ]),
    );
    expect(media.some((item) => item.url.includes('trailer'))).toBe(false);
  });

  it('déplie les scripts packés des hébergeurs', () => {
    const script = pack(
      `var player=new Clappr.Player({source:"https://edge1.cdn.example/v/abc/master.m3u8",parentId:"#vplayer"})`,
    );
    expect(unpackScripts(script)[0]).toContain('https://edge1.cdn.example/v/abc/master.m3u8');
    const media = extractMedia(
      expandContent(`<script>${script}</script>`),
      'https://host.example/e/abc',
    );
    expect(media).toEqual([{ url: 'https://edge1.cdn.example/v/abc/master.m3u8', hint: 'hls' }]);
  });

  it('décode une adresse en base64', () => {
    const encoded = Buffer.from('https://cdn.example/file/movie.mp4').toString('base64');
    const media = extractMedia(
      expandContent(`<script>play(atob("${encoded}"))</script>`),
      'https://a.example/',
    );
    expect(media).toEqual([{ url: 'https://cdn.example/file/movie.mp4', hint: 'file' }]);
  });

  it('repère les lecteurs intégrés, sans bandes-annonces ni réseaux sociaux', () => {
    const html = `
      <iframe src="https://www.youtube.com/embed/trailer"></iframe>
      <iframe data-src="//player.host/e/xyz789" class="lazy"></iframe>
      <li data-url="https://other.host/embed-abc.html">Lecteur 2</li>
      <script>var alt = "https://third.host/v/qwe123";</script>
      <script src="https://cdn.site/js/app.js"></script>`;
    expect(extractEmbeds(html, 'https://site.example/film/1')).toEqual([
      'https://player.host/e/xyz789',
      'https://other.host/embed-abc.html',
      'https://third.host/v/qwe123',
    ]);
  });

  it('reconnaît une vérification anti-robot', () => {
    expect(looksLikeChallenge(403, '<title>Just a moment...</title>')).toBe(true);
    expect(looksLikeChallenge(200, '<title>Dune</title>')).toBe(false);
  });
});

describe('navigation vers le titre', () => {
  const host = 'site.example';
  const link = (url: string, text: string) => ({ url: `https://${host}${url}`, text });

  it('préfère le bon titre et la bonne année', () => {
    const links = extractLinks(
      `<a href="/films/dune-2021.html"><img alt="Dune"> Dune (2021)</a>
       <a href="/films/dune-deuxieme-partie.html">Dune : Deuxième partie (2024)</a>
       <a href="/films/dune-1984.html">Dune (1984)</a>
       <a href="https://ads.example/x">Dune</a>`,
      `https://${host}/search?q=dune`,
    );
    const scores = links.map((item) => [item.url, scoreTitleLink(item, MOVIE, host)] as const);
    const best = [...scores].sort((a, b) => b[1] - a[1])[0];
    expect(best?.[0]).toBe(`https://${host}/films/dune-2021.html`);
    expect(scores.find(([url]) => url.includes('deuxieme'))?.[1]).toBeLessThan(8);
    expect(scores.find(([url]) => url.includes('1984'))?.[1]).toBeLessThan(8);
    expect(scores.find(([url]) => url.includes('ads'))?.[1]).toBe(0);
  });

  it('trouve l’épisode dans les liens d’une série', () => {
    expect(scoreEpisodeLink(link('/serie/x/saison-2/episode-5', 'Épisode 5'), 2, 5)).toBe(10);
    expect(scoreEpisodeLink(link('/serie/x/s02e05', ''), 2, 5)).toBe(10);
    expect(scoreEpisodeLink(link('/serie/x/saison-2/episode-15', 'Épisode 15'), 2, 5)).toBe(0);
    expect(scoreEpisodeLink(link('/serie/x/saison-1/episode-5', 'Épisode 5'), 2, 5)).toBeLessThan(
      8,
    );
  });
});

describe('playlists HLS', () => {
  const master = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud-hi",NAME="Français",LANGUAGE="fr",URI="audio/fr.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud-lo",NAME="Français",LANGUAGE="fr",URI="audio/fr-lo.m3u8"',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="FR",URI="subs/fr.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,AUDIO="aud-lo"',
    'low/index.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080,AUDIO="aud-hi",SUBTITLES="subs"',
    'https://cdn2.example/hi/index.m3u8?sig=1',
    '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=100000,URI="iframes.m3u8"',
  ].join('\n');

  it('choisit la meilleure variante', () => {
    const playlist = parsePlaylist(master);
    expect(playlist.type).toBe('master');
    if (playlist.type !== 'master') return;
    expect(bestVariant(playlist.variants)).toMatchObject({ height: 1080, audioGroup: 'aud-hi' });
  });

  it('ne garde que la meilleure variante et ses pistes audio, adresses relayées', () => {
    const mapped: string[] = [];
    const rewritten = rewritePlaylist(master, 'https://cdn.example/v/master.m3u8', (url, kind) => {
      mapped.push(`${kind}:${url}`);
      return `/relais/${mapped.length}`;
    });
    expect(mapped).toEqual([
      'playlist:https://cdn.example/v/audio/fr.m3u8',
      'playlist:https://cdn2.example/hi/index.m3u8?sig=1',
    ]);
    expect(rewritten).toContain('URI="/relais/1"');
    expect(rewritten).not.toContain('low/index.m3u8');
    expect(rewritten).not.toContain('SUBTITLES"');
    expect(rewritten).not.toContain('I-FRAME');
  });

  it('relaie segments, clé et segment d’initialisation', () => {
    const media = [
      '#EXTM3U',
      '#EXT-X-TARGETDURATION:6',
      '#EXT-X-KEY:METHOD=AES-128,URI="/keys/k1"',
      '#EXT-X-MAP:URI="init.mp4"',
      '#EXTINF:6.0,',
      'seg-1.m4s',
      '#EXTINF:4.5,',
      'seg-2.m4s',
      '#EXT-X-ENDLIST',
    ].join('\n');
    expect(parsePlaylist(media)).toEqual({ type: 'media', duration: 10.5, segments: 2 });
    const kinds: string[] = [];
    rewritePlaylist(media, 'https://cdn.example/v/index.m3u8', (url, kind) => {
      kinds.push(`${kind}:${url}`);
      return 'x';
    });
    expect(kinds).toEqual([
      'key:https://cdn.example/keys/k1',
      'init:https://cdn.example/v/init.mp4',
      'segment:https://cdn.example/v/seg-1.m4s',
      'segment:https://cdn.example/v/seg-2.m4s',
    ]);
  });
});

describe('dernier recours : navigateur sans interface', () => {
  const target: SiteTarget = {
    kind: 'movie',
    tmdbId: 42,
    imdbId: null,
    title: 'Test Movie',
    originalTitle: 'Test Movie',
    year: 2024,
    season: null,
    episode: null,
  };
  const pages: Record<string, string> = {
    'https://site.test/?s=Test': '<a href="/film/test-movie-2024">Test Movie (2024)</a>',
    // Lecteur en JavaScript : aucune adresse de flux dans la page.
    'https://site.test/film/test-movie-2024': '<div id="app"></div><script src="/app.js"></script>',
  };
  const fetchPage: PageFetcher = async (url) => ({ url, status: 200, html: pages[url] ?? '' });

  it('ouvre la page du titre (la plus profonde) dans le navigateur', async () => {
    const sniffed: string[] = [];
    const result = await scrapeSite('https://site.test/?s=Test', target, fetchPage, {
      signal: AbortSignal.timeout(5000),
      sniff: async (url, { referer }) => {
        sniffed.push(`${url} ← ${referer}`);
        return [{ url: 'https://cdn.test/master.m3u8', hint: 'hls', referer: url }];
      },
    });
    expect(sniffed).toEqual(['https://site.test/film/test-movie-2024 ← https://site.test/?s=Test']);
    expect(result.pageUrl).toBe('https://site.test/film/test-movie-2024');
    expect(result.streams.map((stream) => stream.url)).toEqual(['https://cdn.test/master.m3u8']);
  });

  it('essaie aussi une page trop lente pour une simple requête', async () => {
    const result = await scrapeSite(
      'https://slow.test/embed/42',
      target,
      () => Promise.reject(new Error('délai dépassé')),
      {
        signal: AbortSignal.timeout(5000),
        sniff: async (url) => [{ url: 'https://cdn.test/a.m3u8', hint: 'hls', referer: url }],
      },
    );
    expect(result.error).toBeNull();
    expect(result.streams).toHaveLength(1);
  });
});
