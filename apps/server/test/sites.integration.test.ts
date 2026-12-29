import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  DownloadItem,
  EnqueueResult,
  PlaybackSession,
  SiteStreams,
  StreamingSiteTestResult,
} from '@lumiere/shared';
import { buildApp } from '../src/app';
import { loadConfig } from '../src/config/env';
import { createContainer, stopServices, type Container } from '../src/container';
import { createLogger } from '../src/core/logger';
import { json, listen, sendBytes, tmdbCatalogRoute, type FakeTitle } from './helpers/fakes';

/**
 * Test d'intégration des sites de streaming : un faux site (recherche, page du film, page
 * d'une série et de ses épisodes) intègre deux lecteurs d'hébergeurs, l'un qui sert un MP4,
 * l'autre une playlist HLS cachée dans un script packé. Les hébergeurs refusent toute requête
 * sans la page du lecteur comme Referer. Lumière trouve les flux, les télécharge (ffmpeg pour
 * le HLS, segments déguisés en images compris) et lit le flux HLS.
 */
const hasFfmpeg =
  spawnSync('ffmpeg', ['-hide_banner', '-version']).status === 0 &&
  spawnSync('ffprobe', ['-hide_banner', '-version']).status === 0;

const TITLES: FakeTitle[] = [
  { id: 42, kind: 'movie', name: 'Test Movie', date: '2024-05-01', imdb: 'tt0000042' },
  { id: 43, kind: 'movie', name: 'Test Movie 2', date: '2026-05-01', imdb: 'tt0000043' },
  { id: 77, kind: 'tv', name: 'Test Show', date: '2023-01-01', imdb: 'tt0000077' },
];
/** Fichier MP4 de l'hébergeur direct (en-tête « ftyp », plus de 20 Mo). */
const MP4 = Buffer.concat([
  Buffer.from([0, 0, 0, 0x18]),
  Buffer.from('ftypisom'),
  crypto.randomBytes(21 * 1024 * 1024),
]);
const CHROME = {
  videoCodecs: ['h264', 'vp9', 'av1'],
  audioCodecs: ['aac', 'mp3', 'opus', 'flac'],
  containers: ['mp4', 'webm'],
};

let server: http.Server;
let container: Container;
let app: FastifyInstance;
let workDir: string;
let hlsDir: string;
let baseUrl = '';
let origin = '';
const refused: string[] = [];

/** Script packé (p,a,c,k,e,d) comme ceux des hébergeurs. */
function pack(source: string): string {
  const words = [...new Set(source.match(/\b\w+\b/g) ?? [])];
  const payload = source.replace(/\b\w+\b/g, (word) => words.indexOf(word).toString(36));
  return `eval(function(p,a,c,k,e,d){return p}('${payload}',36,${words.length},'${words.join('|')}'.split('|'),0,{}))`;
}

function page(response: http.ServerResponse, body: string): void {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  response.end(`<!doctype html><html><body>${body}</body></html>`);
}

/** Un hébergeur n'accepte que les requêtes venues de sa page de lecteur. */
function checkReferer(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  expected: string,
): boolean {
  if ((request.headers.referer ?? '').startsWith(`${baseUrl}${expected}`)) return true;
  refused.push(request.url ?? '');
  response.writeHead(403).end('Forbidden');
  return false;
}

function startServer(): Promise<string> {
  server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://x');
    const route = url.pathname;
    if (tmdbCatalogRoute(TITLES, route.replace(/^\/3/, ''), response)) return;
    if (route.startsWith('/3/')) {
      json(response, 404, { status_code: 34 });
      return;
    }
    // Le site : recherche, fiches, épisodes.
    if (route === '/recherche') {
      const q = (url.searchParams.get('q') ?? '').toLowerCase();
      page(
        response,
        q.includes('test movie')
          ? `<a href="/film/test-movie-2-2026">Test Movie 2 (2026)</a>
             <a href="/film/test-movie-2024">Test Movie (2024)</a>
             <a href="/contact">Contact</a>`
          : '<p>Aucun résultat</p>',
      );
      return;
    }
    if (route === '/film/test-movie-2024') {
      page(
        response,
        `<h1>Test Movie</h1>
         <iframe src="https://www.youtube.com/embed/bande-annonce"></iframe>
         <ul><li data-url="${baseUrl}/hote-hls/e/abc123">Lecteur 1</li>
         <li><iframe data-src="/hote-mp4/embed-xyz.html"></iframe></li></ul>`,
      );
      return;
    }
    if (route === '/serie/test-show') {
      page(
        response,
        `<a href="/serie/test-show/saison-1">Saison 1</a><a href="/serie/test-show/saison-2">Saison 2</a>`,
      );
      return;
    }
    if (route === '/serie/test-show/saison-2') {
      page(
        response,
        `<a href="/serie/test-show/saison-2/episode-1">Épisode 1</a>
         <a href="/serie/test-show/saison-2/episode-3">Épisode 3</a>`,
      );
      return;
    }
    if (route === '/serie/test-show/saison-2/episode-3') {
      page(response, `<iframe src="/hote-mp4/embed-xyz.html"></iframe>`);
      return;
    }
    // Hébergeur MP4 : page du lecteur, puis fichier (Referer : la page du lecteur).
    if (route === '/hote-mp4/embed-xyz.html') {
      page(
        response,
        `<video controls><source src="/hote-mp4/v/film.mp4" type="video/mp4"></video>`,
      );
      return;
    }
    if (route === '/hote-mp4/v/film.mp4') {
      if (checkReferer(request, response, '/hote-mp4/embed-xyz.html'))
        sendBytes(request, response, MP4, 'video/mp4');
      return;
    }
    // Hébergeur HLS : lecteur packé, playlists et segments déguisés en images.
    if (route === '/hote-hls/e/abc123') {
      if (!checkReferer(request, response, '/film/')) return;
      page(
        response,
        `<script>${pack(`jwplayer("v").setup({sources:[{file:"${baseUrl}/hote-hls/hls/master.m3u8"}]})`)}</script>`,
      );
      return;
    }
    const hls = /^\/hote-hls\/hls\/(.+)$/.exec(route);
    if (hls?.[1]) {
      if (!checkReferer(request, response, '/hote-hls/e/abc123')) return;
      if (hls[1] === 'master.m3u8') {
        response.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' });
        response.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=200000,RESOLUTION=160x90\nindex.m3u8\n');
        return;
      }
      if (hls[1] === 'index.m3u8') {
        const text = fs
          .readFileSync(path.join(hlsDir, 'index.m3u8'), 'utf8')
          .replace(/seg(\d+)\.ts/g, 'img/seg$1.jpg');
        response.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' });
        response.end(text);
        return;
      }
      const segment = /^img\/seg(\d+)\.jpg$/.exec(hls[1]);
      const file = segment && path.join(hlsDir, `seg${segment[1]}.ts`);
      if (file && fs.existsSync(file)) {
        response.writeHead(200, { 'content-type': 'image/jpeg' });
        response.end(fs.readFileSync(file));
        return;
      }
    }
    response.writeHead(404).end();
  });
  return listen(server);
}

async function waitDone(ids: number[], timeoutMs = 60_000): Promise<DownloadItem[]> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const items = ids.map((id) => container.downloads.get(id));
    if (items.every((item) => item.status === 'completed' || item.status === 'failed'))
      return items;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Téléchargements trop longs');
}

function titleId(tmdbId: number, kind: 'movie' | 'series'): number {
  const row = container.titles.findByTmdbId(kind, tmdbId);
  if (!row) throw new Error(`Titre ${tmdbId} absent du catalogue`);
  return row.id;
}

async function siteStreams(url: string): Promise<SiteStreams> {
  const response = await app.inject({ method: 'GET', url });
  expect(response.statusCode).toBe(200);
  return response.json<SiteStreams>();
}

beforeAll(async () => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumiere-sites-'));
  hlsDir = path.join(workDir, 'hls');
  fs.mkdirSync(hlsDir);
  if (hasFfmpeg) {
    // Flux HLS de 4 min 10 (au-delà du seuil des bandes-annonces), en segments de 10 s.
    const generated = spawnSync('ffmpeg', [
      ...['-hide_banner', '-loglevel', 'error', '-y'],
      ...['-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=12'],
      ...['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=22050'],
      ...['-t', '250', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '120'],
      ...['-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '24k'],
      ...['-f', 'hls', '-hls_time', '10', '-hls_playlist_type', 'vod'],
      ...[
        '-hls_segment_filename',
        path.join(hlsDir, 'seg%03d.ts'),
        path.join(hlsDir, 'index.m3u8'),
      ],
    ]);
    expect(generated.status).toBe(0);
  }
  baseUrl = await startServer();
  const config = loadConfig({
    DATA_DIR: path.join(workDir, 'data'),
    CHROMIUM_PATH: 'off',
    STREMIO_ADDON_URLS: '',
    TMDB_API_KEY: 'cle',
    TMDB_API_BASE_URL: `${baseUrl}/3`,
    LOG_LEVEL: 'silent',
    LOG_PRETTY: 'false',
  });
  container = createContainer(config, createLogger({ level: 'silent', pretty: false }));
  await container.ffmpeg.detect();
  container.downloads.start();
  app = await buildApp(container);
  await app.listen({ host: '127.0.0.1', port: 0 });
  container.relay.setListeningAddress(app.server.address());
  origin = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  await container.catalog.refresh('movie');
  await container.catalog.refresh('series');
  await container.settings.update({
    streamingSites: [
      {
        id: 'site1',
        name: 'Site test',
        movieUrl: `${baseUrl}/recherche?q={titre}`,
        seriesUrl: `${baseUrl}/serie/{slug}`,
      },
    ],
  });
}, 120_000);

afterAll(async () => {
  await app?.close();
  if (container) await stopServices(container);
  server?.close();
  if (workDir) fs.rmSync(workDir, { recursive: true, force: true });
});

describe('sites de streaming', () => {
  it('refuse un site sans adresse', async () => {
    await expect(
      container.settings.update({
        streamingSites: [{ id: '', name: 'Vide', movieUrl: '', seriesUrl: ' ' }],
      }),
    ).rejects.toThrow(/ni adresse/);
  });

  it('trouve les flux d’un film : recherche, page du film, lecteurs intégrés', async () => {
    const id = titleId(42, 'movie');
    const result = await siteStreams(`/api/titles/${id}/sites/site1`);
    expect(result.pageUrl).toBe(`${baseUrl}/film/test-movie-2024`);
    const names = result.files.map((file) => file.name);
    expect(names).toContain('Test Movie (2024) - 127.0.0.1.mp4');
    expect(result.files.find((file) => file.path.includes('/direct/'))?.size).toBe(MP4.length);
    if (hasFfmpeg) {
      const hls = result.files.find((file) => file.path.includes('/hls/'));
      expect(hls?.label).toMatch(/HLS · 90p · 4 min/);
    }
    // La bande-annonce YouTube n'est jamais ouverte, et chaque hébergeur a reçu son Referer.
    expect(refused).toEqual([]);
  });

  it('suit la saison puis l’épisode sur la page d’une série', async () => {
    const id = titleId(77, 'series');
    const result = await siteStreams(`/api/titles/${id}/sites/site1?season=2&episode=3`);
    expect(result.pageUrl).toBe(`${baseUrl}/serie/test-show/saison-2/episode-3`);
    expect(result.files).toHaveLength(1);
    expect(result.files[0]).toMatchObject({ season: 2, episode: 3 });
    expect(result.files[0]?.name).toBe('Test Show S02E03 - 127.0.0.1.mp4');

    const missing = await siteStreams(`/api/titles/${id}/sites/site1?season=2&episode=9`);
    expect(missing.files).toEqual([]);
    expect(missing.notice).toMatch(/Aucun flux vidéo trouvé pour l’épisode 2×9/);
  });

  it('télécharge un flux MP4 avec le Referer du lecteur, rangé avec le film', async () => {
    const id = titleId(42, 'movie');
    const { files } = await siteStreams(`/api/titles/${id}/sites/site1`);
    const file = files.find((item) => item.path.includes('/direct/'));
    const response = await app.inject({
      method: 'POST',
      url: '/api/downloads',
      payload: { files: [{ path: file?.path, titleId: id }] },
    });
    expect(response.statusCode).toBe(201);
    const [created] = response.json<EnqueueResult>().created;
    const [done] = await waitDone([created?.id as number]);
    expect(done?.status).toBe('completed');
    expect(done?.targetPath).toContain(path.join('Films', 'Test Movie (2024)'));
    expect(fs.readFileSync(done?.targetPath as string).equals(MP4)).toBe(true);
  }, 60_000);

  it('teste un site avec le film le plus populaire', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/settings/test-streaming-site',
      payload: {
        site: {
          id: 'essai',
          name: 'Essai',
          movieUrl: `${baseUrl}/recherche?q={titre}`,
          seriesUrl: '',
        },
      },
    });
    const result = response.json<StreamingSiteTestResult>();
    expect(result.ok).toBe(true);
    expect(result.message).toMatch(/flux trouvé/);
  });
});

describe.skipIf(!hasFfmpeg)('flux HLS (ffmpeg)', () => {
  async function hlsFile() {
    const { files } = await siteStreams(`/api/titles/${titleId(42, 'movie')}/sites/site1`);
    const file = files.find((item) => item.path.includes('/hls/'));
    expect(file).toBeDefined();
    return file as NonNullable<typeof file>;
  }

  it('se lit par le relais (remultiplexage, segments déguisés compris)', async () => {
    const file = await hlsFile();
    const response = await app.inject({
      method: 'POST',
      url: '/api/playback/sessions',
      payload: { media: { type: 'remote', path: file.path }, capabilities: CHROME },
    });
    expect(response.statusCode).toBe(200);
    const session = response.json<PlaybackSession>();
    expect(session.mode).toBe('remux');
    expect(session.duration).toBeGreaterThan(240);
    const stream = await fetch(`${origin}${session.streamUrl}?start=120&stream=s1`);
    expect(stream.status).toBe(200);
    const reader = stream.body?.getReader();
    const first = await reader?.read();
    await reader?.cancel();
    expect(
      Buffer.from(first?.value ?? [])
        .subarray(4, 8)
        .toString(),
    ).toBe('ftyp');
  }, 60_000);

  it('se télécharge en MP4', async () => {
    const file = await hlsFile();
    const id = titleId(42, 'movie');
    const response = await app.inject({
      method: 'POST',
      url: '/api/downloads',
      payload: { files: [{ path: file.path, titleId: id }] },
    });
    const [created] = response.json<EnqueueResult>().created;
    const [done] = await waitDone([created?.id as number], 90_000);
    expect(done?.error ?? null).toBeNull();
    expect(done?.status).toBe('completed');
    const probe = spawnSync('ffprobe', [
      ...['-v', 'error', '-show_entries', 'format=duration,format_name', '-of', 'json'],
      done?.targetPath as string,
    ]);
    const format = JSON.parse(probe.stdout.toString()).format as {
      duration: string;
      format_name: string;
    };
    expect(format.format_name).toContain('mp4');
    expect(Number(format.duration)).toBeGreaterThan(240);
    expect(refused).toEqual([]);
  }, 120_000);
});
