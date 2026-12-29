import { spawn, type ChildProcess } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { sleep } from '../../core/async';
import { errorMessage } from '../../core/errors';
import type { Logger } from '../../core/logger';
import { TorrentEngineError } from './torrent-engine';

/**
 * qBittorrent lancé par Lumière : `qbittorrent-nox` (inclus dans l'image Docker), avec son
 * propre profil dans le dossier de données et son interface web réservée à la machine
 * (127.0.0.1, sans mot de passe pour les accès locaux). Rien à installer ni à régler : il
 * démarre à la première demande, redémarre s'il s'arrête, et s'arrête avec Lumière.
 */

export interface ManagedQBittorrentOptions {
  /** Binaire (`qbittorrent-nox`), ou null pour ne jamais en lancer. */
  binary: string | null;
  /** Dossier du profil (configuration, torrents en cours). */
  profileDir: string;
  webUiPort: number;
  /** Port d'écoute des pairs (à ouvrir sur la box pour mieux partager). */
  peerPort: number;
  /** Dossier par défaut des téléchargements (bibliothèque). */
  defaultSavePath: () => string;
  logger: Logger;
}

const READY_TIMEOUT_MS = 30_000;
const RESTART_DELAY_MS = 5_000;

/** Écrit `key=value` dans la section `[section]` d'un fichier INI (ajoutée au besoin). */
export function upsertIni(text: string, section: string, key: string, value: string): string {
  const lines = text ? text.split(/\r?\n/) : [];
  const header = `[${section}]`;
  const start = lines.findIndex((line) => line.trim() === header);
  if (start < 0) {
    if (lines.length > 0 && lines.at(-1) !== '') lines.push('');
    lines.push(header, `${key}=${value}`, '');
    return lines.join('\n');
  }
  let end = start + 1;
  while (end < lines.length && !/^\s*\[.*\]\s*$/.test(lines[end] ?? '')) end += 1;
  for (let index = start + 1; index < end; index += 1) {
    const line = lines[index] ?? '';
    if (line.slice(0, line.indexOf('=')).trim() === key) {
      lines[index] = `${key}=${value}`;
      return lines.join('\n');
    }
  }
  // Après la dernière ligne non vide de la section.
  while (end > start + 1 && (lines[end - 1] ?? '').trim() === '') end -= 1;
  lines.splice(end, 0, `${key}=${value}`);
  return lines.join('\n');
}

export class ManagedQBittorrent {
  private child: ChildProcess | null = null;
  private starting: Promise<void> | null = null;
  private stopped = false;
  private found: boolean | null = null;

  constructor(private readonly options: ManagedQBittorrentOptions) {}

  get url(): string {
    return `http://127.0.0.1:${this.options.webUiPort}`;
  }

  /** qBittorrent tourne (lancé par Lumière). */
  get running(): boolean {
    return this.child !== null && this.child.exitCode === null && this.starting === null;
  }

  /** `qbittorrent-nox` est présent sur la machine. */
  async installed(): Promise<boolean> {
    if (this.found !== null) return this.found;
    const { binary } = this.options;
    if (!binary) return (this.found = false);
    this.found = await new Promise<boolean>((resolve) => {
      const probe = spawn(binary, ['--version'], { stdio: 'ignore', windowsHide: true });
      probe.once('error', () => resolve(false));
      probe.once('exit', (code) => resolve(code === 0));
    });
    return this.found;
  }

  /** Lance qBittorrent si besoin et attend que son interface web réponde. */
  async ready(): Promise<void> {
    if (this.stopped) throw new TorrentEngineError('Lumière s’arrête.', false);
    if (this.child && this.child.exitCode === null && !this.starting) return;
    this.starting ??= this.launch().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    const child = this.child;
    if (!child || child.exitCode !== null) return;
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGTERM');
    // qBittorrent enregistre l'état des torrents avant de quitter.
    await Promise.race([exited, sleep(10_000)]);
    if (child.exitCode === null) child.kill('SIGKILL');
  }

  private async launch(): Promise<void> {
    if (!(await this.installed())) {
      throw new TorrentEngineError(
        'Aucun moteur torrent : qbittorrent-nox est introuvable. Utilisez l’image Docker de ' +
          'Lumière, ou indiquez l’adresse de votre qBittorrent dans Paramètres → Sources.',
        false,
      );
    }
    await this.writeConfig();
    const { binary, profileDir, webUiPort, logger } = this.options;
    const child = spawn(
      binary as string,
      [`--profile=${profileDir}`, `--webui-port=${webUiPort}`],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );
    this.child = child;
    const log = (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) {
        if (line.trim()) logger.debug({ line }, 'qbittorrent-nox');
      }
    };
    child.stdout?.on('data', log);
    child.stderr?.on('data', log);
    child.once('error', (error) =>
      logger.warn({ err: errorMessage(error) }, 'qbittorrent-nox ne démarre pas'),
    );
    child.once('exit', (code, signal) => {
      if (this.child === child) this.child = null;
      if (this.stopped) return;
      logger.warn({ code, signal }, 'qbittorrent-nox s’est arrêté : il sera relancé');
      setTimeout(() => {
        if (!this.stopped && !this.child) this.ready().catch(() => undefined);
      }, RESTART_DELAY_MS).unref();
    });

    const deadline = Date.now() + READY_TIMEOUT_MS;
    for (;;) {
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new TorrentEngineError('qbittorrent-nox s’est arrêté au démarrage.');
      }
      try {
        const response = await fetch(`${this.url}/api/v2/app/version`, {
          signal: AbortSignal.timeout(2000),
        });
        await response.body?.cancel().catch(() => undefined);
        if (response.ok) {
          logger.info({ port: webUiPort }, 'qBittorrent démarré par Lumière');
          return;
        }
      } catch {
        // Pas encore prêt.
      }
      if (Date.now() > deadline) {
        child.kill('SIGKILL');
        throw new TorrentEngineError('qbittorrent-nox ne répond pas.');
      }
      await sleep(300);
    }
  }

  /**
   * Profil de qBittorrent : avertissement légal accepté, interface web locale sans mot de passe
   * (127.0.0.1 seulement), port des pairs, pas de file d'attente (les torrents partagés ne
   * bloquent pas les nouveaux). Les autres réglages de qBittorrent sont conservés.
   */
  private async writeConfig(): Promise<void> {
    const { profileDir, webUiPort, peerPort, defaultSavePath } = this.options;
    const file = path.join(profileDir, 'qBittorrent', 'config', 'qBittorrent.conf');
    await fsp.mkdir(path.dirname(file), { recursive: true });
    let text = await fsp.readFile(file, 'utf8').catch(() => '');
    const settings: Array<[string, string, string]> = [
      ['LegalNotice', 'Accepted', 'true'],
      ['BitTorrent', 'Session\\Port', String(peerPort)],
      ['BitTorrent', 'Session\\QueueingSystemEnabled', 'false'],
      ['BitTorrent', 'Session\\DefaultSavePath', defaultSavePath()],
      ['Preferences', 'Connection\\PortRangeMin', String(peerPort)],
      ['Preferences', 'Downloads\\SavePath', defaultSavePath()],
      ['Preferences', 'Queueing\\QueueingEnabled', 'false'],
      ['Preferences', 'WebUI\\Address', '127.0.0.1'],
      ['Preferences', 'WebUI\\Port', String(webUiPort)],
      ['Preferences', 'WebUI\\LocalHostAuth', 'false'],
      ['Preferences', 'General\\Locale', 'fr'],
    ];
    for (const [section, key, value] of settings) text = upsertIni(text, section, key, value);
    await fsp.writeFile(file, text);
  }
}
