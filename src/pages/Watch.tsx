import React, { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { useParams, useSearchParams, useNavigate, Link } from 'react-router-dom';
import Hls from 'hls.js';
import { anirakuService } from '../services/anirakuService';
import { fetchSkipTimes, SkipTimes } from '../services/skipTimes';
import { Anime, EpisodeServer, StreamData } from '../types';
import { API_CONFIG, ANIRAKU_PROXY_BASE } from '../config/api';
import { readJSON, writeJSON } from '../utils/storage';
import { convertSubtitleToWebVTT, pickDefaultSubtitleIndex } from '../utils/subtitles';
import {
  getProgress,
  saveProgress,
  formatPlaybackTime,
  getAutoNextPreference,
  setAutoNextPreference,
  getActiveSkipRange,
  getSeekTarget,
} from '../utils/playback';

const AUTO_NEXT_SECONDS = 5;

const EPISODES_PER_PAGE = 50;

/** Episode title unless it's just a generic "Episode N" placeholder. */
function episodeSubtitle(ep: { number: number; title?: string }): string | null {
  const title = (ep.title || '').trim();
  if (!title) return null;
  if (new RegExp(`^(episode|ep\\.?)\\s*#?\\s*0*${ep.number}$`, 'i').test(title)) return null;
  return title;
}

interface QualityOption {
  index: number;
  height: number;
  label: string;
}

interface HlsSubOption {
  index: number;
  label: string;
  lang: string;
}

const Watch: React.FC = () => {
  const { episodeId } = useParams<{ episodeId: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const animeIdParam = searchParams.get('animeId');

  const idFromEpisode = episodeId?.match(/^(\d+)-ep-\d+$/)?.[1];
  const animeId = animeIdParam ? parseInt(animeIdParam, 10) : (idFromEpisode ? parseInt(idFromEpisode, 10) : 0);
  const episodeMatch = episodeId?.match(/-ep-(\d+)$/);
  const parsedEpisode = episodeMatch ? parseInt(episodeMatch[1], 10) : parseInt(episodeId || '1', 10);
  const episodeNumber = Number.isFinite(parsedEpisode) ? parsedEpisode : 1;

  const [anime, setAnime] = useState<Anime | null>(null);
  const [stream, setStream] = useState<StreamData | null>(null);
  const [servers, setServers] = useState<EpisodeServer[]>([]);
  const [activeProvider, setActiveProvider] = useState<string>('');
  const [qualities, setQualities] = useState<QualityOption[]>([]);
  const [selectedQuality, setSelectedQuality] = useState<number>(-1);
  const [convertedSubs, setConvertedSubs] = useState<Record<number, string>>({});
  const [activeSubIndex, setActiveSubIndex] = useState<number>(-1);
  const [subLoading, setSubLoading] = useState(false);
  const [hlsSubTracks, setHlsSubTracks] = useState<HlsSubOption[]>([]);
  const [activeHlsSub, setActiveHlsSub] = useState<number>(-1);
  const [lang, setLang] = useState<'sub' | 'dub'>('sub');
  const [loading, setLoading] = useState(true);
  const [slowLoading, setSlowLoading] = useState(false);
  const [error, setError] = useState('');
  const [showSidebar, setShowSidebar] = useState(false);
  const [theaterWide, setTheaterWide] = useState(false);
  const [watchHistory, setWatchHistory] = useState<string[]>([]);
  const [epRangeIndex, setEpRangeIndex] = useState(0);
  const [episodeQuery, setEpisodeQuery] = useState('');
  const [resumeNotice, setResumeNotice] = useState<string | null>(null);
  const [autoNext, setAutoNext] = useState<boolean>(() => getAutoNextPreference());
  const [autoNextCountdown, setAutoNextCountdown] = useState<number | null>(null);
  const [skipPrompt, setSkipPrompt] = useState<'intro' | 'outro' | null>(null);
  const [aniSkip, setAniSkip] = useState<SkipTimes>({});
  const [videoDuration, setVideoDuration] = useState(0);

  const videoRef = useRef<HTMLVideoElement>(null);
  const playerContainerRef = useRef<HTMLDivElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const subBlobUrlsRef = useRef<Record<number, string>>({});
  const subAbortRef = useRef<AbortController | null>(null);

  // Show cold-start hint if stream resolution takes > 3s (e.g. sleeping Render instance).
  useEffect(() => {
    if (!loading) {
      setSlowLoading(false);
      return;
    }
    const timer = window.setTimeout(() => setSlowLoading(true), 3000);
    return () => window.clearTimeout(timer);
  }, [loading]);

  // Load anime info + episode list + existing watch history
  useEffect(() => {
    if (!animeId) return;
    const history = readJSON<Record<string, string[]>>('anime_history', {});
    setWatchHistory(history[animeId] || []);
    anirakuService.getInfo(animeId.toString())
      .then((info) => {
        setAnime(info);
      })
      .catch(err => console.error('[Watch] Info failed:', err));
  }, [animeId]);

  // Keep inline episode range synced with the currently playing episode
  useEffect(() => {
    if (!anime?.episodes?.length) return;
    const idx = anime.episodes.findIndex(e => e.number === episodeNumber || e.id === episodeId);
    if (idx >= 0) setEpRangeIndex(Math.floor(idx / EPISODES_PER_PAGE));
  }, [anime?.episodes, episodeNumber, episodeId]);

  const recordHistory = useCallback(() => {
    if (!animeId || !episodeId) return;
    const history = readJSON<Record<string, string[]>>('anime_history', {});
    const watched = history[animeId] || [];
    const updatedWatched = watched.includes(episodeId) ? watched : [...watched, episodeId];
    history[animeId] = updatedWatched;
    writeJSON('anime_history', history);
    setWatchHistory(updatedWatched);

    const animeIdKey = String(animeId);
    const historyOrder = readJSON<string[]>('anime_history_order', []).filter(id => id !== animeIdKey);
    historyOrder.unshift(animeIdKey);
    writeJSON('anime_history_order', historyOrder);
  }, [animeId, episodeId]);

  // Persist the playback position (throttled) and resume from it on load, so
  // Continue Watching can show where the user stopped and playback continues
  // from that timestamp. StrictMode-safe: listeners are fully removed.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !animeId || !episodeId) return;

    let resumed = false;
    let lastSavedAt = 0;
    let noticeTimer: number | undefined;

    const persist = (positionOverride?: number) => {
      const duration = video.duration;
      const position = positionOverride ?? video.currentTime;
      if (!Number.isFinite(duration) || duration <= 0) return;
      if (!Number.isFinite(position) || position < 3) return;
      saveProgress(animeId, { episodeId, position, duration, updatedAt: Date.now() });
    };

    const onTimeUpdate = () => {
      const now = Date.now();
      if (now - lastSavedAt < 5000) return;
      lastSavedAt = now;
      persist();
    };

    const onDurationChange = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) setVideoDuration(video.duration);
    };

    const onLoadedMetadata = () => {
      onDurationChange();
      if (resumed) return;
      resumed = true;
      const saved = getProgress(animeId);
      if (!saved || saved.episodeId !== episodeId) return;
      const duration = video.duration;
      // Skip resume for finished episodes (rewatch from the start) or when
      // the saved spot is within the intro.
      if (!Number.isFinite(duration) || duration <= 0) return;
      if (saved.position <= 5 || saved.position >= duration - 30) return;
      video.currentTime = saved.position;
      setResumeNotice(formatPlaybackTime(saved.position));
      noticeTimer = window.setTimeout(() => setResumeNotice(null), 4000);
    };

    const onPause = () => persist();
    const onEnded = () => persist(video.duration);
    const onPageHide = () => persist();
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') persist();
    };

    video.addEventListener('timeupdate', onTimeUpdate);
    video.addEventListener('pause', onPause);
    video.addEventListener('ended', onEnded);
    video.addEventListener('loadedmetadata', onLoadedMetadata);
    video.addEventListener('durationchange', onDurationChange);
    window.addEventListener('pagehide', onPageHide);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      if (noticeTimer) window.clearTimeout(noticeTimer);
      persist();
      video.removeEventListener('timeupdate', onTimeUpdate);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('ended', onEnded);
      video.removeEventListener('loadedmetadata', onLoadedMetadata);
      video.removeEventListener('durationchange', onDurationChange);
      window.removeEventListener('pagehide', onPageHide);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [animeId, episodeId]);

  // Resolve the actual video stream + available servers for the current episode
  const loadStream = useCallback(async (providerOverride?: string) => {
    if (!animeId) {
      setError('Invalid episode URL: missing anime ID.');
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      setError('');
      setQualities([]);
      setSelectedQuality(-1);

      const providerToUse = providerOverride ?? activeProvider;
      const [streamRes, serversRes] = await Promise.allSettled([
        anirakuService.getStream(animeId, episodeNumber, lang, providerToUse || undefined),
        anirakuService.getServers(animeId, episodeNumber, lang),
      ]);

      if (serversRes.status === 'fulfilled') {
        setServers(serversRes.value);
      }

      if (streamRes.status === 'rejected') {
        // If primary getStream failed, try falling back to the first available server's pre-resolved sources
        if (serversRes.status === 'fulfilled') {
          const fallback = serversRes.value.find(s => s.sources && s.sources.length > 0);
          if (fallback && fallback.sources) {
            setStream({
              headers: fallback.headers || {},
              sources: fallback.sources,
              download: '',
              subtitles: fallback.subtitles,
            });
            setActiveProvider(fallback.provider || '');
            recordHistory();
            return;
          }
        }
        throw streamRes.reason;
      }

      const data = streamRes.value;
      if (!data.sources.length) throw new Error('No playable sources returned');
      setStream(data);
      recordHistory();
    } catch (err) {
      console.error('[Watch] Stream failed:', err);
      setStream(null);
      setError(err instanceof Error ? err.message : 'Unable to resolve stream. The streaming provider may be temporarily unavailable.');
    } finally {
      setLoading(false);
    }
  }, [animeId, episodeNumber, lang, activeProvider, recordHistory]);

  useEffect(() => {
    setActiveProvider('');
    loadStream('');
  }, [animeId, episodeNumber, lang]);

  // Attach HLS to the video element when a new stream resolves
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !stream) return;

    let sourceIndex = 0;
    let networkRetries = 0;
    let mediaRetries = 0;

    const attachSource = (idx: number) => {
      hlsRef.current?.destroy();
      hlsRef.current = null;

      const source = stream.sources[idx];
      if (!source || !source.url) {
        setError('Playback failed: no playable video stream available.');
        return;
      }

      if (source.isM3U8 && Hls.isSupported()) {
        const hls = new Hls({ enableWorker: true });
        hls.loadSource(source.url);
        hls.attachMedia(video);
        hls.on(Hls.Events.MANIFEST_PARSED, (_evt, data) => {
          const levels: QualityOption[] = (data.levels || [])
            .map((lvl, index) => ({
              index,
              height: lvl.height || 0,
              label: lvl.height ? `${lvl.height}p` : `Level ${index + 1}`,
            }))
            .sort((a, b) => b.height - a.height);
          setQualities(levels);
          setSelectedQuality(-1);
        });
        const handleHlsSubTracks = () => {
          const rawTracks = hls.subtitleTracks || [];
          if (rawTracks.length === 0) {
            setHlsSubTracks([]);
            return;
          }
          const mapped: HlsSubOption[] = rawTracks.map((t, index) => ({
            index,
            label: t.name || t.lang || `Track ${index + 1}`,
            lang: t.lang || 'en',
          }));
          setHlsSubTracks(mapped);
          const best = pickDefaultSubtitleIndex(mapped);
          setActiveHlsSub(best);
          hls.subtitleTrack = best;
          hls.subtitleDisplay = best >= 0;
        };
        hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, handleHlsSubTracks);
        hls.on(Hls.Events.ERROR, (_evt, data) => {
          if (!data.fatal) return;
          console.error('[Watch] HLS fatal error:', data.type, data.details, data);
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRetries < 1) {
            networkRetries++;
            hls.startLoad();
            return;
          }
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetries < 1) {
            mediaRetries++;
            hls.recoverMediaError();
            return;
          }
          if (sourceIndex + 1 < stream.sources.length) {
            sourceIndex++;
            networkRetries = 0;
            mediaRetries = 0;
            attachSource(sourceIndex);
            return;
          }
          hls.destroy();
          hlsRef.current = null;
          setError(`Stream playback failed (${data.details}). Try retrying, switching servers, or toggling Sub/Dub.`);
        });
        hlsRef.current = hls;
      } else {
        video.src = source.url;
      }
    };

    attachSource(0);

    return () => {
      setHlsSubTracks([]);
      setActiveHlsSub(-1);
      hlsRef.current?.destroy();
      hlsRef.current = null;
    };
  }, [stream]);

  // Caption files 403 without the Referer header the stream provider sets, and
  // browsers cannot attach it to a cross-origin <track> request. Route external
  // caption URLs through a proxy that forwards the stream's headers upstream —
  // ours when a backend is configured, otherwise Aniraku's own public proxy.
  // URLs already pointing to Aniraku's proxy already answer with CORS *.
  const subtitleUrl = useCallback((raw: string): string => {
    const resolved = raw.startsWith('/') ? new URL(raw, ANIRAKU_PROXY_BASE).toString() : raw;
    if (resolved.startsWith(`${ANIRAKU_PROXY_BASE}/api/v1/proxy`)) {
      return resolved;
    }
    const params = new URLSearchParams({ url: resolved });
    if (stream?.headers && Object.keys(stream.headers).length > 0) {
      params.set('headers', JSON.stringify(stream.headers));
    }
    try {
      if (API_CONFIG.aniraku) return `${API_CONFIG.aniraku}/proxy?${params.toString()}`;
      return `${ANIRAKU_PROXY_BASE}/api/v1/proxy?${params.toString()}`;
    } catch {
      return resolved;
    }
  }, [stream?.headers]);

  const loadConvertedSubtitle = useCallback(async (idx: number) => {
    const subs = stream?.subtitles || [];
    const target = subs[idx];
    if (!target?.url || subBlobUrlsRef.current[idx]) return;

    subAbortRef.current?.abort();
    const controller = new AbortController();
    subAbortRef.current = controller;

    try {
      setSubLoading(true);
      const res = await fetch(subtitleUrl(target.url), { signal: controller.signal });
      if (!res.ok) throw new Error(`Subtitle fetch failed: ${res.status}`);
      const rawText = await res.text();
      const vtt = convertSubtitleToWebVTT(rawText);
      if (!vtt || controller.signal.aborted) return;

      const blobUrl = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt;charset=utf-8' }));
      subBlobUrlsRef.current[idx] = blobUrl;
      setConvertedSubs(prev => ({ ...prev, [idx]: blobUrl }));
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        console.warn('[Watch] Subtitle conversion failed:', err);
      }
    } finally {
      if (!controller.signal.aborted) setSubLoading(false);
    }
  }, [stream?.subtitles, subtitleUrl]);

  // Reset & convert the default subtitle track whenever a new stream resolves
  useEffect(() => {
    const revokeBlobs = () => {
      Object.keys(subBlobUrlsRef.current).forEach(key => {
        URL.revokeObjectURL(subBlobUrlsRef.current[Number(key)]);
      });
      subBlobUrlsRef.current = {};
    };

    subAbortRef.current?.abort();
    revokeBlobs();
    setConvertedSubs({});

    const subs = stream?.subtitles || [];
    const defaultIdx = pickDefaultSubtitleIndex(subs);
    setActiveSubIndex(defaultIdx);

    if (defaultIdx >= 0) {
      loadConvertedSubtitle(defaultIdx);
    }

    return () => {
      subAbortRef.current?.abort();
      revokeBlobs();
    };
  }, [stream, loadConvertedSubtitle]);

  // Explicitly activate the selected converted <track> on the <video> element
  useEffect(() => {
    const video = videoRef.current;
    if (!video || hlsSubTracks.length > 0) return;

    const syncModes = () => {
      const trackEls = video.querySelectorAll('track[data-sub-index]');
      trackEls.forEach(el => {
        const trackEl = el as HTMLTrackElement;
        const idx = Number(trackEl.getAttribute('data-sub-index'));
        if (trackEl.track) {
          trackEl.track.mode = idx === activeSubIndex ? 'showing' : 'disabled';
        }
      });
    };

    syncModes();
    const timer = window.setTimeout(syncModes, 120);
    const textTracks = video.textTracks;
    textTracks?.addEventListener?.('addtrack', syncModes);
    return () => {
      window.clearTimeout(timer);
      textTracks?.removeEventListener?.('addtrack', syncModes);
    };
  }, [convertedSubs, activeSubIndex, hlsSubTracks.length]);

  const handleSubtitleSelect = (idx: number) => {
    if (hlsSubTracks.length > 0 && hlsRef.current) {
      setActiveHlsSub(idx);
      hlsRef.current.subtitleTrack = idx;
      hlsRef.current.subtitleDisplay = idx >= 0;
      return;
    }
    setActiveSubIndex(idx);
    if (idx >= 0) {
      loadConvertedSubtitle(idx);
    }
  };

  const handleQualityChange = (levelIndex: number) => {
    setSelectedQuality(levelIndex);
    if (hlsRef.current) {
      hlsRef.current.currentLevel = levelIndex;
    }
  };

  const handleServerSwitch = (server: EpisodeServer) => {
    const providerKey = server.provider || server.name;
    setActiveProvider(providerKey);
    if (server.sources && server.sources.length > 0) {
      setError('');
      setQualities([]);
      setSelectedQuality(-1);
      setStream(prev => ({
        headers: server.headers || {},
        sources: server.sources,
        download: '',
        subtitles: server.subtitles,
        // Same episode, different provider — keep the skip timings already resolved.
        intro: prev?.intro,
        outro: prev?.outro,
      }));
      recordHistory();
    } else if (server.provider) {
      loadStream(server.provider);
    }
  };

  const episodes = anime?.episodes || [];
  const currentIndex = useMemo(
    () => episodes.findIndex(e => e.id === episodeId || e.number === episodeNumber),
    [episodes, episodeId, episodeNumber]
  );
  const prevEpisode = currentIndex > 0 ? episodes[currentIndex - 1] : null;
  const nextEpisode = currentIndex >= 0 && currentIndex < episodes.length - 1 ? episodes[currentIndex + 1] : null;
  const currentEp = currentIndex >= 0 ? episodes[currentIndex] : episodes.find(e => e.id === episodeId);

  const goToEpisode = useCallback((ep: { id: string }) => {
    setShowSidebar(false);
    setEpisodeQuery('');
    navigate(`/watch/${encodeURIComponent(ep.id)}?animeId=${animeId}`);
  }, [animeId, navigate]);

  const closeSidebar = useCallback(() => {
    setShowSidebar(false);
    setEpisodeQuery('');
  }, []);

  // Reset per-episode overlays/countdown when the route switches episodes.
  useEffect(() => {
    setAutoNextCountdown(null);
    setResumeNotice(null);
    setSkipPrompt(null);
    setAniSkip({});
    setVideoDuration(0);
    setEpisodeQuery('');
  }, [animeId, episodeId]);

  // Aniraku's stream payload carries no intro/outro ranges (verified live), so
  // resolve skip times from AniSkip once the video's length is known.
  const episodeLength = Math.round(videoDuration);
  useEffect(() => {
    if (!anime?.malId || !episodeNumber || episodeLength <= 0) return;
    const controller = new AbortController();
    let active = true;
    fetchSkipTimes(anime.malId, episodeNumber, episodeLength, controller.signal)
      .then(times => { if (active) setAniSkip(times); })
      .catch(err => {
        if (active && err?.name !== 'AbortError') setAniSkip({});
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [anime?.malId, episodeNumber, episodeLength]);

  // Auto-advance: when the video ends and Auto Next is on, start a short
  // cancelable countdown to the next episode instead of stopping dead.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const handleEnded = () => {
      if (!autoNext || !nextEpisode) return;
      setAutoNextCountdown(AUTO_NEXT_SECONDS);
    };
    video.addEventListener('ended', handleEnded);
    return () => video.removeEventListener('ended', handleEnded);
  }, [autoNext, nextEpisode]);

  useEffect(() => {
    if (autoNextCountdown === null) return;
    if (!autoNext || !nextEpisode) {
      setAutoNextCountdown(null);
      return;
    }
    if (autoNextCountdown <= 0) {
      setAutoNextCountdown(null);
      goToEpisode(nextEpisode);
      return;
    }
    const timer = window.setTimeout(() => {
      setAutoNextCountdown(current => (current === null ? null : current - 1));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [autoNextCountdown, autoNext, nextEpisode, goToEpisode]);

  const toggleAutoNext = () => {
    const next = !autoNext;
    setAutoNext(next);
    setAutoNextPreference(next);
    if (!next) setAutoNextCountdown(null);
  };

  // Skip ranges: prefer whatever the stream provider supplied, otherwise use
  // the AniSkip timings resolved above.
  const skipRanges = useMemo(
    () => ({
      intro: stream?.intro ?? aniSkip.intro,
      outro: stream?.outro ?? aniSkip.outro,
    }),
    [stream?.intro, stream?.outro, aniSkip]
  );

  // Offer a clickable "Skip Intro/Outro" prompt while playback is inside a
  // known range. The user decides — nothing seeks by itself.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (loading || (!skipRanges.intro && !skipRanges.outro)) {
      setSkipPrompt(null);
      return;
    }
    const update = () => {
      setSkipPrompt(video.ended ? null : getActiveSkipRange(video.currentTime, skipRanges));
    };
    update();
    video.addEventListener('timeupdate', update);
    video.addEventListener('seeking', update);
    video.addEventListener('seeked', update);
    video.addEventListener('ended', update);
    return () => {
      video.removeEventListener('timeupdate', update);
      video.removeEventListener('seeking', update);
      video.removeEventListener('seeked', update);
      video.removeEventListener('ended', update);
    };
  }, [loading, skipRanges, episodeId]);

  const skipRange = (kind: 'intro' | 'outro') => {
    const video = videoRef.current;
    const range = kind === 'intro' ? skipRanges.intro : skipRanges.outro;
    if (!video || !range) return;
    video.currentTime = range.end;
    setSkipPrompt(null);
  };

  // Keyboard shortcuts for desktop playback control
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      // Space on a focused control should activate it, not toggle playback.
      if (e.key === ' ' && target?.closest?.('button, a[href], [role="button"], summary')) return;
      if (showSidebar) return;
      const video = videoRef.current;
      if (!video) return;

      switch (e.key.toLowerCase()) {
        case ' ':
        case 'k':
          e.preventDefault();
          if (video.paused) video.play().catch(() => {});
          else video.pause();
          break;
        case 'arrowleft':
        case 'j':
          e.preventDefault();
          video.currentTime = getSeekTarget(video.currentTime, -10, video.duration);
          break;
        case 'arrowright':
        case 'l':
          e.preventDefault();
          video.currentTime = getSeekTarget(video.currentTime, 10, video.duration);
          break;
        case 'm':
          video.muted = !video.muted;
          break;
        case 'f':
          e.preventDefault();
          if (!document.fullscreenElement) {
            (playerContainerRef.current || video).requestFullscreen?.().catch(() => {});
          } else {
            document.exitFullscreen?.().catch(() => {});
          }
          break;
        case 'n':
          if (e.shiftKey && nextEpisode) goToEpisode(nextEpisode);
          break;
        case 'p':
          if (e.shiftKey && prevEpisode) goToEpisode(prevEpisode);
          break;
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [nextEpisode, prevEpisode, goToEpisode, showSidebar]);

  const episodeRanges = useMemo(() => {
    if (episodes.length <= EPISODES_PER_PAGE) return [];
    const ranges: Array<{ label: string; start: number; end: number }> = [];
    for (let i = 0; i < episodes.length; i += EPISODES_PER_PAGE) {
      const slice = episodes.slice(i, i + EPISODES_PER_PAGE);
      ranges.push({
        label: `${slice[0].number}–${slice[slice.length - 1].number}`,
        start: i,
        end: i + EPISODES_PER_PAGE,
      });
    }
    return ranges;
  }, [episodes]);

  const visibleEpisodes = useMemo(() => {
    if (episodeRanges.length === 0) return episodes;
    const range = episodeRanges[epRangeIndex] || episodeRanges[0];
    return episodes.slice(range.start, range.end);
  }, [episodes, episodeRanges, epRangeIndex]);

  const activeRange = episodeRanges[Math.min(epRangeIndex, Math.max(0, episodeRanges.length - 1))];
  const currentRangeIdx = currentIndex >= 0 && episodeRanges.length > 0
    ? Math.floor(currentIndex / EPISODES_PER_PAGE)
    : -1;
  const currentOutsideView = currentRangeIdx >= 0 && currentRangeIdx !== epRangeIndex;

  // Drawer search spans all episodes (number or title); empty query shows the selected range.
  const drawerMatches = useMemo(() => {
    const q = episodeQuery.trim().toLowerCase();
    if (!q) return visibleEpisodes;
    const numMatch = q.match(/^(?:ep\.?\s*)?(\d+)$/i);
    if (numMatch) {
      const num = parseInt(numMatch[1], 10);
      const exact = episodes.find(e => e.number === num);
      if (exact) return [exact];
    }
    return episodes.filter(ep => {
      const title = (ep.title || '').toLowerCase();
      return title.includes(q) || String(ep.number).includes(q);
    });
  }, [episodeQuery, episodes, visibleEpisodes]);

  // Drawer: lock body scroll and close on Escape.
  useEffect(() => {
    if (!showSidebar) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeSidebar();
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [showSidebar, closeSidebar]);

  const titleText = typeof anime?.title === 'string' ? anime.title : anime?.title?.english || anime?.title?.romaji || 'Anime';

  return (
    <div className={`px-3 sm:px-6 lg:px-8 pt-2 pb-28 md:pb-14 mx-auto space-y-5 sm:space-y-6 transition-all ${theaterWide ? 'max-w-full' : 'max-w-6xl'}`}>
      {/* Top Cinema Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <button
            onClick={() => (animeId ? navigate(`/info/${animeId}`) : navigate(-1))}
            aria-label="Back to anime details"
            className="p-2.5 sm:p-3 bg-white/5 hover:bg-primary/20 rounded-xl sm:rounded-2xl border border-white/10 transition-all shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70"
          >
            <span className="material-symbols-outlined text-white !text-xl" aria-hidden="true">arrow_back</span>
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              {animeId ? (
                <Link to={`/info/${animeId}`} className="text-xs sm:text-sm font-black text-slate-400 hover:text-primary transition-colors truncate">
                  {titleText}
                </Link>
              ) : (
                <span className="text-xs sm:text-sm font-black text-slate-400 truncate">{titleText}</span>
              )}
              <span className="px-2 py-0.5 rounded-md bg-primary/20 text-primary text-[10px] font-black uppercase tracking-wider shrink-0">
                EP {currentEp?.number || episodeNumber}
              </span>
            </div>
            <h1 className="text-sm sm:text-lg font-black text-white tracking-tight truncate">
              {currentEp?.title || `Episode ${episodeNumber}`}
            </h1>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setTheaterWide(w => !w)}
            title={theaterWide ? 'Standard width' : 'Theater wide'}
            aria-pressed={theaterWide}
            className="hidden lg:flex items-center gap-1.5 px-3.5 py-2.5 bg-white/5 hover:bg-white/10 rounded-xl border border-white/10 text-slate-300 hover:text-white text-[10px] font-black uppercase tracking-widest transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70"
          >
            <span className="material-symbols-outlined !text-lg" aria-hidden="true">{theaterWide ? 'close_fullscreen' : 'aspect_ratio'}</span>
            {theaterWide ? 'Standard' : 'Theater'}
          </button>
          <button
            type="button"
            onClick={() => setShowSidebar(true)}
            aria-haspopup="dialog"
            aria-expanded={showSidebar}
            className="flex items-center gap-1.5 px-3.5 py-2.5 bg-white/5 hover:bg-white/10 rounded-xl border border-white/10 text-white text-[10px] font-black uppercase tracking-widest transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70"
          >
            <span className="material-symbols-outlined !text-lg" aria-hidden="true">grid_view</span>
            <span className="hidden sm:inline">Episodes</span>
          </button>
        </div>
      </div>

      {/* Video Player Stage — native controls inside the site's purple/dark theme */}
      <div
        ref={playerContainerRef}
        className="player-stage player-touch relative w-full aspect-video max-h-[75vh] bg-[#07030d] rounded-2xl md:rounded-3xl overflow-hidden border border-primary/20 shadow-[0_0_0_1px_rgba(168,85,247,0.12),0_25px_70px_-15px_rgba(0,0,0,0.9),0_0_60px_-18px_rgba(168,85,247,0.55)] flex items-center justify-center"
      >
        <video
          ref={videoRef}
          className="watch-video w-full h-full object-contain bg-transparent"
          controls
          preload="metadata"
          aria-label={currentEp?.title || `Episode ${episodeNumber}`}
          playsInline
          crossOrigin="anonymous"
          controlsList="nodownload"
        >
          {hlsSubTracks.length === 0 &&
            Object.keys(convertedSubs).map(idxStr => {
              const idx = Number(idxStr);
              const blobUrl = convertedSubs[idx];
              const sub = stream?.subtitles?.[idx];
              if (!sub || !blobUrl) return null;
              return (
                <track
                  key={`${sub.url}-${idx}`}
                  data-sub-index={idx}
                  kind="captions"
                  src={blobUrl}
                  label={sub.label || sub.lang || `Track ${idx + 1}`}
                  srcLang={sub.lang || 'en'}
                  default={idx === activeSubIndex}
                />
              );
            })}
        </video>

        {loading && (
          <div role="status" className="absolute inset-0 bg-[#07030d]/90 backdrop-blur-md flex flex-col items-center justify-center p-6 text-center z-20">
            <div className="animate-spin rounded-full h-12 w-12 sm:h-16 sm:w-16 border-4 border-white/10 border-t-primary shadow-[0_0_50px_rgba(168,85,247,0.35)]" aria-hidden="true"></div>
            <p className="mt-5 text-[10px] sm:text-xs font-black uppercase tracking-[0.3em] text-slate-300 animate-pulse">
              Resolving Stream...
            </p>
            {slowLoading && (
              <p className="mt-2 text-[11px] text-slate-400 max-w-xs font-medium">
                Waking up the streaming server — cold starts can take 20–30 seconds.
              </p>
            )}
          </div>
        )}

        {!loading && error && (
          <div className="absolute inset-0 bg-[#07030d]/95 flex flex-col items-center justify-center p-6 text-center z-20">
            <div role="alert" className="flex flex-col items-center">
              <div className="size-16 sm:size-20 bg-red-500/10 rounded-full flex items-center justify-center mb-4 sm:mb-6 border border-red-500/20">
                <span className="material-symbols-outlined text-red-500 text-3xl sm:text-4xl" aria-hidden="true">sensors_off</span>
              </div>
              <h2 className="text-lg sm:text-2xl font-black text-white mb-2 uppercase tracking-tight">Playback Unavailable</h2>
              <p className="text-slate-400 max-w-md mx-auto mb-6 text-xs sm:text-sm leading-relaxed">
                {error}
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-3">
              <button
                type="button"
                onClick={() => loadStream()}
                className="bg-[#9333ea] text-white font-black px-6 sm:px-8 py-3 sm:py-3.5 rounded-2xl shadow-xl hover:bg-[#7e22ce] transition-all uppercase tracking-[0.2em] text-[10px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-[#07030d]"
              >
                Retry
              </button>
              <button
                type="button"
                onClick={() => setLang(l => (l === 'sub' ? 'dub' : 'sub'))}
                className="bg-white/5 hover:bg-white/10 text-white font-black px-6 sm:px-8 py-3 sm:py-3.5 rounded-2xl border border-white/10 uppercase tracking-[0.2em] text-[10px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70"
              >
                Try {lang === 'sub' ? 'DUB' : 'SUB'}
              </button>
            </div>
          </div>
        )}

        {resumeNotice && (
          <div className="absolute bottom-28 sm:bottom-16 left-3 z-20 glass-effect border border-primary/25 rounded-xl px-3 py-2 text-[11px] font-bold text-white flex items-center gap-1.5 pointer-events-none shadow-lg shadow-primary/10">
            <span className="material-symbols-outlined !text-sm text-primary" aria-hidden="true">history</span>
            Resuming from {resumeNotice}
          </div>
        )}

        {skipPrompt && (
          <button
            type="button"
            onClick={() => skipRange(skipPrompt)}
            className="absolute bottom-16 right-3 z-20 glass-effect border border-primary/30 rounded-xl min-h-11 sm:min-h-9 px-4 py-2.5 text-[11px] font-black uppercase tracking-widest text-white hover:border-primary/60 hover:text-primary transition-all flex items-center gap-1.5 animate-fade-in shadow-lg shadow-primary/20"
          >
            <span className="material-symbols-outlined !text-base text-primary" aria-hidden="true">fast_forward</span>
            Skip {skipPrompt === 'intro' ? 'Intro' : 'Outro'}
          </button>
        )}

        {autoNextCountdown !== null && nextEpisode && (
          <div className="absolute inset-0 z-30 bg-[#07030d]/90 backdrop-blur-md flex flex-col items-center justify-center gap-3 p-6 text-center">
            <span className="sr-only" role="status">
              Up next: Episode {nextEpisode.number}
              {nextEpisode.title ? `, ${nextEpisode.title}` : ''}. Starting in {AUTO_NEXT_SECONDS} seconds.
            </span>
            <p className="text-[10px] font-black uppercase tracking-[0.3em] text-primary">Up next</p>
            <h3 className="text-xl sm:text-2xl font-black text-white tracking-tight">
              Episode {nextEpisode.number}
            </h3>
            {nextEpisode.title && (
              <p className="text-xs sm:text-sm text-slate-300 font-bold max-w-md line-clamp-1">{nextEpisode.title}</p>
            )}
            <p className="text-[11px] font-black uppercase tracking-widest text-slate-400">
              Starting in {autoNextCountdown}s
            </p>
            <div className="flex flex-wrap items-center justify-center gap-3 mt-2">
              <button
                type="button"
                onClick={() => { setAutoNextCountdown(null); goToEpisode(nextEpisode); }}
                className="bg-[#9333ea] hover:bg-[#7e22ce] text-white font-black min-h-11 sm:min-h-9 px-6 py-3 rounded-2xl shadow-xl shadow-primary/30 transition-all active:scale-95 text-[10px] uppercase tracking-[0.2em] flex items-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-[#07030d]"
              >
                <span className="material-symbols-outlined !text-base" aria-hidden="true">play_arrow</span>
                Play now
              </button>
              <button
                type="button"
                onClick={() => setAutoNextCountdown(null)}
                className="bg-white/5 hover:bg-white/10 text-white font-black min-h-11 sm:min-h-9 px-6 py-3 rounded-2xl border border-primary/20 transition-all active:scale-95 text-[10px] uppercase tracking-[0.2em] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Player Control Strip */}
      <div className="player-touch bg-card-dark/80 border border-primary/10 rounded-2xl p-3.5 sm:p-4 flex flex-col gap-4 shadow-[0_10px_40px_-20px_rgba(168,85,247,0.35)]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Sub/Dub + Quality */}
          <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
            <div role="group" aria-label="Audio language" className="flex bg-white/5 rounded-xl border border-white/10 overflow-hidden">
              {(['sub', 'dub'] as const).map(l => (
                <button
                  key={l}
                  type="button"
                  onClick={() => {
                    setActiveProvider('');
                    setLang(l);
                  }}
                  aria-pressed={lang === l}
                  className={`inline-flex items-center justify-center min-h-11 sm:min-h-9 px-4 py-2 text-[10px] font-black uppercase tracking-[0.2em] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/90 ${
                    lang === l ? 'bg-[#9333ea] text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {l}
                </button>
              ))}
            </div>

            {qualities.length > 0 && (
              <div className="flex items-center gap-1.5 bg-white/5 rounded-xl border border-white/10 px-2.5 min-h-11 sm:min-h-9">
                <span className="material-symbols-outlined !text-sm text-primary" aria-hidden="true">hd</span>
                <select
                  aria-label="Stream quality"
                  value={selectedQuality}
                  onChange={(e) => handleQualityChange(Number(e.target.value))}
                  className="self-stretch bg-transparent text-white text-[11px] font-black uppercase tracking-wider cursor-pointer py-1 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70"
                >
                  <option value={-1} className="bg-card-dark text-white">Auto</option>
                  {qualities.map(q => (
                    <option key={q.index} value={q.index} className="bg-card-dark text-white">
                      {q.label}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {(hlsSubTracks.length > 0 || (stream?.subtitles?.length || 0) > 0) && (
              <div className="flex items-center gap-1.5 bg-white/5 rounded-xl border border-white/10 px-2.5 min-h-11 sm:min-h-9 max-w-[220px]">
                <span className={`material-symbols-outlined !text-sm text-primary ${subLoading ? 'animate-pulse' : ''}`} aria-hidden="true">
                  closed_caption
                </span>
                <select
                  aria-label="Captions"
                  value={hlsSubTracks.length > 0 ? activeHlsSub : activeSubIndex}
                  onChange={(e) => handleSubtitleSelect(Number(e.target.value))}
                  className="self-stretch bg-transparent text-white text-[11px] font-black tracking-wide cursor-pointer truncate max-w-[165px] py-1 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70"
                >
                  <option value={-1} className="bg-card-dark text-white">Captions Off</option>
                  {hlsSubTracks.length > 0
                    ? hlsSubTracks.map(t => (
                        <option key={t.index} value={t.index} className="bg-card-dark text-white">
                          {t.label}
                        </option>
                      ))
                    : stream?.subtitles?.map((sub, i) => (
                        <option key={`${sub.url}-${i}`} value={i} className="bg-card-dark text-white">
                          {sub.label || sub.lang || `Track ${i + 1}`}
                        </option>
                      ))}
                </select>
              </div>
            )}

            {stream?.download && (
              <a
                href={stream.download}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1.5 min-h-11 sm:min-h-9 px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 hover:text-white text-[10px] font-black uppercase tracking-widest transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70"
              >
                <span className="material-symbols-outlined !text-sm" aria-hidden="true">download</span>
                Download
              </a>
            )}
          </div>

          {/* Prev / Next Episode + Auto Next */}
          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto justify-end">
            <button
              type="button"
              onClick={toggleAutoNext}
              aria-pressed={autoNext}
              title="Automatically continue to the next episode when this one finishes"
              className={`flex items-center gap-1.5 min-h-11 sm:min-h-9 px-3.5 py-2 rounded-xl border text-[10px] font-black uppercase tracking-widest transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70 ${
                autoNext
                  ? 'bg-primary/20 border-primary/40 text-white'
                  : 'bg-white/5 border-white/10 text-slate-400 hover:text-white hover:bg-white/10'
              }`}
            >
              <span className={`material-symbols-outlined !text-base ${autoNext ? 'text-primary' : ''}`} aria-hidden="true">
                playlist_play
              </span>
              Auto Next {autoNext ? 'On' : 'Off'}
            </button>
            <button
              type="button"
              onClick={() => prevEpisode && goToEpisode(prevEpisode)}
              disabled={!prevEpisode}
              className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 min-h-11 sm:min-h-9 px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 disabled:opacity-35 disabled:pointer-events-none border border-white/10 text-white text-[10px] font-black uppercase tracking-widest transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70"
            >
              <span className="material-symbols-outlined !text-base" aria-hidden="true">skip_previous</span>
              Prev
            </button>
            <button
              type="button"
              onClick={() => nextEpisode && goToEpisode(nextEpisode)}
              disabled={!nextEpisode}
              className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 min-h-11 sm:min-h-9 px-4 py-2 rounded-xl bg-primary/20 hover:bg-[#9333ea] border border-primary/40 hover:border-[#9333ea] disabled:opacity-35 disabled:pointer-events-none text-white text-[10px] font-black uppercase tracking-widest transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
            >
              Next
              <span className="material-symbols-outlined !text-base" aria-hidden="true">skip_next</span>
            </button>
          </div>
        </div>

        {/* Server Switcher */}
        {servers.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-white/5">
            <span className="text-[10px] font-black uppercase tracking-widest text-slate-400 mr-1 flex items-center gap-1">
              <span className="material-symbols-outlined !text-sm text-primary" aria-hidden="true">dns</span>
              Servers:
            </span>
            {servers.map(srv => {
              const key = srv.provider || srv.name;
              const isSelected = activeProvider ? activeProvider === key : servers[0] === srv;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => handleServerSwitch(srv)}
                  aria-pressed={isSelected}
                  className={`min-h-11 sm:min-h-9 px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider border transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70 ${
                    isSelected
                      ? 'bg-primary/20 border-primary text-primary'
                      : 'bg-white/5 border-white/10 text-slate-400 hover:text-white hover:bg-white/10'
                  }`}
                >
                  {srv.name}
                </button>
              );
            })}
          </div>
        )}

        {/* Desktop Keyboard Shortcuts */}
        <div className="hidden md:flex flex-wrap items-center gap-4 pt-2 border-t border-white/5 text-[10px] text-slate-400 font-bold uppercase tracking-wider">
          <span><kbd className="px-1.5 py-0.5 bg-white/5 rounded border border-white/10 text-slate-300">Space</kbd> Play/Pause</span>
          <span><kbd className="px-1.5 py-0.5 bg-white/5 rounded border border-white/10 text-slate-300">← / →</kbd> ±10s</span>
          <span><kbd className="px-1.5 py-0.5 bg-white/5 rounded border border-white/10 text-slate-300">F</kbd> Fullscreen</span>
          <span><kbd className="px-1.5 py-0.5 bg-white/5 rounded border border-white/10 text-slate-300">M</kbd> Mute</span>
          <span><kbd className="px-1.5 py-0.5 bg-white/5 rounded border border-white/10 text-slate-300">Shift+N/P</kbd> Next/Prev EP</span>
        </div>
      </div>

      {/* Inline Episode Selector */}
      {episodes.length > 0 && (
        <section className="bg-card-dark/50 border border-primary/10 rounded-2xl p-4 sm:p-6 space-y-4 shadow-[0_10px_40px_-20px_rgba(168,85,247,0.25)]">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="material-symbols-outlined !text-xl text-primary shrink-0" aria-hidden="true">video_library</span>
              <div className="min-w-0">
                <h2 className="text-base sm:text-lg font-black text-white uppercase tracking-tight leading-tight">
                  Episodes <span className="text-slate-500 text-xs ml-1">({episodes.length})</span>
                </h2>
                <p className="text-[10px] font-bold uppercase tracking-widest text-slate-500 mt-0.5 truncate">
                  {activeRange
                    ? `Showing ${activeRange.label} · EP ${currentEp?.number ?? episodeNumber} of ${episodes.length}`
                    : `EP ${currentEp?.number ?? episodeNumber} of ${episodes.length}`}
                </p>
              </div>
            </div>
            {currentOutsideView && (
              <button
                type="button"
                onClick={() => setEpRangeIndex(currentRangeIdx)}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-primary/15 hover:bg-primary/25 border border-primary/40 text-primary hover:text-white text-[10px] font-black uppercase tracking-widest transition-all active:scale-95"
              >
                <span className="material-symbols-outlined !text-sm" aria-hidden="true">my_location</span>
                Jump to EP {episodeNumber}
              </button>
            )}
          </div>

          {episodeRanges.length > 1 && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setEpRangeIndex(i => Math.max(0, i - 1))}
                disabled={epRangeIndex <= 0}
                aria-label="Previous episode range"
                className="size-9 flex items-center justify-center rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-white disabled:opacity-30 disabled:pointer-events-none transition-all shrink-0"
              >
                <span className="material-symbols-outlined !text-lg">chevron_left</span>
              </button>
              <div className="relative flex-1 sm:flex-none sm:w-64">
                <select
                  aria-label="Episode range"
                  value={Math.min(epRangeIndex, episodeRanges.length - 1)}
                  onChange={(e) => setEpRangeIndex(Number(e.target.value))}
                  className="w-full appearance-none bg-white/5 hover:bg-white/10 border border-white/10 focus:border-primary/60 rounded-xl pl-3 pr-9 py-2 text-[11px] font-black uppercase tracking-wider text-white outline-none cursor-pointer transition-colors"
                >
                  {episodeRanges.map((range, idx) => (
                    <option key={range.label} value={idx} className="bg-card-dark text-white">
                      Episodes {range.label}
                    </option>
                  ))}
                </select>
                <span className="material-symbols-outlined !text-lg absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" aria-hidden="true">expand_more</span>
              </div>
              <button
                type="button"
                onClick={() => setEpRangeIndex(i => Math.min(episodeRanges.length - 1, i + 1))}
                disabled={epRangeIndex >= episodeRanges.length - 1}
                aria-label="Next episode range"
                className="size-9 flex items-center justify-center rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-white disabled:opacity-30 disabled:pointer-events-none transition-all shrink-0"
              >
                <span className="material-symbols-outlined !text-lg">chevron_right</span>
              </button>
              <span className="text-[10px] font-bold uppercase tracking-widest text-slate-500 ml-1 whitespace-nowrap">
                {Math.min(epRangeIndex, episodeRanges.length - 1) + 1} / {episodeRanges.length}
              </span>
            </div>
          )}

          <div className="grid grid-cols-3 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-8 gap-2 sm:gap-2.5">
            {visibleEpisodes.map(ep => {
              const isCurrent = ep.id === episodeId || ep.number === episodeNumber;
              const isWatched = watchHistory.includes(ep.id);
              const subtitle = episodeSubtitle(ep);
              return (
                <button
                  type="button"
                  key={ep.id}
                  onClick={() => goToEpisode(ep)}
                  aria-current={isCurrent ? 'true' : undefined}
                  aria-label={`Episode ${ep.number}${subtitle ? `: ${subtitle}` : ''}${isCurrent ? ' (now playing)' : isWatched ? ' (watched)' : ''}`}
                  title={subtitle ? `EP ${ep.number} — ${subtitle}` : `Episode ${ep.number}`}
                  className={`group relative text-left rounded-xl border px-2.5 sm:px-3 py-2.5 min-h-[54px] flex items-center gap-1.5 transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70 ${
                    isCurrent
                      ? 'bg-gradient-to-br from-primary via-primary to-fuchsia-600 border-primary/60 text-white shadow-lg shadow-primary/30 ring-1 ring-white/25'
                      : isWatched
                      ? 'bg-primary/[0.08] border-primary/25 text-slate-200 hover:bg-primary/15 hover:border-primary/50'
                      : 'bg-white/[0.04] border-white/[0.07] text-slate-300 hover:bg-white/[0.09] hover:border-white/20 hover:text-white'
                  }`}
                >
                  <div className="flex flex-col min-w-0 flex-1">
                    <span className={`text-[11px] sm:text-xs font-black uppercase tracking-wider leading-tight ${
                      isCurrent ? 'text-white' : isWatched ? 'text-primary' : 'text-slate-200 group-hover:text-white'
                    }`}>
                      EP {ep.number}
                    </span>
                    {subtitle && (
                      <span className={`text-[10px] font-medium truncate leading-tight mt-1 ${
                        isCurrent ? 'text-white/80' : 'text-slate-500 group-hover:text-slate-300'
                      }`}>
                        {subtitle}
                      </span>
                    )}
                  </div>
                  {isCurrent ? (
                    <span className="material-symbols-outlined !text-base text-white shrink-0" aria-hidden="true">graphic_eq</span>
                  ) : isWatched ? (
                    <span className="material-symbols-outlined !text-base text-primary shrink-0" aria-hidden="true">check_circle</span>
                  ) : (
                    <span className="material-symbols-outlined !text-base text-slate-400 opacity-0 group-hover:opacity-100 transition-opacity shrink-0" aria-hidden="true">play_arrow</span>
                  )}
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Slide-over Episode Drawer */}
      <div
        className={`fixed inset-0 z-[190] bg-[#07030d]/80 backdrop-blur-sm transition-opacity duration-300 ${
          showSidebar ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
        onClick={closeSidebar}
        aria-hidden="true"
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Episodes"
        inert={!showSidebar}
        className={`fixed right-0 top-0 h-full w-full sm:w-[400px] z-[200] bg-background-dark/98 backdrop-blur-3xl border-l border-primary/20 transition-transform duration-500 p-5 sm:p-7 flex flex-col shadow-[-40px_0_100px_rgba(0,0,0,0.8),-12px_0_50px_-20px_rgba(168,85,247,0.35)] ${showSidebar ? 'translate-x-0' : 'translate-x-full'}`}
      >
        <div className="flex items-center justify-between gap-3 mb-4">
          <div className="min-w-0">
            <h3 className="text-xl font-black text-white tracking-tighter uppercase">Episodes</h3>
            <p className="text-[10px] font-bold uppercase tracking-widest text-slate-500 mt-0.5 truncate">
              {episodeQuery.trim()
                ? `${drawerMatches.length} match${drawerMatches.length === 1 ? '' : 'es'}`
                : activeRange
                ? `Showing ${activeRange.label} · ${episodes.length} total`
                : `${episodes.length} episode${episodes.length === 1 ? '' : 's'}`}
            </p>
          </div>
          <button
            type="button"
            onClick={closeSidebar}
            aria-label="Close episodes"
            className="size-10 flex items-center justify-center bg-white/5 rounded-xl border border-white/10 text-slate-400 hover:text-white hover:bg-white/10 transition-all shrink-0"
          >
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>

        <div className="relative mb-3">
          <span className="material-symbols-outlined !text-lg absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none" aria-hidden="true">search</span>
          <input
            type="text"
            inputMode="search"
            value={episodeQuery}
            onChange={(e) => setEpisodeQuery(e.target.value)}
            placeholder="Search episode number or title…"
            aria-label="Search episodes"
            className="glass-input w-full bg-white/5 border border-white/10 rounded-xl pl-10 pr-9 py-2.5 text-xs font-bold text-white placeholder:text-slate-500 placeholder:font-medium outline-none"
          />
          {episodeQuery && (
            <button
              type="button"
              onClick={() => setEpisodeQuery('')}
              aria-label="Clear episode search"
              className="absolute right-2 top-1/2 -translate-y-1/2 size-8 flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-all"
            >
              <span className="material-symbols-outlined !text-base">close</span>
            </button>
          )}
        </div>

        {episodeRanges.length > 1 && !episodeQuery.trim() && (
          <div className="flex items-center gap-2 mb-3">
            <button
              type="button"
              onClick={() => setEpRangeIndex(i => Math.max(0, i - 1))}
              disabled={epRangeIndex <= 0}
              aria-label="Previous episode range"
              className="size-9 flex items-center justify-center rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-white disabled:opacity-30 disabled:pointer-events-none transition-all shrink-0"
            >
              <span className="material-symbols-outlined !text-lg">chevron_left</span>
            </button>
            <div className="relative flex-1">
              <select
                aria-label="Episode range"
                value={Math.min(epRangeIndex, episodeRanges.length - 1)}
                onChange={(e) => setEpRangeIndex(Number(e.target.value))}
                className="w-full appearance-none bg-white/5 hover:bg-white/10 border border-white/10 focus:border-primary/60 rounded-xl pl-3 pr-9 py-2 text-[11px] font-black uppercase tracking-wider text-white outline-none cursor-pointer"
              >
                {episodeRanges.map((range, idx) => (
                  <option key={range.label} value={idx} className="bg-card-dark text-white">
                    Episodes {range.label}
                  </option>
                ))}
              </select>
              <span className="material-symbols-outlined !text-lg absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" aria-hidden="true">expand_more</span>
            </div>
            <button
              type="button"
              onClick={() => setEpRangeIndex(i => Math.min(episodeRanges.length - 1, i + 1))}
              disabled={epRangeIndex >= episodeRanges.length - 1}
              aria-label="Next episode range"
              className="size-9 flex items-center justify-center rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-white disabled:opacity-30 disabled:pointer-events-none transition-all shrink-0"
            >
              <span className="material-symbols-outlined !text-lg">chevron_right</span>
            </button>
          </div>
        )}

        <div className="flex-1 overflow-y-auto hide-scrollbar space-y-2 -mx-1 px-1 pb-2">
          {drawerMatches.slice(0, 80).map(ep => {
            const isCurrent = ep.id === episodeId || ep.number === episodeNumber;
            const isWatched = watchHistory.includes(ep.id);
            const subtitle = episodeSubtitle(ep);
            return (
              <button
                type="button"
                key={ep.id}
                onClick={() => goToEpisode(ep)}
                aria-current={isCurrent ? 'true' : undefined}
                className={`group w-full flex items-center gap-3.5 p-3.5 rounded-2xl transition-all border text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70 ${
                  isCurrent
                    ? 'bg-gradient-to-r from-primary to-fuchsia-600 border-primary/60 text-white shadow-xl shadow-primary/25'
                    : isWatched
                    ? 'bg-primary/[0.08] border-primary/25 text-slate-200 hover:bg-primary/15 hover:border-primary/45'
                    : 'bg-white/[0.04] border-white/[0.06] text-slate-300 hover:bg-white/[0.09] hover:border-white/20 hover:text-white'
                }`}
              >
                <div className={`size-9 rounded-xl flex items-center justify-center text-[11px] font-black shrink-0 ${
                  isCurrent ? 'bg-white/20 text-white' : isWatched ? 'bg-primary/20 text-primary' : 'bg-white/10 text-slate-300'
                }`}>
                  {ep.number}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="font-black text-xs truncate">{subtitle || `Episode ${ep.number}`}</p>
                  <p className={`text-[10px] font-bold uppercase tracking-widest mt-0.5 ${
                    isCurrent ? 'text-white/80' : isWatched ? 'text-primary/80' : 'text-slate-500'
                  }`}>
                    {isCurrent ? 'Now playing' : isWatched ? 'Watched' : 'Not watched'}
                  </p>
                </div>
                {isCurrent ? (
                  <span className="material-symbols-outlined !text-base text-white shrink-0" aria-hidden="true">graphic_eq</span>
                ) : isWatched ? (
                  <span className="material-symbols-outlined !text-base text-primary shrink-0" aria-hidden="true">check_circle</span>
                ) : (
                  <span className="material-symbols-outlined !text-base text-slate-500 group-hover:text-white transition-colors shrink-0" aria-hidden="true">play_arrow</span>
                )}
              </button>
            );
          })}
          {episodeQuery.trim() && drawerMatches.length > 80 && (
            <p className="text-[10px] font-bold uppercase tracking-widest text-slate-500 text-center py-2">
              Showing first 80 of {drawerMatches.length} matches — refine your search
            </p>
          )}
          {episodeQuery.trim() && drawerMatches.length === 0 && (
            <div className="text-center py-10 space-y-2">
              <span className="material-symbols-outlined !text-3xl text-slate-600" aria-hidden="true">search_off</span>
              <p className="text-[10px] font-black uppercase tracking-widest text-slate-500">
                No episodes match “{episodeQuery.trim()}”
              </p>
            </div>
          )}
          {!episodes.length && (
            <p className="text-slate-600 text-[10px] font-black uppercase tracking-widest text-center py-8">Episode list unavailable</p>
          )}
        </div>
      </aside>
    </div>
  );
};

export default Watch;
