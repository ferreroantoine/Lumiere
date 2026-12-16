import fsp from 'node:fs/promises';
import type { ManagedQBittorrent } from './managed-qbittorrent';
import { QBittorrentEngine } from './qbittorrent.engine';
import type {
  TorrentContentFile,
  TorrentEngine,
  TorrentEngineStatus,
  TorrentProgress,
  TorrentRequest,
} from './torrent-engine';

export interface ExternalQBittorrentSettings {
  /** Adresse de l'interface web ; vide : qBittorrent lancé par Lumière. */
  url: string;
  username: string;
  password: string;
  /** Dossier de la bibliothèque vu par qBittorrent (vide : le même que Lumière). */
  libraryPath: string;
  /** Dossier de la bibliothèque de Lumière. */
  downloadDir: string;
}

/**
 * Moteur torrent de Lumière : le qBittorrent indiqué dans les paramètres s'il y en a un, sinon
 * celui que Lumière lance lui-même (image Docker).
 */
export class TorrentClient implements TorrentEngine {
  private readonly managedEngine: QBittorrentEngine;
  private readonly externalEngine: QBittorrentEngine;

  constructor(
    private readonly managed: ManagedQBittorrent,
    private readonly settings: () => ExternalQBittorrentSettings,
  ) {
    this.managedEngine = new QBittorrentEngine({
      mode: 'managed',
      url: () => managed.url,
      username: () => '',
      password: () => '',
      pathMapping: () => null,
      ready: () => managed.ready(),
    });
    this.externalEngine = new QBittorrentEngine({
      mode: 'external',
      url: () => this.settings().url,
      username: () => this.settings().username,
      password: () => this.settings().password,
      pathMapping: () => {
        const { libraryPath, downloadDir } = this.settings();
        return libraryPath.trim() ? { lumiere: downloadDir, engine: libraryPath.trim() } : null;
      },
    });
  }

  private engine(): QBittorrentEngine {
    return this.settings().url.trim() ? this.externalEngine : this.managedEngine;
  }

  /**
   * État du moteur. Le qBittorrent de Lumière n'est lancé que si `start` le demande (test
   * depuis les paramètres) : sinon il démarre au premier téléchargement.
   */
  async status(options: { start?: boolean } = {}): Promise<TorrentEngineStatus> {
    const external = Boolean(this.settings().url.trim());
    if (!external && !(await this.managed.installed())) {
      return {
        mode: 'none',
        available: false,
        version: null,
        message:
          'Aucun moteur torrent : indiquez l’adresse de votre qBittorrent (Paramètres → ' +
          'Sources), ou utilisez l’image Docker de Lumière, qui l’inclut.',
      };
    }
    if (!external && !this.managed.running && !options.start) {
      return {
        mode: 'managed',
        available: true,
        version: null,
        message: 'qBittorrent est inclus dans Lumière : il démarre au premier téléchargement.',
      };
    }
    return this.engine().status();
  }

  add(request: TorrentRequest): Promise<void> {
    return this.engine().add(request);
  }

  progress(infoHash: string): Promise<TorrentProgress | null> {
    return this.engine().progress(infoHash);
  }

  files(infoHash: string): Promise<TorrentContentFile[]> {
    return this.engine().files(infoHash);
  }

  pause(infoHash: string): Promise<void> {
    return this.engine().pause(infoHash);
  }

  resume(infoHash: string): Promise<void> {
    return this.engine().resume(infoHash);
  }

  remove(infoHash: string, deleteFiles: boolean): Promise<void> {
    return this.engine().remove(infoHash, deleteFiles);
  }

  /**
   * Au démarrage : relance le qBittorrent de Lumière s'il a des torrents à partager (ratio),
   * même sans téléchargement en cours.
   */
  async resumeSeeding(storeDir: string): Promise<boolean> {
    if (this.settings().url.trim() || !(await this.managed.installed())) return false;
    const files = await fsp.readdir(storeDir).catch(() => [] as string[]);
    if (!files.some((file) => file.endsWith('.torrent'))) return false;
    await this.managed.ready();
    return true;
  }

  stop(): Promise<void> {
    return this.managed.stop();
  }
}
