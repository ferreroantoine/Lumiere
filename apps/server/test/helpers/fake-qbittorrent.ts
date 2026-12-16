import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { readTorrentFile, type TorrentMeta } from '../../src/modules/torrents/torrent-file';

/**
 * Faux qBittorrent (API web v2) : connexion par identifiant et mot de passe (cookie SID), ajout
 * d'un .torrent, avancement simulé (chaque lecture de l'état avance d'un pas), fichiers écrits
 * dans le dossier demandé une fois « téléchargés », pause, reprise et suppression.
 */

export interface FakeQbTorrent {
  meta: TorrentMeta;
  fields: Record<string, string>;
  progress: number;
  state: string;
  savePath: string;
}

export class FakeQBittorrent {
  readonly torrents = new Map<string, FakeQbTorrent>();
  readonly calls: string[] = [];
  /** Avancement à chaque lecture de l'état. */
  step = 0.5;
  /** Simule un qBittorrent arrêté. */
  down = false;
  private readonly sid = 'sid-de-test';

  constructor(
    private readonly username = 'admin',
    private readonly password = 'secret',
  ) {}

  async handle(
    url: URL,
    request: http.IncomingMessage,
    response: http.ServerResponse,
  ): Promise<boolean> {
    if (!url.pathname.startsWith('/api/v2/')) return false;
    const route = url.pathname.slice('/api/v2/'.length);
    this.calls.push(route);
    if (this.down) {
      response.destroy();
      return true;
    }
    const body = await readBody(request);
    const send = (status: number, text: string, headers: Record<string, string> = {}) => {
      response.writeHead(status, { 'content-type': 'text/plain', ...headers });
      response.end(text);
    };

    if (route === 'auth/login') {
      const form = new URLSearchParams(body.toString('utf8'));
      if (form.get('username') === this.username && form.get('password') === this.password) {
        send(200, 'Ok.', { 'set-cookie': `SID=${this.sid}; HttpOnly; path=/` });
      } else {
        send(200, 'Fails.');
      }
      return true;
    }
    if (!(request.headers.cookie ?? '').includes(`SID=${this.sid}`)) {
      send(403, 'Forbidden');
      return true;
    }

    switch (route) {
      case 'app/version':
        send(200, 'v5.0.3');
        return true;
      case 'app/webapiVersion':
        send(200, '2.11.2');
        return true;
      case 'torrents/add': {
        const form = await new Response(new Uint8Array(body), {
          headers: { 'content-type': request.headers['content-type'] ?? '' },
        }).formData();
        const file = form.get('torrents');
        if (!(file instanceof Blob)) {
          send(415, 'Torrent file is not valid');
          return true;
        }
        const meta = readTorrentFile(Buffer.from(await file.arrayBuffer()));
        const fields: Record<string, string> = {};
        for (const [key, value] of form.entries()) {
          if (typeof value === 'string') fields[key] = value;
        }
        if (this.torrents.has(meta.infoHash)) {
          send(200, 'Fails.');
          return true;
        }
        this.torrents.set(meta.infoHash, {
          meta,
          fields,
          progress: 0,
          state: 'metaDL',
          savePath: fields.savepath ?? '',
        });
        send(200, 'Ok.');
        return true;
      }
      case 'torrents/info': {
        const wanted = url.searchParams.get('hashes');
        const list = [...this.torrents.entries()]
          .filter(([hash]) => !wanted || hash === wanted)
          .map(([hash, torrent]) => {
            this.advance(torrent);
            return {
              hash,
              name: torrent.meta.name,
              state: torrent.state,
              progress: torrent.progress,
              size: torrent.meta.totalSize,
              total_size: torrent.meta.totalSize,
              downloaded: Math.round(torrent.meta.totalSize * torrent.progress),
              dlspeed: torrent.progress < 1 ? 1_000_000 : 0,
              num_complete: 12,
              ratio: 0,
              save_path: torrent.savePath,
            };
          });
        send(200, JSON.stringify(list), { 'content-type': 'application/json' });
        return true;
      }
      case 'torrents/files': {
        const torrent = this.torrents.get(url.searchParams.get('hash') ?? '');
        if (!torrent) {
          send(404, 'Not Found');
          return true;
        }
        const files = this.layout(torrent).map((file) => ({
          name: file.name,
          size: file.size,
          progress: torrent.progress,
        }));
        send(200, JSON.stringify(files), { 'content-type': 'application/json' });
        return true;
      }
      case 'torrents/stop':
      case 'torrents/start':
      case 'torrents/delete': {
        const form = new URLSearchParams(body.toString('utf8'));
        const torrent = this.torrents.get(form.get('hashes') ?? '');
        if (torrent && route === 'torrents/stop') {
          torrent.state = torrent.progress >= 1 ? 'stoppedUP' : 'stoppedDL';
        }
        if (torrent && route === 'torrents/start') {
          torrent.state = torrent.progress >= 1 ? 'stalledUP' : 'downloading';
        }
        if (torrent && route === 'torrents/delete') {
          if (form.get('deleteFiles') === 'true') {
            for (const file of this.layout(torrent)) {
              fs.rmSync(path.join(torrent.savePath, file.name), { force: true });
            }
          }
          this.torrents.delete(form.get('hashes') ?? '');
        }
        send(200, '');
        return true;
      }
      default:
        send(404, 'Not Found');
        return true;
    }
  }

  /** Fichiers rangés sans sous-dossier racine (contentLayout « NoSubfolder »). */
  private layout(torrent: FakeQbTorrent): Array<{ name: string; size: number }> {
    const single =
      torrent.meta.files.length === 1 && torrent.meta.files[0]?.path === torrent.meta.name;
    return torrent.meta.files.map((file) => ({
      name:
        single || torrent.fields.contentLayout !== 'NoSubfolder'
          ? single
            ? file.path
            : `${torrent.meta.name}/${file.path}`
          : file.path,
      size: file.size,
    }));
  }

  private advance(torrent: FakeQbTorrent): void {
    if (/^(stopped|paused)/.test(torrent.state) || torrent.progress >= 1) return;
    torrent.progress = Math.min(1, torrent.progress + this.step);
    torrent.state = torrent.progress >= 1 ? 'stalledUP' : 'downloading';
    if (torrent.progress >= 1) {
      for (const file of this.layout(torrent)) {
        const target = path.join(torrent.savePath, file.name);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, Buffer.alloc(Math.min(file.size, 1024)));
      }
    }
  }
}

function readBody(request: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks)));
    request.on('error', reject);
  });
}
