import React, { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { useParams, useSearchParams, useNavigate, Link } from 'react-router-dom';
import DOMPurify from 'dompurify';
import Hls from 'hls.js';
import { anirakuService } from '../services/anirakuService';
import { fetchSkipTimes, SkipTimes } from '../services/skipTimes';
import { API_CONFIG, ANIRAKU_PROXY_BASE } from '../config/api';
import { readJSON, writeJSON } from '../utils/storage';
import { convertSubtitleToWebVTT, pickDefaultSubtitleIndex } from '../utils/subtitles';
import {
  VideoControlsOverlay,
  PlayerQualityOption,
  PlayerSubtitleOption,
} from '../components/VideoControlsOverlay';
import {
  SubtitleOverlay,
  SubtitlePosition,
  SubtitleSize,
  SubtitleStyle,
} from '../components/SubtitleOverlay';
import { WatchShortcutsModal } from '../components/WatchShortcutsModal';
import { SeriesRelationsSwitcher } from '../components/SeriesRelationsSwitcher';
import { Anime, AnimeRelation, EpisodeServer, StreamData } from '../types';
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
  const [relations, setRelations] = useState<AnimeRelation[]>([]);
  const [relationsLoading, setRelationsLoading] = useState(false);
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
  const [theaterWide, setTheaterWide] = useState(false);
  const [epViewMode, setEpViewMode] = useState<'grid' | 'list'>(() => readJSON<'grid' | 'list'>('anilust_ep_view', 'grid'));
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [inWatchlist, setInWatchlist] = useState(false);
  const [watchHistory, setWatchHistory] = useState<string[]>([]);
  const [epRangeIndex, setEpRangeIndex] = useState(0);
  const [episodeQuery, setEpisodeQuery] = useState('');
  const [resumeNotice, setResumeNotice] = useState<string | null>(null);
  const [autoPlay, setAutoPlay] = useState<boolean>(() => readJSON<boolean>('anilust_auto_play', false));
  const [autoNext, setAutoNext] = useState<boolean>(() => getAutoNextPreference());
  const [autoSkip, setAutoSkip] = useState<boolean>(() => readJSON<boolean>('anilust_auto_skip', false));
  const [autoNextCountdown, setAutoNextCountdown] = useState<number | null>(null);
  const [skipPrompt, setSkipPrompt] = useState<'intro' | 'outro' | null>(null);
  const [aniSkip, setAniSkip] = useState<SkipTimes>({});
  const [videoDuration, setVideoDuration] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isPip, setIsPip] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [subSize, setSubSize] = useState<SubtitleSize>(() => readJSON<SubtitleSize>('anilust_sub_size', 'md'));
  const [subStyle, setSubStyle] = useState<SubtitleStyle>(() => readJSON<SubtitleStyle>('anilust_sub_style', 'outline'));
  const [subPosition, setSubPosition] = useState<SubtitlePosition>(() => readJSON<SubtitlePosition>('anilust_sub_pos', 'mid'));

  const videoRef = useRef<HTMLVideoElement>(null);
  const playerContainerRef = useRef<HTMLDivElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const subBlobUrlsRef = useRef<Record<number, string>>({});
  const subAbortRef = useRef<AbortController | null>(null);
  const streamAbortRef = useRef<AbortController | null>(null);
  const streamReqSeqRef = useRef<number>(0);
  const hideControlsTimerRef = useRef<number | null>(null);
  const lastPointerTypeRef = useRef<string>('mouse');
  const autoPlayTriggeredForRef = useRef<StreamData | null>(null);
  const autoSkippedRef = useRef<{ intro?: boolean; outro?: boolean }>({});
  const lastSubIdxRef = useRef<number>(-1);
  const playbackRateRef = useRef<number>(1);

  // Show cold-start hint if stream resolution takes > 3s (e.g. sleeping Render instance).
  useEffect(() => {
    if (!loading) {
      setSlowLoading(false);
      return;
    }
    const timer = window.setTimeout(() => setSlowLoading(true), 3000);
    return () => window.clearTimeout(timer);
  }, [loading]);

  // Load anime info + episode list + existing watch history + series relations
  useEffect(() => {
    if (!animeId) return;
    const history = readJSON<Record<string, string[]>>('anime_history', {});
    setWatchHistory(history[animeId] || []);
    anirakuService.getInfo(animeId.toString())
      .then((info) => {
        setAnime(info);
      })
      .catch(err => console.error('[Watch] Info failed:', err));

    const controller = new AbortController();
    setRelationsLoading(true);
    setRelations([]);
    anirakuService
      .getRelationsWithTypes(animeId, controller.signal)
      .then(items => {
        if (!controller.signal.aborted) setRelations(items);
      })
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) setRelationsLoading(false);
      });
    return () => controller.abort();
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

  // Resolve video stream immediately; fetch backup server list concurrently without blocking start
  const loadStream = useCallback(async (providerOverride?: string) => {
    streamAbortRef.current?.abort();
    const controller = new AbortController();
    streamAbortRef.current = controller;
    const reqSeq = ++streamReqSeqRef.current;
    const isStale = () => controller.signal.aborted || reqSeq !== streamReqSeqRef.current;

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
      const serversPromise = anirakuService
        .getServers(animeId, episodeNumber, lang, controller.signal)
        .then(serverList => {
          if (!isStale()) setServers(serverList);
          return serverList;
        })
        .catch(() => [] as EpisodeServer[]);

      const streamPromise = anirakuService.getStream(
        animeId,
        episodeNumber,
        lang,
        providerToUse || undefined,
        controller.signal
      );

      let data: StreamData | null = null;
      try {
        data = await streamPromise;
      } catch (streamErr) {
        if (isStale()) return;
        // Primary stream failed — wait for servers list to try pre-resolved fallback sources
        try {
          const serverList = await serversPromise;
          if (isStale()) return;
          const fallback = serverList.find(s => s.sources && s.sources.length > 0);
          if (fallback?.sources?.length) {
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
        } catch {
          // Ignore server fallback failure; surface primary stream error below
        }
        throw streamErr;
      }

      if (isStale()) return;
      if (!data.sources.length) throw new Error('No playable sources returned');
      setStream(data);
      recordHistory();
    } catch (err) {
      if (isStale() || (err as { name?: string })?.name === 'AbortError') return;
      console.error('[Watch] Stream failed:', err);
      setStream(null);
      setError(err instanceof Error ? err.message : 'Unable to resolve stream. The streaming provider may be temporarily unavailable.');
    } finally {
      if (!isStale()) setLoading(false);
    }
  }, [animeId, episodeNumber, lang, activeProvider, recordHistory]);

  useEffect(() => {
    setActiveProvider('');
    loadStream('');
    return () => {
      streamAbortRef.current?.abort();
    };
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
          hls.subtitleDisplay = Boolean(document.pictureInPictureElement) && best >= 0;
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
      video.removeAttribute('src');
      video.load();
    };
  }, [stream]);

  // Caption files 403 without special headers: external CDNs want the
  // stream provider's Referer, while Aniraku's own token proxy requires its
  // Origin/Referer. Browsers cannot attach those to a cross-origin <track>
  // request, so route captions through our backend when configured. In direct
  // mode keep Aniraku proxy URLs as-is and use Aniraku's public proxy for
  // external caption URLs.
  const subtitleUrl = useCallback((raw: string): string => {
    const resolved = raw.startsWith('/') ? new URL(raw, ANIRAKU_PROXY_BASE).toString() : raw;
    const isAnirakuProxy = resolved.startsWith(`${ANIRAKU_PROXY_BASE}/api/v1/proxy`);
    const params = new URLSearchParams({ url: resolved });
    if (!isAnirakuProxy && stream?.headers && Object.keys(stream.headers).length > 0) {
      params.set('headers', JSON.stringify(stream.headers));
    }
    try {
      if (API_CONFIG.aniraku) return `${API_CONFIG.aniraku}/proxy?${params.toString()}`;
      if (isAnirakuProxy) return resolved;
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
      const urls = Object.values(subBlobUrlsRef.current) as string[];
      subBlobUrlsRef.current = {};
      if (urls.length > 0) {
        window.setTimeout(() => {
          urls.forEach(u => URL.revokeObjectURL(u));
        }, 500);
      }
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

  // Explicitly activate the selected converted <track> on the <video> element.
  // Keep mode = 'hidden' so SubtitleOverlay draws custom crisp captions without
  // browser box overlap, switching to native 'showing' during Picture-in-Picture.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const onEnterPip = () => setIsPip(true);
    const onLeavePip = () => setIsPip(false);
    video.addEventListener('enterpictureinpicture', onEnterPip);
    video.addEventListener('leavepictureinpicture', onLeavePip);
    return () => {
      video.removeEventListener('enterpictureinpicture', onEnterPip);
      video.removeEventListener('leavepictureinpicture', onLeavePip);
    };
  }, []);

  useEffect(() => {
    if (hlsSubTracks.length > 0 && hlsRef.current) {
      hlsRef.current.subtitleDisplay = isPip && activeHlsSub >= 0;
      return;
    }
    const video = videoRef.current;
    if (!video) return;

    const syncModes = () => {
      const trackEls = video.querySelectorAll('track[data-sub-index]');
      trackEls.forEach(el => {
        const trackEl = el as HTMLTrackElement;
        const idx = Number(trackEl.getAttribute('data-sub-index'));
        if (trackEl.track) {
          trackEl.track.mode =
            idx === activeSubIndex ? (isPip ? 'showing' : 'hidden') : 'disabled';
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
  }, [convertedSubs, activeSubIndex, hlsSubTracks.length, activeHlsSub, isPip]);

  const handleSubtitleSelect = (idx: number) => {
    if (hlsSubTracks.length > 0 && hlsRef.current) {
      setActiveHlsSub(idx);
      hlsRef.current.subtitleTrack = idx;
      hlsRef.current.subtitleDisplay = isPip && idx >= 0;
      return;
    }
    setActiveSubIndex(idx);
    if (idx >= 0) {
      loadConvertedSubtitle(idx);
    }
  };

  const handleSubSizeChange = (size: SubtitleSize) => {
    setSubSize(size);
    writeJSON('anilust_sub_size', size);
  };

  const handleSubStyleChange = (style: SubtitleStyle) => {
    setSubStyle(style);
    writeJSON('anilust_sub_style', style);
  };

  const handleSubPositionChange = (pos: SubtitlePosition) => {
    setSubPosition(pos);
    writeJSON('anilust_sub_pos', pos);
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
    setEpisodeQuery('');
    navigate(`/watch/${encodeURIComponent(ep.id)}?animeId=${animeId}`);
  }, [animeId, navigate]);

  // Reset per-episode overlays/countdown when the route switches episodes.
  useEffect(() => {
    setAutoNextCountdown(null);
    setResumeNotice(null);
    setSkipPrompt(null);
    setAniSkip({});
    setVideoDuration(0);
    setEpisodeQuery('');
    setCurrentTime(0);
    setBufferedEnd(0);
    setIsPlaying(false);
    setSettingsOpen(false);
    autoSkippedRef.current = {};
  }, [animeId, episodeId]);

  useEffect(() => {
    if (!anime) {
      setInWatchlist(false);
      return;
    }
    const list = readJSON<Anime[]>('watchlist', []);
    setInWatchlist(list.some(item => Number(item.id) === Number(anime.id)));
  }, [anime]);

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

  const toggleAutoPlay = () => {
    const next = !autoPlay;
    setAutoPlay(next);
    writeJSON('anilust_auto_play', next);
  };

  const toggleAutoSkip = () => {
    const next = !autoSkip;
    setAutoSkip(next);
    writeJSON('anilust_auto_skip', next);
  };

  const toggleEpViewMode = (mode: 'grid' | 'list') => {
    setEpViewMode(mode);
    writeJSON('anilust_ep_view', mode);
  };

  const toggleWatchlist = () => {
    if (!anime) return;
    const list = readJSON<Anime[]>('watchlist', []);
    const exists = list.some(item => Number(item.id) === Number(anime.id));
    const next = exists
      ? list.filter(item => Number(item.id) !== Number(anime.id))
      : [anime, ...list];
    writeJSON('watchlist', next);
    setInWatchlist(!exists);
  };

  // Track remembered active caption index for quick CC toggling
  useEffect(() => {
    if (hlsSubTracks.length > 0 && activeHlsSub >= 0) {
      lastSubIdxRef.current = activeHlsSub;
    } else if (hlsSubTracks.length === 0 && activeSubIndex >= 0) {
      lastSubIdxRef.current = activeSubIndex;
    }
  }, [hlsSubTracks.length, activeHlsSub, activeSubIndex]);

  // Sync HTML5 video state & fullscreen state for custom player controls
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const readBuffered = () => {
      let end = 0;
      for (let i = 0; i < video.buffered.length; i += 1) {
        if (video.buffered.start(i) <= video.currentTime + 0.5) {
          end = Math.max(end, video.buffered.end(i));
        }
      }
      setBufferedEnd(end);
    };

    const onPlay = () => setIsPlaying(true);
    const onPause = () => {
      setIsPlaying(false);
      setControlsVisible(true);
    };
    const onTimeUpdate = () => {
      setCurrentTime(video.currentTime);
      readBuffered();
    };
    const onVolumeChange = () => {
      setVolume(video.volume);
      setMuted(video.muted);
    };
    const onRateChange = () => {
      playbackRateRef.current = video.playbackRate;
      setPlaybackRate(video.playbackRate);
    };
    const onLoadedData = () => {
      if (playbackRateRef.current !== 1) {
        video.playbackRate = playbackRateRef.current;
      }
      readBuffered();
      if (autoPlay && stream && autoPlayTriggeredForRef.current !== stream) {
        autoPlayTriggeredForRef.current = stream;
        video.play().catch(() => {});
      }
    };

    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPause);
    video.addEventListener('ended', onPause);
    video.addEventListener('timeupdate', onTimeUpdate);
    video.addEventListener('progress', readBuffered);
    video.addEventListener('volumechange', onVolumeChange);
    video.addEventListener('ratechange', onRateChange);
    video.addEventListener('loadeddata', onLoadedData);

    return () => {
      video.removeEventListener('play', onPlay);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('ended', onPause);
      video.removeEventListener('timeupdate', onTimeUpdate);
      video.removeEventListener('progress', readBuffered);
      video.removeEventListener('volumechange', onVolumeChange);
      video.removeEventListener('ratechange', onRateChange);
      video.removeEventListener('loadeddata', onLoadedData);
    };
  }, [autoPlay, stream]);

  useEffect(() => {
    const syncFullscreen = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', syncFullscreen);
    document.addEventListener('webkitfullscreenchange', syncFullscreen);
    return () => {
      document.removeEventListener('fullscreenchange', syncFullscreen);
      document.removeEventListener('webkitfullscreenchange', syncFullscreen);
    };
  }, []);

  const scheduleControlsHide = useCallback(() => {
    if (hideControlsTimerRef.current !== null) {
      window.clearTimeout(hideControlsTimerRef.current);
      hideControlsTimerRef.current = null;
    }
    setControlsVisible(true);
    if (isPlaying && !settingsOpen && !loading && !error) {
      hideControlsTimerRef.current = window.setTimeout(() => {
        setControlsVisible(false);
      }, 3000);
    }
  }, [isPlaying, settingsOpen, loading, error]);

  useEffect(() => {
    scheduleControlsHide();
    return () => {
      if (hideControlsTimerRef.current !== null) {
        window.clearTimeout(hideControlsTimerRef.current);
      }
    };
  }, [scheduleControlsHide]);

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
  // known range, or automatically skip when Auto Skip is enabled.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (loading || (!skipRanges.intro && !skipRanges.outro)) {
      setSkipPrompt(null);
      return;
    }
    const update = () => {
      const activeKind = video.ended ? null : getActiveSkipRange(video.currentTime, skipRanges);
      if (activeKind && autoSkip && !autoSkippedRef.current[activeKind]) {
        const range = activeKind === 'intro' ? skipRanges.intro : skipRanges.outro;
        if (range) {
          autoSkippedRef.current[activeKind] = true;
          video.currentTime = range.end;
          setSkipPrompt(null);
          return;
        }
      }
      setSkipPrompt(activeKind);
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
  }, [loading, skipRanges, episodeId, autoSkip]);

  const skipRange = (kind: 'intro' | 'outro') => {
    const video = videoRef.current;
    const range = kind === 'intro' ? skipRanges.intro : skipRanges.outro;
    if (!video || !range) return;
    autoSkippedRef.current[kind] = true;
    video.currentTime = range.end;
    setSkipPrompt(null);
  };

  const handleTogglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) video.play().catch(() => {});
    else video.pause();
    scheduleControlsHide();
  }, [scheduleControlsHide]);

  const handleSeekTo = useCallback(
    (targetTime: number) => {
      const video = videoRef.current;
      if (!video || !Number.isFinite(targetTime)) return;
      const maxTime = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : targetTime;
      video.currentTime = Math.min(Math.max(0, targetTime), maxTime);
      scheduleControlsHide();
    },
    [scheduleControlsHide]
  );

  const handleSeekDelta = useCallback(
    (delta: number) => {
      const video = videoRef.current;
      if (!video) return;
      video.currentTime = getSeekTarget(video.currentTime, delta, video.duration);
      scheduleControlsHide();
    },
    [scheduleControlsHide]
  );

  const handleVolumeChange = useCallback((nextVolume: number) => {
    const video = videoRef.current;
    if (!video) return;
    const clamped = Math.min(1, Math.max(0, nextVolume));
    video.volume = clamped;
    video.muted = clamped === 0;
  }, []);

  const handleToggleMute = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.muted || video.volume === 0) {
      video.muted = false;
      if (video.volume === 0) video.volume = 0.8;
    } else {
      video.muted = true;
    }
  }, []);

  const handlePlaybackRateChange = useCallback((rate: number) => {
    const video = videoRef.current;
    const clamped = Math.min(2, Math.max(0.5, rate));
    playbackRateRef.current = clamped;
    setPlaybackRate(clamped);
    if (video) video.playbackRate = clamped;
  }, []);

  const handleTogglePip = useCallback(() => {
    const video = videoRef.current;
    if (!video || !document.pictureInPictureEnabled) return;
    if (document.pictureInPictureElement) {
      document.exitPictureInPicture?.().catch(() => {});
    } else {
      video.requestPictureInPicture?.().catch(() => {});
    }
  }, []);

  const handleToggleFullscreen = useCallback(() => {
    const video = videoRef.current;
    const stage = playerContainerRef.current;
    if (!document.fullscreenElement) {
      (stage || video)?.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }, []);

  const subtitleOptions: PlayerSubtitleOption[] = useMemo(() => {
    if (hlsSubTracks.length > 0) {
      return hlsSubTracks.map(t => ({ key: `hls:${t.index}`, label: t.label }));
    }
    return (stream?.subtitles || []).map((sub, i) => ({
      key: `ext:${i}`,
      label: sub.label || sub.lang || `Track ${i + 1}`,
    }));
  }, [hlsSubTracks, stream?.subtitles]);

  const activeSubKey = useMemo(() => {
    if (hlsSubTracks.length > 0) {
      return activeHlsSub >= 0 ? `hls:${activeHlsSub}` : 'off';
    }
    return activeSubIndex >= 0 ? `ext:${activeSubIndex}` : 'off';
  }, [hlsSubTracks.length, activeHlsSub, activeSubIndex]);

  const qualityOptions: PlayerQualityOption[] = useMemo(() => {
    if (qualities.length === 0) return [];
    return [
      { index: -1, label: 'Auto (Adaptive)' },
      ...qualities.map(q => ({ index: q.index, label: q.label, height: q.height })),
    ];
  }, [qualities]);

  const handleSelectSubKey = useCallback(
    (key: string) => {
      if (key === 'off') {
        handleSubtitleSelect(-1);
        return;
      }
      const parsed = parseInt(key.split(':')[1] || '-1', 10);
      if (Number.isFinite(parsed)) {
        handleSubtitleSelect(parsed);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hlsSubTracks.length, stream?.subtitles]
  );

  const handleToggleCaptions = useCallback(() => {
    if (activeSubKey !== 'off') {
      handleSubtitleSelect(-1);
      return;
    }
    if (hlsSubTracks.length > 0) {
      const target =
        lastSubIdxRef.current >= 0 && lastSubIdxRef.current < hlsSubTracks.length
          ? lastSubIdxRef.current
          : hlsSubTracks[0].index;
      handleSubtitleSelect(target);
      return;
    }
    const extSubs = stream?.subtitles || [];
    if (extSubs.length > 0) {
      let target = lastSubIdxRef.current;
      if (target < 0 || target >= extSubs.length) {
        const picked = pickDefaultSubtitleIndex(extSubs);
        target = picked >= 0 ? picked : 0;
      }
      handleSubtitleSelect(target);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSubKey, hlsSubTracks, stream?.subtitles]);

  // Keyboard shortcuts for desktop playback control (Re:Anime set)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === ' ' && target?.closest?.('button, a[href], [role="button"], summary')) return;
      if (showShortcuts) return;
      const video = videoRef.current;
      if (!video) return;

      if (e.key === 'Escape' && settingsOpen) {
        setSettingsOpen(false);
        return;
      }

      if (/^[0-9]$/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        const ratio = Number(e.key) / 10;
        if (Number.isFinite(video.duration) && video.duration > 0) {
          video.currentTime = video.duration * ratio;
        }
        scheduleControlsHide();
        return;
      }

      switch (e.key.toLowerCase()) {
        case ' ':
        case 'k':
          e.preventDefault();
          handleTogglePlay();
          break;
        case 'arrowleft':
          e.preventDefault();
          handleSeekDelta(-5);
          break;
        case 'j':
          e.preventDefault();
          handleSeekDelta(-10);
          break;
        case 'arrowright':
          e.preventDefault();
          handleSeekDelta(5);
          break;
        case 'l':
          e.preventDefault();
          handleSeekDelta(10);
          break;
        case 'arrowup':
          e.preventDefault();
          handleVolumeChange(video.volume + 0.1);
          scheduleControlsHide();
          break;
        case 'arrowdown':
          e.preventDefault();
          handleVolumeChange(video.volume - 0.1);
          scheduleControlsHide();
          break;
        case '<':
          e.preventDefault();
          handlePlaybackRateChange(playbackRateRef.current - 0.25);
          scheduleControlsHide();
          break;
        case '>':
          e.preventDefault();
          handlePlaybackRateChange(playbackRateRef.current + 0.25);
          scheduleControlsHide();
          break;
        case 'm':
          e.preventDefault();
          handleToggleMute();
          scheduleControlsHide();
          break;
        case 'c':
          e.preventDefault();
          handleToggleCaptions();
          scheduleControlsHide();
          break;
        case 't':
          e.preventDefault();
          setTheaterWide(w => !w);
          break;
        case 'f':
          e.preventDefault();
          handleToggleFullscreen();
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
  }, [
    nextEpisode,
    prevEpisode,
    goToEpisode,
    showShortcuts,
    settingsOpen,
    handleTogglePlay,
    handleSeekDelta,
    handleVolumeChange,
    handlePlaybackRateChange,
    handleToggleMute,
    handleToggleCaptions,
    handleToggleFullscreen,
    scheduleControlsHide,
  ]);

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

  const titleText =
    typeof anime?.title === 'string'
      ? anime.title
      : anime?.title?.english || anime?.title?.romaji || 'Anime';

  const sanitizedSynopsis = useMemo(() => {
    const raw = (anime?.description || '').replace(/<br\s*\/?>/gi, ' ');
    return DOMPurify.sanitize(raw, { ALLOWED_TAGS: [] }).trim();
  }, [anime?.description]);

  const activeServerLabel = useMemo(() => {
    if (activeProvider) {
      const matched = servers.find(s => (s.provider || s.name) === activeProvider);
      if (matched) return matched.name;
    }
    return servers[0]?.name || lang.toUpperCase();
  }, [activeProvider, servers, lang]);

  const activeQualityLabel = useMemo(() => {
    if (selectedQuality === -1) return 'Auto';
    return qualities.find(q => q.index === selectedQuality)?.label || 'Auto';
  }, [selectedQuality, qualities]);

  const pipSupported =
    typeof document !== 'undefined' && Boolean(document.pictureInPictureEnabled);

  const visibleEpisodeList = episodeQuery.trim() ? drawerMatches : visibleEpisodes;

  const handleStageClick = () => {
    if (settingsOpen) {
      setSettingsOpen(false);
      return;
    }
    if (loading || error) return;
    if (lastPointerTypeRef.current === 'touch') {
      setControlsVisible(prev => {
        const next = !prev;
        if (next && isPlaying) {
          scheduleControlsHide();
        }
        return next;
      });
    } else {
      handleTogglePlay();
    }
  };

  return (
    <div className="max-w-[1440px] mx-auto px-3 sm:px-5 lg:px-7 pt-2 pb-28 md:pb-12 space-y-4">
      {/* Top Breadcrumb + Quick Prev/Next */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-xs min-w-0 flex-1">
          <Link
            to="/"
            className="text-slate-400 hover:text-white transition-colors font-semibold shrink-0"
          >
            Home
          </Link>
          <span className="material-symbols-outlined !text-sm text-slate-600 shrink-0" aria-hidden="true">
            chevron_right
          </span>
          {animeId ? (
            <Link
              to={`/info/${animeId}`}
              className="text-slate-400 hover:text-primary transition-colors font-semibold truncate max-w-[180px] sm:max-w-xs md:max-w-md"
            >
              {titleText}
            </Link>
          ) : (
            <span className="text-slate-400 font-semibold truncate">{titleText}</span>
          )}
          <span className="material-symbols-outlined !text-sm text-slate-600 shrink-0" aria-hidden="true">
            chevron_right
          </span>
          <span className="text-primary font-bold whitespace-nowrap">
            Episode {currentEp?.number ?? episodeNumber}
          </span>
        </nav>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => prevEpisode && goToEpisode(prevEpisode)}
            disabled={!prevEpisode}
            aria-label="Previous episode"
            title="Previous Episode (Shift + P)"
            className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-[11px] font-bold text-slate-200 hover:bg-white/10 hover:text-white disabled:opacity-35 disabled:pointer-events-none transition-colors"
          >
            <span className="material-symbols-outlined !text-base" aria-hidden="true">skip_previous</span>
            <span className="hidden sm:inline">Prev</span>
          </button>
          <button
            type="button"
            onClick={() => nextEpisode && goToEpisode(nextEpisode)}
            disabled={!nextEpisode}
            aria-label="Next episode"
            title="Next Episode (Shift + N)"
            className="inline-flex items-center gap-1 rounded-lg border border-primary/35 bg-primary/15 px-2.5 py-1.5 text-[11px] font-bold text-purple-100 hover:bg-primary hover:text-white disabled:opacity-35 disabled:pointer-events-none transition-colors"
          >
            <span className="hidden sm:inline">Next</span>
            <span className="material-symbols-outlined !text-base" aria-hidden="true">skip_next</span>
          </button>
        </div>
      </div>

      {/* Main Watch Grid: Player + Servers + About on Left, Episodes Sidebar on Right */}
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_330px] xl:grid-cols-[minmax(0,1fr)_360px] lg:grid-rows-[auto_auto_1fr] gap-4 sm:gap-5 items-start">
        {/* Block 1: Video Player Stage + Notice Banner + Compact Action Toolbar */}
        <div
          className={`order-1 min-w-0 space-y-3 ${
            theaterWide ? 'lg:col-span-2 lg:row-start-1' : 'lg:col-start-1 lg:row-start-1'
          }`}
        >
          <div
            ref={playerContainerRef}
            onPointerDown={e => {
              lastPointerTypeRef.current = e.pointerType;
            }}
            onPointerMove={scheduleControlsHide}
            onClick={handleStageClick}
            onDoubleClick={() => {
              if (lastPointerTypeRef.current !== 'touch' && !loading && !error) {
                handleToggleFullscreen();
              }
            }}
            className={`player-stage player-touch relative w-full aspect-video ${
              theaterWide ? 'max-h-[82vh]' : 'max-h-[75vh]'
            } bg-[#06040a] rounded-xl md:rounded-2xl overflow-hidden border border-primary/20 shadow-[0_0_0_1px_rgba(168,85,247,0.12),0_25px_70px_-15px_rgba(0,0,0,0.9),0_0_50px_-18px_rgba(168,85,247,0.45)] flex items-center justify-center select-none`}
          >
            <video
              ref={videoRef}
              className="watch-video w-full h-full object-contain bg-transparent"
              preload="metadata"
              aria-label={currentEp?.title || `Episode ${episodeNumber}`}
              playsInline
              crossOrigin="anonymous"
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
                    />
                  );
                })}
            </video>

            {!loading && !error && !isPip && (
              <SubtitleOverlay
                videoRef={videoRef}
                active={activeSubKey !== 'off'}
                controlsVisible={controlsVisible || !isPlaying || settingsOpen}
                isFullscreen={isFullscreen}
                size={subSize}
                styleMode={subStyle}
                position={subPosition}
                syncKey={`${episodeId}-${activeSubKey}-${Object.keys(convertedSubs).join(',')}-${hlsSubTracks.length}`}
              />
            )}

            {!loading && !error && (
              <VideoControlsOverlay
                isPlaying={isPlaying}
                currentTime={currentTime}
                duration={videoDuration}
                bufferedEnd={bufferedEnd}
                volume={volume}
                muted={muted}
                playbackRate={playbackRate}
                isFullscreen={isFullscreen}
                theaterWide={theaterWide}
                pipSupported={pipSupported}
                controlsVisible={controlsVisible}
                hasStream={Boolean(stream)}
                subLoading={subLoading}
                title={`${titleText}_EP_${currentEp?.number ?? episodeNumber}`}
                downloadUrl={stream?.download}
                qualities={qualityOptions}
                selectedQuality={selectedQuality}
                onQualityChange={handleQualityChange}
                subtitles={subtitleOptions}
                activeSubKey={activeSubKey}
                onSelectSubKey={handleSelectSubKey}
                onToggleCaptions={handleToggleCaptions}
                subSize={subSize}
                onSubSizeChange={handleSubSizeChange}
                subStyle={subStyle}
                onSubStyleChange={handleSubStyleChange}
                subPosition={subPosition}
                onSubPositionChange={handleSubPositionChange}
                introRange={skipRanges.intro}
                outroRange={skipRanges.outro}
                settingsOpen={settingsOpen}
                onToggleSettings={() => {
                  setSettingsOpen(s => !s);
                  scheduleControlsHide();
                }}
                onCloseSettings={() => setSettingsOpen(false)}
                onTogglePlay={handleTogglePlay}
                onSeekTo={handleSeekTo}
                onSeekDelta={handleSeekDelta}
                onVolumeChange={handleVolumeChange}
                onToggleMute={handleToggleMute}
                onPlaybackRateChange={handlePlaybackRateChange}
                onTogglePip={handleTogglePip}
                onToggleTheater={() => setTheaterWide(w => !w)}
                onToggleFullscreen={handleToggleFullscreen}
                onUserActivity={scheduleControlsHide}
              />
            )}

            {loading && (
              <div
                role="status"
                onClick={e => e.stopPropagation()}
                className="absolute inset-0 bg-[#06040a]/90 backdrop-blur-md flex flex-col items-center justify-center p-6 text-center z-20"
              >
                <div
                  className="animate-spin rounded-full h-12 w-12 sm:h-14 sm:w-14 border-4 border-white/10 border-t-primary shadow-[0_0_50px_rgba(168,85,247,0.35)]"
                  aria-hidden="true"
                />
                <p className="mt-4 text-[10px] sm:text-xs font-black uppercase tracking-[0.3em] text-slate-300 animate-pulse">
                  Resolving Stream...
                </p>
                {slowLoading && (
                  <p className="mt-2 text-[11px] text-slate-400 max-w-xs font-medium">
                    The streaming server is waking up. Cold starts can take 20 to 30 seconds.
                  </p>
                )}
              </div>
            )}

            {!loading && error && (
              <div
                onClick={e => e.stopPropagation()}
                className="absolute inset-0 bg-[#06040a]/95 flex flex-col items-center justify-center p-6 text-center z-20"
              >
                <div role="alert" className="flex flex-col items-center">
                  <div className="size-14 sm:size-16 bg-red-500/10 rounded-full flex items-center justify-center mb-4 border border-red-500/20">
                    <span className="material-symbols-outlined text-red-500 text-3xl" aria-hidden="true">
                      sensors_off
                    </span>
                  </div>
                  <h2 className="text-base sm:text-xl font-black text-white mb-2 uppercase tracking-tight">
                    Playback Unavailable
                  </h2>
                  <p className="text-slate-400 max-w-md mx-auto mb-5 text-xs sm:text-sm leading-relaxed">
                    {error}
                  </p>
                </div>
                <div className="flex flex-wrap justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => loadStream()}
                    className="bg-[#9333ea] text-white font-black px-6 py-2.5 rounded-xl shadow-xl hover:bg-[#7e22ce] transition-all uppercase tracking-[0.18em] text-[11px]"
                  >
                    Retry
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveProvider('');
                      setLang(l => (l === 'sub' ? 'dub' : 'sub'));
                    }}
                    className="bg-white/5 hover:bg-white/10 text-white font-black px-6 py-2.5 rounded-xl border border-white/10 uppercase tracking-[0.18em] text-[11px]"
                  >
                    Try {lang === 'sub' ? 'DUB' : 'SUB'}
                  </button>
                </div>
              </div>
            )}

            {resumeNotice && (
              <div className="absolute bottom-[74px] sm:bottom-[82px] left-3 z-20 glass-effect border border-primary/30 rounded-xl px-3 py-1.5 text-[11px] font-bold text-white flex items-center gap-1.5 pointer-events-none shadow-lg shadow-primary/15">
                <span className="material-symbols-outlined !text-sm text-primary" aria-hidden="true">
                  history
                </span>
                Resuming from {resumeNotice}
              </div>
            )}

            {skipPrompt && (
              <button
                type="button"
                onClick={e => {
                  e.stopPropagation();
                  skipRange(skipPrompt);
                }}
                className="absolute bottom-[74px] sm:bottom-[82px] right-3 z-20 glass-effect border border-primary/40 rounded-xl min-h-10 px-4 py-2 text-[11px] font-black uppercase tracking-widest text-white hover:bg-primary hover:border-primary transition-all flex items-center gap-1.5 animate-fade-in shadow-lg shadow-primary/25"
              >
                <span className="material-symbols-outlined !text-base text-primary group-hover:text-white" aria-hidden="true">
                  fast_forward
                </span>
                Skip {skipPrompt === 'intro' ? 'Intro' : 'Outro'}
              </button>
            )}

            {autoNextCountdown !== null && nextEpisode && (
              <div
                onClick={e => e.stopPropagation()}
                className="absolute inset-0 z-30 bg-[#06040a]/90 backdrop-blur-md flex flex-col items-center justify-center gap-3 p-6 text-center"
              >
                <span className="sr-only" role="status">
                  Up next: Episode {nextEpisode.number}
                  {nextEpisode.title ? `, ${nextEpisode.title}` : ''}. Starting in {AUTO_NEXT_SECONDS} seconds.
                </span>
                <p className="text-[10px] font-black uppercase tracking-[0.3em] text-primary">Up next</p>
                <h3 className="text-xl sm:text-2xl font-black text-white tracking-tight">
                  Episode {nextEpisode.number}
                </h3>
                {nextEpisode.title && (
                  <p className="text-xs sm:text-sm text-slate-300 font-bold max-w-md line-clamp-1">
                    {nextEpisode.title}
                  </p>
                )}
                <p className="text-[11px] font-black uppercase tracking-widest text-slate-400">
                  Starting in {autoNextCountdown}s
                </p>
                <div className="flex flex-wrap items-center justify-center gap-3 mt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setAutoNextCountdown(null);
                      goToEpisode(nextEpisode);
                    }}
                    className="bg-[#9333ea] hover:bg-[#7e22ce] text-white font-black min-h-10 px-6 py-2.5 rounded-xl shadow-xl shadow-primary/30 transition-all active:scale-95 text-[11px] uppercase tracking-[0.18em] flex items-center gap-1.5"
                  >
                    <span className="material-symbols-outlined !text-base" aria-hidden="true">play_arrow</span>
                    Play now
                  </button>
                  <button
                    type="button"
                    onClick={() => setAutoNextCountdown(null)}
                    className="bg-white/5 hover:bg-white/10 text-white font-black min-h-10 px-6 py-2.5 rounded-xl border border-primary/25 transition-all active:scale-95 text-[11px] uppercase tracking-[0.18em]"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Slim Player Notice Banner */}
          <div className="rounded-xl border border-primary/25 bg-primary/10 px-3.5 py-2 flex items-center gap-2 text-[11px] sm:text-xs text-purple-100/90">
            <span className="material-symbols-outlined !text-base text-primary shrink-0" aria-hidden="true">
              flag
            </span>
            <span className="leading-snug">
              If the current server fails or stalls, try switching servers or toggling <strong className="text-white">SUB / DUB</strong> below.
            </span>
          </div>

          {/* Re:Anime Compact Action Toolbar */}
          <div className="player-touch flex flex-wrap items-center justify-between gap-2.5 px-0.5">
            <div className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-[#0d0b14] px-3 py-1.5 text-[11px] font-bold tracking-wider uppercase text-slate-300">
              <span className="h-2 w-2 rounded-full bg-primary animate-pulse" aria-hidden="true" />
              <span>Watching EP {currentEp?.number ?? episodeNumber}</span>
              <span className="text-white/25">•</span>
              <span className="text-purple-300">{activeServerLabel}</span>
              <span className="hidden sm:inline text-white/25">•</span>
              <span className="hidden sm:inline text-slate-400">{activeQualityLabel}</span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setTheaterWide(w => !w)}
                aria-pressed={theaterWide}
                aria-label="Toggle Theater Mode"
                title="Theater Mode (T)"
                className={`hidden lg:inline-flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-bold transition-colors ${
                  theaterWide
                    ? 'border-primary/50 bg-primary/20 text-purple-200'
                    : 'border-white/10 bg-[#0d0b14] text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                <span className="material-symbols-outlined !text-[18px]" aria-hidden="true">
                  {theaterWide ? 'crop_16_9' : 'width_wide'}
                </span>
                <span>Theater</span>
              </button>

              <button
                type="button"
                onClick={() => setShowShortcuts(true)}
                aria-label="Keyboard Shortcuts"
                title="Keyboard Shortcuts"
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-[#0d0b14] px-2.5 text-[11px] font-bold text-slate-300 hover:bg-white/10 hover:text-white transition-colors"
              >
                <span className="material-symbols-outlined !text-[18px]" aria-hidden="true">keyboard</span>
                <span className="hidden md:inline">Shortcuts</span>
              </button>

              <button
                type="button"
                onClick={toggleAutoPlay}
                aria-pressed={autoPlay}
                aria-label={`Auto Play ${autoPlay ? 'On' : 'Off'}`}
                title="Auto Play when stream loads"
                className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-bold transition-colors ${
                  autoPlay
                    ? 'border-primary/50 bg-primary/20 text-purple-200'
                    : 'border-white/10 bg-[#0d0b14] text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                <span className={`material-symbols-outlined !text-[18px] ${autoPlay ? 'text-primary' : ''}`} aria-hidden="true">
                  play_circle
                </span>
                <span className="hidden sm:inline">Auto Play</span>
              </button>

              <button
                type="button"
                onClick={toggleAutoNext}
                aria-pressed={autoNext}
                aria-label={`Auto Next ${autoNext ? 'On' : 'Off'}`}
                title="Auto Next Episode"
                className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-bold transition-colors ${
                  autoNext
                    ? 'border-primary/50 bg-primary/20 text-purple-200'
                    : 'border-white/10 bg-[#0d0b14] text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                <span className={`material-symbols-outlined !text-[18px] ${autoNext ? 'text-primary' : ''}`} aria-hidden="true">
                  skip_next
                </span>
                <span className="hidden sm:inline">Auto Next</span>
              </button>

              <button
                type="button"
                onClick={toggleAutoSkip}
                aria-pressed={autoSkip}
                aria-label={`Auto Skip Intro/Outro ${autoSkip ? 'On' : 'Off'}`}
                title="Auto Skip Intro & Outro"
                className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-bold transition-colors ${
                  autoSkip
                    ? 'border-primary/50 bg-primary/20 text-purple-200'
                    : 'border-white/10 bg-[#0d0b14] text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                <span className={`material-symbols-outlined !text-[18px] ${autoSkip ? 'text-primary' : ''}`} aria-hidden="true">
                  content_cut
                </span>
                <span className="hidden sm:inline">Auto Skip</span>
              </button>

              <button
                type="button"
                onClick={toggleWatchlist}
                aria-pressed={inWatchlist}
                aria-label={inWatchlist ? 'Remove from My List' : 'Add to My List'}
                title={inWatchlist ? 'In My List' : 'Add to My List'}
                className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-bold transition-colors ${
                  inWatchlist
                    ? 'border-primary/50 bg-primary/20 text-purple-200'
                    : 'border-white/10 bg-[#0d0b14] text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                <span className={`material-symbols-outlined !text-[18px] ${inWatchlist ? 'text-primary' : ''}`} aria-hidden="true">
                  {inWatchlist ? 'bookmark' : 'bookmark_border'}
                </span>
                <span className="hidden sm:inline">{inWatchlist ? 'In List' : 'Save'}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Block 2: Server & SUB/DUB Switcher Card */}
        <section
          aria-label="Stream servers and language"
          className="order-2 min-w-0 lg:col-start-1 lg:row-start-2 rounded-2xl border border-white/10 bg-[#0d0b14] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-[0_12px_36px_-22px_rgba(168,85,247,0.35)]"
        >
          <div className="space-y-0.5 sm:max-w-[230px]">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              You are Watching
            </p>
            <p className="text-sm sm:text-base font-black text-primary tracking-tight">
              Episode {currentEp?.number ?? episodeNumber}
            </p>
            <p className="text-[11px] text-slate-400 leading-relaxed pt-0.5">
              If current server doesn&apos;t work, try switching servers beside.
            </p>
          </div>

          <div className="flex-1 flex flex-col gap-2.5 sm:border-l sm:border-white/10 sm:pl-5">
            {/* SUB row */}
            <div className="flex flex-wrap items-center gap-2">
              <span className="w-16 inline-flex items-center gap-1.5 text-[11px] font-black uppercase tracking-wider text-slate-300 shrink-0">
                <span className="material-symbols-outlined !text-sm text-primary" aria-hidden="true">
                  closed_caption
                </span>
                SUB:
              </span>
              {lang === 'sub' ? (
                servers.length > 0 ? (
                  servers.map((srv, idx) => {
                    const key = srv.provider || srv.name;
                    const isSelected = activeProvider ? activeProvider === key : idx === 0;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => handleServerSwitch(srv)}
                        aria-pressed={isSelected}
                        className={`min-h-9 px-3.5 py-1.5 rounded-lg text-xs font-black uppercase tracking-wider border transition-all ${
                          isSelected
                            ? 'bg-primary border-primary text-white shadow-md shadow-primary/30'
                            : 'bg-white/[0.04] border-white/10 text-slate-300 hover:bg-white/10 hover:text-white'
                        }`}
                      >
                        {srv.name}
                      </button>
                    );
                  })
                ) : (
                  <span className="min-h-9 inline-flex items-center px-3.5 py-1.5 rounded-lg text-xs font-black uppercase tracking-wider bg-primary/20 border border-primary/40 text-purple-200">
                    {loading ? 'Loading...' : 'Default SUB'}
                  </span>
                )
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setActiveProvider('');
                    setLang('sub');
                  }}
                  className="min-h-9 px-3.5 py-1.5 rounded-lg text-xs font-bold uppercase tracking-wider border border-white/10 bg-white/[0.04] text-slate-300 hover:bg-primary/20 hover:border-primary/45 hover:text-white transition-all"
                >
                  Switch to SUB
                </button>
              )}
            </div>

            {/* DUB row */}
            <div className="flex flex-wrap items-center gap-2">
              <span className="w-16 inline-flex items-center gap-1.5 text-[11px] font-black uppercase tracking-wider text-slate-300 shrink-0">
                <span className="material-symbols-outlined !text-sm text-primary" aria-hidden="true">
                  mic
                </span>
                DUB:
              </span>
              {lang === 'dub' ? (
                servers.length > 0 ? (
                  servers.map((srv, idx) => {
                    const key = srv.provider || srv.name;
                    const isSelected = activeProvider ? activeProvider === key : idx === 0;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => handleServerSwitch(srv)}
                        aria-pressed={isSelected}
                        className={`min-h-9 px-3.5 py-1.5 rounded-lg text-xs font-black uppercase tracking-wider border transition-all ${
                          isSelected
                            ? 'bg-primary border-primary text-white shadow-md shadow-primary/30'
                            : 'bg-white/[0.04] border-white/10 text-slate-300 hover:bg-white/10 hover:text-white'
                        }`}
                      >
                        {srv.name}
                      </button>
                    );
                  })
                ) : (
                  <span className="min-h-9 inline-flex items-center px-3.5 py-1.5 rounded-lg text-xs font-black uppercase tracking-wider bg-primary/20 border border-primary/40 text-purple-200">
                    {loading ? 'Loading...' : 'Default DUB'}
                  </span>
                )
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setActiveProvider('');
                    setLang('dub');
                  }}
                  className="min-h-9 px-3.5 py-1.5 rounded-lg text-xs font-bold uppercase tracking-wider border border-white/10 bg-white/[0.04] text-slate-300 hover:bg-primary/20 hover:border-primary/45 hover:text-white transition-all"
                >
                  Switch to DUB
                </button>
              )}
            </div>
          </div>
        </section>

        {/* Block 3: Re:Anime Episodes Panel (Right Sidebar on Desktop, Below Servers on Mobile) */}
        <aside
          aria-label="Episode selector"
          className={`order-3 min-w-0 rounded-2xl border border-white/10 bg-[#0d0b14] p-4 flex flex-col gap-3 shadow-[0_12px_36px_-22px_rgba(168,85,247,0.3)] ${
            theaterWide
              ? 'lg:col-start-2 lg:row-start-2 lg:row-span-2'
              : 'lg:col-start-2 lg:row-start-1 lg:row-span-3'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <h2 className="text-base font-black text-white tracking-tight">Episodes</h2>
              <span className="rounded-md bg-white/10 px-2 py-0.5 text-[11px] font-bold text-slate-200">
                {episodes.length}
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              {episodeRanges.length > 1 && !episodeQuery.trim() && (
                <select
                  aria-label="Episode range"
                  value={Math.min(epRangeIndex, episodeRanges.length - 1)}
                  onChange={e => setEpRangeIndex(Number(e.target.value))}
                  className="rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-[11px] font-bold text-slate-200 outline-none focus:border-primary cursor-pointer"
                >
                  {episodeRanges.map((range, idx) => (
                    <option key={range.label} value={idx} className="bg-[#0d0b14] text-white">
                      {range.label}
                    </option>
                  ))}
                </select>
              )}

              <div className="flex items-center rounded-lg border border-white/10 bg-white/[0.04] p-0.5">
                <button
                  type="button"
                  onClick={() => toggleEpViewMode('grid')}
                  aria-label="Grid episode view"
                  aria-pressed={epViewMode === 'grid'}
                  title="Grid view"
                  className={`flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
                    epViewMode === 'grid' ? 'bg-primary text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <span className="material-symbols-outlined !text-[17px]" aria-hidden="true">grid_view</span>
                </button>
                <button
                  type="button"
                  onClick={() => toggleEpViewMode('list')}
                  aria-label="List episode view"
                  aria-pressed={epViewMode === 'list'}
                  title="List view"
                  className={`flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
                    epViewMode === 'list' ? 'bg-primary text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <span className="material-symbols-outlined !text-[17px]" aria-hidden="true">view_list</span>
                </button>
              </div>
            </div>
          </div>

          <div className="relative">
            <span
              className="material-symbols-outlined !text-base absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none"
              aria-hidden="true"
            >
              search
            </span>
            <input
              type="text"
              inputMode="search"
              value={episodeQuery}
              onChange={e => setEpisodeQuery(e.target.value)}
              placeholder="Search episodes..."
              aria-label="Search episodes"
              className="glass-input w-full rounded-xl border border-white/10 bg-black/40 pl-9 pr-8 py-2 text-xs font-medium text-white placeholder:text-slate-500 outline-none focus:border-primary/60"
            />
            {episodeQuery && (
              <button
                type="button"
                onClick={() => setEpisodeQuery('')}
                aria-label="Clear episode search"
                className="absolute right-2 top-1/2 -translate-y-1/2 flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:text-white"
              >
                <span className="material-symbols-outlined !text-sm">close</span>
              </button>
            )}
          </div>

          {currentOutsideView && !episodeQuery.trim() && (
            <button
              type="button"
              onClick={() => setEpRangeIndex(currentRangeIdx)}
              className="flex items-center justify-center gap-1.5 rounded-lg border border-primary/40 bg-primary/15 px-3 py-1.5 text-[11px] font-bold text-purple-200 hover:bg-primary/25 transition-colors"
            >
              <span className="material-symbols-outlined !text-sm" aria-hidden="true">my_location</span>
              Jump to EP {episodeNumber}
            </button>
          )}

          <div className="max-h-[380px] lg:max-h-[540px] overflow-y-auto pr-0.5 hide-scrollbar">
            {epViewMode === 'grid' ? (
              <div className="grid grid-cols-5 sm:grid-cols-6 lg:grid-cols-5 gap-1.5">
                {visibleEpisodeList.map(ep => {
                  const isCurrent = ep.id === episodeId || ep.number === episodeNumber;
                  const isWatched = watchHistory.includes(ep.id);
                  const subtitle = episodeSubtitle(ep);
                  return (
                    <button
                      key={ep.id}
                      type="button"
                      onClick={() => goToEpisode(ep)}
                      aria-current={isCurrent ? 'true' : undefined}
                      aria-label={`Episode ${ep.number}${subtitle ? `: ${subtitle}` : ''}${
                        isCurrent ? ' (playing)' : isWatched ? ' (watched)' : ''
                      }`}
                      title={subtitle ? `EP ${ep.number}: ${subtitle}` : `Episode ${ep.number}`}
                      className={`relative flex min-h-[40px] items-center justify-center rounded-lg border text-xs font-bold transition-all ${
                        isCurrent
                          ? 'bg-gradient-to-br from-primary to-fuchsia-600 border-primary text-white shadow-md shadow-primary/35'
                          : isWatched
                            ? 'bg-primary/15 border-primary/35 text-purple-200 hover:bg-primary/25'
                            : 'bg-white/[0.04] border-white/[0.08] text-slate-300 hover:bg-white/10 hover:text-white'
                      }`}
                    >
                      <span>{ep.number}</span>
                      {isWatched && !isCurrent && (
                        <span
                          aria-hidden="true"
                          className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-primary"
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="space-y-1.5">
                {visibleEpisodeList.map(ep => {
                  const isCurrent = ep.id === episodeId || ep.number === episodeNumber;
                  const isWatched = watchHistory.includes(ep.id);
                  const subtitle = episodeSubtitle(ep);
                  return (
                    <button
                      key={ep.id}
                      type="button"
                      onClick={() => goToEpisode(ep)}
                      aria-current={isCurrent ? 'true' : undefined}
                      className={`w-full flex items-center justify-between gap-2.5 rounded-xl border px-3 py-2 text-left transition-all ${
                        isCurrent
                          ? 'bg-gradient-to-r from-primary to-fuchsia-600 border-primary text-white shadow-md shadow-primary/30'
                          : isWatched
                            ? 'bg-primary/10 border-primary/25 text-purple-100 hover:bg-primary/20'
                            : 'bg-white/[0.03] border-white/[0.07] text-slate-300 hover:bg-white/10 hover:text-white'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className={`inline-flex h-7 min-w-[34px] items-center justify-center rounded-md px-1.5 text-[11px] font-black shrink-0 ${
                            isCurrent
                              ? 'bg-white/20 text-white'
                              : isWatched
                                ? 'bg-primary/25 text-purple-200'
                                : 'bg-white/10 text-slate-300'
                          }`}
                        >
                          {ep.number}
                        </span>
                        <span className="truncate text-xs font-semibold">
                          {subtitle || `Episode ${ep.number}`}
                        </span>
                      </div>
                      <span
                        className={`material-symbols-outlined !text-base shrink-0 ${
                          isCurrent ? 'text-white' : isWatched ? 'text-primary' : 'text-slate-500'
                        }`}
                        aria-hidden="true"
                      >
                        {isCurrent ? 'graphic_eq' : isWatched ? 'check_circle' : 'play_arrow'}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {episodeQuery.trim() && visibleEpisodeList.length === 0 && (
              <div className="py-8 text-center space-y-1.5">
                <span className="material-symbols-outlined !text-2xl text-slate-600" aria-hidden="true">
                  search_off
                </span>
                <p className="text-xs font-semibold text-slate-500">
                  No episodes matching &ldquo;{episodeQuery.trim()}&rdquo;
                </p>
              </div>
            )}

            {episodes.length === 0 && (
              <p className="py-8 text-center text-xs font-semibold text-slate-500">
                No episodes loaded yet.
              </p>
            )}
          </div>
        </aside>

        {/* Block 4: Series & Relations Switcher + About Anime Summary Card */}
        <div className="order-4 min-w-0 lg:col-start-1 lg:row-start-3 space-y-4">
          <SeriesRelationsSwitcher
            currentAnimeId={animeId}
            relations={relations}
            loading={relationsLoading}
            linkMode="watch"
          />

          {anime && (
            <section
              aria-label="About Anime"
              className="rounded-2xl border border-white/10 bg-[#0d0b14] p-4 sm:p-5 space-y-4"
            >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base sm:text-lg font-black text-white tracking-tight">
                About Anime
              </h2>
              {animeId > 0 && (
                <Link
                  to={`/info/${animeId}`}
                  className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-200 hover:bg-primary hover:border-primary hover:text-white transition-colors"
                >
                  <span>View Details</span>
                  <span className="material-symbols-outlined !text-sm" aria-hidden="true">
                    chevron_right
                  </span>
                </Link>
              )}
            </div>

            <div className="flex flex-col sm:flex-row gap-4">
              {anime.image && (
                <Link to={animeId ? `/info/${animeId}` : '#'} className="shrink-0 self-start">
                  <img
                    src={anime.image}
                    alt={titleText}
                    loading="lazy"
                    className="w-24 sm:w-28 aspect-[2/3] rounded-xl object-cover border border-white/10 shadow-lg hover:border-primary/50 transition-colors"
                  />
                </Link>
              )}

              <div className="min-w-0 flex-1 space-y-2.5">
                <h3 className="text-base sm:text-lg font-black text-white leading-snug">
                  {titleText}
                </h3>

                <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-bold">
                  <span className="inline-flex items-center gap-1 rounded-md bg-white/10 px-2 py-0.5 text-slate-200">
                    <span className="material-symbols-outlined !text-xs text-primary" aria-hidden="true">
                      tv
                    </span>
                    {episodes.length || anime.totalEpisodes || '?'} EP
                  </span>
                  {anime.type && (
                    <span className="rounded-md bg-white/10 px-2 py-0.5 text-slate-300 uppercase">
                      {anime.type}
                    </span>
                  )}
                  {anime.status && (
                    <span className="rounded-md bg-primary/20 border border-primary/35 px-2 py-0.5 text-purple-200 uppercase">
                      {anime.status}
                    </span>
                  )}
                  {anime.rating && (
                    <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/15 border border-amber-400/30 px-2 py-0.5 text-amber-200">
                      <span className="material-symbols-outlined !text-xs" aria-hidden="true">star</span>
                      {anime.rating}
                    </span>
                  )}
                </div>

                {sanitizedSynopsis && (
                  <p className="text-xs sm:text-sm text-slate-400 leading-relaxed line-clamp-4">
                    {sanitizedSynopsis}
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 pt-1 text-xs text-slate-400">
                  {anime.releaseDate && (
                    <span>
                      <span className="text-slate-500 font-semibold">Year: </span>
                      <span className="text-slate-200 font-medium">{anime.releaseDate}</span>
                    </span>
                  )}
                  {anime.genres && anime.genres.length > 0 && (
                    <span>
                      <span className="text-slate-500 font-semibold">Genres: </span>
                      <span className="text-slate-200 font-medium">
                        {anime.genres.slice(0, 4).join(', ')}
                      </span>
                    </span>
                  )}
                  </div>
                </div>
              </div>
            </section>
          )}
        </div>
      </div>

      <WatchShortcutsModal isOpen={showShortcuts} onClose={() => setShowShortcuts(false)} />
    </div>
  );
};

export default Watch;
