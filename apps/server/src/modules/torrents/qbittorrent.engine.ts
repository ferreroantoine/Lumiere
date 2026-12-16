import path from 'node:path';
import { errorMessage } from '../../core/errors';
import {
  TorrentEngineError,
  type TorrentContentFile,
  type TorrentEngine,
  type TorrentEngineStatus,
  type TorrentProgress,
  type TorrentRequest,
  type TorrentState,
} from './torrent-engine';

/**
 * Moteur torrent : qBittorrent piloté par son API web (v2), qu'il soit lancé par Lumière
 * (`qbittorrent-nox` de l'image Docker) ou installé à part.
 *
 *   POST /api/v2/auth/login                       session (cookie SID), sauf accès local libre
 *   POST /api/v2/torrents/add                     .torrent, dossier, étiquette « lumiere »
 *   GET  /api/v2/torrents/info?hashes=            avancement
 *   GET  /api/v2/torrents/files?hash=             fichiers
 *   POST /api/v2/torrents/stop|pause, start|resume, delete
 *
 * Les torrents ajoutés par Lumière portent l'étiquette « lumiere ». Ils continuent d'être
 * partagés une fois terminés (ratio du tracker), jusqu'à ce que l'utilisateur les retire.
 */

const TIMEOUT_MS = 15_000;
export const LUMIERE_TAG = 'lumiere';

export interface QBittorrentOptions {
  mode: 'managed' | 'external';
  /** Adresse de l'interface web (`http://127.0.0.1:8080`). */
  url: () => string;
  username: () => string;
  password: () => string;
  /**
   * Dossier de la bibliothèque tel que qBittorrent le voit, quand il diffère de celui de
   * Lumière (qBittorrent hors du conteneur de Lumière, sur une autre machine…).
   */
  pathMapping: () => { lumiere: string; engine: string } | null;
  /** Attend que le qBittorrent lancé par Lumière soit prêt (mode `managed`). */
  ready?: () => Promise<void>;
}

/** Torrent tel que décrit par `/torrents/info` (champs utiles). */
interface QbTorrent {
  hash: string;
  name: string;
  state: string;
  progress: number;
  size: number;
  total_size?: number;
  downloaded: number;
  completed?: number;
  dlspeed: number;
  num_seeds?: number;
  num_complete?: number;
  ratio?: number;
  save_path: string;
  content_path?: string;
}

interface QbFile {
  name: string;
  size: number;
  progress: number;
}

/** État de qBittorrent → état de Lumière. */
export function stateOf(raw: string, progress: number): TorrentState {
  switch (raw) {
    case 'error':
    case 'missingFiles':
      return 'failed';
    case 'metaDL':
    case 'forcedMetaDL':
      return 'metadata';
    case 'checkingDL':
    case 'checkingUP':
    case 'checkingResumeData':
    case 'allocating':
      return 'checking';
    case 'moving':
      return 'moving';
    case 'queuedDL':
      return 'queued';
    case 'stalledDL':
      return 'stalled';
    case 'pausedDL':
    case 'stoppedDL':
      return 'paused';
    case 'uploading':
    case 'stalledUP':
    case 'forcedUP':
    case 'queuedUP':
      return 'seeding';
    case 'pausedUP':
    case 'stoppedUP':
      return 'completed';
    case 'downloading':
    case 'forcedDL':
      return 'downloading';
    default:
      return progress >= 1 ? 'seeding' : 'downloading';
  }
}

/** Le chemin utilise-t-il les conventions de Windows (`C:\…`, `\\serveur\…`) ? */
function isWindowsPath(value: string): boolean {
  return /^[a-z]:[\\/]/i.test(value) || value.startsWith('\\\\');
}

function trimSeparators(value: string): string {
  return value.replace(/[\\/]+$/, '');
}

/**
 * Traduit un chemin de Lumière en chemin de qBittorrent (et inversement) quand les deux ne
 * voient pas la bibliothèque au même endroit.
 */
export function mapPath(
  value: string,
  mapping: { lumiere: string; engine: string } | null,
  direction: 'toEngine' | 'toLumiere',
): string {
  if (!mapping) return value;
  const from = trimSeparators(direction === 'toEngine' ? mapping.lumiere : mapping.engine);
  const to = trimSeparators(direction === 'toEngine' ? mapping.engine : mapping.lumiere);
  const windows = isWindowsPath(from);
  const normalized = windows ? value.replace(/\//g, '\\') : value;
  const prefix = windows ? from.replace(/\//g, '\\') : from;
  const matches = windows
    ? normalized.toLowerCase() === prefix.toLowerCase() ||
      normalized.toLowerCase().startsWith(`${prefix.toLowerCase()}\\`)
    : normalized === prefix || normalized.startsWith(`${prefix}/`);
  if (!matches) return value;
  const rest = normalized
    .slice(prefix.length)
    .split(/[\\/]+/)
    .filter(Boolean);
  const separator = isWindowsPath(to) ? '\\' : '/';
  return [to, ...rest].join(separator);
}

export class QBittorrentEngine implements TorrentEngine {
  private cookie: string | null = null;
  private apiVersion: number[] | null = null;

  constructor(private readonly options: QBittorrentOptions) {}

  private base(): string {
    return this.options.url().replace(/\/+$/, '');
  }

  async status(): Promise<TorrentEngineStatus> {
    const mode = this.options.mode;
    try {
      const version = (await this.text('GET', '/api/v2/app/version')).trim();
      return { mode, available: true, version, message: `qBittorrent ${version} est prêt.` };
    } catch (error) {
      return { mode, available: false, version: null, message: errorMessage(error) };
    }
  }

  async add(request: TorrentRequest): Promise<void> {
    const mapping = this.options.pathMapping();
    const form = new FormData();
    form.append(
      'torrents',
      new Blob([new Uint8Array(request.torrentFile)], { type: 'application/x-bittorrent' }),
      `${request.infoHash}.torrent`,
    );
    form.append('savepath', mapPath(request.savePath, mapping, 'toEngine'));
    form.append('autoTMM', 'false');
    form.append('tags', LUMIERE_TAG);
    // Fichiers rangés directement dans le dossier du titre (pas de sous-dossier du torrent).
    form.append('contentLayout', 'NoSubfolder');
    form.append('root_folder', 'false');
    form.append('paused', 'false');
    form.append('stopped', 'false');
    if (request.incompletePath) {
      form.append('useDownloadPath', 'true');
      form.append('downloadPath', mapPath(request.incompletePath, mapping, 'toEngine'));
    }
    const answer = await this.text('POST', '/api/v2/torrents/add', form);
    if (/fails/i.test(answer) && !(await this.progress(request.infoHash))) {
      throw new TorrentEngineError('qBittorrent a refusé le torrent.', false);
    }
  }

  async progress(infoHash: string): Promise<TorrentProgress | null> {
    const list = JSON.parse(
      await this.text('GET', `/api/v2/torrents/info?hashes=${encodeURIComponent(infoHash)}`),
    ) as QbTorrent[];
    const torrent = list.find((item) => item.hash.toLowerCase() === infoHash.toLowerCase());
    if (!torrent) return null;
    const state = stateOf(torrent.state, torrent.progress);
    const total = torrent.size > 0 ? torrent.size : (torrent.total_size ?? null);
    return {
      infoHash,
      state,
      progress: torrent.progress,
      downloadedBytes:
        total !== null ? Math.round(total * torrent.progress) : (torrent.completed ?? 0),
      totalBytes: total,
      bytesPerSecond: torrent.dlspeed,
      seeders: torrent.num_complete ?? torrent.num_seeds ?? null,
      ratio: torrent.ratio ?? null,
      savePath: mapPath(torrent.save_path, this.options.pathMapping(), 'toLumiere'),
      error:
        state === 'failed'
          ? torrent.state === 'missingFiles'
            ? 'Fichiers du torrent introuvables.'
            : 'qBittorrent signale une erreur sur ce torrent.'
          : null,
    };
  }

  async files(infoHash: string): Promise<TorrentContentFile[]> {
    const torrent = await this.progress(infoHash);
    if (!torrent) return [];
    const files = JSON.parse(
      await this.text('GET', `/api/v2/torrents/files?hash=${encodeURIComponent(infoHash)}`),
    ) as QbFile[];
    return files.map((file) => ({
      path: path.join(torrent.savePath, ...file.name.split(/[\\/]+/)),
      size: file.size,
      progress: file.progress,
    }));
  }

  async pause(infoHash: string): Promise<void> {
    await this.command((await this.atLeast(2, 11)) ? 'stop' : 'pause', { hashes: infoHash });
  }

  async resume(infoHash: string): Promise<void> {
    await this.command((await this.atLeast(2, 11)) ? 'start' : 'resume', { hashes: infoHash });
  }

  async remove(infoHash: string, deleteFiles: boolean): Promise<void> {
    await this.command('delete', { hashes: infoHash, deleteFiles: String(deleteFiles) });
  }

  private async command(name: string, fields: Record<string, string>): Promise<void> {
    await this.text('POST', `/api/v2/torrents/${name}`, new URLSearchParams(fields));
  }

  /** Version de l'API web (2.11 : `stop`/`start` remplacent `pause`/`resume`). */
  private async atLeast(major: number, minor: number): Promise<boolean> {
    if (!this.apiVersion) {
      const raw = await this.text('GET', '/api/v2/app/webapiVersion').catch(() => '2.0');
      this.apiVersion = raw.trim().split('.').map(Number);
    }
    const [a = 0, b = 0] = this.apiVersion;
    return a > major || (a === major && b >= minor);
  }

  private async login(): Promise<void> {
    const response = await this.fetch('POST', '/api/v2/auth/login', {
      body: new URLSearchParams({
        username: this.options.username(),
        password: this.options.password(),
      }),
    });
    const body = await response.text();
    if (response.status === 403) {
      throw new TorrentEngineError(
        'qBittorrent a bloqué Lumière après trop d’échecs de connexion : réessayez plus tard.',
        false,
      );
    }
    const sid = /\bSID=([^;]+)/.exec(response.headers.get('set-cookie') ?? '')?.[1];
    if (!response.ok || /fails/i.test(body) || !sid) {
      throw new TorrentEngineError(
        'qBittorrent a refusé l’identifiant ou le mot de passe (Paramètres → Sources).',
        false,
      );
    }
    this.cookie = `SID=${sid}`;
  }

  private async fetch(
    method: 'GET' | 'POST',
    route: string,
    init: { body?: FormData | URLSearchParams } = {},
  ): Promise<Response> {
    await this.options.ready?.();
    const base = this.base();
    try {
      return await fetch(`${base}${route}`, {
        method,
        body: init.body,
        headers: {
          // qBittorrent refuse les requêtes d'une autre origine que la sienne.
          referer: base,
          origin: new URL(base).origin,
          ...(this.cookie ? { cookie: this.cookie } : {}),
        },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new TorrentEngineError(`qBittorrent injoignable à ${base} : ${errorMessage(error)}.`);
    }
  }

  /** Requête authentifiée (connexion à la demande, puis une fois de plus si la session expire). */
  private async text(
    method: 'GET' | 'POST',
    route: string,
    body?: FormData | URLSearchParams,
  ): Promise<string> {
    for (let attempt = 0; ; attempt += 1) {
      const response = await this.fetch(method, route, { body });
      if (response.status === 403 && attempt === 0) {
        await response.body?.cancel().catch(() => undefined);
        this.cookie = null;
        await this.login();
        continue;
      }
      const text = await response.text();
      if (response.status === 403) {
        throw new TorrentEngineError('qBittorrent refuse l’accès à Lumière.', false);
      }
      if (response.status === 404 && route.includes('/torrents/')) {
        throw new TorrentEngineError('Torrent inconnu de qBittorrent.', false);
      }
      if (response.status === 415) {
        throw new TorrentEngineError('qBittorrent juge le fichier .torrent invalide.', false);
      }
      if (!response.ok) {
        throw new TorrentEngineError(`qBittorrent a répondu HTTP ${response.status}.`);
      }
      return text;
    }
  }
}
