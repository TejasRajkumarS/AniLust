import React, { useEffect, useState, useMemo, useRef } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import { anirakuService } from '../services/anirakuService';
import { BACKEND_URL } from '../config/api';
import type { GroundingSource } from '../services/gemini';
import { Anime, AnimeRelation } from '../types';
import { SeriesRelationsSwitcher } from '../components/SeriesRelationsSwitcher';
import DOMPurify from 'dompurify';
import { readJSON, writeJSON } from '../utils/storage';

const EPISODES_PER_PAGE = 50;

const CinematicVisualizer: React.FC<{ isActive: boolean }> = ({ isActive }) => {
  const [bars, setBars] = useState<number[]>(Array(60).fill(10));
  const [intensity, setIntensity] = useState(0);
  const requestRef = useRef<number>(null);
  const timeRef = useRef<number>(0);
  const intensityRef = useRef<number>(0);

  const animate = (time: number) => {
    timeRef.current = time / 1000;
    const targetIntensity = isActive ? 1 : 0.15;
    intensityRef.current += (targetIntensity - intensityRef.current) * 0.05;
    const currentInt = intensityRef.current;

    const newBars = Array.from({ length: 60 }, (_, i) => {
      const freq = (i / 60) * 8;
      const base = Math.sin(timeRef.current * 2 + freq) * 10;
      const noise = Math.sin(timeRef.current * 8 + i * 0.5) * 20 * currentInt;
      const spikes = Math.sin(timeRef.current * 15 + i) > 0.8 ? (Math.random() * 40 * currentInt) : 0;
      const val = 10 + (base + noise + spikes);
      return Math.max(5, Math.min(100, val));
    });

    setBars(newBars);
    setIntensity(currentInt);
    requestRef.current = requestAnimationFrame(animate);
  };

  useEffect(() => {
    requestRef.current = requestAnimationFrame(animate);
    return () => {
      if (requestRef.current) cancelAnimationFrame(requestRef.current);
    };
  }, [isActive]);

  return (
    <div className="hidden md:block absolute inset-0 pointer-events-none overflow-hidden select-none z-0">
      <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full blur-[160px] bg-primary/30 transition-all duration-1000" style={{ width: `${500 + intensity * 600}px`, height: `${500 + intensity * 600}px`, opacity: 0.05 + intensity * 0.2 }}></div>
      <div className="absolute bottom-0 left-0 w-full h-64 flex items-end justify-center gap-[4px] px-12 opacity-30">
        {bars.map((height, i) => (
          <div key={i} className="flex-1 bg-gradient-to-t from-primary/80 via-primary/20 to-transparent rounded-t-full transition-all duration-75" style={{ height: `${height}%`, opacity: 0.3 + (height / 100) * 0.7 }}></div>
        ))}
      </div>
    </div>
  );
};

const AnimeDetails: React.FC<{ showToast: (msg: string) => void }> = ({ showToast }) => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [anime, setAnime] = useState<Anime | null>(null);
  const [relations, setRelations] = useState<AnimeRelation[]>([]);
  const [relationsLoading, setRelationsLoading] = useState(false);
  const [aiInsight, setAiInsight] = useState<{ hook: string, similar: string[] } | null>(null);
  const [aiSources, setAiSources] = useState<GroundingSource[]>([]);
  const [loading, setLoading] = useState(true);
  const [episodesLoading, setEpisodesLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [inWatchlist, setInWatchlist] = useState(false);
  const [isFavorite, setIsFavorite] = useState(false);
  const [watchHistory, setWatchHistory] = useState<string[]>([]);
  const [showTrailer, setShowTrailer] = useState(false);
  const [trailerError, setTrailerError] = useState<string | null>(null);
  const [useDirectIframe, setUseDirectIframe] = useState(false);
  const [isSyncingEpisodes, setIsSyncingEpisodes] = useState(false);
  const [epRangeIndex, setEpRangeIndex] = useState(0);

  const [player, setPlayer] = useState<any>(null);
  const playerRef = useRef<any>(null);
  const fetchRunRef = useRef(0);
  const [isTrailerPlaying, setIsTrailerPlaying] = useState(false);

  const syncUserLists = (animeId: string) => {
    const watchlist = readJSON<any[]>('watchlist', []);
    setInWatchlist(watchlist.some((item: any) => item.id === animeId));
    const favorites = readJSON<any[]>('favorites', []);
    setIsFavorite(favorites.some((item: any) => item.id === animeId));
    const history = readJSON<Record<string, string[]>>('anime_history', {});
    setWatchHistory(history[animeId] || []);
  };

  const loadAiInsight = async (data: Anime, runId: number) => {
    const groundedTitle = typeof data.title === 'string' ? data.title : data.title.english || '';
    try {
      const { geminiService } = await import('../services/gemini');
      const result = await geminiService.getAnimeInsight(groundedTitle);
      if (fetchRunRef.current === runId && result) {
        setAiInsight(result.data);
        setAiSources(result.sources);
      }
    } catch (genaiError) {
      console.error('Gemini import / insight error:', genaiError);
    }
  };

  const fetchInfo = async () => {
    if (!id) return;
    const runId = ++fetchRunRef.current;
    setLoading(true);
    setError(null);
    setAiInsight(null);
    setAiSources([]);
    setEpisodesLoading(Boolean(BACKEND_URL));
    syncUserLists(id);

    let settledBasic = false;
    let settledFull = false;

    const fullPromise = anirakuService.getInfo(id, { timeoutMs: 15000 })
      .then((full) => {
        if (fetchRunRef.current !== runId) return;
        settledFull = true;
        setAnime(full);
        setLoading(false);
        setEpisodesLoading(false);
        if (!settledBasic) loadAiInsight(full, runId);
      })
      .catch((err) => {
        if (fetchRunRef.current !== runId) return;
        settledFull = true;
        setEpisodesLoading(false);
        if (!settledBasic) {
          console.error('❌ Error fetching anime info:', err);
          setError(err instanceof Error ? err.message : 'Unknown error');
          setLoading(false);
        }
      });

    // Race direct AniList metadata in parallel so the details page & trailer
    // appear in <1s even if the streaming backend is sleeping or offline.
    const basicPromise = anirakuService.getAnilistInfo(id)
      .then((basic) => {
        if (fetchRunRef.current !== runId || settledFull) return;
        settledBasic = true;
        setAnime(basic);
        setLoading(false);
        loadAiInsight(basic, runId);
      })
      .catch(() => {
        // Ignore; fullPromise handles final error state if both fail.
      });

    await Promise.allSettled([fullPromise, basicPromise]);
  };

  const retryEpisodes = async () => {
    if (!id) return;
    setEpisodesLoading(true);
    try {
      const refreshed = await anirakuService.getInfo(id, { timeoutMs: 35000, forceRefresh: true });
      setAnime(refreshed);
      if (!refreshed.episodes?.length) {
        showToast('Streaming backend did not return episodes. It may still be waking up.');
      }
    } catch {
      showToast('Streaming backend is still unreachable.');
    } finally {
      setEpisodesLoading(false);
    }
  };

  useEffect(() => {
    setEpRangeIndex(0);
    setShowTrailer(false);
    fetchInfo();

    if (!id) return;
    const controller = new AbortController();
    setRelations([]);
    setRelationsLoading(true);
    anirakuService
      .getRelationsWithTypes(id, controller.signal)
      .then(items => {
        if (!controller.signal.aborted) setRelations(items);
      })
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) setRelationsLoading(false);
      });
    return () => controller.abort();
  }, [id]);

  const trailerId = anime?.trailer?.id?.trim() || '';
  const trailerSite = (anime?.trailer?.site || 'youtube').toLowerCase();
  const trailerExternalUrl = trailerId
    ? trailerSite === 'dailymotion'
      ? `https://www.dailymotion.com/video/${encodeURIComponent(trailerId)}`
      : `https://www.youtube.com/watch?v=${encodeURIComponent(trailerId)}`
    : '';

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!showTrailer) return;
      if (e.code === 'Space' && player) {
        e.preventDefault();
        if (isTrailerPlaying) player.pauseVideo();
        else player.playVideo();
      }
      if (e.code === 'Escape') setShowTrailer(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showTrailer, player, isTrailerPlaying]);

  useEffect(() => {
    if (!showTrailer || !trailerId) return;
    setTrailerError(null);
    setUseDirectIframe(false);

    if (trailerSite === 'dailymotion') {
      setIsTrailerPlaying(true);
      return;
    }

    let cancelled = false;
    let fallbackTimer: number | undefined;

    const createPlayer = () => {
      // playerRef survives re-renders, unlike the `player` state closed over here.
      if (cancelled || playerRef.current) return;
      if (!document.getElementById('trailer-player') || !(window as any).YT?.Player) return;
      playerRef.current = new (window as any).YT.Player('trailer-player', {
        videoId: trailerId,
        playerVars: {
          autoplay: 1,
          controls: 1,
          modestbranding: 1,
          rel: 0,
          playsinline: 1,
          enablejsapi: 1,
          origin: window.location.origin,
        },
        events: {
          onReady: (e: any) => {
            if (!cancelled) {
              if (fallbackTimer) window.clearTimeout(fallbackTimer);
              playerRef.current = e.target;
              setPlayer(e.target);
            }
          },
          onStateChange: (e: any) => {
            if (cancelled) return;
            setIsTrailerPlaying(e.data === (window as any).YT.PlayerState.PLAYING);
            if (e.data === (window as any).YT.PlayerState.ENDED) setShowTrailer(false);
          },
          onError: (e: any) => {
            if (cancelled) return;
            if (fallbackTimer) window.clearTimeout(fallbackTimer);
            const code = e?.data;
            const msg = code === 101 || code === 150
              ? 'This trailer cannot be embedded here (blocked by the uploader).'
              : 'Unable to play the embedded YouTube trailer.';
            setTrailerError(msg);
            setIsTrailerPlaying(false);
          },
        },
      });
    };

    const hookApiReady = () => {
      const previous = (window as any).onYouTubeIframeAPIReady;
      (window as any).onYouTubeIframeAPIReady = () => {
        try { previous?.(); } catch { /* another consumer of the global hook */ }
        createPlayer();
      };
    };

    // Fall back to direct YouTube iframe if YT JS API stalls or never reaches onReady.
    fallbackTimer = window.setTimeout(() => {
      if (!cancelled) setUseDirectIframe(true);
    }, 4000);

    if ((window as any).YT?.Player) {
      createPlayer();
    } else if ((window as any).YT) {
      hookApiReady();
    } else {
      const existingScript = document.querySelector('script[src="https://www.youtube.com/iframe_api"]') as HTMLScriptElement | null;
      if (!existingScript) {
        const tag = document.createElement('script');
        tag.src = 'https://www.youtube.com/iframe_api';
        tag.onerror = () => {
          if (!cancelled) setUseDirectIframe(true);
        };
        const first = document.getElementsByTagName('script')[0];
        first?.parentNode?.insertBefore(tag, first) ?? document.head.appendChild(tag);
      }
      hookApiReady();
    }

    return () => {
      cancelled = true;
      if (fallbackTimer) window.clearTimeout(fallbackTimer);
      try { playerRef.current?.destroy?.(); } catch { /* iframe may already be gone */ }
      playerRef.current = null;
      setPlayer(null);
      setIsTrailerPlaying(false);
    };
  }, [showTrailer, trailerId, trailerSite]);

  const handleWatchNow = async () => {
    if (!anime) return;
    if (anime.episodes && anime.episodes.length > 0) {
      const nextEp = anime.episodes.find(ep => !watchHistory.includes(ep.id)) || anime.episodes[0];
      navigate(`/watch/${encodeURIComponent(nextEp.id)}?animeId=${anime.id}`);
      return;
    }
    setIsSyncingEpisodes(true);
    try {
      const refreshed = await anirakuService.getInfo(anime.id, { timeoutMs: 30000, forceRefresh: true });
      setAnime(refreshed);
      if (refreshed.episodes && refreshed.episodes.length > 0) {
        const nextEp = refreshed.episodes.find(ep => !watchHistory.includes(ep.id)) || refreshed.episodes[0];
        navigate(`/watch/${encodeURIComponent(nextEp.id)}?animeId=${anime.id}`);
      } else {
        showToast("No episodes available — streaming backend is offline or waking up.");
      }
    } catch {
      showToast("Sync error.");
    } finally {
      setIsSyncingEpisodes(false);
    }
  };

  const toggleWatchlist = () => {
    if (!anime) return;
    const current = readJSON<any[]>('watchlist', []);
    const updated = inWatchlist ? current.filter((item: any) => item.id !== anime.id) : [...current, anime];
    writeJSON('watchlist', updated);
    setInWatchlist(!inWatchlist);
    showToast(inWatchlist ? "Removed from list" : "Added to list");
  };

  const toggleFavorite = () => {
    if (!anime) return;
    const current = readJSON<any[]>('favorites', []);
    const updated = isFavorite ? current.filter((item: any) => item.id !== anime.id) : [...current, anime];
    writeJSON('favorites', updated);
    setIsFavorite(!isFavorite);
    showToast(isFavorite ? "Removed from favorites" : "Added to favorites");
  };

  const progressData = useMemo(() => {
    if (!anime?.episodes?.length) return { count: 0, total: 0, percent: 0 };
    const watched = anime.episodes.filter(ep => watchHistory.includes(ep.id)).length;
    return { count: watched, total: anime.episodes.length, percent: (watched / anime.episodes.length) * 100 };
  }, [anime, watchHistory]);

  const episodeRanges = useMemo(() => {
    const eps = anime?.episodes || [];
    if (eps.length <= EPISODES_PER_PAGE) return [];
    const ranges: Array<{ label: string; start: number; end: number }> = [];
    for (let i = 0; i < eps.length; i += EPISODES_PER_PAGE) {
      const slice = eps.slice(i, i + EPISODES_PER_PAGE);
      ranges.push({
        label: `${slice[0].number}–${slice[slice.length - 1].number}`,
        start: i,
        end: i + EPISODES_PER_PAGE,
      });
    }
    return ranges;
  }, [anime?.episodes]);

  const visibleEpisodes = useMemo(() => {
    const eps = anime?.episodes || [];
    if (episodeRanges.length === 0) return eps;
    const range = episodeRanges[epRangeIndex] || episodeRanges[0];
    return eps.slice(range.start, range.end);
  }, [anime?.episodes, episodeRanges, epRangeIndex]);

  if (loading) return <div className="flex items-center justify-center h-[80vh]"><div className="animate-spin rounded-full h-12 w-12 border-4 border-white/5 border-t-primary"></div></div>;
  if (!anime) {
    if (!error) return null;
    return (
      <div className="flex flex-col items-center justify-center h-[80vh] text-center p-6 sm:p-8">
        <div className="size-20 sm:size-24 bg-red-500/10 rounded-full flex items-center justify-center mb-6 sm:mb-8 border border-red-500/20">
          <span className="material-symbols-outlined text-red-500 text-4xl sm:text-5xl">cloud_off</span>
        </div>
        <h2 className="text-xl sm:text-2xl font-black text-white mb-4 uppercase tracking-tighter">Unable to load this anime</h2>
        <p className="text-slate-500 max-w-sm mx-auto mb-4 text-xs sm:text-sm leading-relaxed font-bold uppercase tracking-widest">
          {error}
        </p>
        <p className="text-slate-600 max-w-sm mx-auto mb-8 sm:mb-10 text-[10px] font-bold uppercase tracking-widest">
          The anime API may be temporarily unavailable. Check that the backend server is running and try again.
        </p>
        <button onClick={fetchInfo} className="bg-primary text-white font-black px-8 sm:px-10 py-4 sm:py-5 rounded-[2rem] shadow-xl hover:bg-primary/90 transition-all uppercase tracking-[0.2em] text-[10px]">Retry</button>
      </div>
    );
  }

  const titleText = typeof anime.title === 'string' ? anime.title : anime.title.english || anime.title.romaji;

  return (
    <div className="pb-28 md:pb-20">
      {showTrailer && trailerId && (
        <div className="fixed inset-0 z-[500] flex items-center justify-center p-3 sm:p-6 md:p-10 animate-fade-in">
          <div className="absolute inset-0 bg-black/95 backdrop-blur-3xl" onClick={() => setShowTrailer(false)}></div>
          <CinematicVisualizer isActive={isTrailerPlaying} />
          <div className="relative z-10 w-full max-w-5xl flex flex-col gap-3 sm:gap-4">
            {/* Header sits above the iframe so nothing blocks video clicks/controls */}
            <div className="flex items-center justify-between gap-3 px-2">
              <div className="min-w-0">
                <p className="text-[10px] font-black uppercase tracking-[0.25em] text-primary">Official Trailer</p>
                <h2 className="text-base sm:text-2xl font-black text-white truncate">{titleText}</h2>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {trailerExternalUrl && (
                  <a
                    href={trailerExternalUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3 sm:px-4 py-2.5 bg-white/5 hover:bg-white/10 rounded-xl text-slate-300 hover:text-white text-[10px] font-black uppercase tracking-widest border border-white/10 transition-all flex items-center gap-1.5"
                  >
                    <span className="material-symbols-outlined !text-base">open_in_new</span>
                    <span className="hidden sm:inline">YouTube</span>
                  </a>
                )}
                <button
                  onClick={() => setShowTrailer(false)}
                  aria-label="Close trailer"
                  className="p-2.5 sm:p-3 bg-white/10 rounded-xl text-white hover:bg-red-500/20 hover:text-red-400 transition-all border border-white/10"
                >
                  <span className="material-symbols-outlined !text-xl">close</span>
                </button>
              </div>
            </div>

            <div className="relative w-full aspect-video bg-black rounded-2xl sm:rounded-[2rem] overflow-hidden shadow-2xl border border-white/10">
              {trailerError ? (
                <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center bg-card-dark/90">
                  <span className="material-symbols-outlined text-5xl text-primary mb-4">smart_display</span>
                  <p className="text-white font-black text-base sm:text-lg mb-2">Playback Restricted</p>
                  <p className="text-slate-400 text-xs sm:text-sm max-w-md mb-6">{trailerError}</p>
                  {trailerExternalUrl && (
                    <a
                      href={trailerExternalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="bg-primary hover:bg-primary/90 text-white font-black px-6 py-3.5 rounded-2xl text-xs uppercase tracking-widest flex items-center gap-2 transition-all"
                    >
                      <span className="material-symbols-outlined !text-lg">open_in_new</span>
                      Watch on {trailerSite === 'dailymotion' ? 'Dailymotion' : 'YouTube'}
                    </a>
                  )}
                </div>
              ) : trailerSite === 'dailymotion' ? (
                <iframe
                  title={`${titleText} Trailer`}
                  src={`https://www.dailymotion.com/embed/video/${encodeURIComponent(trailerId)}?autoplay=1`}
                  className="w-full h-full border-0"
                  allow="autoplay; fullscreen; picture-in-picture"
                  allowFullScreen
                />
              ) : useDirectIframe ? (
                <iframe
                  title={`${titleText} Trailer`}
                  src={`https://www.youtube.com/embed/${encodeURIComponent(trailerId)}?autoplay=1&rel=0&modestbranding=1&playsinline=1`}
                  className="w-full h-full border-0"
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                  allowFullScreen
                />
              ) : (
                <div id="trailer-player" className="w-full h-full"></div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Hero Section */}
      <div className="relative w-full min-h-[400px] md:min-h-[500px] flex items-end overflow-hidden pt-8 sm:pt-14 pb-8 md:pb-12">
        <div className="absolute inset-0 bg-gradient-to-t from-background-dark via-background-dark/60 to-transparent z-10"></div>
        <img src={anime.cover || anime.image} alt="" className="absolute inset-0 w-full h-full object-cover blur-2xl md:blur-3xl opacity-25 scale-110" />
        <div className="relative z-20 w-full max-w-7xl mx-auto px-4 sm:px-6">
          <div className="flex flex-col md:flex-row gap-6 md:gap-12 items-center md:items-end text-center md:text-left">
            <div className="w-40 sm:w-52 md:w-60 aspect-[3/4.5] rounded-[1.75rem] sm:rounded-[2.25rem] overflow-hidden shadow-2xl border border-white/10 group cursor-pointer shrink-0" onClick={handleWatchNow}>
              <img src={anime.image} alt={titleText} className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-700" />
            </div>
            <div className="flex-1 flex flex-col items-center md:items-start gap-4 sm:gap-5 min-w-0">
              <div className="flex flex-wrap items-center justify-center md:justify-start gap-3">
                <span className="px-3.5 py-1 bg-primary/20 text-primary border border-primary/30 text-[10px] font-black rounded-full uppercase">{anime.type}</span>
                {anime.rating > 0 && <span className="text-yellow-500 font-black text-sm">★ {(anime.rating / 10).toFixed(1)}</span>}
                {anime.releaseDate && <span className="text-slate-400 text-xs font-bold">{anime.releaseDate}</span>}
              </div>
              <h1 className="text-3xl sm:text-5xl lg:text-6xl font-black text-white tracking-tighter drop-shadow-2xl break-words w-full">{titleText}</h1>
              <div className="flex flex-wrap justify-center md:justify-start gap-2">
                {anime.genres?.map(g => <span key={g} className="px-3.5 sm:px-4 py-1.5 bg-white/5 border border-white/10 rounded-xl sm:rounded-2xl text-[11px] sm:text-xs font-bold text-slate-300">{g}</span>)}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 mt-6 md:mt-12 grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-14">
        {/* Action Sidebar — appears before Synopsis/Episodes on mobile & tablet */}
        <div className="lg:col-span-4 order-first lg:order-last">
          <div className="bg-card-dark rounded-[2rem] sm:rounded-[2.5rem] p-6 sm:p-8 border border-white/5 lg:sticky lg:top-24 shadow-2xl space-y-5 sm:space-y-6">
            <div className="flex items-center justify-between pb-4 border-b border-white/5">
              <h3 className="text-lg sm:text-xl font-black text-white uppercase">Status Matrix</h3>
              <span className="text-[10px] font-black uppercase tracking-widest text-primary bg-primary/10 px-3 py-1 rounded-full">{anime.status}</span>
            </div>
            <div className="grid grid-cols-2 gap-4 text-sm">
              <div className="bg-white/[0.03] rounded-2xl p-3.5 border border-white/5">
                <span className="text-slate-500 uppercase text-[9px] font-black block mb-1">Format</span>
                <span className="text-white font-black">{anime.type}</span>
              </div>
              <div className="bg-white/[0.03] rounded-2xl p-3.5 border border-white/5">
                <span className="text-slate-500 uppercase text-[9px] font-black block mb-1">Episodes</span>
                <span className="text-white font-black">{anime.episodes?.length || 'N/A'}</span>
              </div>
            </div>

            <button onClick={handleWatchNow} disabled={isSyncingEpisodes} className="w-full bg-primary py-4 sm:py-5 rounded-2xl sm:rounded-[1.75rem] text-white font-black text-xs sm:text-sm tracking-widest hover:bg-primary/90 transition-all flex items-center justify-center gap-3 shadow-xl shadow-primary/25 active:scale-[0.98]">
              <span className="material-symbols-outlined !text-2xl sm:!text-3xl">{isSyncingEpisodes ? 'sync' : 'play_circle'}</span>
              {isSyncingEpisodes ? 'SYNCING...' : 'WATCH NOW'}
            </button>

            <div className="grid grid-cols-2 gap-3">
              <button onClick={toggleWatchlist} className={`py-3.5 sm:py-4 rounded-2xl font-black text-[10px] sm:text-[11px] border transition-all ${inWatchlist ? 'bg-primary/10 border-primary/20 text-primary' : 'bg-white/5 border-white/10 text-white hover:bg-white/10'}`}>
                {inWatchlist ? 'SAVED' : 'MY LIST'}
              </button>
              <button onClick={toggleFavorite} className={`py-3.5 sm:py-4 rounded-2xl font-black text-[10px] sm:text-[11px] border transition-all flex items-center justify-center gap-1.5 ${isFavorite ? 'bg-yellow-500/10 border-yellow-500/30 text-yellow-500' : 'bg-white/5 border-white/10 text-white hover:bg-white/10'}`}>
                <span className="material-symbols-outlined !text-base" style={isFavorite ? { fontVariationSettings: "'FILL' 1" } : undefined}>favorite</span>
                {isFavorite ? 'FAVORITED' : 'FAVORITE'}
              </button>
            </div>

            {trailerId && (
              <button
                onClick={() => setShowTrailer(true)}
                className="w-full py-3.5 sm:py-4 rounded-2xl bg-white/5 border border-white/10 text-white font-black text-[11px] hover:bg-white/10 hover:border-primary/40 transition-all flex items-center justify-center gap-2 tracking-widest uppercase"
              >
                <span className="material-symbols-outlined !text-lg text-primary">play_arrow</span>
                WATCH TRAILER
              </button>
            )}
          </div>
        </div>

        <div className="lg:col-span-8 space-y-10 md:space-y-14 min-w-0">
          {aiInsight && (
            <div className="bg-card-dark/80 p-6 sm:p-10 rounded-[2rem] sm:rounded-[2.5rem] border border-white/5 shadow-2xl animate-fade-in">
              <span className="text-primary font-black uppercase text-[10px] tracking-widest mb-3 sm:mb-4 block">Neural Insight</span>
              <p className="text-white text-xl sm:text-3xl font-black italic leading-tight pl-4 sm:pl-6 border-l-4 border-primary/40 mb-6 sm:mb-8">{aiInsight.hook}</p>
              {aiSources.length > 0 && (
                <div className="flex flex-wrap gap-2 sm:gap-3 pt-5 border-t border-white/5">
                  {aiSources.map((s, i) => <a key={i} href={s.uri} target="_blank" rel="noopener noreferrer" className="text-[10px] font-bold text-primary hover:underline flex items-center gap-1 bg-primary/5 px-3 py-1.5 rounded-lg border border-primary/10 transition-colors"><span className="material-symbols-outlined text-xs">link</span>{s.title}</a>)}
                </div>
              )}
            </div>
          )}

          <section>
            <h2 className="text-2xl sm:text-3xl font-black text-white mb-4 sm:mb-6">Synopsis</h2>
            <div className="text-slate-300 text-base sm:text-lg leading-relaxed prose prose-invert max-w-none" dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(anime.description || '') }}></div>
          </section>

          <SeriesRelationsSwitcher
            currentAnimeId={anime.id}
            relations={relations}
            loading={relationsLoading}
            linkMode="info"
          />

          <section>
            <div className="flex flex-col sm:flex-row sm:justify-between sm:items-end gap-4 mb-6 sm:mb-8">
              <h2 className="text-2xl sm:text-3xl font-black text-white">Episodes</h2>
              <div className="flex flex-col sm:items-end gap-2">
                <span className="text-[10px] font-black text-slate-500 uppercase">{progressData.count} / {progressData.total} WATCHED</span>
                <div className="w-full sm:w-48 h-1.5 bg-white/5 rounded-full overflow-hidden border border-white/5"><div className="h-full bg-primary transition-all duration-1000" style={{ width: `${progressData.percent}%` }}></div></div>
              </div>
            </div>

            {episodeRanges.length > 0 && (
              <div className="flex items-center gap-2 overflow-x-auto hide-scrollbar pb-4 mb-4">
                {episodeRanges.map((range, idx) => (
                  <button
                    key={range.label}
                    onClick={() => setEpRangeIndex(idx)}
                    className={`px-4 py-2 rounded-xl text-[10px] font-black tracking-widest uppercase whitespace-nowrap border transition-all ${
                      epRangeIndex === idx
                        ? 'bg-primary border-primary text-white shadow-lg shadow-primary/20'
                        : 'bg-white/5 border-white/10 text-slate-400 hover:text-white'
                    }`}
                  >
                    EP {range.label}
                  </button>
                ))}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-5">
              {visibleEpisodes.map((ep, i) => (
                <Link
                  key={ep.id}
                  to={`/watch/${encodeURIComponent(ep.id)}?animeId=${anime.id}`}
                  className="group relative flex gap-4 sm:gap-5 bg-card-dark/40 border border-white/5 rounded-[1.5rem] sm:rounded-[2rem] p-3.5 sm:p-4 hover:border-primary/40 md:hover:-translate-y-1 transition-all animate-fade-in"
                  style={{ animationDelay: `${Math.min(i, 10) * 30}ms` }}
                >
                  <div className="relative w-24 sm:w-32 aspect-video rounded-xl sm:rounded-2xl overflow-hidden bg-slate-800 border border-white/5 shrink-0">
                    <img src={ep.image || anime.image} alt="" className="w-full h-full object-cover opacity-75 group-hover:opacity-100 transition-all" loading="lazy" />
                    {watchHistory.includes(ep.id) && (
                      <div className="absolute top-1.5 right-1.5 size-5 sm:size-6 rounded-lg bg-primary text-white flex items-center justify-center shadow-lg border border-white/10">
                        <span className="material-symbols-outlined !text-sm sm:!text-base">check</span>
                      </div>
                    )}
                  </div>
                  <div className="flex-1 min-w-0 flex flex-col justify-center">
                    <span className="text-[9px] font-black text-primary uppercase mb-0.5">EP {ep.number}</span>
                    <h4 className="text-white font-black text-sm sm:text-base line-clamp-1">{ep.title || `Episode ${ep.number}`}</h4>
                  </div>
                </Link>
              ))}
              {!anime.episodes?.length && episodesLoading && (
                <div className="sm:col-span-2 flex flex-col items-center text-center py-12 px-4 border border-dashed border-white/10 rounded-[2rem]">
                  <div className="animate-spin rounded-full h-8 w-8 border-2 border-white/10 border-t-primary mb-3"></div>
                  <p className="text-slate-300 font-black uppercase tracking-widest text-xs mb-1">Syncing episodes...</p>
                  <p className="text-slate-500 max-w-sm text-[10px] font-bold uppercase tracking-widest leading-relaxed">
                    Connecting to the streaming backend
                  </p>
                </div>
              )}
              {!anime.episodes?.length && !episodesLoading && (
                <div className="sm:col-span-2 flex flex-col items-center text-center py-12 px-4 border border-dashed border-white/10 rounded-[2rem]">
                  <span className="material-symbols-outlined text-4xl text-slate-600 mb-3">video_library_off</span>
                  <p className="text-slate-400 font-black uppercase tracking-widest text-xs mb-2">No episodes available</p>
                  <p className="text-slate-500 max-w-sm text-[10px] font-bold uppercase tracking-widest leading-relaxed mb-5">
                    {BACKEND_URL
                      ? 'Metadata is loaded from AniList. The streaming backend did not respond yet (it may be waking up or offline).'
                      : 'Metadata is shown from AniList. Episode lists and playback require the AniLust backend.'}
                  </p>
                  {BACKEND_URL && (
                    <button
                      onClick={retryEpisodes}
                      className="bg-white/5 hover:bg-primary/20 text-white border border-white/10 hover:border-primary/40 font-black px-6 py-3 rounded-2xl text-[10px] uppercase tracking-widest transition-all"
                    >
                      Retry Episodes
                    </button>
                  )}
                </div>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};

export default AnimeDetails;
