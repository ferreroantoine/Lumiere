import fsp from 'node:fs/promises';
import path from 'node:path';
import { sleep } from '../../core/async';
import { safeFileName } from '../source/stremio/virtual-path';
import {
  TorrentEngineError,
  type TorrentEngine,
  type TorrentProgress,
} from '../torrents/torrent-engine';
import { DownloadError } from './segmented-transfer';

/**
 * Téléchargements par torrent : chemin virtuel `/@torrent/<source>/<empreinte>/<nom>` (identité
 * stable dans la file et la bibliothèque), `.torrent` gardé dans le dossier de données (le
 * moteur peut le reprendre s'il l'a perdu), et suivi du moteur jusqu'à la fin du téléchargement.
 */

const PREFIX = '/@torrent/';
const POLL_MS = 1000;
/** Dossier des fichiers en cours, dans la bibliothèque mais caché (ignoré par son analyse). */
export const INCOMPLETE_DIR = '.torrents-en-cours';

export interface TorrentDownloadsOptions {
  engine: TorrentEngine;
  /** Dossier où les `.torrent` sont gardés. */
  storeDir: string;
}

export function torrentRemotePath(source: string, hash: string, name: string): string {
  return `${PREFIX}${source}/${hash.toLowerCase()}/${safeFileName(name)}`;
}

export function parseTorrentRemotePath(
  remotePath: string,
): { source: string; hash: string } | null {
  const match = /^\/@torrent\/([a-z0-9-]+)\/([a-f0-9]{40}|[a-f0-9]{64})(?:\/|$)/i.exec(remotePath);
  return match ? { source: match[1] as string, hash: (match[2] as string).toLowerCase() } : null;
}

export function isTorrentPath(remotePath: string): boolean {
  return remotePath.startsWith(PREFIX);
}

/** Préfixe des chemins de la bibliothèque qui viennent d'un torrent (`…/<empreinte>/`). */
export function torrentLibraryPrefix(remotePath: string): string | null {
  const parsed = parseTorrentRemotePath(remotePath);
  return parsed ? `${PREFIX}${parsed.source}/${parsed.hash}/` : null;
}

export function torrentFilePath(storeDir: string, hash: string): string {
  return path.join(storeDir, `${hash.toLowerCase()}.torrent`);
}

export async function saveTorrentFile(storeDir: string, hash: string, data: Buffer): Promise<void> {
  await fsp.mkdir(storeDir, { recursive: true });
  await fsp.writeFile(torrentFilePath(storeDir, hash), data);
}

export async function deleteTorrentFile(storeDir: string, hash: string): Promise<void> {
  await fsp.rm(torrentFilePath(storeDir, hash), { force: true });
}

/** Erreur du moteur → erreur de téléchargement (nouvel essai seulement si elle est passagère). */
export function asDownloadError(error: unknown): unknown {
  return error instanceof TorrentEngineError
    ? new DownloadError(error.message, error.retryable)
    : error;
}

const FINISHED = new Set<TorrentProgress['state']>(['seeding', 'completed']);

/**
 * Confie le torrent au moteur (s'il ne l'a pas déjà) et suit son avancement jusqu'à ce que
 * tous ses fichiers soient arrivés à leur place définitive.
 */
export async function runTorrentTransfer(input: {
  engine: TorrentEngine;
  storeDir: string;
  hash: string;
  savePath: string;
  incompletePath: string | null;
  signal: AbortSignal;
  onProgress: (progress: TorrentProgress) => void;
}): Promise<TorrentProgress> {
  const { engine, hash, signal } = input;
  let added = false;
  try {
    for (;;) {
      signal.throwIfAborted();
      let progress = await engine.progress(hash);
      if (!progress) {
        if (added) throw new DownloadError('Le moteur torrent a perdu ce torrent.', true);
        let data: Buffer;
        try {
          data = await fsp.readFile(torrentFilePath(input.storeDir, hash));
        } catch {
          throw new DownloadError(
            'Fichier .torrent introuvable : relancez le téléchargement.',
            false,
          );
        }
        await engine.add({
          infoHash: hash,
          torrentFile: data,
          savePath: input.savePath,
          incompletePath: input.incompletePath,
        });
        added = true;
        await sleep(POLL_MS, signal);
        continue;
      }
      added = true;
      if (progress.state === 'failed') {
        throw new DownloadError(progress.error ?? 'qBittorrent signale une erreur.', false);
      }
      // En pause dans le moteur alors que Lumière veut le télécharger (reprise) : on relance.
      if (
        progress.state === 'paused' ||
        (progress.state === 'completed' && progress.progress < 1)
      ) {
        await engine.resume(hash);
        progress = { ...progress, state: 'queued' };
      }
      input.onProgress(progress);
      if (progress.progress >= 1 && FINISHED.has(progress.state)) return progress;
      await sleep(POLL_MS, signal);
    }
  } catch (error) {
    throw asDownloadError(error);
  }
}
