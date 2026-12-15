/**
 * Contrat d'un moteur de téléchargement torrent (phase B, pas encore implémenté).
 *
 * Les sources de torrents (c411…) ne donnent que des releases : empreinte, taille, seeders. Un
 * moteur — client externe piloté par son API web (qBittorrent, Transmission) ou client
 * embarqué — les télécharge ensuite sur le serveur, et Lumière range les fichiers terminés
 * dans la bibliothèque comme n'importe quel téléchargement.
 *
 * Le moteur reçoit le `.torrent` ou le magnet de la source ; la clé d'API de la source ne
 * doit jamais en sortir (ni dans l'interface, ni dans les journaux).
 */

/** Torrent à télécharger. */
export interface TorrentRequest {
  /** Empreinte (info hash) du torrent, identifiant stable. */
  infoHash: string;
  /** Nom de la release (affichage, dossier de destination). */
  name: string;
  /** Contenu du fichier `.torrent` (tracker privé : l'annonce porte l'identité du compte). */
  torrentFile: Buffer;
  /** Dossier de destination. */
  targetDir: string;
}

export type TorrentState =
  'queued' | 'checking' | 'downloading' | 'seeding' | 'paused' | 'completed' | 'failed';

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
  /** Fichiers du torrent, une fois ses métadonnées connues. */
  files: Array<{ path: string; size: number }>;
  error: string | null;
}

export interface TorrentEngine {
  /** Le moteur est joignable et configuré. */
  available(): Promise<boolean>;
  add(request: TorrentRequest): Promise<void>;
  progress(infoHash: string): Promise<TorrentProgress | null>;
  pause(infoHash: string): Promise<void>;
  resume(infoHash: string): Promise<void>;
  /** Retire le torrent du moteur (`deleteFiles` : et ses fichiers). */
  remove(infoHash: string, deleteFiles: boolean): Promise<void>;
}
