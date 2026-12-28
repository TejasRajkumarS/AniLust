import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AnimeRelation } from '../types';

interface SeriesRelationsSwitcherProps {
  currentAnimeId: string | number;
  relations: AnimeRelation[];
  loading?: boolean;
  linkMode: 'watch' | 'info';
}

type RelationFilter = 'all' | 'series' | 'side' | 'movies';

const RELATION_ORDER: Record<string, number> = {
  PREQUEL: 1,
  SEQUEL: 2,
  PARENT: 3,
  SIDE_STORY: 4,
  SPIN_OFF: 5,
  ALTERNATIVE: 6,
  SUMMARY: 7,
  CHARACTER: 8,
  COMPILATION: 9,
  CONTAINS: 10,
  OTHER: 11,
};

const RELATION_LABELS: Record<string, string> = {
  PREQUEL: 'Prequel',
  SEQUEL: 'Sequel',
  PARENT: 'Main Series',
  SIDE_STORY: 'Side Story',
  SPIN_OFF: 'Spin-Off',
  ALTERNATIVE: 'Alternative',
  SUMMARY: 'Summary',
  CHARACTER: 'Crossover',
  COMPILATION: 'Compilation',
  CONTAINS: 'Includes',
  OTHER: 'Related',
};

const SERIES_TYPES = new Set(['PREQUEL', 'SEQUEL', 'PARENT']);
const SIDE_TYPES = new Set(['SIDE_STORY', 'SPIN_OFF', 'CHARACTER', 'CONTAINS', 'OTHER']);

function relationBadgeClass(type: string): string {
  if (type === 'SEQUEL' || type === 'PREQUEL' || type === 'PARENT') {
    return 'bg-primary/20 border-primary/45 text-purple-200';
  }
  if (type === 'SIDE_STORY' || type === 'SPIN_OFF') {
    return 'bg-indigo-500/20 border-indigo-400/40 text-indigo-200';
  }
  return 'bg-white/10 border-white/15 text-slate-300';
}

function getAnimeTitle(anime: AnimeRelation['anime']): string {
  if (typeof anime.title === 'string') return anime.title;
  return anime.title?.english || anime.title?.romaji || anime.title?.native || 'Unknown';
}

/** Interactive franchise/season/relation switcher for Watch and AnimeDetails pages. */
export const SeriesRelationsSwitcher: React.FC<SeriesRelationsSwitcherProps> = ({
  currentAnimeId,
  relations,
  loading = false,
  linkMode,
}) => {
  const [filter, setFilter] = useState<RelationFilter>('all');

  useEffect(() => {
    setFilter('all');
  }, [currentAnimeId]);

  const sorted = useMemo(() => {
    return [...relations].sort((a, b) => {
      const rankA = RELATION_ORDER[a.relationType] ?? 99;
      const rankB = RELATION_ORDER[b.relationType] ?? 99;
      if (rankA !== rankB) return rankA - rankB;
      return (Number(a.anime.releaseDate) || 9999) - (Number(b.anime.releaseDate) || 9999);
    });
  }, [relations]);

  const prequel = useMemo(
    () => sorted.find(r => r.relationType === 'PREQUEL') || null,
    [sorted]
  );
  const sequel = useMemo(
    () => sorted.find(r => r.relationType === 'SEQUEL') || null,
    [sorted]
  );

  const counts = useMemo(() => {
    let series = 0;
    let side = 0;
    let movies = 0;
    for (const r of sorted) {
      if (SERIES_TYPES.has(r.relationType)) series += 1;
      else if (SIDE_TYPES.has(r.relationType)) side += 1;
      if (
        r.anime.type === 'MOVIE' ||
        r.relationType === 'ALTERNATIVE' ||
        r.relationType === 'SUMMARY' ||
        r.relationType === 'COMPILATION'
      ) {
        movies += 1;
      }
    }
    return { series, side, movies };
  }, [sorted]);

  const filtered = useMemo(() => {
    if (filter === 'series') return sorted.filter(r => SERIES_TYPES.has(r.relationType));
    if (filter === 'side') return sorted.filter(r => SIDE_TYPES.has(r.relationType));
    if (filter === 'movies') {
      return sorted.filter(
        r =>
          r.anime.type === 'MOVIE' ||
          r.relationType === 'ALTERNATIVE' ||
          r.relationType === 'SUMMARY' ||
          r.relationType === 'COMPILATION'
      );
    }
    return sorted;
  }, [sorted, filter]);

  if (!loading && sorted.length === 0) return null;

  const destinationFor = (rel: AnimeRelation): string => {
    if (linkMode === 'watch' && rel.anime.status !== 'NOT_YET_RELEASED') {
      return `/watch/${encodeURIComponent(`${rel.anime.id}-ep-1`)}?animeId=${rel.anime.id}`;
    }
    return `/info/${rel.anime.id}`;
  };

  return (
    <section
      aria-label="Series and Relations"
      className="rounded-2xl border border-white/10 bg-[#0d0b14] p-4 sm:p-5 space-y-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2 min-w-0">
          <span className="material-symbols-outlined !text-lg text-primary shrink-0" aria-hidden="true">
            account_tree
          </span>
          <h2 className="text-base sm:text-lg font-black text-white tracking-tight">
            Series &amp; Relations
          </h2>
          {sorted.length > 0 && (
            <span className="rounded-md bg-white/10 px-2 py-0.5 text-[11px] font-bold text-slate-200">
              {sorted.length}
            </span>
          )}
        </div>

        {/* Quick Prequel / Sequel Season Jump */}
        {(prequel || sequel) && (
          <div className="flex flex-wrap items-center gap-1.5">
            {prequel && (
              <Link
                to={destinationFor(prequel)}
                title={getAnimeTitle(prequel.anime)}
                className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/[0.04] hover:border-primary/50 hover:bg-primary/15 px-2.5 py-1.5 text-[11px] font-bold text-slate-200 hover:text-white transition-colors"
              >
                <span className="material-symbols-outlined !text-sm text-primary" aria-hidden="true">
                  arrow_back
                </span>
                <span>Prequel</span>
              </Link>
            )}
            {sequel && (
              <Link
                to={destinationFor(sequel)}
                title={getAnimeTitle(sequel.anime)}
                className="inline-flex items-center gap-1 rounded-lg border border-primary/45 bg-primary/20 hover:bg-primary px-2.5 py-1.5 text-[11px] font-bold text-purple-100 hover:text-white transition-colors"
              >
                <span>Next Season</span>
                <span className="material-symbols-outlined !text-sm" aria-hidden="true">
                  arrow_forward
                </span>
              </Link>
            )}
          </div>
        )}
      </div>

      {/* Category Filter Tabs */}
      {sorted.length > 1 && (counts.series > 0 || counts.side > 0 || counts.movies > 0) && (
        <div role="tablist" aria-label="Relation categories" className="flex items-center gap-1.5 overflow-x-auto hide-scrollbar pb-0.5">
          {([
            { id: 'all', label: `All (${sorted.length})`, count: sorted.length },
            { id: 'series', label: `Main Series (${counts.series})`, count: counts.series },
            { id: 'movies', label: `Movies & Alt (${counts.movies})`, count: counts.movies },
            { id: 'side', label: `Side & Spin-offs (${counts.side})`, count: counts.side },
          ] as const)
            .filter(tab => tab.id === 'all' || tab.count > 0)
            .map(tab => {
              const active = filter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setFilter(tab.id)}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider whitespace-nowrap border transition-colors ${
                    active
                      ? 'bg-primary border-primary text-white shadow-sm shadow-primary/30'
                      : 'bg-white/[0.04] border-white/10 text-slate-400 hover:text-white hover:bg-white/[0.08]'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
        </div>
      )}

      {loading && sorted.length === 0 ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2.5">
          {[1, 2, 3].map(n => (
            <div key={n} className="h-20 rounded-xl border border-white/5 bg-white/[0.03] animate-pulse" />
          ))}
        </div>
      ) : (
        <div className="flex sm:grid sm:grid-cols-2 xl:grid-cols-3 gap-2.5 overflow-x-auto sm:overflow-visible hide-scrollbar pb-1 sm:pb-0 snap-x sm:snap-none">
          {filtered.map(rel => {
            const title = getAnimeTitle(rel.anime);
            const label = RELATION_LABELS[rel.relationType] || rel.relationType;
            const href = destinationFor(rel);
            return (
              <div
                key={`${rel.relationType}-${rel.anime.id}`}
                className="relative flex-none w-[245px] sm:w-auto snap-start group rounded-xl border border-white/10 bg-white/[0.03] hover:border-primary/45 hover:bg-white/[0.06] transition-all overflow-hidden"
              >
                <Link to={href} className="flex items-center gap-3 p-2.5 pr-9">
                  <div className="w-12 aspect-[2/3] rounded-lg overflow-hidden bg-slate-900 border border-white/10 shrink-0">
                    {rel.anime.image && (
                      <img
                        src={rel.anime.image}
                        alt={title}
                        loading="lazy"
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                      />
                    )}
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <span
                      className={`inline-block rounded-md border px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wider ${relationBadgeClass(
                        rel.relationType
                      )}`}
                    >
                      {label}
                    </span>
                    <h3 className="text-xs font-bold text-white leading-snug line-clamp-2 group-hover:text-purple-200 transition-colors">
                      {title}
                    </h3>
                    <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-semibold text-slate-400">
                      {rel.anime.type && <span className="uppercase">{rel.anime.type}</span>}
                      {rel.anime.totalEpisodes != null && rel.anime.totalEpisodes > 0 && (
                        <span>· {rel.anime.totalEpisodes} EP</span>
                      )}
                      {rel.anime.releaseDate && <span>· {rel.anime.releaseDate}</span>}
                    </div>
                  </div>
                </Link>

                {linkMode === 'watch' && (
                  <Link
                    to={`/info/${rel.anime.id}`}
                    aria-label={`${title} details`}
                    title="View details & episodes"
                    className="absolute top-2 right-2 flex size-6 items-center justify-center rounded-md border border-white/10 bg-black/50 text-slate-400 hover:border-primary/50 hover:text-white transition-colors"
                  >
                    <span className="material-symbols-outlined !text-sm" aria-hidden="true">
                      info
                    </span>
                  </Link>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
