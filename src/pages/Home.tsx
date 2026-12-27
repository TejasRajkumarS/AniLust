
import React, { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import DOMPurify from 'dompurify';
import { anirakuService } from '../services/anirakuService';
import { Anime } from '../types';
import AnimeCard from '../components/AnimeCard';
import { TopTrendingPanel } from '../components/TopTrendingPanel';
import { Link } from 'react-router-dom';
import { readJSON, writeJSON } from '../utils/storage';
import { getProgress, clearProgress, formatPlaybackTime, progressRatio, isNearlyFinished } from '../utils/playback';

interface HomeProps {
  showToast: (msg: string) => void;
}

const GENRES = [
  "Action", "Adventure", "Comedy", "Drama", "Fantasy",
  "Horror", "Mystery", "Psychological", "Romance",
  "Sci-Fi", "Slice of Life", "Sports", "Supernatural", "Thriller"
];

const Home: React.FC<HomeProps> = ({ showToast }) => {
  const [trending, setTrending] = useState<Anime[]>([]);
  const [recent, setRecent] = useState<Anime[]>([]);
  const [genreResults, setGenreResults] = useState<Anime[]>([]);
  const [continueWatching, setContinueWatching] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [feedError, setFeedError] = useState(false);
  const [genreLoading, setGenreLoading] = useState(false);
  const [selectedGenre, setSelectedGenre] = useState<string | null>(null);
  const [heroIndex, setHeroIndex] = useState(0);
  const [heroPaused, setHeroPaused] = useState(false);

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
      anirakuService.prewarmBackend();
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

  const removeContinueWatching = useCallback(
    (id: string | number) => {
      const idStr = String(id);
      const history = readJSON<Record<string, string[]>>('anime_history', {});
      if (idStr in history) {
        delete history[idStr];
        writeJSON('anime_history', history);
      }
      const order = readJSON<string[]>('anime_history_order', []);
      if (order.length > 0) {
        writeJSON(
          'anime_history_order',
          order.filter(item => String(item) !== idStr)
        );
      }
      clearProgress(id);
      setContinueWatching(prev => prev.filter(item => String(item.id) !== idStr));
      showToast('Removed from Continue Watching');
    },
    [showToast]
  );

  const slides = useMemo(() => {
    const source = selectedGenre && genreResults.length > 0 ? genreResults : trending;
    return source.slice(0, 8);
  }, [selectedGenre, genreResults, trending]);

  useEffect(() => {
    setHeroIndex(0);
  }, [selectedGenre]);

  useEffect(() => {
    if (slides.length <= 1 || heroPaused) return;
    const timer = window.setInterval(() => {
      setHeroIndex(prev => (prev + 1) % slides.length);
    }, 7000);
    return () => window.clearInterval(timer);
  }, [slides.length, heroPaused]);

  const featured = slides.length > 0 ? slides[heroIndex % slides.length] : null;
  const featuredTitle = featured ? (typeof featured.title === 'string' ? featured.title : featured.title.english || featured.title.romaji) : '';
  const featuredDescription = useMemo(() => {
    if (!featured?.description) return '';
    const cleaned = featured.description.replace(/<br\s*\/?>/gi, ' ');
    return DOMPurify.sanitize(cleaned, { ALLOWED_TAGS: [] }).trim();
  }, [featured?.description]);
  const featuredScore = featured?.rating && featured.rating > 0 ? (featured.rating / 10).toFixed(1) : null;

  const stepHero = (delta: number) => {
    if (slides.length <= 1) return;
    setHeroIndex(prev => (prev + delta + slides.length) % slides.length);
  };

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

  return (
    <div className="pb-28 md:pb-20">
      {featured && (
        <section
          key={`banner-${featured.id}-${selectedGenre || 'trending'}`}
          aria-label="Trending Spotlight"
          onMouseEnter={() => setHeroPaused(true)}
          onMouseLeave={() => setHeroPaused(false)}
          className="relative min-h-[490px] md:min-h-[440px] md:h-[58vh] md:max-h-[580px] w-full group overflow-hidden"
        >
          {/* Mobile portrait key visual (full poster) + Desktop wide banner */}
          <div
            className="md:hidden absolute inset-0 bg-cover bg-top"
            style={{
              backgroundImage: `url(${featured.image || featured.cover})`,
            }}
          />
          <div
            className="hidden md:block absolute inset-0 bg-cover bg-center transition-transform duration-[10s] ease-linear md:group-hover:scale-105"
            style={{
              backgroundImage: `url(${featured.cover || featured.image})`,
            }}
          />
          {/* Mobile bottom-weighted scrim so upper poster art stays clear + Desktop left atmospheric scrim */}
          <div
            aria-hidden="true"
            className="md:hidden absolute inset-0"
            style={{
              background:
                'linear-gradient(to top, #050505 18%, rgba(5,5,5,0.82) 44%, rgba(5,5,5,0.22) 72%, rgba(5,5,5,0.05) 100%)',
            }}
          />
          <div
            aria-hidden="true"
            className="hidden md:block absolute inset-0"
            style={{
              background:
                'linear-gradient(to right, rgba(5,5,5,0.98) 6%, rgba(5,5,5,0.72) 45%, rgba(5,5,5,0.18) 100%)',
            }}
          />
          <div
            aria-hidden="true"
            className="absolute inset-x-0 bottom-0 h-32 bg-gradient-to-t from-background-dark via-background-dark/40 to-transparent"
          />

          {/* Slide Navigation Arrows on Laptop/Desktop */}
          {slides.length > 1 && (
            <div className="hidden md:flex items-center gap-2 absolute top-6 right-8 z-20">
              <button
                type="button"
                onClick={() => stepHero(-1)}
                aria-label="Previous featured anime"
                className="flex size-9 items-center justify-center rounded-lg border border-white/15 bg-black/60 text-white hover:border-primary/60 hover:bg-primary/20 backdrop-blur-md transition-colors"
              >
                <span className="material-symbols-outlined !text-xl">chevron_left</span>
              </button>
              <button
                type="button"
                onClick={() => stepHero(1)}
                aria-label="Next featured anime"
                className="flex size-9 items-center justify-center rounded-lg border border-white/15 bg-black/60 text-white hover:border-primary/60 hover:bg-primary/20 backdrop-blur-md transition-colors"
              >
                <span className="material-symbols-outlined !text-xl">chevron_right</span>
              </button>
            </div>
          )}

          {/* Hero Content Container */}
          <div className="relative h-full min-h-[430px] md:min-h-0 flex flex-col justify-end md:justify-center items-center text-center md:items-start md:text-left px-4 sm:px-8 md:px-12 pb-12 md:pb-8 pt-10 max-w-3xl z-10 animate-fade-in">
            <div className="flex flex-wrap items-center justify-center md:justify-start gap-2 mb-3">
              <span className="rounded-md bg-primary/20 border border-primary/40 px-2.5 py-0.5 text-[10px] font-black uppercase tracking-[0.2em] text-purple-200">
                {selectedGenre ? `${selectedGenre} Sector` : 'Trending Sector'}
              </span>
              {featuredScore && (
                <span className="inline-flex items-center gap-1 rounded-md bg-black/60 border border-white/15 px-2 py-0.5 text-[11px] font-black text-amber-300 backdrop-blur-md">
                  <span className="material-symbols-outlined !text-[13px]" style={{ fontVariationSettings: "'FILL' 1" }} aria-hidden="true">
                    star
                  </span>
                  {featuredScore}
                </span>
              )}
              {featured.type && (
                <span className="rounded-md bg-black/60 border border-white/15 px-2 py-0.5 text-[11px] font-bold uppercase text-slate-200 backdrop-blur-md">
                  {featured.type}
                </span>
              )}
              {featured.releaseDate && (
                <span className="rounded-md bg-black/60 border border-white/15 px-2 py-0.5 text-[11px] font-bold text-slate-300 backdrop-blur-md">
                  {featured.releaseDate}
                </span>
              )}
            </div>

            <h1 className="text-white text-2xl sm:text-4xl md:text-5xl lg:text-[3.35rem] font-black leading-[1.08] tracking-tight mb-3 drop-shadow-2xl line-clamp-2">
              {featuredTitle}
            </h1>

            {featuredDescription && (
              <p className="text-xs sm:text-sm text-slate-300/95 leading-relaxed line-clamp-3 max-w-xl mb-5">
                {featuredDescription}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-center md:justify-start gap-2.5 sm:gap-3 w-full sm:w-auto">
              <Link
                to={`/watch/${encodeURIComponent(`${featured.id}-ep-1`)}?animeId=${featured.id}`}
                className="flex-1 sm:flex-none justify-center bg-[#9333ea] hover:bg-[#7e22ce] text-white px-5 sm:px-7 py-3 rounded-xl font-black uppercase tracking-wider flex items-center gap-2 transition-all active:scale-95 shadow-xl shadow-primary/30 text-xs sm:text-sm focus:ring-4 focus:ring-primary/50 outline-none"
              >
                <span className="material-symbols-outlined !text-lg" aria-hidden="true">play_arrow</span>
                WATCH NOW
              </Link>
              <Link
                to={`/info/${featured.id}`}
                className="flex-1 sm:flex-none justify-center bg-black/55 hover:bg-white/10 border border-white/20 text-white px-5 sm:px-6 py-3 rounded-xl font-black uppercase tracking-wider flex items-center gap-2 backdrop-blur-md transition-all text-xs sm:text-sm focus:ring-4 focus:ring-white/20 outline-none"
              >
                <span className="material-symbols-outlined !text-lg" aria-hidden="true">info</span>
                DETAILS
              </Link>
            </div>

            {/* Mobile Carousel Indicator Dots */}
            {slides.length > 1 && (
              <div className="md:hidden flex items-center justify-center gap-1.5 mt-4">
                {slides.map((s, idx) => (
                  <button
                    key={s.id}
                    type="button"
                    aria-label={`Show slide ${idx + 1}`}
                    onClick={() => setHeroIndex(idx)}
                    className={`h-1.5 rounded-full transition-all ${
                      idx === heroIndex % slides.length ? 'w-6 bg-primary' : 'w-1.5 bg-white/30'
                    }`}
                  />
                ))}
              </div>
            )}
          </div>

          {/* Desktop Carousel Indicator Dots Bottom-Right */}
          {slides.length > 1 && (
            <div className="hidden md:flex items-center gap-1.5 absolute bottom-8 right-8 z-20">
              {slides.map((s, idx) => (
                <button
                  key={s.id}
                  type="button"
                  aria-label={`Show slide ${idx + 1}`}
                  onClick={() => setHeroIndex(idx)}
                  className={`h-1.5 rounded-full transition-all ${
                    idx === heroIndex % slides.length ? 'w-7 bg-primary shadow-[0_0_10px_rgba(168,85,247,0.8)]' : 'w-2 bg-white/30 hover:bg-white/60'
                  }`}
                />
              ))}
            </div>
          )}
        </section>
      )}

      {/* Genre Filter */}
      <section className={`px-4 sm:px-6 md:px-10 relative z-30 ${selectedGenre ? 'mt-5' : 'mt-[-18px] md:mt-[-22px] mb-6 md:mb-8'}`}>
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

      <div className="px-4 sm:px-6 md:px-10 mt-4">
        {selectedGenre ? (
          <section>
            <h2 className="text-xl sm:text-2xl font-black tracking-tighter uppercase mb-6 sm:mb-8">More in {selectedGenre}</h2>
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
          <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_310px] xl:grid-cols-[minmax(0,1fr)_340px] gap-6 xl:gap-8 items-start">
            {/* Left Main Feeds */}
            <div className="min-w-0 space-y-10 md:space-y-14">
              {continueWatching.length > 0 && (
                <section>
                  <h2 className="text-base sm:text-lg font-black tracking-tight uppercase mb-4 text-slate-300 border-l-4 border-primary pl-3">
                    Continue Watching
                  </h2>
                  <div className="flex gap-4 md:gap-5 overflow-x-auto hide-scrollbar pb-3">
                    {continueWatching.map(anime => {
                      const title =
                        typeof anime.title === 'string'
                          ? anime.title
                          : anime.title.english || anime.title.romaji;
                      return (
                        <div
                          key={anime.id}
                          className="flex-none w-56 sm:w-64 md:w-72 group relative overflow-hidden rounded-2xl border border-white/5 bg-card-dark"
                        >
                          <button
                            type="button"
                            onClick={() => removeContinueWatching(anime.id)}
                            aria-label={`Remove ${title} from Continue Watching`}
                            title="Remove from Continue Watching"
                            className="absolute top-2 right-2 z-20 flex size-7 items-center justify-center rounded-full border border-white/15 bg-black/75 text-slate-300 hover:bg-red-500/80 hover:border-red-400 hover:text-white backdrop-blur-md transition-all opacity-90 md:opacity-0 md:group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                          >
                            <span className="material-symbols-outlined !text-base" aria-hidden="true">close</span>
                          </button>
                          <Link
                            to={anime.lastEp ? `/watch/${encodeURIComponent(anime.lastEp.id)}?animeId=${anime.id}` : `/info/${anime.id}`}
                            className="block focus:ring-4 focus:ring-primary outline-none rounded-2xl"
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
                              <h4 className="text-white font-black truncate text-xs md:text-sm">{title}</h4>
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
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              <section>
                <div className="flex items-center justify-between gap-2 mb-5">
                  <h2 className="text-lg sm:text-xl font-black tracking-tight uppercase border-l-4 border-primary pl-3">
                    Trending Now
                  </h2>
                  <Link
                    to="/trending"
                    className="inline-flex items-center gap-1 text-xs font-bold uppercase tracking-wider text-slate-400 hover:text-primary transition-colors"
                  >
                    <span>View All</span>
                    <span className="material-symbols-outlined !text-sm" aria-hidden="true">chevron_right</span>
                  </Link>
                </div>
                <div className="flex gap-4 sm:gap-5 overflow-x-auto hide-scrollbar pb-4">
                  {trending.slice(1, 15).map(anime => (
                    <AnimeCard key={anime.id} anime={anime} layout="carousel" />
                  ))}
                </div>
              </section>

              <section>
                <h2 className="text-lg sm:text-xl font-black tracking-tight uppercase mb-5 border-l-4 border-primary pl-3">
                  Latest Episodes
                </h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4 md:gap-5">
                  {recent.slice(0, 12).map(anime => (<AnimeCard key={anime.id} anime={anime} variant="horizontal" />))}
                </div>
              </section>
            </div>

            {/* Right Column on Laptop/Desktop, Stacked cleanly below Feeds on Mobile */}
            <div className="min-w-0 lg:sticky lg:top-4">
              <TopTrendingPanel trending={trending} popular={recent} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default Home;
