import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Logger } from '../../../core/logger';
import { hintFor, isUsableMedia, type MediaHint } from './extract';

/**
 * Navigateur sans interface (Chromium piloté par le protocole DevTools) : dernier recours
 * pour les lecteurs entièrement écrits en JavaScript, dont l'adresse du flux n'apparaît dans
 * aucune page et n'est demandée qu'à l'exécution. La page est ouverte comme dans un vrai
 * navigateur, et les requêtes qu'elle fait (y compris dans ses iframes) sont observées : les
 * listes de lecture HLS et les fichiers vidéo demandés sont les flux du lecteur.
 */

/** Flux observé pendant le chargement d'une page. */
export interface SniffedStream {
  url: string;
  hint: MediaHint | null;
  /** Page d'où la requête est partie (envoyée comme Referer par le navigateur). */
  referer: string;
}

export type PageSniffer = (
  url: string,
  options: { referer: string | null; signal: AbortSignal },
) => Promise<SniffedStream[]>;

/** Attente maximale de la page elle-même (certains sites répondent lentement). */
const NAVIGATION_TIMEOUT_MS = 90_000;
/** Durée d'observation une fois la page reçue. */
const SNIFF_TIMEOUT_MS = 25_000;
/** Après la première liste de lecture : délai pour voir passer les autres. */
const SETTLE_MS = 2_500;
/**
 * Clics au centre de la page, comptés depuis sa réception (lecteurs qui attendent un clic,
 * fenêtres publicitaires ouvertes au premier clic).
 */
const CLICKS_AT_MS = [4_000, 9_000, 15_000];

const CANDIDATE_PATHS: Record<string, string[]> = {
  linux: [
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
  ],
  darwin: [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ],
  win32: [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ],
};

/**
 * Exécutable de Chromium : celui indiqué (`CHROMIUM_PATH`), sinon le premier trouvé aux
 * emplacements habituels. `off` désactive le navigateur.
 */
export function findChromium(configured: string | null): string | null {
  if (configured) {
    if (configured.toLowerCase() === 'off') return null;
    return existsSync(configured) ? configured : null;
  }
  return (CANDIDATE_PATHS[process.platform] ?? []).find((file) => existsSync(file)) ?? null;
}

interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  sessionId?: string;
  result?: Record<string, unknown>;
  error?: { message: string };
}

/**
 * Connexion au navigateur par `--remote-debugging-pipe` (descripteurs 3 et 4, messages JSON
 * terminés par un octet nul) : ni port réseau ouvert, ni dépendance.
 */
class CdpPipe {
  private nextId = 0;
  private buffer = '';
  private readonly pending = new Map<
    number,
    { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }
  >();
  private readonly listeners = new Set<(message: CdpMessage) => void>();
  private closed = false;

  constructor(
    private readonly input: NodeJS.WritableStream,
    output: NodeJS.ReadableStream,
  ) {
    output.setEncoding('utf8');
    output.on('data', (chunk: string) => this.receive(chunk));
    output.on('close', () => this.close(new Error('Navigateur fermé')));
    output.on('error', () => this.close(new Error('Navigateur fermé')));
    input.on('error', () => this.close(new Error('Navigateur fermé')));
  }

  onEvent(listener: (message: CdpMessage) => void): void {
    this.listeners.add(listener);
  }

  send(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ): Promise<Record<string, unknown>> {
    if (this.closed) return Promise.reject(new Error('Navigateur fermé'));
    const id = ++this.nextId;
    const message: CdpMessage = { id, method, params };
    if (sessionId) message.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.input.write(`${JSON.stringify(message)}\0`);
    });
  }

  /** Commande dont l'échec est sans importance (cible déjà fermée, domaine absent…). */
  try(method: string, params: Record<string, unknown> = {}, sessionId?: string): void {
    this.send(method, params, sessionId).catch(() => undefined);
  }

  close(error: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const { reject } of this.pending.values()) reject(error);
    this.pending.clear();
  }

  private receive(chunk: string): void {
    this.buffer += chunk;
    let end: number;
    while ((end = this.buffer.indexOf('\0')) >= 0) {
      const raw = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 1);
      let message: CdpMessage;
      try {
        message = JSON.parse(raw) as CdpMessage;
      } catch {
        continue;
      }
      if (message.id !== undefined) {
        const waiter = this.pending.get(message.id);
        if (!waiter) continue;
        this.pending.delete(message.id);
        if (message.error) waiter.reject(new Error(message.error.message));
        else waiter.resolve(message.result ?? {});
      } else {
        for (const listener of this.listeners) listener(message);
      }
    }
  }
}

/** Liste de lecture observée : son contenu dit si c'est une liste principale (variantes). */
interface SeenPlaylist {
  url: string;
  referer: string;
  master: boolean | null;
  /** Variantes et pistes audio d'une liste principale (adresses absolues). */
  children: string[];
}

/**
 * Chromium sans interface, lancé pour chaque page puis fermé (pas de processus qui traîne,
 * pas d'état partagé entre deux sites). Une seule page à la fois.
 */
export class HeadlessBrowser {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly executable: string,
    private readonly logger: Logger,
  ) {}

  /** Flux demandés par la page pendant son chargement (et après quelques clics). */
  sniff: PageSniffer = (url, options) => {
    const run = this.queue.then(() => this.run(url, options));
    this.queue = run.catch(() => undefined);
    return run;
  };

  private async run(
    url: string,
    options: { referer: string | null; signal: AbortSignal },
  ): Promise<SniffedStream[]> {
    options.signal.throwIfAborted();
    const profile = await mkdtemp(path.join(tmpdir(), 'lumiere-chromium-'));
    const child = spawn(
      this.executable,
      [
        '--headless=new',
        '--remote-debugging-pipe',
        // Dans un conteneur (utilisateur sans espaces de noms), le bac à sable ne démarre pas.
        ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--disable-extensions',
        '--disable-background-networking',
        '--disable-blink-features=AutomationControlled',
        '--disable-features=Translate,MediaRouter',
        '--no-first-run',
        '--no-default-browser-check',
        '--mute-audio',
        '--autoplay-policy=no-user-gesture-required',
        '--window-size=1280,720',
        `--user-data-dir=${profile}`,
        'about:blank',
      ],
      { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] },
    );
    const started = Date.now();
    try {
      const streams = await this.observe(child, url, options);
      this.logger.debug(
        { url, found: streams.length, ms: Date.now() - started },
        'Page ouverte dans le navigateur',
      );
      return streams;
    } finally {
      await stop(child);
      await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(
        () => undefined,
      );
    }
  }

  private observe(
    child: ChildProcess,
    url: string,
    options: { referer: string | null; signal: AbortSignal },
  ): Promise<SniffedStream[]> {
    const input = child.stdio[3] as NodeJS.WritableStream | null;
    const output = child.stdio[4] as NodeJS.ReadableStream | null;
    if (!input || !output) return Promise.reject(new Error('Navigateur injoignable'));
    const cdp = new CdpPipe(input, output);

    const playlists = new Map<string, SeenPlaylist>();
    const files = new Map<string, SniffedStream>();
    /** Requêtes en cours dont le contenu est à lire (listes de lecture). */
    const playlistRequests = new Map<string, { url: string; sessionId?: string }>();
    let pageTarget: string | null = null;
    /** Identité du navigateur, sans la mention « Headless » que des lecteurs refusent. */
    let userAgent: string | null = null;

    return new Promise<SniffedStream[]>((resolve, reject) => {
      const timers: NodeJS.Timeout[] = [];
      let settleTimer: NodeJS.Timeout | null = null;
      let done = false;

      const finish = (error?: Error) => {
        if (done) return;
        done = true;
        for (const timer of timers) clearTimeout(timer);
        if (settleTimer) clearTimeout(settleTimer);
        options.signal.removeEventListener('abort', onAbort);
        cdp.close(new Error('Observation terminée'));
        if (error) reject(error);
        else resolve(result());
      };
      const onAbort = () => finish(options.signal.reason as Error);
      options.signal.addEventListener('abort', onAbort, { once: true });
      child.once('error', (error) =>
        finish(new Error(`Navigateur introuvable : ${error.message}`)),
      );
      child.once('exit', () => finish());

      /** Flux retenus : les listes principales, sinon les listes seules, sinon les fichiers. */
      const result = (): SniffedStream[] => {
        const all = [...playlists.values()];
        const children = new Set(all.flatMap((playlist) => playlist.children));
        const masters = all.filter((playlist) => playlist.master);
        const kept = masters.length > 0 ? masters : all.filter((p) => !children.has(p.url));
        if (kept.length > 0) {
          return kept.map((playlist) => ({
            url: playlist.url,
            hint: 'hls' as const,
            referer: playlist.referer,
          }));
        }
        return [...files.values()];
      };

      /** Page plantée : ce qui a été vu est gardé, sinon c'est un échec. */
      const crashed = () => {
        if (playlists.size > 0 || files.size > 0) finish();
        else finish(new Error('la page du lecteur a planté'));
      };

      const settle = () => {
        settleTimer ??= setTimeout(() => finish(), SETTLE_MS);
      };

      /** Une cible (page, iframe, worker) : réseau observé, puis exécution reprise. */
      const prepare = (sessionId: string) => {
        cdp.try('Network.enable', {}, sessionId);
        if (userAgent) cdp.try('Network.setUserAgentOverride', { userAgent }, sessionId);
        cdp.try(
          'Target.setAutoAttach',
          { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
          sessionId,
        );
        cdp.try('Runtime.runIfWaitingForDebugger', {}, sessionId);
      };

      const notePlaylist = (requestUrl: string, referer: string) => {
        if (playlists.has(requestUrl)) return;
        playlists.set(requestUrl, { url: requestUrl, referer, master: null, children: [] });
        settle();
      };

      const readPlaylist = async (requestId: string) => {
        const request = playlistRequests.get(requestId);
        if (!request) return;
        playlistRequests.delete(requestId);
        const playlist = playlists.get(request.url);
        if (!playlist) return;
        try {
          const body = await cdp.send('Network.getResponseBody', { requestId }, request.sessionId);
          const text =
            body.base64Encoded === true
              ? Buffer.from(String(body.body), 'base64').toString('utf8')
              : String(body.body ?? '');
          playlist.master = text.includes('#EXT-X-STREAM-INF');
          if (playlist.master) {
            playlist.children = playlistChildren(text, playlist.url);
            if (settleTimer) clearTimeout(settleTimer);
            settleTimer = setTimeout(() => finish(), 800);
          }
        } catch {
          // Contenu indisponible (requête annulée) : la liste reste candidate.
        }
      };

      cdp.onEvent((message) => {
        const params = message.params ?? {};
        switch (message.method) {
          case 'Target.attachedToTarget': {
            const info = params.targetInfo as { type: string; targetId: string } | undefined;
            const sessionId = params.sessionId as string;
            if (info?.type === 'page' && info.targetId !== pageTarget) {
              // Fenêtre publicitaire ouverte par un clic.
              cdp.try('Target.closeTarget', { targetId: info.targetId });
              return;
            }
            prepare(sessionId);
            return;
          }
          case 'Target.targetCreated': {
            const info = params.targetInfo as
              { type: string; targetId: string; openerId?: string } | undefined;
            if (info?.type === 'page' && pageTarget && info.targetId !== pageTarget) {
              cdp.try('Target.closeTarget', { targetId: info.targetId });
            }
            return;
          }
          case 'Network.requestWillBeSent': {
            const request = params.request as { url: string; headers?: Record<string, string> };
            const requestUrl = request.url;
            if (!/^https?:/i.test(requestUrl) || !isUsableMedia(requestUrl)) return;
            const referer = request.headers?.Referer ?? request.headers?.referer ?? url;
            if (hintFor(requestUrl) === 'hls') {
              notePlaylist(requestUrl, referer);
              playlistRequests.set(params.requestId as string, {
                url: requestUrl,
                sessionId: message.sessionId,
              });
            }
            return;
          }
          case 'Network.responseReceived': {
            const response = params.response as {
              url: string;
              mimeType: string;
              status: number;
              requestHeaders?: Record<string, string>;
            };
            if (response.status >= 400 || !isUsableMedia(response.url)) return;
            const referer =
              response.requestHeaders?.Referer ?? response.requestHeaders?.referer ?? url;
            if (/mpegurl/i.test(response.mimeType)) {
              notePlaylist(response.url, referer);
              playlistRequests.set(params.requestId as string, {
                url: response.url,
                sessionId: message.sessionId,
              });
            } else if (
              /^video\//i.test(response.mimeType) &&
              params.type === 'Media' &&
              !files.has(response.url)
            ) {
              files.set(response.url, { url: response.url, hint: 'file', referer });
              settle();
            }
            return;
          }
          case 'Network.loadingFinished':
            void readPlaylist(params.requestId as string);
            return;
          case 'Target.targetCrashed':
            if (params.targetId === pageTarget) crashed();
            return;
          case 'Inspector.targetCrashed':
            crashed();
            return;
        }
      });

      const start = async () => {
        const version = await cdp.send('Browser.getVersion');
        userAgent = String(version.userAgent ?? '').replace('HeadlessChrome', 'Chrome') || null;
        await cdp.send('Target.setDiscoverTargets', { discover: true });
        const created = await cdp.send('Target.createTarget', { url: 'about:blank' });
        pageTarget = created.targetId as string;
        const attached = await cdp.send('Target.attachToTarget', {
          targetId: pageTarget,
          flatten: true,
        });
        const sessionId = attached.sessionId as string;
        await cdp.send('Network.enable', {}, sessionId);
        if (userAgent) await cdp.send('Network.setUserAgentOverride', { userAgent }, sessionId);
        await cdp.send('Page.enable', {}, sessionId);
        await cdp.send(
          'Target.setAutoAttach',
          { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
          sessionId,
        );
        timers.push(setTimeout(() => finish(), NAVIGATION_TIMEOUT_MS));
        const navigation = await cdp.send(
          'Page.navigate',
          options.referer ? { url, referrer: options.referer } : { url },
          sessionId,
        );
        if (typeof navigation.errorText === 'string' && navigation.errorText) {
          throw new Error(`page inaccessible (${navigation.errorText})`);
        }
        for (const at of CLICKS_AT_MS) {
          timers.push(
            setTimeout(() => {
              for (const type of ['mousePressed', 'mouseReleased']) {
                cdp.try(
                  'Input.dispatchMouseEvent',
                  { type, x: 640, y: 360, button: 'left', clickCount: 1 },
                  sessionId,
                );
              }
            }, at),
          );
        }
        timers.push(setTimeout(() => finish(), SNIFF_TIMEOUT_MS));
      };
      start().catch((error: Error) => finish(error));
    });
  }
}

/** Adresses (absolues) des variantes et pistes d'une liste principale. */
function playlistChildren(text: string, base: string): string[] {
  const children: string[] = [];
  const add = (value: string) => {
    try {
      children.push(new URL(value, base).toString());
    } catch {
      // adresse illisible
    }
  };
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('#')) {
      const uri = /URI="([^"]+)"/.exec(trimmed)?.[1];
      if (uri) add(uri);
    } else {
      add(trimmed);
    }
  }
  return children;
}

/** Ferme le navigateur (poliment, puis de force). */
async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  child.kill();
  const timeout = new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 3000));
  if ((await Promise.race([exited, timeout])) === 'timeout') {
    child.kill('SIGKILL');
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 1000))]);
  }
}
