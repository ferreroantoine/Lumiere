import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLogger } from '../src/core/logger';
import { HeadlessBrowser, findChromium } from '../src/modules/source/sites/headless-browser';

/**
 * Navigateur sans interface (exécuté seulement si Chromium est présent, ou indiqué par
 * CHROMIUM_PATH) : un lecteur entièrement en JavaScript, dans une iframe d'un autre site,
 * demande sa liste de lecture après un délai ; aucune adresse de flux n'est dans les pages.
 */
const chromium = findChromium(process.env.CHROMIUM_PATH ?? null);

const MASTER = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360
low/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080
high/index.m3u8
`;
const MEDIA = `#EXTM3U
#EXT-X-TARGETDURATION:6
#EXTINF:6.0,
seg-0.ts
#EXT-X-ENDLIST
`;

let server: http.Server;
let port = 0;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const html = (body: string) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<!doctype html><html><body>${body}</body></html>`);
    };
    if (url.pathname === '/film') {
      // L'iframe vient d'un autre site (localhost ≠ 127.0.0.1) : processus séparé.
      return html(
        `<iframe src="http://localhost:${port}/player" width="640" height="360"></iframe>`,
      );
    }
    if (url.pathname === '/player') {
      const parts = ['/api/str', 'eam/abc/mas', 'ter.m3', 'u8'];
      return html(`<div id="p">lecteur</div><script>
        setTimeout(async () => {
          const master = location.origin + ${JSON.stringify(parts)}.join('');
          const text = await (await fetch(master)).text();
          await fetch(new URL('high/index.m3u8', master));
          document.getElementById('p').textContent = text.length;
        }, 700);
      </script>`);
    }
    if (url.pathname === '/api/stream/abc/master.m3u8') {
      res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' });
      return res.end(MASTER);
    }
    if (url.pathname.endsWith('/index.m3u8')) {
      res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' });
      return res.end(MEDIA);
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(() => {
  server?.close();
});

describe.skipIf(!chromium)('navigateur sans interface', () => {
  it('voit la liste de lecture demandée par un lecteur en JavaScript dans une iframe', async () => {
    const browser = new HeadlessBrowser(
      chromium as string,
      createLogger({ level: 'silent', pretty: false }),
    );
    const streams = await browser.sniff(`http://127.0.0.1:${port}/film`, {
      referer: null,
      signal: AbortSignal.timeout(40_000),
    });
    // Seule la liste principale est gardée (ses variantes sont écartées).
    expect(streams).toEqual([
      {
        url: `http://localhost:${port}/api/stream/abc/master.m3u8`,
        hint: 'hls',
        referer: `http://localhost:${port}/player`,
      },
    ]);
  }, 60_000);
});
