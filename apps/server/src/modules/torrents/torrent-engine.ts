import type { TorrentEngineStatus } from '@lumiere/shared';

/**
 * Contrat d'un moteur de téléchargement torrent.
 *
 * Les sources de torrents (c411…) donnent des releases ; Lumière récupère lui-même le `.torrent`
 * auprès du tracker (clé d'API côté serveur) et le confie au moteur, qui télécharge puis
 * partage les fichiers (ratio du tracker privé). Lumière suit l'avancement et range les vidéos
 * terminées dans la bibliothèque. Les chemins échangés ici sont ceux de Lumière : le moteur
 * traduit lui-même vers les siens (qBittorrent sur une autre machine, dans un autre conteneur).
 */

export type { TorrentEngineStatus };

/** Torrent à télécharger. */
export interface TorrentRequest {
  /** Empreinte (info hash v1) du torrent, identifiant stable. */
  infoHash: string;
  /** Contenu du fichier `.torrent` (tracker privé : l'annonce porte l'identité du compte). */
  torrentFile: Buffer;
  /** Dossier où les fichiers du torrent sont rangés une fois terminés. */
  savePath: string;
  /** Dossier des fichiers en cours (hors de la bibliothèque), si le moteur le permet. */
  incompletePath: string | null;
}

export type TorrentState =
  | 'queued'
  | 'checking'
  | 'metadata'
  | 'downloading'
  | 'stalled'
  | 'moving'
  | 'seeding'
  | 'paused'
  | 'completed'
  | 'failed';

/** Avancement d'un torrent. */
export interface TorrentProgress {
  infoHash: string;
  state: TorrentState;
  /** 0 à 1. */
  progress: number;
  downloadedBytes: number;
  totalBytes: number | null;
  bytesPerSecond: number;
  seeders: number | null;
  /** Rapport envoyé / reçu (tracker privé). */
  ratio: number | null;
  /** Dossier des fichiers terminés (chemin de Lumière). */
  savePath: string;
  /** Message du moteur quand le torrent est en erreur. */
  error: string | null;
}

/** Fichier d'un torrent, chemin complet du côté de Lumière une fois le torrent terminé. */
export interface TorrentContentFile {
  path: string;
  size: number;
  progress: number;
}

export interface TorrentEngine {
  /** État du moteur (joignable, version), sans lever d'erreur. */
  status(): Promise<TorrentEngineStatus>;
  add(request: TorrentRequest): Promise<void>;
  /** Avancement, ou null si le moteur ne connaît pas (plus) ce torrent. */
  progress(infoHash: string): Promise<TorrentProgress | null>;
  /** Fichiers du torrent, chemins de Lumière. */
  files(infoHash: string): Promise<TorrentContentFile[]>;
  pause(infoHash: string): Promise<void>;
  resume(infoHash: string): Promise<void>;
  /** Retire le torrent du moteur (`deleteFiles` : et ses fichiers). */
  remove(infoHash: string, deleteFiles: boolean): Promise<void>;
}

/** Moteur injoignable ou mal configuré (erreur passagère : nouvel essai possible). */
export class TorrentEngineError extends Error {
  constructor(
    message: string,
    readonly retryable = true,
  ) {
    super(message);
  }
}
