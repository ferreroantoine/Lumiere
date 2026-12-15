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
import { FAKE_KEY, handleTorznab, hashOf, type FakeTorrent } from './helpers/fake-torznab';
import { json, listen, tmdbCatalogRoute, type FakeTitle } from './helpers/fakes';

const TITLES: FakeTitle[] = [
  { id: 438631, kind: 'movie', name: 'Dune', date: '2021-09-15', imdb: 'tt1160419' },
  { id: 1396, kind: 'tv', name: 'Breaking Bad', date: '2008-01-20', imdb: 'tt0903747' },
];

const TORRENTS: FakeTorrent[] = [
  {
    name: 'Dune.2021.MULTi.VFF.1080p.WEB.H264-BYOR',
    hash: hashOf(1),
    size: 50,
    seeders: 54,
    tmdbId: 438631,
  },
  {
    name: 'Dune.2021.MULTi.VFF.2160p.WEB.H265-BYOR',
    hash: hashOf(2),
    size: 100,
    seeders: 61,
    tmdbId: 438631,
  },
  {
    name: 'Breaking.Bad.S01.MULTI.VFF.1080p.BluRay.x265-X',
    hash: hashOf(3),
    size: 60,
    seeders: 300,
    tmdbId: 1396,
  },
  {
    name: 'Breaking.Bad.S02.MULTI.VFF.1080p.BluRay.x265-X',
    hash: hashOf(4),
    size: 60,
    seeders: 200,
    tmdbId: 1396,
  },
  {
    name: 'Breaking.Bad.INTEGRALE.MULTI.1080p-X',
    hash: hashOf(5),
    size: 600,
    seeders: 24,
    tmdbId: 1396,
  },
];

let server: http.Server;
let dataDir: string;
let container: Container;
let app: FastifyInstance;
const torznabCalls: string[] = [];

beforeAll(async () => {
  server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://x');
    if (url.pathname === '/api/torznab') {
      torznabCalls.push(url.searchParams.get('t') ?? '');
      handleTorznab(url, response, TORRENTS);
      return;
    }
    if (tmdbCatalogRoute(TITLES, url.pathname.replace(/^\/3/, ''), response)) return;
    json(response, 404, { status_code: 34 });
  });
  const baseUrl = await listen(server);
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumiere-c411-'));
  const config = loadConfig({
    DATA_DIR: dataDir,
    STREMIO_ADDON_URLS: '',
    TMDB_API_KEY: 'cle',
    TMDB_API_BASE_URL: `${baseUrl}/3`,
    C411_API_URL: `${baseUrl}/api/torznab`,
    LOG_LEVEL: 'silent',
    LOG_PRETTY: 'false',
  });
  container = createContainer(config, createLogger({ level: 'silent', pretty: false }));
  app = await buildApp(container);
  await container.catalog.refresh('movie');
  await container.catalog.refresh('series');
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

describe('source c411', () => {
  it('reste désactivée sans clé : réglages, route et aucune requête au tracker', async () => {
    const settings = await app.inject({ method: 'GET', url: '/api/settings' });
    expect(settings.json()).toMatchObject({
      c411ApiKeyConfigured: false,
      c411ApiKeyFromEnv: false,
    });

    const response = await app.inject({
      method: 'GET',
      url: `/api/titles/${await titleId('Dune')}/c411`,
    });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ error: 'C411_NOT_CONFIGURED' });
    expect(torznabCalls).toEqual([]);
  });

  it('teste une clé refusée, puis la clé valide, sans l’enregistrer', async () => {
    const refused = await app.inject({
      method: 'POST',
      url: '/api/settings/test-c411',
      payload: { apiKey: 'mauvaise-cle' },
    });
    expect(refused.json()).toMatchObject({ ok: false });
    expect(refused.json().message).toMatch(/refusé la clé/);

    const missing = await app.inject({
      method: 'POST',
      url: '/api/settings/test-c411',
      payload: {},
    });
    expect(missing.json()).toEqual({ ok: false, message: 'Aucune clé fournie.' });

    const valid = await app.inject({
      method: 'POST',
      url: '/api/settings/test-c411',
      payload: { apiKey: ` ${FAKE_KEY} ` },
    });
    expect(valid.json()).toMatchObject({ ok: true });
    expect(container.settings.getC411ApiKey()).toBeNull();
  });

  it('enregistre la clé sans jamais la renvoyer', async () => {
    const saved = await app.inject({
      method: 'PATCH',
      url: '/api/settings',
      payload: { c411ApiKey: ` ${FAKE_KEY} ` },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ c411ApiKeyConfigured: true, c411ApiKeyFromEnv: false });
    expect(saved.body).not.toContain(FAKE_KEY);
    const read = await app.inject({ method: 'GET', url: '/api/settings' });
    expect(read.body).not.toContain(FAKE_KEY);
    expect(container.settings.getC411ApiKey()).toBe(FAKE_KEY);

    const tested = await app.inject({
      method: 'POST',
      url: '/api/settings/test-c411',
      payload: {},
    });
    expect(tested.json()).toMatchObject({ ok: true });
  });

  it('liste les releases d’un film, sans clé ni lien .torrent dans la réponse', async () => {
    const response = await app.inject({
      method: 'GET',
      url: `/api/titles/${await titleId('Dune')}/c411`,
    });
    expect(response.statusCode).toBe(200);
    const { releases } = response.json();
    expect(releases.map((release: { id: string }) => release.id)).toEqual([hashOf(2), hashOf(1)]);
    expect(releases[0]).toMatchObject({
      name: 'Dune.2021.MULTi.VFF.2160p.WEB.H265-BYOR',
      scope: 'title',
      size: 100,
      seeders: 61,
      info: { resolution: '2160p' },
    });
    expect(releases[0].magnet).toMatch(/^magnet:\?xt=urn:btih:0{39}2&dn=/);
    expect(releases[0].pageUrl).toMatch(/\/torrents\/0{39}2$/);
    expect(response.body).not.toContain(FAKE_KEY);
    expect(response.body).not.toMatch(/apikey|\.torrent|api\?t=get/i);
  });

  it('liste les releases d’une saison : saison complète puis intégrale', async () => {
    const response = await app.inject({
      method: 'GET',
      url: `/api/titles/${await titleId('Breaking Bad')}/c411?season=2`,
    });
    expect(response.statusCode).toBe(200);
    expect(
      response
        .json()
        .releases.map((release: { id: string; scope: string }) => [release.id, release.scope]),
    ).toEqual([
      [hashOf(4), 'season'],
      [hashOf(5), 'title'],
    ]);
  });

  it('retire la clé enregistrée : la source est de nouveau désactivée', async () => {
    const removed = await app.inject({
      method: 'PATCH',
      url: '/api/settings',
      payload: { c411ApiKey: '' },
    });
    expect(removed.json()).toMatchObject({ c411ApiKeyConfigured: false });
    const response = await app.inject({
      method: 'GET',
      url: `/api/titles/${await titleId('Dune')}/c411`,
    });
    expect(response.statusCode).toBe(503);
  });
});
