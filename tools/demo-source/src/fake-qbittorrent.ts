/**
 * Faux qBittorrent (API web v2) pour la démonstration : les torrents ajoutés par Lumière
 * « téléchargent » en une vingtaine de secondes, puis leurs fichiers sont créés dans le dossier
 * demandé en recopiant une vidéo de démonstration. Pas de mot de passe.
 *
 *   /qbittorrent/api/v2/auth/login, app/version, torrents/add|info|files|stop|start|delete
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';

const PREFIX = '/qbittorrent/api/v2/';
const DURATION_MS = 20_000;

// ---------------------------------------------------------------------------
// Bencode (lecture et écriture du strict nécessaire)
// ---------------------------------------------------------------------------

export type Bencoded = number | Buffer | Bencoded[] | { [key: string]: Bencoded };

export function encode(value: Bencoded | string): Buffer {
  if (typeof value === 'number') return Buffer.from(`i${Math.trunc(value)}e`);
  if (typeof value === 'string') return encode(Buffer.from(value));
  if (Buffer.isBuffer(value)) return Buffer.concat([Buffer.from(`${value.length}:`), value]);
  if (Array.isArray(value)) {
    return Buffer.concat([
      Buffer.from('l'),
      ...value.map((item) => encode(item)),
      Buffer.from('e'),
    ]);
  }
  const keys = Object.keys(value).sort();
  return Buffer.concat([
    Buffer.from('d'),
    ...keys.flatMap((key) => [encode(key), encode(value[key] as Bencoded)]),
    Buffer.from('e'),
  ]);
}

function decode(data: Buffer, at = 0): { value: Bencoded; end: number } {
  const byte = data[at];
  if (byte === 0x69) {
    const end = data.indexOf(0x65, at);
    return { value: Number(data.toString('ascii', at + 1, end)), end: end + 1 };
  }
  if (byte === 0x6c || byte === 0x64) {
    const items: Bencoded[] = [];
    let cursor = at + 1;
    while (data[cursor] !== 0x65) {
      const next = decode(data, cursor);
      items.push(next.value);
      cursor = next.end;
    }
    if (byte === 0x6c) return { value: items, end: cursor + 1 };
    const dict: { [key: string]: Bencoded } = {};
    for (let index = 0; index < items.length; index += 2) {
      dict[(items[index] as Buffer).toString('utf8')] = items[index + 1] as Bencoded;
    }
    return { value: dict, end: cursor + 1 };
  }
  const colon = data.indexOf(0x3a, at);
  const length = Number(data.toString('ascii', at, colon));
  return { value: data.subarray(colon + 1, colon + 1 + length), end: colon + 1 + length };
}

export interface DemoTorrentFile {
  path: string;
  size: number;
}

/** Fabrique un .torrent de démonstration ; renvoie aussi son empreinte (SHA-1 de `info`). */
export function buildTorrent(
  name: string,
  files: DemoTorrentFile[],
): { data: Buffer; hash: string } {
  const single = files.length === 1 && files[0]?.path === name;
  const info: { [key: string]: Bencoded } = {
    name: Buffer.from(name),
    'piece length': 256 * 1024,
    pieces: Buffer.alloc(20),
    private: 1,
    ...(single
      ? { length: files[0]?.size ?? 0 }
      : {
          files: files.map((file) => ({
            length: file.size,
            path: file.path.split('/').map((part) => Buffer.from(part)),
          })),
        }),
  };
  return {
    data: encode({ announce: Buffer.from('http://tracker.demo/announce/passkey-demo'), info }),
    hash: createHash('sha1').update(encode(info)).digest('hex'),
  };
}

function torrentFiles(data: Buffer): { name: string; files: DemoTorrentFile[] } {
  const root = decode(data).value as { [key: string]: Bencoded };
  const info = root.info as { [key: string]: Bencoded };
  const name = (info.name as Buffer).toString('utf8');
  if (Array.isArray(info.files)) {
    return {
      name,
      files: info.files.map((entry) => {
        const file = entry as { [key: string]: Bencoded };
        return {
          path: (file.path as Buffer[]).map((part) => part.toString('utf8')).join('/'),
          size: file.length as number,
        };
      }),
    };
  }
  return { name, files: [{ path: name, size: info.length as number }] };
}

// ---------------------------------------------------------------------------
// Faux qBittorrent
// ---------------------------------------------------------------------------

interface DemoQbTorrent {
  name: string;
  files: DemoTorrentFile[];
  savePath: string;
  startedAt: number;
  /** Temps déjà passé à télécharger avant la dernière pause. */
  elapsed: number;
  stopped: boolean;
  written: boolean;
}

export class FakeQBittorrent {
  private readonly torrents = new Map<string, DemoQbTorrent>();

  /** `video` : vidéo recopiée pour chaque fichier « téléchargé ». */
  constructor(private readonly video: () => string | null) {}

  handle(url: URL, request: http.IncomingMessage, response: http.ServerResponse): boolean {
    if (!url.pathname.startsWith(PREFIX)) return false;
    const route = url.pathname.slice(PREFIX.length);
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      void this.answer(route, url, request, Buffer.concat(chunks), response).catch((error) => {
        response.writeHead(500, { 'content-type': 'text/plain' });
        response.end(String(error));
      });
    });
    return true;
  }

  private async answer(
    route: string,
    url: URL,
    request: http.IncomingMessage,
    body: Buffer,
    response: http.ServerResponse,
  ): Promise<void> {
    const send = (text: string, type = 'text/plain', headers: Record<string, string> = {}) => {
      response.writeHead(200, { 'content-type': type, ...headers });
      response.end(text);
    };
    const form = () => new URLSearchParams(body.toString('utf8'));
    switch (route) {
      case 'auth/login':
        return send('Ok.', 'text/plain', { 'set-cookie': 'SID=demo; path=/' });
      case 'app/version':
        return send('v5.0.3-démo');
      case 'app/webapiVersion':
        return send('2.11.2');
      case 'torrents/add': {
        const data = await new Response(new Uint8Array(body), {
          headers: { 'content-type': request.headers['content-type'] ?? '' },
        }).formData();
        const file = data.get('torrents');
        if (!(file instanceof Blob)) return send('Fails.');
        const buffer = Buffer.from(await file.arrayBuffer());
        const { name, files } = torrentFiles(buffer);
        const info = (decode(buffer).value as { [key: string]: Bencoded }).info as Bencoded;
        const hash = createHash('sha1').update(encode(info)).digest('hex');
        if (!this.torrents.has(hash)) {
          this.torrents.set(hash, {
            name,
            files,
            savePath: String(data.get('savepath') ?? ''),
            startedAt: Date.now(),
            elapsed: 0,
            stopped: false,
            written: false,
          });
        }
        return send('Ok.');
      }
      case 'torrents/info': {
        const wanted = url.searchParams.get('hashes');
        const list = [...this.torrents.entries()]
          .filter(([hash]) => !wanted || hash === wanted)
          .map(([hash, torrent]) => {
            const progress = this.progress(torrent);
            const size = torrent.files.reduce((sum, file) => sum + file.size, 0);
            return {
              hash,
              name: torrent.name,
              state: torrent.stopped
                ? progress >= 1
                  ? 'stoppedUP'
                  : 'stoppedDL'
                : progress >= 1
                  ? 'stalledUP'
                  : 'downloading',
              progress,
              size,
              downloaded: Math.round(size * progress),
              dlspeed:
                torrent.stopped || progress >= 1 ? 0 : Math.round(size / (DURATION_MS / 1000)),
              num_complete: 42,
              ratio: progress >= 1 ? 0.3 : 0,
              save_path: torrent.savePath,
            };
          });
        return send(JSON.stringify(list), 'application/json');
      }
      case 'torrents/files': {
        const torrent = this.torrents.get(url.searchParams.get('hash') ?? '');
        const files = (torrent?.files ?? []).map((file) => ({
          name: file.path,
          size: file.size,
          progress: torrent ? this.progress(torrent) : 0,
        }));
        return send(JSON.stringify(files), 'application/json');
      }
      case 'torrents/stop':
      case 'torrents/pause':
      case 'torrents/start':
      case 'torrents/resume': {
        const torrent = this.torrents.get(form().get('hashes') ?? '');
        if (torrent) {
          const stop = route.endsWith('stop') || route.endsWith('pause');
          if (stop && !torrent.stopped) torrent.elapsed += Date.now() - torrent.startedAt;
          if (!stop && torrent.stopped) torrent.startedAt = Date.now();
          torrent.stopped = stop;
        }
        return send('');
      }
      case 'torrents/delete': {
        const fields = form();
        const hash = fields.get('hashes') ?? '';
        const torrent = this.torrents.get(hash);
        if (torrent && fields.get('deleteFiles') === 'true') {
          for (const file of torrent.files) {
            fs.rmSync(path.join(torrent.savePath, file.path), { force: true });
          }
        }
        this.torrents.delete(hash);
        return send('');
      }
      default:
        response.writeHead(404, { 'content-type': 'text/plain' });
        response.end('Not Found');
    }
  }

  private progress(torrent: DemoQbTorrent): number {
    const elapsed = torrent.elapsed + (torrent.stopped ? 0 : Date.now() - torrent.startedAt);
    const progress = Math.min(1, elapsed / DURATION_MS);
    if (progress >= 1 && !torrent.written) {
      torrent.written = true;
      const video = this.video();
      for (const file of torrent.files) {
        const target = path.join(torrent.savePath, file.path);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        if (video) fs.copyFileSync(video, target);
        else fs.writeFileSync(target, Buffer.alloc(0));
      }
    }
    return progress;
  }
}
