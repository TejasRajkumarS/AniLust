
import React, { useEffect, useState, useRef } from 'react';
import { anirakuService } from '../services/anirakuService';
import { Anime } from '../types';
import AnimeCard from '../components/AnimeCard';

const SkeletonCard: React.FC = () => (
  <div className="w-full animate-pulse">
    <div className="aspect-[3/4.2] rounded-[1.5rem] sm:rounded-[1.8rem] bg-slate-800/50 mb-3 shadow-lg border border-white/5"></div>
    <div className="h-4 bg-slate-800/50 rounded-md w-3/4 mb-2"></div>
    <div className="h-3 bg-slate-800/30 rounded-md w-1/2"></div>
  </div>
);

const Trending: React.FC = () => {
  const [list, setList] = useState<Anime[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [page, setPage] = useState(1);
  const [hasNextPage, setHasNextPage] = useState(false);
  // Ref mirror of `loading`: two rapid loadMore clicks both see the stale
  // `loading === false` closure value and would fetch the same page twice.
  const loadingRef = useRef(false);

  const fetchTrending = async (pageNum: number) => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    try {
      setLoading(true);
      setError(false);
      const data = await anirakuService.getTrending(pageNum);

      if (pageNum === 1) {
        setList(data.results);
      } else {
        setList(prev => [...prev, ...data.results]);
      }
      setHasNextPage(data.hasNextPage);
    } catch (err) {
      console.error(err);
      setError(true);
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchTrending(1);
  }, []);

  const loadMore = () => {
    if (loadingRef.current || !hasNextPage) return;
    const next = page + 1;
    setPage(next);
    fetchTrending(next);
  };

  return (
    <div className="px-4 py-6 sm:p-8 md:p-12 pb-28 md:pb-24">
      <div className="flex items-center gap-3.5 sm:gap-4 mb-8 sm:mb-12">
        <div className="size-12 sm:size-14 bg-primary rounded-2xl sm:rounded-[1.5rem] flex items-center justify-center text-white shadow-2xl shadow-primary/40 shrink-0">
          <span className="material-symbols-outlined !text-2xl sm:!text-3xl">trending_up</span>
        </div>
        <div className="min-w-0">
          <h1 className="text-2xl sm:text-4xl font-black text-white tracking-tight">Trending multiverse</h1>
          <p className="text-xs sm:text-base text-slate-500 font-medium">Currently the most watched and talked about titles.</p>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-4 sm:gap-6 md:gap-8">
        {/* Initial Loading Skeletons */}
        {loading && list.length === 0 && Array.from({ length: 14 }).map((_, i) => (
          <SkeletonCard key={`skeleton-${i}`} />
        ))}

        {/* Real Anime Cards */}
        {list.map(anime => (
          <AnimeCard key={anime.id} anime={anime} />
        ))}

        {/* Load More Skeletons */}
        {loading && list.length > 0 && Array.from({ length: 7 }).map((_, i) => (
          <SkeletonCard key={`more-skeleton-${i}`} />
        ))}
      </div>

      {!loading && error && list.length === 0 && (
        <div className="flex flex-col items-center justify-center py-24 text-center">
          <div className="size-24 bg-red-500/10 rounded-full flex items-center justify-center mb-8 border border-red-500/20">
            <span className="material-symbols-outlined text-red-500 text-5xl">cloud_off</span>
          </div>
          <h2 className="text-2xl font-black text-white mb-4 uppercase tracking-tighter">Unable to load trending titles</h2>
          <p className="text-slate-500 max-w-sm mx-auto mb-10 text-sm leading-relaxed font-bold uppercase tracking-widest">
            The anime API may be temporarily unavailable. Check that the backend server is running and try again.
          </p>
          <button onClick={() => fetchTrending(1)} className="bg-primary text-white font-black px-10 py-5 rounded-[2rem] shadow-xl hover:bg-primary/90 transition-all uppercase tracking-[0.2em] text-[10px]">Retry</button>
        </div>
      )}

      {!loading && hasNextPage && (
        <div className="flex justify-center mt-20">
          <button
            onClick={loadMore}
            className="bg-white/5 hover:bg-white/10 text-white font-black px-12 py-5 rounded-[2rem] border border-white/10 transition-all active:scale-95 tracking-widest uppercase text-sm flex items-center gap-3"
          >
            LOAD MORE RESULTS
            <span className="material-symbols-outlined text-sm">expand_more</span>
          </button>
        </div>
      )}

      {!loading && !hasNextPage && list.length > 0 && (
        <div className="text-center mt-20 text-slate-500 font-bold uppercase tracking-[0.2em] text-[10px]">
          End of the Multiverse Reached
        </div>
      )}
    </div>
  );
};

export default Trending;
