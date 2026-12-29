export type PreferredQuality = '2160p' | '1080p' | '720p' | 'smallest';

/** Hébergeur des liens qu'une source personnalisée fournit. */
export type CustomSourceHost = '1fichier';

/**
 * Site que l'on consulte soi-même dans son navigateur (vérification anti-robot comprise) : la
 * fiche d'un titre propose « Voir sur … », puis le lien obtenu sur le site est repris par
 * Lumière (Ctrl+V, ou favori « Envoyer à Lumière »).
 */
export interface CustomSource {
  id: string;
  name: string;
  /**
   * Adresse ouverte depuis la fiche d'un titre. Repères remplacés : {titre}, {titre_original},
   * {annee}, {tmdb}, {imdb}, {type} (« film » ou « serie »).
   */
  searchUrl: string;
  host: CustomSourceHost;
}

/**
 * Site de streaming : Lumière ouvre lui-même la page d'un film ou d'un épisode, y repère les
 * lecteurs vidéo (iframes, scripts) et en extrait les flux (MP4, HLS), à regarder ou à
 * télécharger. Repères des adresses : {titre}, {titre_original}, {slug}, {slug_original},
 * {annee}, {tmdb}, {imdb}, {type}, {type_en}, {saison}, {episode}, {saison2}, {episode2}.
 */
export interface StreamingSite {
  id: string;
  name: string;
  /** Page d'un film (ou recherche) ; vide : le site ne propose pas de films. */
  movieUrl: string;
  /** Page d'un épisode, d'une série ou recherche ; vide : le site ne propose pas de séries. */
  seriesUrl: string;
}

export type TranscodePreset = 'quality' | 'balanced' | 'fast';

export interface AppSettings {
  /**
   * Manifestes des extensions Stremio qui fournissent les liens des fichiers, par ordre de
   * préférence (le catalogue, lui, vient de TMDB). Liste vide : aucun fichier disponible.
   */
  stremioAddonUrls: string[];
  /** Dossier local de téléchargement (bibliothèque). */
  downloadDir: string;
  maxConcurrentDownloads: number;
  /** Limite de débit globale en Kio/s (0 = illimité). */
  maxDownloadSpeedKbps: number;
  preferredQuality: PreferredQuality;
  metadataLanguage: string;
  /** Code langue ISO 639-1 préféré pour l'audio (ex. `fr`), vide = piste par défaut. */
  preferredAudioLanguage: string;
  /** Code langue ISO 639-1 préféré pour les sous-titres, vide = désactivés. */
  preferredSubtitleLanguage: string;
  /**
   * Extensions Stremio de sous-titres interrogées pendant la lecture (manifestes), par
   * exemple OpenSubtitles v3. Liste vide : aucune.
   */
  subtitleAddonUrls: string[];
  /**
   * Interface web d'un qBittorrent externe qui télécharge les torrents (c411). Vide : celui que
   * Lumière lance lui-même (inclus dans l'image Docker).
   */
  qbittorrentUrl: string;
  qbittorrentUsername: string;
  /**
   * Dossier de la bibliothèque tel que ce qBittorrent le voit (autre machine, hors du conteneur
   * de Lumière). Vide : le même chemin que pour Lumière.
   */
  qbittorrentLibraryPath: string;
  /** Compte OpenSubtitles.com (facultatif : plus de téléchargements par jour). */
  openSubtitlesUsername: string;
  /** Sites consultés soi-même, proposés sur la fiche des titres (« Voir sur … »). */
  customSources: CustomSource[];
  /** Sites de streaming dont Lumière extrait lui-même les flux (« Télécharger » d'une fiche). */
  streamingSites: StreamingSite[];
  catalogRefreshHours: number;
  /**
   * Titres visés par section (films, séries) : les listes TMDB, complétées par « Découvrir »
   * dans l'ordre de popularité. Les titres déjà importés restent si la taille diminue.
   */
  catalogSize: number;
  transcodePreset: TranscodePreset;
  maxTranscodeHeight: number;
}

/** Paramètres renvoyés au client : les clés et mots de passe ne sont jamais renvoyés en clair. */
export interface SettingsResponse {
  settings: AppSettings;
  tmdbApiKeyConfigured: boolean;
  tmdbApiKeyFromEnv: boolean;
  openSubtitlesApiKeyConfigured: boolean;
  openSubtitlesApiKeyFromEnv: boolean;
  openSubtitlesPasswordConfigured: boolean;
  oneFichierApiKeyConfigured: boolean;
  oneFichierApiKeyFromEnv: boolean;
  c411ApiKeyConfigured: boolean;
  c411ApiKeyFromEnv: boolean;
  qbittorrentPasswordConfigured: boolean;
}

export type SettingsUpdate = Partial<AppSettings> & {
  /** Nouvelle clé TMDB (chaîne vide pour la supprimer). */
  tmdbApiKey?: string;
  /** Nouvelle clé d'API OpenSubtitles.com (chaîne vide pour la supprimer). */
  openSubtitlesApiKey?: string;
  /** Nouveau mot de passe du compte OpenSubtitles.com (chaîne vide pour le supprimer). */
  openSubtitlesPassword?: string;
  /** Nouvelle clé d'API 1fichier (chaîne vide pour la supprimer). */
  oneFichierApiKey?: string;
  /** Nouvelle clé d'API Torznab de c411 (chaîne vide pour la supprimer). */
  c411ApiKey?: string;
  /** Nouveau mot de passe du qBittorrent externe (chaîne vide pour le supprimer). */
  qbittorrentPassword?: string;
};

/** Moteur qui télécharge les torrents (c411). */
export interface TorrentEngineStatus {
  /** `managed` : qBittorrent lancé par Lumière ; `external` : celui des paramètres. */
  mode: 'managed' | 'external' | 'none';
  available: boolean;
  version: string | null;
  message: string;
}

/** Test d'un qBittorrent externe (valeurs saisies, ou enregistrées). */
export interface QBittorrentTest {
  url?: string;
  username?: string;
  password?: string;
}

/** Test d'une clé d'API (TMDB, 1fichier…). */
export interface ApiKeyTestResult {
  ok: boolean;
  message: string;
}

/** Test des services de sous-titres en ligne (paramètres). */
export interface SubtitleProvidersTestResult {
  providers: Array<{ name: string; ok: boolean; message: string }>;
}

/** Essai d'un site de streaming sur un titre du catalogue (paramètres). */
export interface StreamingSiteTestResult {
  ok: boolean;
  message: string;
  /** Page ouverte pour l'essai (adresse du titre essayé). */
  pageUrl: string | null;
}
