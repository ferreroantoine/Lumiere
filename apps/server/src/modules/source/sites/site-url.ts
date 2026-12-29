import { pad2 } from '../../../core/text';

/** Titre cherché sur un site de streaming (film, ou épisode d'une série). */
export interface SiteTarget {
  kind: 'movie' | 'series';
  tmdbId: number;
  imdbId: string | null;
  title: string;
  originalTitle: string | null;
  year: number | null;
  season: number | null;
  episode: number | null;
}

/** Repères reconnus dans les adresses d'un site de streaming. */
export const SITE_MARKERS = [
  'titre',
  'titre_original',
  'slug',
  'slug_original',
  'annee',
  'tmdb',
  'imdb',
  'type',
  'type_en',
  'saison',
  'episode',
  'saison2',
  'episode2',
] as const;

/** Texte sans accents ni ponctuation, en minuscules : « L'Été 85 » → « l ete 85 ». */
export function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' et ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Forme « adresse » d'un titre : « L'Été 85 » → « l-ete-85 ». */
export function slugify(value: string): string {
  return normalizeText(value).replace(/ /g, '-');
}

function markerValues(target: SiteTarget): Record<string, string> {
  const original = target.originalTitle || target.title;
  const season = target.season ?? 1;
  const episode = target.episode ?? 1;
  return {
    titre: target.title,
    titre_original: original,
    slug: slugify(target.title),
    slug_original: slugify(original),
    annee: target.year ? String(target.year) : '',
    tmdb: String(target.tmdbId),
    imdb: target.imdbId ?? '',
    type: target.kind === 'movie' ? 'film' : 'serie',
    type_en: target.kind === 'movie' ? 'movie' : 'series',
    saison: String(season),
    episode: String(episode),
    saison2: pad2(season),
    episode2: pad2(episode),
  };
}

/** Adresse du site pour un titre : repères remplacés (valeurs encodées pour une adresse). */
export function fillSiteUrl(template: string, target: SiteTarget): string {
  const values = markerValues(target);
  return template.replace(/\{([a-z_0-9]+)\}/g, (marker, name: string) =>
    name in values ? encodeURIComponent(values[name] as string) : marker,
  );
}

/** L'adresse a-t-elle besoin de l'identifiant IMDb (à demander à TMDB s'il manque) ? */
export function needsImdb(template: string): boolean {
  return template.includes('{imdb}');
}

/** L'adresse désigne-t-elle déjà l'épisode (repères de saison et d'épisode) ? */
export function targetsEpisode(template: string): boolean {
  return /\{saison2?\}/.test(template) && /\{episode2?\}/.test(template);
}
