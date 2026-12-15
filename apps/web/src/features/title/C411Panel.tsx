import { Check, Copy, ExternalLink, Loader2, Magnet, Users } from 'lucide-react';
import { useState } from 'react';
import type { C411Release, SeasonEntry, TitleDetails } from '@lumiere/shared';
import { errorMessage } from '../../api/client';
import { useC411Releases } from '../../api/queries';
import { ReleaseBadges } from '../../components/media/ReleaseBadges';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { buttonClasses } from '../../components/ui/button-styles';
import { cn } from '../../lib/cn';
import { formatBytes, formatRelativeDate } from '../../lib/format';

function scopeLabel(release: C411Release, kind: TitleDetails['kind']): string | null {
  if (release.scope === 'season') return 'Saison complète';
  if (release.scope === 'episode' && release.episodes !== null) {
    return release.episodes.includes('-')
      ? `Épisodes ${release.episodes}`
      : `Épisode ${release.episodes}`;
  }
  return kind === 'series' ? 'Intégrale' : null;
}

/** Copie le magnet de la release (le bouton le confirme un instant). */
function CopyMagnet({ magnet }: { magnet: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      size="sm"
      variant="glass"
      icon={copied ? <Check className="size-4" /> : <Copy className="size-4" />}
      title="Lien magnet de la release, à coller dans votre client torrent"
      onClick={() => {
        void navigator.clipboard
          .writeText(magnet)
          .then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 2000);
          })
          .catch(() => undefined);
      }}
    >
      {copied ? 'Copié' : 'Copier le magnet'}
    </Button>
  );
}

/**
 * c411 (tracker BitTorrent privé) : les releases d'un titre, trouvées avec la clé d'API Torznab
 * du compte. Le téléchargement par Lumière viendra avec un moteur torrent ; en attendant, le
 * magnet se copie et la page du torrent s'ouvre sur c411.
 */
export function C411Panel({ title, season }: { title: TitleDetails; season?: SeasonEntry }) {
  const seasonNumber = title.kind === 'series' ? (season?.number ?? null) : null;
  const releases = useC411Releases(title.id, seasonNumber);

  if (releases.isPending) {
    return (
      <p className="flex items-center gap-2 text-sm text-zinc-400">
        <Loader2 className="size-4 animate-spin" />
        Recherche des releases sur c411…
      </p>
    );
  }
  if (releases.isError) {
    return <p className="text-sm text-red-300">{errorMessage(releases.error)}</p>;
  }
  const items = releases.data.releases;
  if (items.length === 0) {
    return (
      <p className="text-sm text-zinc-400">
        Aucune release
        {seasonNumber !== null ? ` pour la saison ${seasonNumber}` : ''} sur c411.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <p className="flex max-w-2xl items-start gap-2 text-sm text-zinc-300">
        <Magnet className="mt-0.5 size-4 shrink-0 text-zinc-400" />
        <span>
          Releases du tracker c411
          {seasonNumber !== null ? ' (saison complète d’abord)' : ''}. Copiez le magnet dans votre
          client torrent, ou ouvrez la page du torrent sur c411.
        </span>
      </p>
      <ul className="flex flex-col gap-2">
        {items.map((release) => {
          const scope = scopeLabel(release, title.kind);
          return (
            <li
              key={release.id}
              className="flex flex-col gap-2 rounded-[0.9rem] bg-white/[0.05] p-3 lg:flex-row lg:items-center"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  {scope && <Badge tone="violet">{scope}</Badge>}
                  {release.bonus && <Badge tone="warning">Bonus</Badge>}
                  {release.freeleech && <Badge tone="success">Freeleech</Badge>}
                  <ReleaseBadges release={release.info} />
                </div>
                <p className="mt-1.5 truncate font-mono text-xs text-zinc-300" title={release.name}>
                  {release.name}
                </p>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-zinc-500">
                  {release.size !== null && <span>{formatBytes(release.size)}</span>}
                  {release.seeders !== null && (
                    <span className="inline-flex items-center gap-1">
                      <Users className="size-3" />
                      {release.seeders} seeders
                    </span>
                  )}
                  {release.publishedAt && (
                    <span>ajoutée {formatRelativeDate(release.publishedAt)}</span>
                  )}
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <CopyMagnet magnet={release.magnet} />
                <a
                  href={release.pageUrl}
                  target="_blank"
                  rel="noreferrer"
                  className={cn(buttonClasses({ variant: 'glass', size: 'sm' }))}
                >
                  <ExternalLink className="size-4" />
                  Ouvrir sur c411
                </a>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
