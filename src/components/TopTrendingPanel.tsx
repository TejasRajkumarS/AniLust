import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Anime } from '../types';

interface TopTrendingPanelProps {
  trending: Anime[];
  popular: Anime[];
}

type TrendingTab = 'trending' | 'popular' | 'top';

function displayTitle(anime: Anime): string {
  if (typeof anime.title === 'string') return anime.title;
  return anime.title?.english || anime.title?.romaji || 'Unknown';
}

/** Re:Anime-inspired ranked Top Trending leaderboard card with faded backdrop rows. */
export const TopTrendingPanel: React.FC<TopTrendingPanelProps> = ({ trending, popular }) => {
  const [tab, setTab] = useState<TrendingTab>('trending');
  const [mobileExpanded, setMobileExpanded] = useState(false);

  const items = useMemo(() => {
    if (tab === 'trending') return trending.slice(0, 10);
    if (tab === 'popular') return (popular.length > 0 ? popular : trending).slice(0, 10);
    const merged = new Map<string, Anime>();
    for (const item of [...trending, ...popular]) {
      if (!merged.has(item.id)) merged.set(item.id, item);
    }
    return Array.from(merged.values())
      .sort((a, b) => (b.rating || 0) - (a.rating || 0))
      .slice(0, 10);
  }, [tab, trending, popular]);

  if (items.length === 0) return null;

  return (
    <aside
      aria-label="Top Trending"
      className="rounded-2xl border border-white/10 bg-[#0d0b14] p-4 shadow-[0_14px_40px_-20px_rgba(168,85,247,0.3)] space-y-3"
    >
      <div className="flex items-end justify-between gap-2 pb-1">
        <h2 className="text-base sm:text-lg font-black text-white leading-tight tracking-tight">
          Top
          <br />
          Trending
        </h2>

        <div role="tablist" aria-label="Trending filter" className="flex items-center gap-3 text-[11px] font-black uppercase tracking-wider">
          {([
            { id: 'trending', label: 'Now' },
            { id: 'popular', label: 'Popular' },
            { id: 'top', label: 'Top' },
          ] as const).map(t => {
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(t.id)}
                className={`pb-1 transition-colors border-b-2 ${
                  active
                    ? 'text-white border-primary'
                    : 'text-slate-500 border-transparent hover:text-slate-200'
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="space-y-2">
        {items.map((anime, idx) => {
          const title = displayTitle(anime);
          const score = anime.rating && anime.rating > 0 ? (anime.rating / 10).toFixed(1) : null;
          const hiddenOnMobile = !mobileExpanded && idx >= 5;
          return (
            <Link
              key={`${tab}-${anime.id}`}
              to={`/info/${anime.id}`}
              className={`group relative overflow-hidden rounded-xl border border-white/[0.07] bg-white/[0.025] hover:border-primary/45 px-3 py-2.5 flex items-center gap-3 transition-all ${
                hiddenOnMobile ? 'hidden lg:flex' : 'flex'
              }`}
            >
              {/* Faded cover backdrop on right side */}
              {(anime.cover || anime.image) && (
                <div
                  aria-hidden="true"
                  style={{
                    backgroundImage: `url(${anime.cover || anime.image})`,
                    WebkitMaskImage: 'linear-gradient(to left, rgba(0,0,0,0.85) 15%, transparent 95%)',
                    maskImage: 'linear-gradient(to left, rgba(0,0,0,0.85) 15%, transparent 95%)',
                  }}
                  className="pointer-events-none absolute inset-y-0 right-0 w-3/5 bg-cover bg-center opacity-25 group-hover:opacity-40 transition-opacity"
                />
              )}

              <span
                className={`relative z-10 w-7 shrink-0 text-center font-black italic text-xl tabular-nums ${
                  idx === 0
                    ? 'text-primary'
                    : idx < 3
                      ? 'text-white/70'
                      : 'text-white/35 group-hover:text-white/60'
                }`}
              >
                {idx + 1}
              </span>

              <div className="relative z-10 min-w-0 flex-1">
                <h3 className="text-xs sm:text-[13px] font-bold text-white truncate group-hover:text-purple-200 transition-colors">
                  {title}
                </h3>
                <div className="mt-1 flex items-center gap-2 text-[11px] font-semibold text-slate-400">
                  {score && (
                    <span className="inline-flex items-center gap-0.5 text-amber-300 font-bold">
                      <span className="material-symbols-outlined !text-[13px]" style={{ fontVariationSettings: "'FILL' 1" }} aria-hidden="true">
                        star
                      </span>
                      {score}
                    </span>
                  )}
                  <span className="uppercase text-[10px] tracking-wider text-slate-300">
                    {anime.type || 'TV'}
                  </span>
                  {anime.releaseDate && (
                    <span className="text-[10px] text-slate-500">{anime.releaseDate}</span>
                  )}
                </div>
              </div>
            </Link>
          );
        })}
      </div>

      {items.length > 5 && (
        <button
          type="button"
          onClick={() => setMobileExpanded(v => !v)}
          className="lg:hidden w-full rounded-xl border border-white/10 bg-white/[0.04] hover:bg-white/10 py-2 text-[11px] font-black uppercase tracking-wider text-slate-200 transition-colors"
        >
          {mobileExpanded ? 'Show Top 5' : `Show All ${items.length}`}
        </button>
      )}
    </aside>
  );
};
