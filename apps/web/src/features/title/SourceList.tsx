import { Check, Download, ExternalLink, Loader2, Search, Users } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type {
  C411Release,
  CustomSource,
  LoadixRelease,
  SeasonEntry,
  StreamingSite,
  TitleDetails,
} from '@lumiere/shared';
import { errorMessage } from '../../api/client';
import {
  useC411Releases,
  useDownloadC411,
  useLoadixReleases,
  useMovieVersions,
  useMovieSiteStreams,
  useRefreshSiteStreams,
} from '../../api/queries';
import { ReleaseBadges } from '../../components/media/ReleaseBadges';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { buttonClasses } from '../../components/ui/button-styles';
import { formatBytes, formatRelativeDate, plural } from '../../lib/format';
import { customSourceUrl, isLoadixSource } from '../onefichier/links';
import { openSourceSearch } from '../onefichier/open-dialog';
import { rememberPendingTitle } from '../onefichier/pending-title';
import { DownloadState, PlayButton } from './FileActions';
import { SiteLinks } from './StreamingSitePanel';

/** Une ligne de la liste, quelle que soit la source. */
interface Row {
  key: string;
  source: string;
  resolution: string | null;
  size: number | null;
  badges: ReactNode;
  name: string | null;
  meta: ReactNode;
  action: ReactNode;
}

interface Props {
  title: TitleDetails;
  season?: SeasonEntry;
  stremio: boolean;
  c411: boolean;
  sites: CustomSource[];
  /** Sites de streaming à interroger (films seulement). */
  streaming: StreamingSite[];
}

function loadixScope(release: LoadixRelease): string | null {
  if (release.scope === 'season') return 'Saison complète';
  if (release.episodes === null) return null;
  return release.episodes.includes('-')
    ? `Épisodes ${release.episodes}`
    : `Épisode ${release.episodes}`;
}

/** « Saison complète · WEB 1080p · MULTi VFF · 22,4 Go » : la version à repérer sur le site. */
function describeRelease(release: LoadixRelease): string {
  return [
    loadixScope(release),
    release.quality,
    release.language,
    release.size ? formatBytes(release.size) : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

function c411Scope(release: C411Release, kind: TitleDetails['kind']): string | null {
  if (release.scope === 'season') return 'Saison complète';
  if (release.scope === 'episode' && release.episodes !== null) {
    return release.episodes.includes('-')
      ? `Épisodes ${release.episodes}`
      : `Épisode ${release.episodes}`;
  }
  return kind === 'series' ? 'Intégrale' : null;
}

/** « 2160p » → 2160, « 4K » → 2160, inconnue → 0 (en fin de liste). */
function rank(resolution: string | null): number {
  if (!resolution) return 0;
  if (/4k/i.test(resolution)) return 2160;
  return Number(/\d{3,4}/.exec(resolution)?.[0] ?? 0);
}

/**
 * Toutes les sources dans une seule liste, la meilleure qualité d'abord ; chaque ligne commence
 * par sa provenance. Monté seulement à la demande : les sources ne sont interrogées qu'alors.
 */
export function SourceList({ title, season, stremio, c411, sites, streaming }: Props) {
  const seasonNumber = title.kind === 'series' ? (season?.number ?? null) : null;
  const loadix = sites.find(isLoadixSource);
  const c411Query = useC411Releases(title.id, seasonNumber, c411);
  const loadixQuery = useLoadixReleases(title.id, seasonNumber, Boolean(loadix));
  // Pour une série, les extensions répondent épisode par épisode (sous la liste).
  const movieStremio = stremio && title.kind === 'movie';
  const stremioQuery = useMovieVersions(title.id, movieStremio);
  const streamingQueries = useMovieSiteStreams(title.id, streaming);
  const refresh = useRefreshSiteStreams();
  const download = useDownloadC411();
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [added, setAdded] = useState<Set<string>>(() => new Set());

  const target =
    title.kind === 'movie' && title.year ? `${title.title} (${title.year})` : title.title;

  const open = (source: string, url: string, release: string | null) => {
    rememberPendingTitle({
      id: title.id,
      title: title.title,
      year: title.year,
      kind: title.kind,
      season: seasonNumber,
      source,
    });
    openSourceSearch({ source, url, target, season: seasonNumber, release });
  };

  const start = (release: C411Release) => {
    setPendingId(release.id);
    download.mutate(
      { titleId: title.id, releaseId: release.id, season: seasonNumber },
      {
        onSuccess: (result) => {
          if (result.created.length > 0) setAdded((current) => new Set(current).add(release.id));
        },
        onSettled: () => setPendingId(null),
      },
    );
  };

  const rows: Row[] = [];

  for (const release of c411Query.data?.releases ?? []) {
    const scope = c411Scope(release, title.kind);
    const isAdded = added.has(release.id);
    rows.push({
      key: `c411:${release.id}`,
      source: 'C411',
      resolution: release.info.resolution,
      size: release.size,
      badges: (
        <>
          {scope && <Badge tone="violet">{scope}</Badge>}
          {release.bonus && <Badge tone="warning">Bonus</Badge>}
          {release.freeleech && <Badge tone="success">Freeleech</Badge>}
          <ReleaseBadges release={release.info} />
        </>
      ),
      name: release.name,
      meta: (
        <>
          {release.size !== null && <span>{formatBytes(release.size)}</span>}
          {release.seeders !== null && (
            <span className="inline-flex items-center gap-1">
              <Users className="size-3" />
              {release.seeders} seeders
            </span>
          )}
          {release.publishedAt && <span>ajoutée {formatRelativeDate(release.publishedAt)}</span>}
        </>
      ),
      action: (
        <Button
          size="sm"
          variant={isAdded ? 'glass' : 'primary'}
          icon={isAdded ? <Check className="size-4" /> : <Download className="size-4" />}
          loading={pendingId === release.id}
          disabled={isAdded || (pendingId !== null && pendingId !== release.id)}
          title="Lumière récupère le .torrent et le télécharge avec qBittorrent"
          onClick={() => start(release)}
        >
          {isAdded ? 'Ajouté' : 'Télécharger'}
        </Button>
      ),
    });
  }

  for (const file of stremioQuery.data?.files ?? []) {
    rows.push({
      key: `stremio:${file.path}`,
      source: 'Stremio',
      resolution: file.release.resolution,
      size: file.size,
      badges: <ReleaseBadges release={file.release} compact />,
      name: file.name,
      meta: (
        <>
          {file.size !== null && <span>{formatBytes(file.size)}</span>}
          {file.label && <span>{file.label}</span>}
        </>
      ),
      action: (
        <>
          <DownloadState file={file} titleId={title.id} />
          <PlayButton file={file} label="Regarder" />
        </>
      ),
    });
  }

  streaming.forEach((site, index) => {
    for (const file of streamingQueries[index]?.data?.files ?? []) {
      rows.push({
        key: `streaming:${site.id}:${file.path}`,
        source: site.name,
        resolution: file.release.resolution,
        size: file.size,
        badges: <ReleaseBadges release={file.release} compact />,
        name: file.name,
        meta: (
          <>
            {file.size !== null && <span>{formatBytes(file.size)}</span>}
            {file.label && <span>{file.label}</span>}
          </>
        ),
        action: (
          <>
            <DownloadState file={file} titleId={title.id} />
            <PlayButton file={file} label="Regarder" />
          </>
        ),
      });
    }
  });

  if (loadix) {
    for (const release of loadixQuery.data?.releases ?? []) {
      const scope = loadixScope(release);
      rows.push({
        key: `loadix:${release.id}`,
        source: loadix.name,
        resolution: release.quality,
        size: release.size,
        badges: (
          <>
            {scope && <Badge tone="violet">{scope}</Badge>}
            {release.quality && <Badge tone="brand">{release.quality}</Badge>}
            {release.language && <Badge tone="info">{release.language}</Badge>}
          </>
        ),
        name: release.name ?? release.group,
        meta: (
          <>
            {release.size !== null && <span>{formatBytes(release.size)}</span>}
            {release.fileCount > 1 && <span>{plural(release.fileCount, 'fichier')}</span>}
            {release.addedAt && <span>ajoutée {formatRelativeDate(release.addedAt)}</span>}
          </>
        ),
        action: (
          <a
            href={release.url}
            target="_blank"
            rel="noreferrer"
            className={buttonClasses({ variant: 'glass', size: 'sm' })}
            title="Le lien 1fichier se révèle sur le site, puis se colle dans Lumière"
            onClick={() => open(loadix.name, release.url, describeRelease(release))}
          >
            <ExternalLink className="size-4" />
            Révéler
          </a>
        ),
      });
    }
  }

  rows.sort((a, b) => rank(b.resolution) - rank(a.resolution) || (b.size ?? 0) - (a.size ?? 0));

  // Sites sans liste de versions : une ligne pour y chercher le titre, en fin de liste.
  for (const site of sites) {
    if (site === loadix && (loadixQuery.isPending || loadixQuery.data?.releases.length)) continue;
    const url = customSourceUrl(site, title);
    rows.push({
      key: `site:${site.id}`,
      source: site.name,
      resolution: null,
      size: null,
      badges: <span className="text-xs text-zinc-400">Recherche sur le site</span>,
      name: null,
      meta: <span>Copiez le lien 1fichier trouvé et collez-le dans Lumière.</span>,
      action: (
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className={buttonClasses({ variant: 'glass', size: 'sm' })}
          onClick={() => open(site.name, url, null)}
        >
          <ExternalLink className="size-4" />
          Chercher
        </a>
      ),
    });
  }

  const pending = [
    c411 && c411Query.isPending ? 'C411' : null,
    movieStremio && stremioQuery.isPending ? 'Stremio' : null,
    loadix && loadixQuery.isPending ? loadix.name : null,
    ...streaming.map((site, index) => (streamingQueries[index]?.isPending ? site.name : null)),
  ].filter(Boolean);
  const problems = [
    c411Query.isError ? `C411 : ${errorMessage(c411Query.error)}` : null,
    stremioQuery.isError ? `Stremio : ${errorMessage(stremioQuery.error)}` : null,
    stremioQuery.data?.notice ? `Stremio : ${stremioQuery.data.notice}` : null,
    loadix && loadixQuery.isError ? `${loadix.name} : ${errorMessage(loadixQuery.error)}` : null,
    ...streaming.map((site, index) => {
      const query = streamingQueries[index];
      if (query?.isError) return `${site.name} : ${errorMessage(query.error)}`;
      if (query?.data?.notice) return `${site.name} : ${query.data.notice}`;
      return null;
    }),
  ].filter((problem): problem is string => problem !== null);

  return (
    <div className="flex flex-col gap-3">
      {pending.length > 0 && (
        <p className="flex items-center gap-2 text-sm text-zinc-400">
          <Loader2 className="size-4 animate-spin" />
          Recherche en cours : {pending.join(', ')}…
        </p>
      )}
      {problems.map((problem) => (
        <p key={problem} className="text-sm text-amber-200">
          {problem}
        </p>
      ))}
      {rows.length === 0 && pending.length === 0 && (
        <p className="flex items-center gap-2 text-sm text-zinc-400">
          <Search className="size-4" />
          Aucune version trouvée.
        </p>
      )}
      <ul className="flex flex-col gap-2">
        {rows.map((row) => (
          <li
            key={row.key}
            className="flex flex-col gap-2 rounded-[0.9rem] bg-white/[0.05] p-3 lg:flex-row lg:items-center"
          >
            <span className="w-28 shrink-0 truncate text-sm font-bold" title={row.source}>
              {row.source}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">{row.badges}</div>
              {row.name && (
                <p className="mt-1.5 truncate font-mono text-xs text-zinc-300" title={row.name}>
                  {row.name}
                </p>
              )}
              <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-zinc-500">
                {row.meta}
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">{row.action}</div>
          </li>
        ))}
      </ul>
      {streaming.map((site, index) => {
        const data = streamingQueries[index]?.data;
        if (!data) return null;
        return (
          <SiteLinks
            key={site.id}
            site={site}
            pageUrl={data.pageUrl}
            refreshing={refresh.isPending && refresh.variables?.siteId === site.id}
            onRefresh={() =>
              refresh.mutate({ titleId: title.id, siteId: site.id, season: null, episode: null })
            }
          />
        );
      })}
    </div>
  );
}
