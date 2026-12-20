
import React, { useEffect, useState, useCallback, useRef } from 'react';
import { anirakuService } from '../services/anirakuService';
import { Anime } from '../types';
import AnimeCard from '../components/AnimeCard';
import { Link } from 'react-router-dom';
import { readJSON, writeJSON } from '../utils/storage';
import { getProgress, formatPlaybackTime, progressRatio, isNearlyFinished } from '../utils/playback';

interface HomeProps {
  showToast: (msg: string) => void;
}

const GENRES = [
  "Action", "Adventure", "Comedy", "Drama", "Fantasy",
  "Horror", "Mystery", "Psychological", "Romance",
  "Sci-Fi", "Slice of Life", "Sports", "Supernatural", "Thriller"
];

const Home: React.FC<HomeProps> = () => {
  const [trending, setTrending] = useState<Anime[]>([]);
  const [recent, setRecent] = useState<Anime[]>([]);
  const [genreResults, setGenreResults] = useState<Anime[]>([]);
  const [continueWatching, setContinueWatching] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [feedError, setFeedError] = useState(false);
  const [genreLoading, setGenreLoading] = useState(false);
  const [selectedGenre, setSelectedGenre] = useState<string | null>(null);

  useEffect(() => {
    const cachedTrending = readJSON<Anime[]>('cache_trending_v2', []);
    const cachedRecent = readJSON<Anime[]>('cache_recent_v2', []);
    if (cachedTrending.length) setTrending(cachedTrending);
    if (cachedRecent.length) setRecent(cachedRecent);
  }, []);

  // Ref mirror so fetchData can decide on the spinner without depending on
  // trending.length (which would retrigger the mount effect after every fetch).
  const trendingCountRef = useRef(0);
  trendingCountRef.current = trending.length;

  const fetchData = useCallback(async () => {
    try {
      if (trendingCountRef.current === 0) setLoading(true);
      setFeedError(false);

      const history = readJSON<Record<string, string[]>>('anime_history', {});
      // Integer-like keys ("16498") iterate in ascending numeric order, not
      // insertion order, so Object.keys().reverse() would sort by anime ID.
      // Watch.tsx maintains anime_history_order as most-recent-first instead.
      const historyOrder = readJSON<string[]>('anime_history_order', []);
      const historyIds = (historyOrder.length > 0
        ? historyOrder
        : Object.keys(history).reverse()
      ).filter(key => (history[key] || []).length > 0).slice(0, 8);

      const [trendingRes, recentRes] = await Promise.allSettled([
        anirakuService.getTrending(1),
        anirakuService.getRecent(1)
      ]);

      let hasAnyFeed = trendingCountRef.current > 0;
      if (trendingRes.status === 'fulfilled' && trendingRes.value.results.length > 0) {
        setTrending(trendingRes.value.results);
        writeJSON('cache_trending_v2', trendingRes.value.results);
        hasAnyFeed = true;
      }

      if (recentRes.status === 'fulfilled' && recentRes.value.results.length > 0) {
        setRecent(recentRes.value.results);
        writeJSON('cache_recent_v2', recentRes.value.results);
        hasAnyFeed = true;
      }

      if (!hasAnyFeed) {
        setFeedError(true);
      }

      // Render Trending/Recent immediately without waiting for Continue Watching metadata.
      setLoading(false);

      if (historyIds.length > 0) {
        const historyDetails = await Promise.allSettled(
          historyIds.map(id => anirakuService.getInfo(id, { timeoutMs: 8000 }))
        );
        const watchedData = historyDetails
          .filter(res => res.status === 'fulfilled')
          .map((res: any) => {
            const anime = res.value;
            const eps = history[anime.id] || [];
            // Prefer the player's saved position (knows the exact episode and
            // stop timestamp); fall back to the last episode in history.
            const saved = getProgress(anime.id);
            const lastEpId = saved?.episodeId || eps[eps.length - 1];
            const lastEp = anime.episodes?.find((e: any) => e.id === lastEpId);
            const parsedEpNum = lastEpId?.match(/-ep-(\d+)$/)?.[1];
            const totalEps = anime.episodes?.length || 0;
            const episodePercent = totalEps > 0 ? Math.min(100, Math.round((eps.length / totalEps) * 100)) : null;
            // Time-based percentage when the player recorded a duration.
            const timePercent = saved && saved.duration > 0 ? Math.round(progressRatio(saved) * 100) : null;
            return {
              ...anime,
              lastEp: lastEp || (lastEpId ? { id: lastEpId, number: parsedEpNum ? parseInt(parsedEpNum, 10) : eps.length } : undefined),
              progressPercent: timePercent ?? episodePercent,
              lastPlayback: saved,
              lastPlaybackFinished: isNearlyFinished(saved),
            };
          });
        setContinueWatching(watchedData);
      }
    } catch (err) {
      console.error(err);
      setFeedError(trendingCountRef.current === 0);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEffect(() => {
    const fetchGenre = async () => {
      if (!selectedGenre) {
        setGenreResults([]);
        return;
      }

      // Clear previous results immediately to avoid showing stale data
      setGenreResults([]);
      setGenreLoading(true);

      try {
        const data = await anirakuService.getByGenre(selectedGenre, 1);
        setGenreResults(data.results || []);
      } catch (err) {
        console.error('Genre fetch error:', err);
        // Keep genreResults empty on error
        setGenreResults([]);
      } finally {
        setGenreLoading(false);
      }
    };
    fetchGenre();
  }, [selectedGenre]);

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center h-[70vh] gap-4">
        <div className="animate-spin rounded-full h-10 w-10 border-[3px] border-white/5 border-t-primary"></div>
        <p className="text-slate-500 font-black tracking-widest uppercase text-[10px]">Syncing Multiverse...</p>
      </div>
    );
  }

  if (feedError && trending.length === 0 && recent.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-[70vh] text-center p-6">
        <div className="size-20 bg-red-500/10 rounded-full flex items-center justify-center mb-6 border border-red-500/20">
          <span className="material-symbols-outlined text-red-500 text-4xl">cloud_off</span>
        </div>
        <h2 className="text-xl sm:text-2xl font-black text-white mb-3 uppercase tracking-tighter">Unable to load catalog</h2>
        <p className="text-slate-500 max-w-sm mx-auto mb-8 text-xs sm:text-sm font-medium leading-relaxed">
          Could not reach the anime database. Check your internet connection and try again.
        </p>
        <button
          onClick={fetchData}
          className="bg-primary text-white font-black px-8 py-4 rounded-2xl shadow-xl hover:bg-primary/90 transition-all uppercase tracking-[0.2em] text-[10px]"
        >
          Retry
        </button>
      </div>
    );
  }

  const featured = selectedGenre && genreResults.length > 0 ? genreResults[0] : (trending.length > 0 ? trending[0] : null);

  const featuredTitle = featured ? (typeof featured.title === 'string' ? featured.title : featured.title.english || featured.title.romaji) : '';

  return (
    <div className="pb-28 md:pb-20">
      {featured && (
        <section
          key={`banner-${featured.id}-${selectedGenre || 'trending'}`}
          className="relative min-h-[380px] h-[54vh] sm:h-[60vh] max-h-[580px] w-full group overflow-hidden"
        >
          <div
            className="absolute inset-0 bg-cover bg-center transition-transform duration-[10s] ease-linear group-hover:scale-105"
            style={{
              backgroundImage: `linear-gradient(to right, rgba(5, 5, 5, 1) 5%, rgba(5, 5, 5, 0.55) 55%, rgba(5, 5, 5, 0.1) 100%), url(${featured.cover || featured.image})`
            }}
          ></div>
          <div className="absolute inset-0 bg-gradient-to-t from-background-dark via-transparent to-transparent"></div>

          <div className="relative h-full flex flex-col justify-end md:justify-center px-4 sm:px-8 md:px-14 max-w-5xl z-10 animate-fade-in pb-14 md:pb-0">
            <span className="text-primary font-black uppercase tracking-[0.3em] text-[10px] mb-2 sm:mb-3">{selectedGenre ? `${selectedGenre} Sector` : 'Trending Sector'}</span>
            <h1 className="text-white text-2xl sm:text-4xl md:text-6xl font-black leading-tight tracking-tighter mb-5 md:mb-8 drop-shadow-2xl line-clamp-2">
              {featuredTitle}
            </h1>
            <div className="flex flex-wrap gap-3 sm:gap-4">
              <Link
                to={`/info/${featured.id}`}
                className="bg-primary hover:bg-primary/90 text-white px-6 sm:px-9 py-3.5 sm:py-4 rounded-2xl font-black flex items-center gap-2.5 sm:gap-3 transition-all active:scale-95 shadow-xl text-xs sm:text-base focus:ring-4 focus:ring-primary/50 outline-none"
              >
                <span className="material-symbols-outlined !text-xl sm:!text-2xl">play_circle</span> WATCH NOW
              </Link>
            </div>
          </div>
        </section>
      )}

      {/* Genre Filter */}
      <section className={`px-4 sm:px-6 md:px-12 relative z-30 ${selectedGenre ? 'mt-6' : 'mt-[-22px] md:mt-[-30px] mb-8 md:mb-12'}`}>
        <div className="flex items-center gap-2 overflow-x-auto hide-scrollbar pb-2">
          <button
            onClick={() => setSelectedGenre(null)}
            className={`px-4 sm:px-5 py-2 sm:py-2.5 rounded-xl text-[10px] font-black tracking-widest uppercase transition-all whitespace-nowrap border focus:ring-4 focus:ring-primary/20 outline-none ${!selectedGenre ? 'bg-primary border-primary text-white' : 'bg-card-dark border-white/10 text-slate-400 hover:text-white'}`}
          >
            All
          </button>
          {GENRES.map(genre => (
            <button
              key={genre}
              onClick={() => setSelectedGenre(genre)}
              className={`px-4 sm:px-5 py-2 sm:py-2.5 rounded-xl text-[10px] font-black tracking-widest uppercase transition-all whitespace-nowrap border focus:ring-4 focus:ring-primary/20 outline-none ${selectedGenre === genre ? 'bg-primary border-primary text-white' : 'bg-card-dark border-white/10 text-slate-400 hover:text-white'}`}
            >
              {genre}
            </button>
          ))}
        </div>
      </section>

      <div className="px-4 sm:px-6 md:px-12 space-y-12 md:space-y-16 mt-6 md:mt-8">
        {continueWatching.length > 0 && !selectedGenre && (
          <section>
            <h2 className="text-base sm:text-lg font-black tracking-tight uppercase mb-5 text-slate-400">Continue Watching</h2>
            <div className="flex gap-4 md:gap-6 overflow-x-auto hide-scrollbar pb-4">
              {continueWatching.map(anime => (
                <Link
                  key={anime.id}
                  to={anime.lastEp ? `/watch/${encodeURIComponent(anime.lastEp.id)}?animeId=${anime.id}` : `/info/${anime.id}`}
                  className="flex-none w-56 sm:w-64 md:w-72 group relative overflow-hidden rounded-2xl border border-white/5 bg-card-dark focus:ring-4 focus:ring-primary outline-none"
                >
                  <div className="aspect-video relative overflow-hidden">
                    <img src={anime.image} alt="" className="w-full h-full object-cover opacity-70 group-hover:scale-110 transition-transform duration-700" loading="lazy" />
                    <div className="absolute inset-0 flex items-center justify-center">
                      <div className="size-11 sm:size-12 rounded-full bg-primary/30 backdrop-blur-md border border-primary/50 flex items-center justify-center opacity-85 md:opacity-0 md:group-hover:opacity-100 transition-opacity">
                        <span className="material-symbols-outlined text-white !text-2xl">play_arrow</span>
                      </div>
                    </div>
                  </div>
                  <div className="p-3 md:p-4">
                    <h4 className="text-white font-black truncate text-xs md:text-sm">{typeof anime.title === 'string' ? anime.title : anime.title.english || anime.title.romaji}</h4>
                    <div className="flex items-center justify-between gap-2 mt-1">
                      <p className="text-[10px] font-bold text-slate-500 uppercase tracking-widest truncate">
                        Episode {anime.lastEp?.number || '?'}
                        {anime.lastPlayback && anime.lastPlayback.duration > 0 && (
                          <> · {formatPlaybackTime(anime.lastPlayback.position)} / {formatPlaybackTime(anime.lastPlayback.duration)}</>
                        )}
                      </p>
                      {anime.lastPlaybackFinished ? (
                        <span className="text-[9px] font-black uppercase tracking-widest text-green-400 bg-green-500/10 border border-green-500/20 px-1.5 py-0.5 rounded shrink-0">
                          Watched
                        </span>
                      ) : anime.lastPlayback && (
                        <span className="text-[9px] font-black uppercase tracking-widest text-primary bg-primary/10 border border-primary/20 px-1.5 py-0.5 rounded shrink-0">
                          Resume
                        </span>
                      )}
                    </div>
                  </div>
                  {anime.progressPercent != null && (
                    <div className="absolute bottom-0 left-0 h-1 bg-primary transition-all duration-700" style={{ width: `${anime.progressPercent}%` }}></div>
                  )}
                </Link>
              ))}
            </div>
          </section>
        )}

        {selectedGenre ? (
          <section>
            <h2 className="text-xl sm:text-2xl font-black tracking-tighter uppercase mb-6 sm:mb-10">More in {selectedGenre}</h2>
            {genreLoading ? (
              <div className="flex justify-center py-20"><div className="animate-spin rounded-full h-8 w-8 border-t-2 border-primary"></div></div>
            ) : genreResults.length > 1 ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-4 sm:gap-6 md:gap-8">
                {genreResults.slice(1).map(anime => (<AnimeCard key={anime.id} anime={anime} />))}
              </div>
            ) : genreResults.length === 1 ? (
              <div className="text-center py-20 text-slate-500 font-bold uppercase tracking-widest">Only one anime found in this sector</div>
            ) : (
              <div className="text-center py-20 text-slate-500 font-bold uppercase tracking-widest">No signals detected in this sector</div>
            )}
          </section>
        ) : (
          <>
            <section>
              <h2 className="text-lg sm:text-xl md:text-2xl font-black tracking-tight uppercase mb-5 sm:mb-8">Trending Now</h2>
              <div className="flex gap-4 sm:gap-6 md:gap-8 overflow-x-auto hide-scrollbar pb-6 sm:pb-8">
                {trending.slice(featured ? 1 : 0, 15).map(anime => (
                  <AnimeCard key={anime.id} anime={anime} layout="carousel" />
                ))}
              </div>
            </section>

            <section>
              <h2 className="text-lg sm:text-xl md:text-2xl font-black tracking-tight uppercase mb-5 sm:mb-8">Latest Episodes</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-4 md:gap-6">
                {recent.slice(0, 12).map(anime => (<AnimeCard key={anime.id} anime={anime} variant="horizontal" />))}
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  );
};

export default Home;
