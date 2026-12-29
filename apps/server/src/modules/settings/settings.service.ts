import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type {
  AppSettings,
  CustomSource,
  SettingsResponse,
  SettingsUpdate,
  StreamingSite,
} from '@lumiere/shared';
import type { AppConfig } from '../../config/env';
import { BadRequestError, errorMessage } from '../../core/errors';
import { assertWritableDir } from '../../core/fs';
import { transaction, type Db } from '../../infra/database/database';
import { normalizeAddonUrl, normalizeAddonUrls } from '../source/stremio/stremio-addon';

const TMDB_KEY = 'tmdbApiKey';
const OPENSUBTITLES_KEY = 'openSubtitlesApiKey';
const OPENSUBTITLES_PASSWORD = 'openSubtitlesPassword';
const ONEFICHIER_KEY = 'oneFichierApiKey';
const C411_KEY = 'c411ApiKey';
const QBITTORRENT_PASSWORD = 'qbittorrentPassword';

export function defaultSettings(config: AppConfig): AppSettings {
  return {
    stremioAddonUrls: validAddonUrls(config.defaults.stremioAddonUrls),
    downloadDir: config.defaults.downloadDir,
    maxConcurrentDownloads: 2,
    maxDownloadSpeedKbps: 0,
    preferredQuality: '1080p',
    metadataLanguage: 'fr-FR',
    preferredAudioLanguage: 'fr',
    preferredSubtitleLanguage: '',
    subtitleAddonUrls: validAddonUrls(config.defaults.subtitleAddonUrls),
    qbittorrentUrl: config.qbittorrent.envUrl ?? '',
    qbittorrentUsername: config.qbittorrent.envUsername ?? '',
    qbittorrentLibraryPath: '',
    openSubtitlesUsername: '',
    customSources: [],
    streamingSites: [],
    catalogRefreshHours: 12,
    catalogSize: 5000,
    transcodePreset: 'balanced',
    maxTranscodeHeight: 1080,
  };
}

function defaultAddonUrl(value: string): string {
  try {
    return normalizeAddonUrl(value);
  } catch {
    return '';
  }
}

/**
 * Sources personnalisées : nom et adresse obligatoires, adresse web (http ou https) dont les
 * repères ({titre}…) sont remplacés à l'ouverture.
 */
export function normalizeCustomSources(sources: CustomSource[]): CustomSource[] {
  const ids = new Set<string>();
  return sources.map((source) => {
    const name = source.name.trim();
    const searchUrl = source.searchUrl.trim();
    if (!name) throw new BadRequestError('Donnez un nom à chaque source personnalisée.');
    let url: URL;
    try {
      // Les repères ({titre}…) ne gênent pas la lecture de l'adresse.
      url = new URL(searchUrl.replace(/\{[a-z_]+\}/g, 'x'));
    } catch {
      throw new BadRequestError(`Adresse invalide pour la source « ${name} » : ${searchUrl}`);
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw new BadRequestError(`La source « ${name} » doit avoir une adresse http(s).`);
    }
    let id = source.id.trim();
    if (!id || ids.has(id)) id = randomUUID();
    ids.add(id);
    return { id, name, searchUrl, host: source.host };
  });
}

/** Adresse d'un site (repères compris) : vide, ou web (http ou https). */
function checkSiteUrl(name: string, value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  let url: URL;
  try {
    url = new URL(trimmed.replace(/\{[a-z_0-9]+\}/g, 'x'));
  } catch {
    throw new BadRequestError(`Adresse invalide pour le site « ${name} » : ${trimmed}`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new BadRequestError(`Le site « ${name} » doit avoir une adresse http(s).`);
  }
  return trimmed;
}

/**
 * Sites de streaming : nom obligatoire, au moins une adresse (films ou séries), identifiant
 * unique (gardé : il fait partie du chemin des flux déjà téléchargés).
 */
export function normalizeStreamingSites(sites: StreamingSite[]): StreamingSite[] {
  const ids = new Set<string>();
  return sites.map((site) => {
    const name = site.name.trim();
    if (!name) throw new BadRequestError('Donnez un nom à chaque site de streaming.');
    const movieUrl = checkSiteUrl(name, site.movieUrl);
    const seriesUrl = checkSiteUrl(name, site.seriesUrl);
    if (!movieUrl && !seriesUrl) {
      throw new BadRequestError(
        `Le site « ${name} » n’a ni adresse de films ni adresse de séries.`,
      );
    }
    let id = site.id.trim().replace(/[^a-z0-9_-]/gi, '');
    if (!id || ids.has(id)) id = randomUUID().slice(0, 8);
    ids.add(id);
    return { id, name, movieUrl, seriesUrl };
  });
}

/** Adresse de l'interface web de qBittorrent (http ou https), vide pour celui de Lumière. */
export function normalizeQbittorrentUrl(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new BadRequestError(`Adresse de qBittorrent invalide : ${trimmed}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new BadRequestError('L’adresse de qBittorrent doit commencer par http:// ou https://.');
  }
  return withScheme;
}

/** Adresses d'extensions valides et sans doublon (les adresses invalides sont ignorées). */
function validAddonUrls(values: string[]): string[] {
  return [...new Set(values.map(defaultAddonUrl).filter(Boolean))];
}

export type SettingsListener = (next: AppSettings, previous: AppSettings) => void;

/** Paramètres modifiables depuis l'interface, persistés en base (valeurs par défaut issues de l'environnement). */
export class SettingsService {
  private current: AppSettings;
  private storedTmdbKey: string | null;
  private storedOpenSubtitlesKey: string | null;
  private storedOpenSubtitlesPassword: string | null;
  private storedOneFichierKey: string | null;
  private storedC411Key: string | null;
  private storedQbittorrentPassword: string | null;
  private readonly listeners = new Set<SettingsListener>();

  constructor(
    private readonly db: Db,
    private readonly config: AppConfig,
  ) {
    const defaults = defaultSettings(config);
    const stored = this.readStored();
    const merged = { ...defaults } as Record<string, unknown>;
    for (const key of Object.keys(defaults)) {
      if (key in stored) merged[key] = stored[key];
    }
    this.current = merged as unknown as AppSettings;
    const secret = (key: string) =>
      typeof stored[key] === 'string' ? (stored[key] as string) : null;
    this.storedTmdbKey = secret(TMDB_KEY);
    this.storedOpenSubtitlesKey = secret(OPENSUBTITLES_KEY);
    this.storedOpenSubtitlesPassword = secret(OPENSUBTITLES_PASSWORD);
    this.storedOneFichierKey = secret(ONEFICHIER_KEY);
    this.storedC411Key = secret(C411_KEY);
    this.storedQbittorrentPassword = secret(QBITTORRENT_PASSWORD);
  }

  get(): AppSettings {
    return this.current;
  }

  getTmdbApiKey(): string | null {
    const key = this.storedTmdbKey ?? this.config.tmdb.envApiKey;
    return key && key.trim() ? key.trim() : null;
  }

  getOpenSubtitlesApiKey(): string | null {
    const key = this.storedOpenSubtitlesKey ?? this.config.openSubtitles.envApiKey;
    return key && key.trim() ? key.trim() : null;
  }

  /** Clé d'API d'un compte 1fichier premium (liens des sources personnalisées). */
  getOneFichierApiKey(): string | null {
    const key = this.storedOneFichierKey ?? this.config.oneFichier.envApiKey;
    return key && key.trim() ? key.trim() : null;
  }

  /** Clé d'API Torznab du compte c411 : sans elle, la source c411 est désactivée. */
  getC411ApiKey(): string | null {
    const key = this.storedC411Key ?? this.config.c411.envApiKey;
    return key && key.trim() ? key.trim() : null;
  }

  /** Mot de passe du qBittorrent externe (vide : aucun). */
  getQbittorrentPassword(): string {
    return this.storedQbittorrentPassword ?? this.config.qbittorrent.envPassword ?? '';
  }

  /** Compte OpenSubtitles.com complet (identifiant et mot de passe), sinon null. */
  getOpenSubtitlesCredentials(): { username: string; password: string } | null {
    const username = this.current.openSubtitlesUsername.trim();
    const password = this.storedOpenSubtitlesPassword ?? '';
    return username && password ? { username, password } : null;
  }

  toResponse(): SettingsResponse {
    return {
      settings: this.current,
      tmdbApiKeyConfigured: this.getTmdbApiKey() !== null,
      tmdbApiKeyFromEnv: this.storedTmdbKey === null && this.config.tmdb.envApiKey !== null,
      openSubtitlesApiKeyConfigured: this.getOpenSubtitlesApiKey() !== null,
      openSubtitlesApiKeyFromEnv:
        this.storedOpenSubtitlesKey === null && this.config.openSubtitles.envApiKey !== null,
      openSubtitlesPasswordConfigured: Boolean(this.storedOpenSubtitlesPassword),
      oneFichierApiKeyConfigured: this.getOneFichierApiKey() !== null,
      oneFichierApiKeyFromEnv:
        this.storedOneFichierKey === null && this.config.oneFichier.envApiKey !== null,
      c411ApiKeyConfigured: this.getC411ApiKey() !== null,
      c411ApiKeyFromEnv: this.storedC411Key === null && this.config.c411.envApiKey !== null,
      qbittorrentPasswordConfigured: this.getQbittorrentPassword() !== '',
    };
  }

  onChange(listener: SettingsListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async update(patch: SettingsUpdate): Promise<AppSettings> {
    const previous = this.current;
    const next: AppSettings = { ...previous };

    if (patch.stremioAddonUrls !== undefined)
      next.stremioAddonUrls = normalizeAddonUrls(patch.stremioAddonUrls);
    if (patch.subtitleAddonUrls !== undefined)
      next.subtitleAddonUrls = normalizeAddonUrls(patch.subtitleAddonUrls);
    if (patch.customSources !== undefined)
      next.customSources = normalizeCustomSources(patch.customSources);
    if (patch.streamingSites !== undefined)
      next.streamingSites = normalizeStreamingSites(patch.streamingSites);
    if (patch.openSubtitlesUsername !== undefined)
      next.openSubtitlesUsername = patch.openSubtitlesUsername.trim();
    if (patch.qbittorrentUrl !== undefined)
      next.qbittorrentUrl = normalizeQbittorrentUrl(patch.qbittorrentUrl);
    if (patch.qbittorrentUsername !== undefined)
      next.qbittorrentUsername = patch.qbittorrentUsername.trim();
    if (patch.qbittorrentLibraryPath !== undefined)
      next.qbittorrentLibraryPath = patch.qbittorrentLibraryPath.trim();
    if (patch.downloadDir !== undefined) {
      const dir = path.resolve(patch.downloadDir.trim());
      try {
        await assertWritableDir(dir);
      } catch (error) {
        throw new BadRequestError(
          `Dossier de téléchargement inaccessible : ${errorMessage(error)}`,
        );
      }
      next.downloadDir = dir;
    }
    for (const key of [
      'maxConcurrentDownloads',
      'maxDownloadSpeedKbps',
      'preferredQuality',
      'metadataLanguage',
      'preferredAudioLanguage',
      'preferredSubtitleLanguage',
      'catalogRefreshHours',
      'catalogSize',
      'transcodePreset',
      'maxTranscodeHeight',
    ] as const) {
      if (patch[key] !== undefined) (next as unknown as Record<string, unknown>)[key] = patch[key];
    }

    const write = this.db.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    );
    const now = new Date().toISOString();
    const tmdbChanged = patch.tmdbApiKey !== undefined;
    const openSubtitlesKeyChanged = patch.openSubtitlesApiKey !== undefined;
    const openSubtitlesPasswordChanged = patch.openSubtitlesPassword !== undefined;
    const oneFichierKeyChanged = patch.oneFichierApiKey !== undefined;
    const c411KeyChanged = patch.c411ApiKey !== undefined;
    const qbittorrentPasswordChanged = patch.qbittorrentPassword !== undefined;
    const writeSecret = (name: string, raw: string | undefined, trim = true) => {
      const value = (trim ? raw?.trim() : raw) ?? '';
      if (value) write.run(name, JSON.stringify(value), now);
      else this.db.prepare('DELETE FROM settings WHERE key = ?').run(name);
    };
    transaction(this.db, () => {
      for (const key of Object.keys(next) as Array<keyof AppSettings>) {
        if (next[key] !== previous[key]) write.run(key, JSON.stringify(next[key]), now);
      }
      if (tmdbChanged) writeSecret(TMDB_KEY, patch.tmdbApiKey);
      if (openSubtitlesKeyChanged) writeSecret(OPENSUBTITLES_KEY, patch.openSubtitlesApiKey);
      if (openSubtitlesPasswordChanged)
        writeSecret(OPENSUBTITLES_PASSWORD, patch.openSubtitlesPassword, false);
      if (oneFichierKeyChanged) writeSecret(ONEFICHIER_KEY, patch.oneFichierApiKey);
      if (c411KeyChanged) writeSecret(C411_KEY, patch.c411ApiKey);
      if (qbittorrentPasswordChanged)
        writeSecret(QBITTORRENT_PASSWORD, patch.qbittorrentPassword, false);
    });

    if (tmdbChanged) this.storedTmdbKey = patch.tmdbApiKey?.trim() || null;
    if (openSubtitlesKeyChanged)
      this.storedOpenSubtitlesKey = patch.openSubtitlesApiKey?.trim() || null;
    if (openSubtitlesPasswordChanged)
      this.storedOpenSubtitlesPassword = patch.openSubtitlesPassword || null;
    if (oneFichierKeyChanged) this.storedOneFichierKey = patch.oneFichierApiKey?.trim() || null;
    if (c411KeyChanged) this.storedC411Key = patch.c411ApiKey?.trim() || null;
    if (qbittorrentPasswordChanged)
      this.storedQbittorrentPassword = patch.qbittorrentPassword || null;
    this.current = next;
    for (const listener of this.listeners) listener(next, previous);
    return next;
  }

  private readStored(): Record<string, unknown> {
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as Array<{
      key: string;
      value: string;
    }>;
    const result: Record<string, unknown> = {};
    for (const row of rows) {
      try {
        result[row.key] = JSON.parse(row.value);
      } catch {
        // Valeur corrompue : ignorée, la valeur par défaut s'applique.
      }
    }
    return result;
  }
}
