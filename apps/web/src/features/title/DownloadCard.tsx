import { ChevronDown, Download, Play, Search } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import type { SeasonEntry, TitleDetails } from '@lumiere/shared';
import { useEnqueueTitle, useSettings } from '../../api/queries';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { playerUrl } from '../../lib/routes';
import { EpisodeVersions } from './EpisodeVersions';
import { SourceList } from './SourceList';
import { StreamingSeasonPanel } from './StreamingSitePanel';

/**
 * « Télécharger » : une seule liste pour toutes les sources. Rien ne leur est demandé avant
 * « Chercher les sources ». Pour une série, tout se fait saison par saison (`season`).
 */
export function DownloadCard({ title, season }: { title: TitleDetails; season?: SeasonEntry }) {
  const settingsResponse = useSettings().data;
  const settings = settingsResponse?.settings;
  const sites = settings?.customSources ?? [];
  const stremio = (settings?.stremioAddonUrls.length ?? 0) > 0;
  const c411 = settingsResponse?.c411ApiKeyConfigured ?? false;
  // Sites de streaming qui ont une adresse pour ce type de titre.
  const streaming = (settings?.streamingSites ?? []).filter((item) =>
    title.kind === 'movie' ? item.movieUrl : item.seriesUrl,
  );
  const configured = stremio || c411 || sites.length > 0 || streaming.length > 0;
  // Pour une série, extensions et sites de streaming répondent épisode par épisode (sous leurs
  // propres boutons) : la liste ne sert qu'à c411 et aux sites personnalisés.
  const listed =
    c411 || sites.length > 0 || (title.kind === 'movie' && (stremio || streaming.length > 0));
  const enqueue = useEnqueueTitle();
  const [searched, setSearched] = useState<string | null>(null);
  // La recherche demandée vaut pour ce titre et cette saison seulement.
  const scope = `${title.id}:${season?.number ?? ''}`;
  const heading =
    title.kind === 'movie'
      ? 'Télécharger le film'
      : `Télécharger la saison ${season?.number ?? ''}`;

  return (
    <section
      id="telecharger"
      className="fill flex scroll-mt-28 flex-col gap-4 rounded-card p-4 sm:p-5"
      aria-label={heading}
    >
      <h3 className="flex items-center gap-2 text-lg font-bold tracking-tight">
        <Download className="size-5 text-brand-300" />
        {heading}
      </h3>

      {!settings ? null : !configured ? (
        <p className="text-sm text-zinc-400">
          Aucune source configurée. Ajoutez une extension Stremio, c411, un site de streaming ou un
          site (loadix.fun…) dans{' '}
          <Link
            to="/parametres?onglet=sources"
            className="font-medium text-brand-300 underline-offset-2 hover:underline"
          >
            Paramètres → Sources
          </Link>
          .
        </p>
      ) : (
        <>
          {stremio && title.kind === 'movie' && (
            <Button
              variant="primary"
              className="self-start"
              icon={<Download className="size-4" />}
              loading={enqueue.isPending}
              onClick={() => enqueue.mutate({ titleId: title.id })}
              title="La version Stremio qui correspond le mieux à vos préférences"
            >
              Meilleure version
            </Button>
          )}
          {stremio && title.kind === 'series' && season && (
            <StremioSeasonActions title={title} season={season} />
          )}
          {title.kind === 'series' &&
            season &&
            streaming.map((site) => (
              <div key={`${site.id}:${season.number}`} className="flex flex-col gap-2">
                <p className="text-sm font-bold">{site.name}</p>
                <StreamingSeasonPanel title={title} season={season} site={site} />
              </div>
            ))}
          {!listed ? null : searched === scope ? (
            <SourceList
              key={scope}
              title={title}
              season={season}
              stremio={stremio}
              c411={c411}
              sites={sites}
              streaming={title.kind === 'movie' ? streaming : []}
            />
          ) : (
            <Button
              variant="glass"
              className="self-start"
              icon={<Search className="size-4" />}
              onClick={() => setSearched(scope)}
            >
              Chercher les sources
            </Button>
          )}
        </>
      )}
    </section>
  );
}

/** Saison : toute la saison d'un coup, ou épisode par épisode (versions à la demande). */
function StremioSeasonActions({ title, season }: { title: TitleDetails; season: SeasonEntry }) {
  const enqueue = useEnqueueTitle();
  const navigate = useNavigate();
  const [episodesOpen, setEpisodesOpen] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const missing = season.episodes.filter(
    (episode) => !episode.files.some((file) => file.availability.libraryItemId !== null),
  );
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="primary"
          icon={<Download className="size-4" />}
          loading={enqueue.isPending}
          disabled={missing.length === 0}
          onClick={() => enqueue.mutate({ titleId: title.id, season: season.number })}
          title="Chaque épisode est demandé aux extensions, un par un (version préférée)"
        >
          {missing.length === 0
            ? 'Saison complète sur le disque'
            : missing.length === season.episodes.length
              ? 'Toute la saison'
              : `Les ${missing.length} épisodes manquants`}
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
      {episodesOpen && (
        <ul className="flex flex-col gap-1.5">
          {season.episodes.map((episode) => {
            if (episode.season === null || episode.episode === null) return null;
            const { season: seasonNumber, episode: number } = episode;
            const open = expanded === episode.key;
            return (
              <li key={episode.key} className="rounded-[0.9rem] bg-white/[0.05] px-3 py-2">
                <div className="flex items-center gap-2">
                  <span className="w-8 shrink-0 text-sm font-semibold text-zinc-400 tabular-nums">
                    {number}.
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
                    <span className="hidden sm:inline">Versions</span>
                  </Button>
                  <Button
                    size="icon-sm"
                    icon={<Download className="size-4" />}
                    onClick={() =>
                      enqueue.mutate({ titleId: title.id, season: seasonNumber, episode: number })
                    }
                    aria-label={`Télécharger l’épisode ${number}`}
                    title="Télécharger la version préférée"
                  />
                  <Button
                    size="icon-sm"
                    variant="primary"
                    icon={<Play className="size-4 fill-current" />}
                    onClick={() =>
                      navigate(
                        playerUrl({
                          type: 'episode',
                          titleId: title.id,
                          season: seasonNumber,
                          episode: number,
                        }),
                      )
                    }
                    aria-label={`Regarder l’épisode ${number} en streaming`}
                    title="Regarder en streaming (version préférée)"
                  />
                </div>
                {open && (
                  <EpisodeVersions titleId={title.id} season={seasonNumber} episode={number} />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
