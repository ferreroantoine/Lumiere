import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { loadConfig } from '../src/config/env';
import { createContainer, stopServices, type Container } from '../src/container';
import { createLogger } from '../src/core/logger';
import { buildTorrentFile, readTorrentFile } from '../src/modules/torrents/torrent-file';
import { FakeQBittorrent } from './helpers/fake-qbittorrent';
import { FAKE_KEY, handleTorznab, sendXml, type FakeTorrent } from './helpers/fake-torznab';
import { json, listen, tmdbCatalogRoute, type FakeTitle } from './helpers/fakes';

/**
 * Téléchargement d'une release c411 par Lumière : le serveur récupère le .torrent avec la clé du
 * compte, le confie à qBittorrent (ici un faux), suit l'avancement et range les vidéos dans la
 * bibliothèque. Le navigateur ne voit jamais ni le .torrent ni la clé.
 */

const TITLES: FakeTitle[] = [
  { id: 438631, kind: 'movie', name: 'Dune', date: '2021-09-15', imdb: 'tt1160419' },
  { id: 1396, kind: 'tv', name: 'Breaking Bad', date: '2008-01-20', imdb: 'tt0903747' },
];

const PASSKEY = 'passkey-secrete-du-compte';
const MB = 1024 * 1024;

function torrentOf(name: string, files?: Array<{ path: string; size: number }>) {
  const data = buildTorrentFile({
    name,
    files,
    size: files ? undefined : 900 * MB,
    announce: `https://tracker.test/announce/${PASSKEY}`,
    private: true,
  });
  return { name, data, hash: readTorrentFile(data).infoHash };
}

const MOVIE = torrentOf('Dune.2021.MULTi.VFF.1080p.WEB.H264-BYOR.mkv');
const SEASON = torrentOf('Breaking.Bad.S02.MULTI.VFF.1080p.BluRay.x265-X', [
  { path: 'Breaking.Bad.S02E01.MULTI.1080p.mkv', size: 700 * MB },
  { path: 'Breaking.Bad.S02E02.MULTI.1080p.mkv', size: 710 * MB },
  { path: 'Breaking.Bad.S02E03.MULTI.1080p.mkv', size: 720 * MB },
  { path: 'Sample/breaking.bad.s02e01.sample.mkv', size: 20 * MB },
  { path: 'Breaking.Bad.S02.nfo', size: 1000 },
]);
const CANCELED = torrentOf('Dune.2021.FRENCH.720p.BluRay.x264-Z.mkv');

const TORRENTS: FakeTorrent[] = [
  {
    name: MOVIE.name.replace(/\.mkv$/, ''),
    hash: MOVIE.hash,
    size: 900 * MB,
    seeders: 50,
    tmdbId: 438631,
  },
  {
    name: CANCELED.name.replace(/\.mkv$/, ''),
    hash: CANCELED.hash,
    size: 900 * MB,
    seeders: 3,
    tmdbId: 438631,
  },
  { name: SEASON.name, hash: SEASON.hash, size: 2150 * MB, seeders: 80, tmdbId: 1396 },
];
const FILES = new Map([MOVIE, SEASON, CANCELED].map((torrent) => [torrent.hash, torrent.data]));

let server: http.Server;
let baseUrl: string;
let dataDir: string;
let mediaDir: string;
let container: Container;
let app: FastifyInstance;
const qbittorrent = new FakeQBittorrent();
const torrentRequests: string[] = [];

beforeAll(async () => {
  server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://x');
    void (async () => {
      if (await qbittorrent.handle(url, request, response)) return;
      if (url.pathname === '/api/torznab') {
        if (url.searchParams.get('t') === 'get') {
          torrentRequests.push(url.searchParams.get('id') ?? '');
          const data = FILES.get(url.searchParams.get('id') ?? '');
          if (url.searchParams.get('apikey') !== FAKE_KEY) {
            sendXml(response, 401, '<error code="100" description="Invalid API Key" />');
          } else if (!data) {
            json(response, 404, {});
          } else {
            response.writeHead(200, { 'content-type': 'application/x-bittorrent' });
            response.end(data);
          }
          return;
        }
        handleTorznab(url, response, TORRENTS, `${baseUrl}/api/torznab`);
        return;
      }
      if (tmdbCatalogRoute(TITLES, url.pathname.replace(/^\/3/, ''), response)) return;
      json(response, 404, { status_code: 34 });
    })();
  });
  baseUrl = await listen(server);
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumiere-c411-dl-'));
  mediaDir = path.join(dataDir, 'media');
  const config = loadConfig({
    DATA_DIR: dataDir,
    MEDIA_DIR: mediaDir,
    STREMIO_ADDON_URLS: '',
    TMDB_API_KEY: 'cle',
    TMDB_API_BASE_URL: `${baseUrl}/3`,
    C411_API_KEY: FAKE_KEY,
    C411_API_URL: `${baseUrl}/api/torznab`,
    QBITTORRENT_NOX_PATH: 'off',
    LOG_LEVEL: 'silent',
    LOG_PRETTY: 'false',
  });
  container = createContainer(config, createLogger({ level: 'silent', pretty: false }));
  app = await buildApp(container);
  await container.catalog.refresh('movie');
  await container.catalog.refresh('series');
  container.downloads.start();
  // qBittorrent externe : adresse et identifiants dans les paramètres.
  await container.settings.update({
    qbittorrentUrl: baseUrl,
    qbittorrentUsername: 'admin',
    qbittorrentPassword: 'secret',
  });
});

afterAll(async () => {
  await app.close();
  await stopServices(container);
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function titleId(name: string): Promise<number> {
  const response = await app.inject({
    method: 'GET',
    url: '/api/titles?q=' + encodeURIComponent(name),
  });
  return response.json().items[0].id;
}

async function waitFor<T>(
  read: () => T | undefined | null | false,
  timeoutMs = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('délai dépassé');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describe('téléchargement d’une release c411', () => {
  it('refuse sans moteur torrent joignable, avec un message clair', async () => {
    await container.settings.update({ qbittorrentUrl: '' });
    const response = await app.inject({
      method: 'POST',
      url: `/api/titles/${await titleId('Dune')}/c411/${MOVIE.hash}/download`,
      payload: {},
    });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ error: 'TORRENT_ENGINE_UNAVAILABLE' });
    expect(response.json().message).toMatch(/qBittorrent/);
    expect(torrentRequests).toEqual([]);
    await container.settings.update({ qbittorrentUrl: baseUrl });
  });

  it('teste le qBittorrent des paramètres', async () => {
    const status = await app.inject({ method: 'GET', url: '/api/torrents/status' });
    expect(status.json()).toMatchObject({ mode: 'external', available: true, version: 'v5.0.3' });

    const refused = await app.inject({
      method: 'POST',
      url: '/api/settings/test-qbittorrent',
      payload: {
        url: container.settings.get().qbittorrentUrl,
        username: 'admin',
        password: 'faux',
      },
    });
    expect(refused.json()).toMatchObject({ available: false });
    expect(refused.json().message).toMatch(/refusé/);
  });

  it('télécharge un film : .torrent récupéré par le serveur, vidéo dans la bibliothèque', async () => {
    // L'onglet a d'abord listé les releases (le lien du .torrent reste sur le serveur).
    const id = await titleId('Dune');
    const listed = await app.inject({ method: 'GET', url: `/api/titles/${id}/c411` });
    expect(listed.body).not.toMatch(/apikey|t=get|magnet|torrents\//i);

    const response = await app.inject({
      method: 'POST',
      url: `/api/titles/${id}/c411/${MOVIE.hash}/download`,
      payload: {},
    });
    expect(response.statusCode).toBe(201);
    const created = response.json().created[0];
    expect(created).toMatchObject({ kind: 'movie', title: 'Dune', status: expect.any(String) });
    expect(response.body).not.toContain(FAKE_KEY);
    expect(response.body).not.toContain(PASSKEY);
    expect(torrentRequests).toEqual([MOVIE.hash]);

    const done = await waitFor(() => {
      const item = container.downloads.get(created.id);
      return item.status === 'completed' || item.status === 'failed' ? item : null;
    });
    expect(done).toMatchObject({ status: 'completed', error: null });

    const added = qbittorrent.torrents.get(MOVIE.hash);
    expect(added?.fields).toMatchObject({
      savepath: path.join(mediaDir, 'Films', 'Dune (2021)'),
      tags: 'lumiere',
      contentLayout: 'NoSubfolder',
      useDownloadPath: 'true',
      downloadPath: path.join(mediaDir, '.torrents-en-cours'),
    });
    const library = container.library.list().filter((item) => item.titleId === id);
    expect(library).toHaveLength(1);
    expect(library[0]).toMatchObject({
      kind: 'movie',
      filePath: path.join(mediaDir, 'Films', 'Dune (2021)', MOVIE.name),
    });
    // Le torrent reste dans qBittorrent, qui continue de le partager.
    expect(added?.state).toBe('stalledUP');
    // Le .torrent est gardé côté serveur (reprise si qBittorrent l'a perdu).
    expect(fs.existsSync(path.join(dataDir, 'torrents', `${MOVIE.hash}.torrent`))).toBe(true);

    const again = await app.inject({
      method: 'POST',
      url: `/api/titles/${id}/c411/${MOVIE.hash}/download`,
      payload: {},
    });
    expect(again.json()).toMatchObject({
      created: [],
      skipped: [{ reason: 'Déjà présent dans la bibliothèque.' }],
    });
  });

  it('télécharge une saison complète : un élément par épisode, sans l’extrait ni le .nfo', async () => {
    const id = await titleId('Breaking Bad');
    const response = await app.inject({
      method: 'POST',
      url: `/api/titles/${id}/c411/${SEASON.hash}/download`,
      payload: { season: 2 },
    });
    expect(response.statusCode).toBe(201);
    const created = response.json().created[0];
    expect(created).toMatchObject({ kind: 'episode', season: 2, episode: null });
    expect(created.subtitle).toMatch(/^Saison 2/);

    await waitFor(() => container.downloads.get(created.id).status === 'completed');
    const folder = path.join(mediaDir, 'Séries', 'Breaking Bad', 'Saison 02');
    expect(qbittorrent.torrents.get(SEASON.hash)?.fields.savepath).toBe(folder);
    const episodes = container.library
      .list()
      .filter((item) => item.titleId === id)
      .map((item) => [item.season, item.episode, item.filePath])
      .sort();
    expect(episodes).toEqual([
      [2, 1, path.join(folder, 'Breaking.Bad.S02E01.MULTI.1080p.mkv')],
      [2, 2, path.join(folder, 'Breaking.Bad.S02E02.MULTI.1080p.mkv')],
      [2, 3, path.join(folder, 'Breaking.Bad.S02E03.MULTI.1080p.mkv')],
    ]);
  });

  it('met en pause, reprend et annule : le torrent suit dans qBittorrent', async () => {
    qbittorrent.step = 0.1;
    const id = await titleId('Dune');
    const response = await app.inject({
      method: 'POST',
      url: `/api/titles/${id}/c411/${CANCELED.hash}/download`,
      payload: {},
    });
    const created = response.json().created[0];
    await waitFor(() => qbittorrent.torrents.get(CANCELED.hash)?.state === 'downloading');

    await app.inject({ method: 'POST', url: `/api/downloads/${created.id}/pause` });
    await waitFor(() => qbittorrent.torrents.get(CANCELED.hash)?.state === 'stoppedDL');
    expect(container.downloads.get(created.id).status).toBe('paused');

    await app.inject({ method: 'POST', url: `/api/downloads/${created.id}/resume` });
    await waitFor(() => qbittorrent.torrents.get(CANCELED.hash)?.state === 'downloading');

    await app.inject({ method: 'POST', url: `/api/downloads/${created.id}/cancel` });
    await waitFor(() => !qbittorrent.torrents.has(CANCELED.hash));
    expect(container.downloads.get(created.id).status).toBe('canceled');
    expect(fs.existsSync(path.join(dataDir, 'torrents', `${CANCELED.hash}.torrent`))).toBe(false);
    qbittorrent.step = 0.5;
  });

  it('ne demande jamais le site : seules l’API Torznab et qBittorrent sont appelés', () => {
    expect(torrentRequests.sort()).toEqual([CANCELED.hash, MOVIE.hash, SEASON.hash].sort());
    expect(qbittorrent.calls).toContain('auth/login');
  });
});
