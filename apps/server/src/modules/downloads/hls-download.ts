import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import { remoteInputArgs } from '../playback/ffmpeg-args';
import type { SourceRelay } from '../source/source-relay';
import { isHlsSitePath } from '../source/sites/site-path';
import { DownloadError } from './segmented-transfer';

export interface HlsDownloaderOptions {
  ffmpegPath: string;
  relay: SourceRelay;
  userAgent: string;
  /** Durée connue d'un flux (secondes), pour estimer la taille finale. */
  duration: (remotePath: string) => number | null;
}

/**
 * Téléchargement d'un flux HLS (site de streaming) : ffmpeg lit la playlist par le relais
 * local et recopie vidéo et pistes audio, sans conversion, dans un MP4. Un flux HLS ne se
 * reprend pas : après une pause ou une erreur, il repart du début.
 */
export class HlsDownloader {
  constructor(private readonly options: HlsDownloaderOptions) {}

  handles(remotePath: string): boolean {
    return isHlsSitePath(remotePath);
  }

  async download(
    remotePath: string,
    partPath: string,
    signal: AbortSignal,
    onProgress: (bytes: number, estimatedTotal: number | null) => void,
  ): Promise<number> {
    await fsp.rm(partPath, { force: true });
    const duration = this.options.duration(remotePath);
    const args = [
      '-hide_banner',
      '-nostdin',
      '-loglevel',
      'error',
      '-y',
      ...remoteInputArgs(true, this.options.userAgent),
      '-i',
      this.options.relay.urlFor(remotePath),
      '-map',
      '0:v?',
      '-map',
      '0:a?',
      '-c',
      'copy',
      '-movflags',
      '+faststart',
      '-f',
      'mp4',
      '-progress',
      'pipe:1',
      '-nostats',
      partPath,
    ];
    return new Promise<number>((resolve, reject) => {
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(this.options.ffmpegPath, args, {
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });
      } catch (error) {
        reject(new DownloadError(`ffmpeg introuvable : ${(error as Error).message}`, false));
        return;
      }
      let stderr = '';
      let bytes = 0;
      let buffer = '';
      const values: Record<string, string> = {};
      const abort = () => child.kill('SIGKILL');
      signal.addEventListener('abort', abort, { once: true });
      child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
        buffer += chunk;
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          const [key, value] = line.trim().split('=', 2);
          if (!key || value === undefined) continue;
          values[key] = value;
          if (key !== 'progress') continue;
          bytes = Number(values.total_size) || bytes;
          const seconds = (Number(values.out_time_us) || 0) / 1e6;
          const estimate =
            duration && seconds > 5 && bytes > 0 ? Math.round((bytes * duration) / seconds) : null;
          onProgress(bytes, estimate !== null ? Math.max(estimate, bytes) : null);
        }
      });
      child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
        if (stderr.length < 32_000) stderr += chunk;
      });
      child.on('error', (error: NodeJS.ErrnoException) => {
        signal.removeEventListener('abort', abort);
        reject(
          new DownloadError(
            error.code === 'ENOENT'
              ? 'ffmpeg est nécessaire pour télécharger un flux HLS (introuvable).'
              : `ffmpeg : ${error.message}`,
            error.code !== 'ENOENT',
          ),
        );
      });
      child.on('close', async (code) => {
        signal.removeEventListener('abort', abort);
        if (signal.aborted) {
          reject(signal.reason instanceof Error ? signal.reason : new Error('Interrompu'));
          return;
        }
        if (code !== 0) {
          const message = stderr.trim().split('\n').at(-1) || `ffmpeg s’est arrêté (code ${code})`;
          reject(new DownloadError(`Flux HLS illisible : ${message}`, true));
          return;
        }
        const stats = await fsp.stat(partPath).catch(() => null);
        resolve(stats?.size ?? bytes);
      });
    });
  }
}
