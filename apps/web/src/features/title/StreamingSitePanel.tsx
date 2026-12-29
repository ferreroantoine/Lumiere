import { ChevronDown, Download, ExternalLink, Loader2, RefreshCw, Tv } from 'lucide-react';
import { useState } from 'react';
import type {
  RemoteFile,
  SeasonEntry,
  SiteStreams,
  StreamingSite,
  TitleDetails,
} from '@lumiere/shared';
import { toast } from 'sonner';
import { errorMessage } from '../../api/client';
import {
  fetchSiteStreams,
  useEnqueueFiles,
  useRefreshSiteStreams,
  useSiteStreams,
} from '../../api/queries';
import { ReleaseBadges } from '../../components/media/ReleaseBadges';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { formatBytes, plural } from '../../lib/format';
import { DownloadState, PlayButton } from './FileActions';

/**
 * Sites de streaming : Lumière ouvre lui-même la page du film ou de l'épisode, en extrait
 * les flux (MP4, HLS) et les propose à regarder ou à télécharger, comme les versions des
 * extensions.
 */

function StreamRow({
  file,
  titleId,
  compact = false,
}: {
  file: RemoteFile;
  titleId: number;
  compact?: boolean;
}) {
  return (
    <div
      className={cn(
        'flex flex-col gap-2 bg-white/[0.05] sm:flex-row sm:items-center',
        compact ? 'rounded-[0.875rem] p-2' : 'rounded-[0.9rem] p-3',
      )}
    >
      <div className="min-w-0 flex-1">
        {!compact && <ReleaseBadges release={file.release} compact />}
        <p
          className={cn(
            'truncate font-mono text-zinc-300',
            compact ? 'text-[11px]' : 'mt-1.5 text-xs',
          )}
          title={file.name}
        >
          {file.name}
        </p>
        <p className="mt-0.5 truncate text-xs text-zinc-500" title={file.label ?? ''}>
          {[formatBytes(file.size), file.label].filter(Boolean).join(' · ')}
        </p>
      </div>
      <div className="flex items-center gap-2">
        <DownloadState file={file} titleId={titleId} compact={compact} />
        <PlayButton file={file} label={compact ? null : 'Regarder'} />
      </div>
    </div>
  );
}

/** Résultat d'une recherche sur le site : flux, explication, lien vers la page, nouvel essai. */
function StreamsResult({
  data,
  site,
  titleId,
  compact,
  refreshing,
  onRefresh,
}: {
  data: SiteStreams;
  site: StreamingSite;
  titleId: number;
  compact: boolean;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  return (
    <div className={cn('flex flex-col gap-2', compact && 'mt-2')}>
      {data.notice && (
        <p className={cn('text-amber-200', compact ? 'text-xs' : 'text-sm')}>{data.notice}</p>
      )}
      {data.files.map((file) => (
        <StreamRow key={file.path} file={file} titleId={titleId} compact={compact} />
      ))}
      <div className="flex flex-wrap items-center gap-3">
        {data.pageUrl && (
          <a
            href={data.pageUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-xs font-medium text-zinc-400 underline-offset-2 hover:text-zinc-200 hover:underline"
          >
            Ouvrir la page sur {site.name}
            <ExternalLink className="size-3" />
          </a>
        )}
        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          className="inline-flex items-center gap-1 text-xs font-medium text-zinc-400 underline-offset-2 hover:text-zinc-200 hover:underline disabled:opacity-50"
          title="Relire la page du site (liens expirés, nouveaux lecteurs…)"
        >
          <RefreshCw className={cn('size-3', refreshing && 'animate-spin')} />
          Chercher à nouveau
        </button>
      </div>
    </div>
  );
}

function SiteStreamsList({
  titleId,
  site,
  season,
  episode,
  compact = false,
}: {
  titleId: number;
  site: StreamingSite;
  season: number | null;
  episode: number | null;
  compact?: boolean;
}) {
  const query = useSiteStreams(titleId, site.id, season, episode);
  const refresh = useRefreshSiteStreams();
  if (query.isPending) {
    return (
      <p
        className={cn(
          'flex items-center gap-2 text-zinc-400',
          compact ? 'mt-2 text-xs' : 'text-sm',
        )}
      >
        <Loader2 className={cn('animate-spin', compact ? 'size-3.5' : 'size-4')} />
        Lecture de la page sur {site.name} et de ses lecteurs…
      </p>
    );
  }
  if (query.isError) {
    return (
      <p className={cn('text-red-300', compact ? 'mt-2 text-xs' : 'text-sm')}>
        {errorMessage(query.error)}
      </p>
    );
  }
  return (
    <StreamsResult
      data={query.data}
      site={site}
      titleId={titleId}
      compact={compact}
      refreshing={refresh.isPending}
      onRefresh={() => refresh.mutate({ titleId, siteId: site.id, season, episode })}
    />
  );
}

/** Film : flux trouvés sur le site (recherche lancée au choix de l'onglet). */
export function StreamingMoviePanel({ title, site }: { title: TitleDetails; site: StreamingSite }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="flex max-w-2xl items-start gap-2 text-xs text-zinc-400">
        <Tv className="mt-0.5 size-3.5 shrink-0" />
        Lumière lit la page du film sur {site.name} et ses lecteurs vidéo, puis propose les flux
        trouvés : à regarder tout de suite, ou à télécharger dans la bibliothèque.
      </p>
      <SiteStreamsList titleId={title.id} site={site} season={null} episode={null} />
    </div>
  );
}

/**
 * Saison : épisode par épisode (flux cherchés à l'ouverture), ou toute la saison (meilleur
 * flux de chaque épisode manquant, cherchés l'un après l'autre).
 */
export function StreamingSeasonPanel({
  title,
  season,
  site,
}: {
  title: TitleDetails;
  season: SeasonEntry;
  site: StreamingSite;
}) {
  const enqueue = useEnqueueFiles();
  const [episodesOpen, setEpisodesOpen] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const missing = season.episodes.filter(
    (episode) =>
      episode.season !== null &&
      episode.episode !== null &&
      !episode.files.some((file) => file.availability.libraryItemId !== null),
  );

  const downloadSeason = async () => {
    const files: Array<{ path: string; titleId: number }> = [];
    const notFound: number[] = [];
    try {
      for (const [index, episode] of missing.entries()) {
        if (episode.season === null || episode.episode === null) continue;
        setProgress(
          `Recherche de l’épisode ${episode.episode} sur ${site.name} (${index + 1}/${missing.length})…`,
        );
        try {
          const result = await fetchSiteStreams(title.id, site.id, episode.season, episode.episode);
          const best = result.files[0];
          if (best) files.push({ path: best.path, titleId: title.id });
          else notFound.push(episode.episode);
        } catch {
          notFound.push(episode.episode);
        }
      }
    } finally {
      setProgress(null);
    }
    if (files.length > 0) enqueue.mutate(files);
    if (notFound.length > 0) {
      toast.warning(`Introuvable${notFound.length > 1 ? 's' : ''} sur ${site.name}`, {
        description: `${notFound.length > 1 ? 'Épisodes' : 'Épisode'} ${notFound.join(', ')}`,
      });
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="primary"
          icon={<Download className="size-4" />}
          loading={progress !== null || enqueue.isPending}
          disabled={missing.length === 0}
          onClick={() => void downloadSeason()}
          title={`Le meilleur flux de chaque épisode est cherché sur ${site.name}, un par un`}
        >
          {missing.length === 0
            ? 'Saison complète sur le disque'
            : missing.length === season.episodes.length
              ? 'Toute la saison'
              : missing.length === 1
                ? 'L’épisode manquant'
                : `Les ${plural(missing.length, 'épisode manquant', 'épisodes manquants')}`}
        </Button>
        <Button
          variant="glass"
          icon={<ChevronDown className={cn('size-4 transition', episodesOpen && 'rotate-180')} />}
          onClick={() => setEpisodesOpen((value) => !value)}
          aria-expanded={episodesOpen}
        >
          Épisode par épisode
        </Button>
      </div>
      {progress && (
        <p className="flex items-center gap-2 text-sm text-zinc-400">
          <Loader2 className="size-4 animate-spin" />
          {progress}
        </p>
      )}
      {episodesOpen && (
        <ul className="flex flex-col gap-1.5">
          {season.episodes.map((episode) => {
            if (episode.season === null || episode.episode === null) return null;
            const open = expanded === episode.key;
            return (
              <li key={episode.key} className="rounded-[0.9rem] bg-white/[0.05] px-3 py-2">
                <div className="flex items-center gap-2">
                  <span className="w-8 shrink-0 text-sm font-semibold text-zinc-400 tabular-nums">
                    {episode.episode}.
                  </span>
                  <span className="min-w-0 flex-1 truncate text-sm text-zinc-200">
                    {episode.title}
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<ChevronDown className={cn('size-4 transition', open && 'rotate-180')} />}
                    onClick={() => setExpanded(open ? null : episode.key)}
                    aria-expanded={open}
                  >
                    <span className="hidden sm:inline">Flux</span>
                  </Button>
                </div>
                {open && (
                  <SiteStreamsList
                    titleId={title.id}
                    site={site}
                    season={episode.season}
                    episode={episode.episode}
                    compact
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
