import React, { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { useParams, useSearchParams, useNavigate, Link } from 'react-router-dom';
import Hls from 'hls.js';
import { anirakuService } from '../services/anirakuService';
import { fetchSkipTimes, SkipTimes } from '../services/skipTimes';
import { Anime, Episode, EpisodeServer, StreamData } from '../types';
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

/** AniList descriptions can carry markup. The sidebar renders plain text. */
function stripHtml(value?: string): string {
  return (value || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

interface EpisodeRowProps {
  episode: Episode;
  current: boolean;
  watched: boolean;
  lang: 'sub' | 'dub';
  fallbackImage?: string;
  onSelect: () => void;
  rowRef?: React.Ref<HTMLButtonElement>;
}

const EpisodeRow: React.FC<EpisodeRowProps> = ({
  episode,
  current,
  watched,
  lang,
  fallbackImage,
  onSelect,
  rowRef,
}) => {
  const subtitle = episodeSubtitle(episode);
  const image = episode.image || fallbackImage;
  const blurb = stripHtml(episode.description);
  return (
    <button
      ref={rowRef}
      type="button"
      onClick={onSelect}
      aria-current={current ? 'true' : undefined}
      aria-label={`Episode ${episode.number}${subtitle ? `: ${subtitle}` : ''}${current ? ' (playing)' : watched ? ' (watched)' : ''}`}
      className={`group/ep w-full flex gap-2.5 p-2 rounded-xl border text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70 ${
        current
          ? 'bg-primary/15 border-primary/50'
          : watched
          ? 'bg-primary/[0.05] border-primary/20 hover:bg-primary/10'
          : 'bg-white/[0.02] border-transparent hover:bg-white/[0.06] hover:border-white/10'
      }`}
    >
      <div className="relative w-[88px] sm:w-24 shrink-0 aspect-video rounded-lg overflow-hidden bg-white/5 border border-white/5">
        {image ? (
          <img
            src={image}
            alt=""
            loading="lazy"
            className="w-full h-full object-cover opacity-80 group-hover/ep:opacity-100 transition-opacity"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-slate-600">
            <span className="material-symbols-outlined !text-xl" aria-hidden="true">movie</span>
          </div>
        )}
        <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 to-transparent px-1.5 pb-1 pt-3 text-[9px] font-black text-white">
          EP {episode.number}
        </span>
        {current && (
          <span className="absolute inset-0 flex items-center justify-center bg-black/35">
            <span className="material-symbols-outlined !text-xl text-white" aria-hidden="true">graphic_eq</span>
          </span>
        )}
      </div>
      <div className="min-w-0 flex-1 py-0.5">
        <p className={`text-[11px] font-bold leading-snug line-clamp-2 ${current ? 'text-white' : 'text-slate-200'}`}>
          {subtitle || `Episode ${episode.number}`}
        </p>
        {blurb && (
          <p className="text-[10px] text-slate-500 line-clamp-2 mt-0.5">{blurb}</p>
        )}
        <div className="flex flex-wrap items-center gap-1.5 mt-1">
          <span className={`text-[8px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded ${current ? 'bg-white/20 text-white' : 'bg-primary/15 text-primary'}`}>
            {lang}
          </span>
          {current && <span className="text-[8px] font-black uppercase tracking-wider text-white/80">Playing</span>}
          {watched && !current && <span className="text-[8px] font-black uppercase tracking-wider text-slate-500">Watched</span>}
        </div>
      </div>
    </button>
  );
};

interface RangePickerProps {
  ranges: Array<{ label: string; start: number; end: number }>;
  value: number;
  onChange: (index: number) => void;
  compact?: boolean;
}

const RangePicker: React.FC<RangePickerProps> = ({ ranges, value, onChange, compact }) => {
  const current = Math.min(value, Math.max(0, ranges.length - 1));
  const buttonClass = `${compact ? 'size-8' : 'size-9'} flex items-center justify-center rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-white disabled:opacity-30 disabled:pointer-events-none transition-all shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70`;
  return (
    <div className="flex items-center gap-1.5 min-w-0">
      <button
        type="button"
        onClick={() => onChange(Math.max(0, current - 1))}
        disabled={current <= 0}
        aria-label="Previous episode range"
        className={buttonClass}
      >
        <span className="material-symbols-outlined !text-lg" aria-hidden="true">chevron_left</span>
      </button>
      <div className="relative flex-1 min-w-0">
        <select
          aria-label="Episode range"
          value={current}
          onChange={(e) => onChange(Number(e.target.value))}
          className={`w-full appearance-none bg-white/5 hover:bg-white/10 border border-white/10 focus:border-primary/60 rounded-lg pl-2.5 pr-8 ${compact ? 'py-1.5 text-[10px]' : 'py-2 text-[11px]'} font-black uppercase tracking-wider text-white outline-none cursor-pointer transition-colors`}
        >
          {ranges.map((range, idx) => (
            <option key={range.label} value={idx} className="bg-card-dark text-white">
              Episodes {range.label}
            </option>
          ))}
        </select>
        <span className="material-symbols-outlined !text-base absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" aria-hidden="true">expand_more</span>
      </div>
      <button
        type="button"
        onClick={() => onChange(Math.min(ranges.length - 1, current + 1))}
        disabled={current >= ranges.length - 1}
        aria-label="Next episode range"
        className={buttonClass}
      >
        <span className="material-symbols-outlined !text-lg" aria-hidden="true">chevron_right</span>
      </button>
    </div>
  );
};

const PLAYER_CONTROL_BUTTON = 'inline-flex items-center justify-center size-9 sm:size-10 rounded-full text-white/90 hover:text-white hover:bg-white/10 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/80 shrink-0';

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
  const [selectedServerKey, setSelectedServerKey] = useState<string>('');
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
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [playerNotice, setPlayerNotice] = useState<string | null>(null);
  const [isBuffering, setIsBuffering] = useState(false);
  const [episodeOrder, setEpisodeOrder] = useState<'asc' | 'desc'>('asc');
  const [hideWatched, setHideWatched] = useState(false);

  const videoRef = useRef<HTMLVideoElement>(null);
  const playerContainerRef = useRef<HTMLDivElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const subBlobUrlsRef = useRef<Record<number, string>>({});
  const subAbortRef = useRef<AbortController | null>(null);
  const hideControlsTimer = useRef<number | undefined>(undefined);
  const noticeTimer = useRef<number | undefined>(undefined);
  const currentRowRef = useRef<HTMLButtonElement | null>(null);
  const sidebarListRef = useRef<HTMLDivElement>(null);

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
            setSelectedServerKey(`${fallback.provider || ''}:${fallback.name}`);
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
    setSelectedServerKey('');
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
    setSelectedServerKey(`${server.provider || ''}:${server.name}`);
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
  const titleText = typeof anime?.title === 'string' ? anime.title : anime?.title?.english || anime?.title?.romaji || 'Anime';
  const animeYear = anime?.releaseDate?.match(/\b(19|20)\d{2}\b/)?.[0] || null;
  const plainDescription = stripHtml(anime?.description);
  const currentSubtitle = currentEp ? episodeSubtitle(currentEp) : null;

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

  const showPlayerNotice = useCallback((message: string) => {
    setPlayerNotice(message);
    window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setPlayerNotice(null), 3000);
  }, []);

  const revealControls = useCallback(() => {
    setControlsVisible(true);
    window.clearTimeout(hideControlsTimer.current);
    const video = videoRef.current;
    if (video && !video.paused) {
      hideControlsTimer.current = window.setTimeout(() => setControlsVisible(false), 3200);
    }
  }, []);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    revealControls();
    if (video.paused) video.play().catch(() => {});
    else video.pause();
  }, [revealControls]);

  const seekBy = useCallback((delta: number) => {
    const video = videoRef.current;
    if (!video) return;
    video.currentTime = getSeekTarget(video.currentTime, delta, video.duration);
    setCurrentTime(video.currentTime);
    revealControls();
  }, [revealControls]);

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    if (!video.muted && video.volume === 0) video.volume = 0.5;
  }, []);

  const handleVolumeChange = (next: number) => {
    const video = videoRef.current;
    if (!video) return;
    video.volume = Math.min(1, Math.max(0, next));
    video.muted = next === 0;
  };

  const toggleFullscreen = useCallback(async () => {
    const container = playerContainerRef.current;
    const video = videoRef.current;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
        return;
      }
      if (container?.requestFullscreen) {
        await container.requestFullscreen();
        return;
      }
      const iosVideo = video as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
      iosVideo?.webkitEnterFullscreen?.();
    } catch {
      showPlayerNotice('Fullscreen is not available in this browser.');
    }
  }, [showPlayerNotice]);

  const togglePiP = useCallback(async () => {
    const video = videoRef.current;
    if (!video) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (document.pictureInPictureEnabled && video.requestPictureInPicture) {
        await video.requestPictureInPicture();
      } else {
        showPlayerNotice('Picture in picture is not supported here.');
      }
    } catch {
      showPlayerNotice('Picture in picture is not available.');
    }
  }, [showPlayerNotice]);

  const captureScreenshot = useCallback(() => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) {
      showPlayerNotice('The frame is not ready yet.');
      return;
    }
    try {
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Canvas unavailable');
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(blob => {
        if (!blob) {
          showPlayerNotice('Screenshot failed.');
          return;
        }
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        const name = (titleText || 'anime').replace(/[^a-z0-9]+/gi, '-').toLowerCase();
        link.href = url;
        link.download = `${name}-ep-${episodeNumber}-${Math.floor(video.currentTime)}s.png`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        showPlayerNotice('Screenshot saved.');
      }, 'image/png');
    } catch {
      showPlayerNotice('The stream blocks screenshots.');
    }
  }, [episodeNumber, showPlayerNotice, titleText]);

  const changePlaybackRate = (rate: number) => {
    const video = videoRef.current;
    if (video) video.playbackRate = rate;
    setPlaybackRate(rate);
  };

  // Mirror the video element's state into the custom control bar.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const syncTime = () => setCurrentTime(video.currentTime);
    const syncBuffered = () => {
      setBufferedEnd(video.buffered.length > 0 ? video.buffered.end(video.buffered.length - 1) : 0);
    };
    const syncVolume = () => {
      setVolume(video.volume);
      setMuted(video.muted);
    };
    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);
    const onWaiting = () => setIsBuffering(true);
    const onPlaying = () => {
      setIsPlaying(true);
      setIsBuffering(false);
    };
    const onCanPlay = () => setIsBuffering(false);
    const onRate = () => setPlaybackRate(video.playbackRate);
    const onEnded = () => {
      setIsPlaying(false);
      setIsBuffering(false);
      setControlsVisible(true);
    };
    const onEmptied = () => {
      setCurrentTime(0);
      setBufferedEnd(0);
      setIsPlaying(false);
      setIsBuffering(false);
    };

    video.addEventListener('timeupdate', syncTime);
    video.addEventListener('seeking', syncTime);
    video.addEventListener('seeked', syncTime);
    video.addEventListener('progress', syncBuffered);
    video.addEventListener('loadedmetadata', syncBuffered);
    video.addEventListener('durationchange', syncBuffered);
    video.addEventListener('volumechange', syncVolume);
    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPause);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('playing', onPlaying);
    video.addEventListener('canplay', onCanPlay);
    video.addEventListener('ratechange', onRate);
    video.addEventListener('ended', onEnded);
    video.addEventListener('emptied', onEmptied);
    return () => {
      video.removeEventListener('timeupdate', syncTime);
      video.removeEventListener('seeking', syncTime);
      video.removeEventListener('seeked', syncTime);
      video.removeEventListener('progress', syncBuffered);
      video.removeEventListener('loadedmetadata', syncBuffered);
      video.removeEventListener('durationchange', syncBuffered);
      video.removeEventListener('volumechange', syncVolume);
      video.removeEventListener('play', onPlay);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('canplay', onCanPlay);
      video.removeEventListener('ratechange', onRate);
      video.removeEventListener('ended', onEnded);
      video.removeEventListener('emptied', onEmptied);
    };
  }, []);

  useEffect(() => {
    const onChange = () => setIsFullscreen(document.fullscreenElement === playerContainerRef.current);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  useEffect(() => {
    if (settingsOpen) {
      window.clearTimeout(hideControlsTimer.current);
      setControlsVisible(true);
      return;
    }
    revealControls();
    return () => window.clearTimeout(hideControlsTimer.current);
  }, [isPlaying, settingsOpen, revealControls]);

  useEffect(() => {
    if (!settingsOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSettingsOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [settingsOpen]);

  useEffect(() => () => {
    window.clearTimeout(hideControlsTimer.current);
    window.clearTimeout(noticeTimer.current);
  }, []);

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
          togglePlay();
          break;
        case 'arrowleft':
        case 'j':
          e.preventDefault();
          seekBy(-10);
          break;
        case 'arrowright':
        case 'l':
          e.preventDefault();
          seekBy(10);
          break;
        case 'm':
          toggleMute();
          break;
        case 'f':
          e.preventDefault();
          toggleFullscreen();
          break;
        case 's':
          e.preventDefault();
          captureScreenshot();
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
  }, [nextEpisode, prevEpisode, goToEpisode, showSidebar, togglePlay, seekBy, toggleMute, toggleFullscreen, captureScreenshot]);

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

  const sidebarEpisodes = useMemo(() => {
    const base = episodeQuery.trim() ? drawerMatches : visibleEpisodes;
    const filtered = hideWatched
      ? base.filter(ep => !watchHistory.includes(ep.id) || ep.id === episodeId || ep.number === episodeNumber)
      : base;
    return [...filtered]
      .sort((a, b) => (episodeOrder === 'asc' ? a.number - b.number : b.number - a.number))
      .slice(0, 100);
  }, [episodeQuery, drawerMatches, visibleEpisodes, episodeOrder, hideWatched, watchHistory, episodeId, episodeNumber]);

  const reportUrl = useMemo(() => {
    const params = new URLSearchParams({
      title: `[Playback] ${titleText} episode ${episodeNumber}`,
      body: [
        `Anime: ${titleText}`,
        `Anime ID: ${animeId}`,
        `Episode: ${episodeNumber}`,
        `Episode ID: ${episodeId || 'unknown'}`,
        `Audio: ${lang.toUpperCase()}`,
        `Server: ${activeProvider || servers[0]?.name || 'auto'}`,
        `Error: ${error || 'none'}`,
        '',
        'What happened:',
      ].join('\n'),
      labels: 'bug',
    });
    return `https://github.com/TejasRajkumarS/AniLust/issues/new?${params.toString()}`;
  }, [titleText, animeId, episodeNumber, episodeId, lang, activeProvider, servers, error]);

  useEffect(() => {
    if (episodeQuery.trim()) return;
    const timer = window.setTimeout(() => {
      const row = currentRowRef.current;
      const list = sidebarListRef.current;
      if (!row || !list) return;
      const rowRect = row.getBoundingClientRect();
      const listRect = list.getBoundingClientRect();
      if (rowRect.height === 0 || listRect.height === 0) return;
      if (rowRect.top < listRect.top) list.scrollTop -= listRect.top - rowRect.top + 8;
      else if (rowRect.bottom > listRect.bottom) list.scrollTop += rowRect.bottom - listRect.bottom + 8;
    }, 150);
    return () => window.clearTimeout(timer);
  }, [episodeId, epRangeIndex, episodeOrder, episodeQuery, showSidebar]);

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

  const playedPercent = videoDuration > 0 ? Math.min(100, (currentTime / videoDuration) * 100) : 0;
  const bufferedPercent = videoDuration > 0 ? Math.min(100, (bufferedEnd / videoDuration) * 100) : 0;
  const volumeIcon = muted || volume === 0 ? 'volume_off' : volume < 0.5 ? 'volume_down' : 'volume_up';

  return (
    <div className={`px-3 sm:px-6 lg:px-8 pt-2 pb-28 md:pb-14 mx-auto w-full space-y-4 sm:space-y-5 transition-all ${theaterWide ? 'max-w-full' : 'max-w-[1700px]'}`}>
      {/* Breadcrumb bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 min-w-0 text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-slate-400">
          <Link to="/" className="hover:text-white transition-colors shrink-0">Home</Link>
          <span className="material-symbols-outlined !text-sm text-slate-600 shrink-0" aria-hidden="true">chevron_right</span>
          {animeId ? (
            <Link to={`/info/${animeId}`} className="hover:text-white transition-colors truncate max-w-[120px] sm:max-w-[260px]">
              {titleText}
            </Link>
          ) : (
            <span className="truncate max-w-[120px] sm:max-w-[260px]">{titleText}</span>
          )}
          <span className="material-symbols-outlined !text-sm text-slate-600 shrink-0" aria-hidden="true">chevron_right</span>
          <span className="text-primary shrink-0">Episode {currentEp?.number ?? episodeNumber}</span>
        </nav>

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

      <div className="grid grid-cols-1 gap-4 sm:gap-5 2xl:grid-cols-[220px_minmax(0,1fr)_320px] 2xl:items-start">
        {/* Left column: poster and anime info */}
        <aside className="hidden 2xl:block 2xl:order-1 space-y-4 2xl:sticky 2xl:top-4">
          <div className="rounded-2xl overflow-hidden border border-primary/15 bg-card-dark/60 shadow-[0_15px_50px_-25px_rgba(168,85,247,0.5)]">
            {anime?.image ? (
              <img
                src={anime.image}
                alt={titleText}
                className="w-full aspect-[3/4] object-cover"
              />
            ) : (
              <div className="w-full aspect-[3/4] flex items-center justify-center text-slate-600">
                <span className="material-symbols-outlined !text-5xl" aria-hidden="true">movie</span>
              </div>
            )}
          </div>

          <div className="space-y-2.5">
            <h1 className="text-base font-black text-white leading-tight">{titleText}</h1>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
              {anime?.type && <span>{anime.type}</span>}
              {animeYear && (
                <>
                  <span className="text-slate-600">/</span>
                  <span>{animeYear}</span>
                </>
              )}
              {anime?.status && (
                <>
                  <span className="text-slate-600">/</span>
                  <span className="capitalize">{anime.status.replace(/_/g, ' ').toLowerCase()}</span>
                </>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-xl border border-white/5 bg-white/[0.03] px-3 py-2">
                <span className="block text-[9px] font-black uppercase tracking-wider text-slate-500">Score</span>
                <span className="inline-flex items-center gap-1 text-sm font-black text-white">
                  {anime?.rating ? (
                    <>
                      <span className="material-symbols-outlined !text-sm text-yellow-400" aria-hidden="true">star</span>
                      {(anime.rating / 10).toFixed(1)}
                    </>
                  ) : 'N/A'}
                </span>
              </div>
              <div className="rounded-xl border border-white/5 bg-white/[0.03] px-3 py-2">
                <span className="block text-[9px] font-black uppercase tracking-wider text-slate-500">Episodes</span>
                <span className="text-sm font-black text-white">{anime?.episodes?.length || anime?.totalEpisodes || 'N/A'}</span>
              </div>
            </div>

            {anime?.genres?.length ? (
              <div className="flex flex-wrap gap-1.5">
                {anime.genres.slice(0, 4).map(genre => (
                  <span key={genre} className="px-2 py-1 rounded-md bg-white/5 border border-white/10 text-[9px] font-bold uppercase tracking-wider text-slate-300">
                    {genre}
                  </span>
                ))}
              </div>
            ) : null}

            {plainDescription && (
              <p className="text-[11px] leading-relaxed text-slate-400 line-clamp-6">{plainDescription}</p>
            )}

            {animeId && (
              <Link to={`/info/${animeId}`} className="inline-flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-primary hover:text-white transition-colors">
                Details
                <span className="material-symbols-outlined !text-sm" aria-hidden="true">arrow_forward</span>
              </Link>
            )}
          </div>
        </aside>

        {/* Center column: player, report banner, servers, compact info, inline episodes */}
        <div className="order-2 min-w-0 space-y-4">
          <div className="2xl:hidden min-w-0">
            <h1 className="text-lg sm:text-2xl font-black text-white tracking-tight truncate">{titleText}</h1>
            <p className="text-[11px] sm:text-xs font-bold text-slate-400 truncate">
              Episode {currentEp?.number ?? episodeNumber}
              {currentSubtitle ? `: ${currentSubtitle}` : ''}
            </p>
          </div>

          {/* Player stage */}
          <div
            ref={playerContainerRef}
            className={`player-stage player-touch group relative w-full aspect-video max-h-[70dvh] md:max-h-[min(75dvh,calc(100dvh_-_16.5rem))] bg-[#07030d] rounded-2xl md:rounded-3xl overflow-hidden border border-primary/20 shadow-[0_0_0_1px_rgba(168,85,247,0.12),0_25px_70px_-15px_rgba(0,0,0,0.9),0_0_60px_-18px_rgba(168,85,247,0.55)] ${!controlsVisible && isPlaying && !settingsOpen ? 'cursor-none' : ''}`}
            onPointerMove={() => {
              if (!settingsOpen) revealControls();
            }}
            onPointerLeave={() => {
              if (isPlaying && !settingsOpen) setControlsVisible(false);
            }}
            onClick={() => {
              if (settingsOpen) {
                setSettingsOpen(false);
                return;
              }
              if (loading || error || autoNextCountdown !== null) return;
              togglePlay();
            }}
          >
            <video
              ref={videoRef}
              className="watch-video absolute inset-0 w-full h-full object-contain bg-transparent"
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
                      default={idx === activeSubIndex}
                    />
                  );
                })}
            </video>

            {loading && (
              <div role="status" className="absolute inset-0 bg-[#07030d]/90 backdrop-blur-md flex flex-col items-center justify-center p-6 text-center z-40">
                <div className="animate-spin motion-reduce:animate-none rounded-full h-12 w-12 sm:h-16 sm:w-16 border-4 border-white/10 border-t-primary shadow-[0_0_50px_rgba(168,85,247,0.35)]" aria-hidden="true"></div>
                <p className="mt-5 text-[10px] sm:text-xs font-black uppercase tracking-[0.3em] text-slate-300 animate-pulse motion-reduce:animate-none">
                  Resolving stream
                </p>
                {slowLoading && (
                  <p className="mt-2 text-[11px] text-slate-400 max-w-xs font-medium">
                    The streaming server is starting. Cold starts can take 20 to 30 seconds.
                  </p>
                )}
              </div>
            )}

            {!loading && error && (
              <div className="absolute inset-0 bg-[#07030d]/95 flex flex-col items-center justify-center p-6 text-center z-40">
                <div role="alert" className="flex flex-col items-center">
                  <div className="size-16 sm:size-20 bg-red-500/10 rounded-full flex items-center justify-center mb-4 sm:mb-6 border border-red-500/20">
                    <span className="material-symbols-outlined text-red-500 text-3xl sm:text-4xl" aria-hidden="true">sensors_off</span>
                  </div>
                  <h2 className="text-lg sm:text-2xl font-black text-white mb-2 uppercase tracking-tight">Playback unavailable</h2>
                  <p className="text-slate-400 max-w-md mx-auto mb-6 text-xs sm:text-sm leading-relaxed">{error}</p>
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

            {!loading && !error && resumeNotice && (
              <div className="absolute top-3 left-3 z-30 glass-effect border border-primary/25 rounded-xl px-3 py-2 text-[11px] font-bold text-white flex items-center gap-1.5 pointer-events-none shadow-lg shadow-primary/10">
                <span className="material-symbols-outlined !text-sm text-primary" aria-hidden="true">history</span>
                Resuming from {resumeNotice}
              </div>
            )}

            {!loading && !error && skipPrompt && !settingsOpen && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  skipRange(skipPrompt);
                }}
                className="absolute bottom-24 right-3 z-30 glass-effect border border-primary/30 rounded-xl min-h-11 sm:min-h-9 px-4 py-2.5 text-[11px] font-black uppercase tracking-widest text-white hover:border-primary/60 hover:text-primary transition-all flex items-center gap-1.5 animate-fade-in shadow-lg shadow-primary/20"
              >
                <span className="material-symbols-outlined !text-base text-primary" aria-hidden="true">fast_forward</span>
                Skip {skipPrompt === 'intro' ? 'Intro' : 'Outro'}
              </button>
            )}

            {autoNextCountdown !== null && nextEpisode && (
              <div className="absolute inset-0 z-50 bg-[#07030d]/90 backdrop-blur-md flex flex-col items-center justify-center gap-3 p-6 text-center">
                <span className="sr-only" role="status">
                  Up next: Episode {nextEpisode.number}
                  {nextEpisode.title ? `, ${nextEpisode.title}` : ''}. Starting in {AUTO_NEXT_SECONDS} seconds.
                </span>
                <p className="text-[10px] font-black uppercase tracking-[0.3em] text-primary">Up next</p>
                <h3 className="text-xl sm:text-2xl font-black text-white tracking-tight">Episode {nextEpisode.number}</h3>
                {nextEpisode.title && (
                  <p className="text-xs sm:text-sm text-slate-300 font-bold max-w-md line-clamp-1">{nextEpisode.title}</p>
                )}
                <p className="text-[11px] font-black uppercase tracking-widest text-slate-400">Starting in {autoNextCountdown}s</p>
                <div className="flex flex-wrap items-center justify-center gap-3 mt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setAutoNextCountdown(null);
                      goToEpisode(nextEpisode);
                    }}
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

            {!loading && !error && autoNextCountdown === null && (
              <>
                {!isPlaying && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      togglePlay();
                    }}
                    aria-label="Play"
                    className="absolute inset-0 z-20 flex items-center justify-center"
                  >
                    <span className="size-16 sm:size-20 rounded-full bg-black/55 backdrop-blur-md border border-white/20 text-white flex items-center justify-center shadow-2xl hover:scale-105 transition-transform">
                      <span className="material-symbols-outlined !text-4xl sm:!text-5xl" aria-hidden="true">play_arrow</span>
                    </span>
                  </button>
                )}

                {isBuffering && (
                  <div className="absolute inset-0 z-20 flex items-center justify-center pointer-events-none" aria-hidden="true">
                    <div className="size-10 rounded-full border-2 border-white/20 border-t-primary animate-spin motion-reduce:animate-none" />
                  </div>
                )}

                {playerNotice && (
                  <div role="status" className="absolute top-3 left-1/2 -translate-x-1/2 z-40 glass-effect border border-primary/25 rounded-xl px-3 py-2 text-[11px] font-bold text-white shadow-lg shadow-primary/10 pointer-events-none">
                    {playerNotice}
                  </div>
                )}

                <div
                  className={`player-controls absolute inset-x-0 bottom-0 z-30 bg-gradient-to-t from-black/95 via-black/70 to-transparent px-3 sm:px-4 pb-2.5 pt-12 transition-opacity duration-300 ${controlsVisible || !isPlaying ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
                  onClick={(e) => e.stopPropagation()}
                  onPointerMove={(e) => {
                    e.stopPropagation();
                    if (!settingsOpen) revealControls();
                  }}
                >
                  <div className="relative h-4 -mx-1 flex items-center rounded-full focus-within:ring-2 focus-within:ring-primary/70">
                    <div className="relative h-1.5 w-full rounded-full bg-white/20 overflow-hidden">
                      <div className="absolute inset-y-0 left-0 bg-white/30" style={{ width: `${bufferedPercent}%` }} />
                      <div className="absolute inset-y-0 left-0 bg-primary" style={{ width: `${playedPercent}%` }} />
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(0, Math.floor(videoDuration))}
                      step={1}
                      value={Math.min(currentTime, Math.floor(videoDuration) || 0)}
                      onChange={(e) => {
                        const next = Number(e.target.value);
                        setCurrentTime(next);
                        const video = videoRef.current;
                        if (video) video.currentTime = next;
                      }}
                      aria-label="Seek"
                      aria-valuetext={`${formatPlaybackTime(currentTime)} of ${formatPlaybackTime(videoDuration)}`}
                      className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                    />
                  </div>

                  <div className="mt-1 flex items-center gap-0.5 sm:gap-1">
                    <button type="button" onClick={togglePlay} aria-label={isPlaying ? 'Pause' : 'Play'} className={PLAYER_CONTROL_BUTTON}>
                      <span className="material-symbols-outlined !text-xl sm:!text-2xl" aria-hidden="true">{isPlaying ? 'pause' : 'play_arrow'}</span>
                    </button>
                    <button type="button" onClick={() => seekBy(-10)} aria-label="Back 10 seconds" className={PLAYER_CONTROL_BUTTON}>
                      <span className="material-symbols-outlined !text-xl sm:!text-2xl" aria-hidden="true">replay_10</span>
                    </button>
                    <button type="button" onClick={() => seekBy(10)} aria-label="Forward 10 seconds" className={PLAYER_CONTROL_BUTTON}>
                      <span className="material-symbols-outlined !text-xl sm:!text-2xl" aria-hidden="true">forward_10</span>
                    </button>

                    <div className="flex items-center">
                      <button type="button" onClick={toggleMute} aria-label={muted ? 'Unmute' : 'Mute'} className={PLAYER_CONTROL_BUTTON}>
                        <span className="material-symbols-outlined !text-xl sm:!text-2xl" aria-hidden="true">{volumeIcon}</span>
                      </button>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={muted ? 0 : volume}
                        onChange={(e) => handleVolumeChange(Number(e.target.value))}
                        aria-label="Volume"
                        className="hidden sm:block w-16 lg:w-20 h-1 cursor-pointer accent-[#a855f7]"
                      />
                    </div>

                    <span className="ml-0.5 sm:ml-1 text-[10px] sm:text-[11px] font-bold tabular-nums text-white/90 whitespace-nowrap">
                      {formatPlaybackTime(currentTime)}
                      <span className="text-white/40 mx-0.5">/</span>
                      {formatPlaybackTime(videoDuration)}
                    </span>

                    <div className="ml-auto flex items-center gap-0.5 sm:gap-1">
                      <button type="button" onClick={captureScreenshot} aria-label="Save screenshot" title="Save screenshot (S)" className={`${PLAYER_CONTROL_BUTTON} hidden sm:inline-flex`}>
                        <span className="material-symbols-outlined !text-xl" aria-hidden="true">photo_camera</span>
                      </button>
                      {stream?.download && (
                        <a
                          href={stream.download}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label="Download episode"
                          title="Download episode"
                          className={`${PLAYER_CONTROL_BUTTON} hidden sm:inline-flex`}
                        >
                          <span className="material-symbols-outlined !text-xl" aria-hidden="true">download</span>
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => setSettingsOpen(open => !open)}
                        aria-label="Player settings"
                        aria-controls="player-settings"
                        aria-expanded={settingsOpen}
                        className={PLAYER_CONTROL_BUTTON}
                      >
                        <span className="material-symbols-outlined !text-xl" aria-hidden="true">settings</span>
                      </button>
                      <button type="button" onClick={togglePiP} aria-label="Picture in picture" title="Picture in picture" className={`${PLAYER_CONTROL_BUTTON} hidden sm:inline-flex`}>
                        <span className="material-symbols-outlined !text-xl" aria-hidden="true">picture_in_picture_alt</span>
                      </button>
                      <button type="button" onClick={toggleFullscreen} aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'} title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'} className={PLAYER_CONTROL_BUTTON}>
                        <span className="material-symbols-outlined !text-xl" aria-hidden="true">{isFullscreen ? 'fullscreen_exit' : 'fullscreen'}</span>
                      </button>
                    </div>
                  </div>
                </div>

                {settingsOpen && (
                  <>
                    <div
                      className="fixed inset-0 z-40"
                      aria-hidden="true"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSettingsOpen(false);
                      }}
                    />
                    <div
                      id="player-settings"
                      role="group"
                      aria-label="Player settings"
                      onClick={(e) => e.stopPropagation()}
                      className="fixed inset-x-3 bottom-24 z-[60] max-h-[65vh] overflow-y-auto rounded-2xl border border-white/10 bg-[#0b0714]/95 backdrop-blur-xl p-3.5 shadow-2xl space-y-3 text-left sm:absolute sm:inset-x-auto sm:right-3 sm:bottom-[4.75rem] sm:w-72 sm:max-h-none sm:overflow-visible sm:px-3 sm:py-2.5 sm:space-y-2"
                    >
                      <div>
                        <p className="text-[9px] font-black uppercase tracking-widest text-slate-400 mb-1.5">Playback speed</p>
                        <div className="grid grid-cols-6 gap-1">
                          {[0.5, 0.75, 1, 1.25, 1.5, 2].map(rate => (
                            <button
                              key={rate}
                              type="button"
                              onClick={() => changePlaybackRate(rate)}
                              aria-pressed={playbackRate === rate}
                              className={`min-h-10 sm:min-h-9 rounded-lg text-[10px] font-black uppercase tracking-wide transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70 ${
                                playbackRate === rate
                                  ? 'bg-[#9333ea] text-white'
                                  : 'bg-white/5 text-slate-300 hover:bg-white/10'
                              }`}
                            >
                              {rate}x
                            </button>
                          ))}
                        </div>
                      </div>

                      {qualities.length > 0 && (
                        <label className="block">
                          <span className="text-[9px] font-black uppercase tracking-widest text-slate-400">Quality</span>
                          <select
                            aria-label="Stream quality"
                            value={selectedQuality}
                            onChange={(e) => handleQualityChange(Number(e.target.value))}
                            className="mt-1 w-full min-h-10 sm:min-h-9 rounded-lg bg-white/5 border border-white/10 px-2.5 text-[11px] font-bold text-white outline-none cursor-pointer focus-visible:ring-2 focus-visible:ring-primary/70"
                          >
                            <option value={-1} className="bg-card-dark text-white">Auto</option>
                            {qualities.map(q => (
                              <option key={q.index} value={q.index} className="bg-card-dark text-white">{q.label}</option>
                            ))}
                          </select>
                        </label>
                      )}

                      {(hlsSubTracks.length > 0 || (stream?.subtitles?.length || 0) > 0) && (
                        <label className="block">
                          <span className="text-[9px] font-black uppercase tracking-widest text-slate-400">Captions</span>
                          <select
                            aria-label="Captions"
                            value={hlsSubTracks.length > 0 ? activeHlsSub : activeSubIndex}
                            onChange={(e) => handleSubtitleSelect(Number(e.target.value))}
                            className="mt-1 w-full min-h-10 sm:min-h-9 rounded-lg bg-white/5 border border-white/10 px-2.5 text-[11px] font-bold text-white outline-none cursor-pointer focus-visible:ring-2 focus-visible:ring-primary/70"
                          >
                            <option value={-1} className="bg-card-dark text-white">Captions off</option>
                            {hlsSubTracks.length > 0
                              ? hlsSubTracks.map(t => (
                                  <option key={t.index} value={t.index} className="bg-card-dark text-white">{t.label}</option>
                                ))
                              : stream?.subtitles?.map((sub, i) => (
                                  <option key={`${sub.url}-${i}`} value={i} className="bg-card-dark text-white">
                                    {sub.label || sub.lang || `Track ${i + 1}`}
                                  </option>
                                ))}
                          </select>
                        </label>
                      )}

                      <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/10">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-slate-300">Auto next</span>
                        <button
                          type="button"
                          onClick={toggleAutoNext}
                          aria-pressed={autoNext}
                          className={`min-h-10 sm:min-h-9 px-3 rounded-lg text-[10px] font-black uppercase tracking-wider border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70 ${
                            autoNext
                              ? 'bg-primary/20 text-primary border-primary/40'
                              : 'bg-white/5 text-slate-400 border-white/10'
                          }`}
                        >
                          {autoNext ? 'On' : 'Off'}
                        </button>
                      </div>

                      <div className="grid grid-cols-2 gap-1.5 pt-2 border-t border-white/10 sm:hidden">
                        <button
                          type="button"
                          onClick={captureScreenshot}
                          className="min-h-10 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-[10px] font-black uppercase tracking-wider text-white transition-colors"
                        >
                          Screenshot
                        </button>
                        <button
                          type="button"
                          onClick={togglePiP}
                          className="min-h-10 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-[10px] font-black uppercase tracking-wider text-white transition-colors"
                        >
                          Picture in picture
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </>
            )}
          </div>

          {/* Report banner */}
          <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-3 rounded-2xl border border-amber-400/20 bg-amber-400/[0.06] px-3.5 py-3">
            <span className="material-symbols-outlined !text-lg text-amber-300 shrink-0" aria-hidden="true">report</span>
            <p className="text-[11px] sm:text-xs font-medium text-amber-100/80 leading-snug flex-1">
              Episode not loading? Try another server first. If it still fails, report it.
            </p>
            <a
              href={reportUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-1.5 min-h-10 px-3.5 rounded-xl border border-amber-300/30 bg-amber-300/10 hover:bg-amber-300/20 text-amber-100 text-[10px] font-black uppercase tracking-widest transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300/70 shrink-0"
            >
              <span className="material-symbols-outlined !text-sm" aria-hidden="true">flag</span>
              Report episode
            </a>
          </div>

          {/* Server and quality strip */}
          <div className="player-touch bg-card-dark/60 border border-primary/10 rounded-2xl p-3.5 sm:p-4 space-y-3 shadow-[0_10px_40px_-20px_rgba(168,85,247,0.35)]">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[9px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-1 mr-0.5">
                <span className="material-symbols-outlined !text-sm text-primary" aria-hidden="true">dns</span>
                Servers
              </span>

              <div role="group" aria-label="Audio language" className="flex bg-white/5 rounded-lg border border-white/10 overflow-hidden">
                {(['sub', 'dub'] as const).map(l => (
                  <button
                    key={l}
                    type="button"
                    onClick={() => {
                      setActiveProvider('');
                      setSelectedServerKey('');
                      setLang(l);
                    }}
                    aria-pressed={lang === l}
                    className={`inline-flex items-center justify-center min-h-11 sm:min-h-9 px-3.5 py-1.5 text-[10px] font-black uppercase tracking-[0.2em] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/90 ${
                      lang === l ? 'bg-[#9333ea] text-white' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {l}
                  </button>
                ))}
              </div>

              {servers.map((srv, index) => {
                const key = `${srv.provider || 'srv'}:${srv.name}:${index}`;
                const isSelected = selectedServerKey
                  ? selectedServerKey === `${srv.provider || ''}:${srv.name}`
                  : servers[0] === srv;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => handleServerSwitch(srv)}
                    aria-pressed={isSelected}
                    title={srv.provider ? `${srv.name} (${srv.provider})` : srv.name}
                    className={`min-h-11 sm:min-h-9 px-2.5 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider border transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70 ${
                      isSelected
                        ? 'bg-primary/20 border-primary text-primary'
                        : 'bg-white/5 border-white/10 text-slate-400 hover:text-white hover:bg-white/10'
                    }`}
                  >
                    {srv.name}
                  </button>
                );
              })}

              {servers.length === 0 && (
                <span className="min-h-9 inline-flex items-center px-2.5 rounded-lg border border-white/10 bg-white/5 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  Auto
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-white/5">
              {qualities.length > 0 && (
                <div className="flex items-center gap-1.5 bg-white/5 rounded-lg border border-white/10 px-2.5 min-h-11 sm:min-h-9">
                  <span className="material-symbols-outlined !text-sm text-primary" aria-hidden="true">hd</span>
                  <select
                    aria-label="Stream quality"
                    value={selectedQuality}
                    onChange={(e) => handleQualityChange(Number(e.target.value))}
                    className="self-stretch bg-transparent text-white text-[11px] font-black uppercase tracking-wider cursor-pointer py-1 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70"
                  >
                    <option value={-1} className="bg-card-dark text-white">Auto</option>
                    {qualities.map(q => (
                      <option key={q.index} value={q.index} className="bg-card-dark text-white">{q.label}</option>
                    ))}
                  </select>
                </div>
              )}

              {(hlsSubTracks.length > 0 || (stream?.subtitles?.length || 0) > 0) && (
                <div className="flex items-center gap-1.5 bg-white/5 rounded-lg border border-white/10 px-2.5 min-h-11 sm:min-h-9 max-w-[220px]">
                  <span className={`material-symbols-outlined !text-sm text-primary ${subLoading ? 'animate-pulse motion-reduce:animate-none' : ''}`} aria-hidden="true">
                    closed_caption
                  </span>
                  <select
                    aria-label="Captions"
                    value={hlsSubTracks.length > 0 ? activeHlsSub : activeSubIndex}
                    onChange={(e) => handleSubtitleSelect(Number(e.target.value))}
                    className="self-stretch bg-transparent text-white text-[11px] font-black tracking-wide cursor-pointer truncate max-w-[165px] py-1 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70"
                  >
                    <option value={-1} className="bg-card-dark text-white">Captions off</option>
                    {hlsSubTracks.length > 0
                      ? hlsSubTracks.map(t => (
                          <option key={t.index} value={t.index} className="bg-card-dark text-white">{t.label}</option>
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
                  className="flex items-center gap-1.5 min-h-11 sm:min-h-9 px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 hover:text-white text-[10px] font-black uppercase tracking-widest transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70"
                >
                  <span className="material-symbols-outlined !text-sm" aria-hidden="true">download</span>
                  Download
                </a>
              )}

              <div className="flex w-full sm:w-auto items-center gap-2 sm:ml-auto">
                <button
                  type="button"
                  onClick={toggleAutoNext}
                  aria-pressed={autoNext}
                  title="Automatically continue to the next episode when this one finishes"
                  className={`flex items-center gap-1.5 min-h-11 sm:min-h-9 px-3 py-1.5 rounded-lg border text-[10px] font-black uppercase tracking-widest transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70 ${
                    autoNext
                      ? 'bg-primary/20 border-primary/40 text-white'
                      : 'bg-white/5 border-white/10 text-slate-400 hover:text-white hover:bg-white/10'
                  }`}
                >
                  <span className={`material-symbols-outlined !text-base ${autoNext ? 'text-primary' : ''}`} aria-hidden="true">playlist_play</span>
                  Auto next {autoNext ? 'On' : 'Off'}
                </button>
                <button
                  type="button"
                  onClick={() => prevEpisode && goToEpisode(prevEpisode)}
                  disabled={!prevEpisode}
                  className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 min-h-11 sm:min-h-9 px-3.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 disabled:opacity-35 disabled:pointer-events-none border border-white/10 text-white text-[10px] font-black uppercase tracking-widest transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70"
                >
                  <span className="material-symbols-outlined !text-base" aria-hidden="true">skip_previous</span>
                  Prev
                </button>
                <button
                  type="button"
                  onClick={() => nextEpisode && goToEpisode(nextEpisode)}
                  disabled={!nextEpisode}
                  className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 min-h-11 sm:min-h-9 px-3.5 py-1.5 rounded-lg bg-primary/20 hover:bg-[#9333ea] border border-primary/40 hover:border-[#9333ea] disabled:opacity-35 disabled:pointer-events-none text-white text-[10px] font-black uppercase tracking-widest transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
                >
                  Next
                  <span className="material-symbols-outlined !text-base" aria-hidden="true">skip_next</span>
                </button>
              </div>
            </div>

            <div className="hidden md:flex flex-wrap items-center gap-x-3 gap-y-1.5 pt-2 border-t border-white/5 text-[9px] text-slate-400 font-bold uppercase tracking-wider">
              <span><kbd className="px-1.5 py-0.5 bg-white/5 rounded border border-white/10 text-slate-300">Space</kbd> Play or pause</span>
              <span><kbd className="px-1.5 py-0.5 bg-white/5 rounded border border-white/10 text-slate-300">Left / Right</kbd> 10 seconds</span>
              <span><kbd className="px-1.5 py-0.5 bg-white/5 rounded border border-white/10 text-slate-300">F</kbd> Fullscreen</span>
              <span><kbd className="px-1.5 py-0.5 bg-white/5 rounded border border-white/10 text-slate-300">M</kbd> Mute</span>
              <span><kbd className="px-1.5 py-0.5 bg-white/5 rounded border border-white/10 text-slate-300">S</kbd> Screenshot</span>
              <span><kbd className="px-1.5 py-0.5 bg-white/5 rounded border border-white/10 text-slate-300">Shift + N / P</kbd> Next or previous episode</span>
            </div>
          </div>

          {/* Compact anime info below the player on smaller screens */}
          <section className="2xl:hidden flex gap-3.5 rounded-2xl border border-primary/10 bg-card-dark/50 p-3.5 sm:p-4">
            <div className="w-20 sm:w-24 shrink-0 aspect-[3/4] rounded-xl overflow-hidden border border-white/10 bg-white/5">
              {anime?.image ? (
                <img src={anime.image} alt={titleText} className="w-full h-full object-cover" loading="lazy" />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-slate-600">
                  <span className="material-symbols-outlined !text-2xl" aria-hidden="true">movie</span>
                </div>
              )}
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="text-sm sm:text-base font-black text-white truncate">{titleText}</h2>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1 text-[9px] sm:text-[10px] font-bold uppercase tracking-wider text-slate-400">
                {anime?.type && <span>{anime.type}</span>}
                {animeYear && <span>{animeYear}</span>}
                {anime?.status && <span className="capitalize">{anime.status.replace(/_/g, ' ').toLowerCase()}</span>}
                {anime?.rating ? (
                  <span className="inline-flex items-center gap-0.5 text-yellow-400">
                    <span className="material-symbols-outlined !text-xs" aria-hidden="true">star</span>
                    {(anime.rating / 10).toFixed(1)}
                  </span>
                ) : null}
              </div>
              {plainDescription && (
                <p className="text-[10px] sm:text-[11px] text-slate-400 leading-relaxed line-clamp-3 mt-1.5">{plainDescription}</p>
              )}
              {animeId && (
                <Link to={`/info/${animeId}`} className="inline-flex items-center gap-1 mt-1.5 text-[9px] font-black uppercase tracking-widest text-primary hover:text-white transition-colors">
                  Details
                  <span className="material-symbols-outlined !text-xs" aria-hidden="true">arrow_forward</span>
                </Link>
              )}
            </div>
          </section>

          {/* Inline episode selector for screens without the sidebar */}
          {episodes.length > 0 && (
            <section className="2xl:hidden bg-card-dark/50 border border-primary/10 rounded-2xl p-4 sm:p-5 space-y-3.5 shadow-[0_10px_40px_-20px_rgba(168,85,247,0.25)]">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="material-symbols-outlined !text-xl text-primary shrink-0" aria-hidden="true">video_library</span>
                  <div className="min-w-0">
                    <h2 className="text-base sm:text-lg font-black text-white uppercase tracking-tight leading-tight">
                      Episodes <span className="text-slate-500 text-xs ml-1">({episodes.length})</span>
                    </h2>
                    <p className="text-[10px] font-bold uppercase tracking-widest text-slate-500 mt-0.5 truncate">
                      {activeRange
                        ? `${activeRange.label} · EP ${currentEp?.number ?? episodeNumber} of ${episodes.length}`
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
                  <div className="flex-1 sm:max-w-xs">
                    <RangePicker ranges={episodeRanges} value={epRangeIndex} onChange={setEpRangeIndex} />
                  </div>
                  <span className="text-[10px] font-bold uppercase tracking-widest text-slate-500 ml-1 whitespace-nowrap">
                    Range {Math.min(epRangeIndex, episodeRanges.length - 1) + 1} of {episodeRanges.length}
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
                      aria-label={`Episode ${ep.number}${subtitle ? `: ${subtitle}` : ''}${isCurrent ? ' (playing)' : isWatched ? ' (watched)' : ''}`}
                      title={subtitle ? `EP ${ep.number}: ${subtitle}` : `Episode ${ep.number}`}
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
        </div>

        {/* Right column: episode list */}
        <aside
          aria-label="Episode list"
          className="hidden 2xl:flex 2xl:order-3 flex-col min-h-0 max-h-[calc(100dvh_-_11rem)] rounded-2xl border border-primary/10 bg-card-dark/50 overflow-hidden 2xl:sticky 2xl:top-4 shadow-[0_10px_40px_-20px_rgba(168,85,247,0.25)]"
        >
          <div className="p-3.5 border-b border-white/5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-sm font-black text-white uppercase tracking-wider">
                  Episodes <span className="text-slate-500">({episodes.length})</span>
                </h2>
                <p className="text-[9px] font-bold uppercase tracking-widest text-slate-500 mt-0.5 truncate">
                  {activeRange ? `${activeRange.label} of ${episodes.length}` : `${episodes.length} episode${episodes.length === 1 ? '' : 's'}`}
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setHideWatched(hide => !hide)}
                  aria-label={hideWatched ? 'Show watched episodes' : 'Hide watched episodes'}
                  aria-pressed={hideWatched}
                  title={hideWatched ? 'Show watched episodes' : 'Hide watched episodes'}
                  className={`size-9 flex items-center justify-center rounded-lg border transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70 ${
                    hideWatched
                      ? 'bg-primary/20 border-primary/40 text-primary'
                      : 'bg-white/5 hover:bg-white/10 border-white/10 text-slate-300 hover:text-white'
                  }`}
                >
                  <span className="material-symbols-outlined !text-base" aria-hidden="true">filter_list</span>
                </button>
                <button
                  type="button"
                  onClick={() => setEpisodeOrder(order => (order === 'asc' ? 'desc' : 'asc'))}
                  aria-label={episodeOrder === 'asc' ? 'Show newest episodes first' : 'Show oldest episodes first'}
                  title={episodeOrder === 'asc' ? 'Newest first' : 'Oldest first'}
                  className="size-9 flex items-center justify-center rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 hover:text-white transition-all shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70"
                >
                  <span className="material-symbols-outlined !text-base" aria-hidden="true">sort</span>
                </button>
              </div>
            </div>

            <div className="relative">
              <span className="material-symbols-outlined !text-lg absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none" aria-hidden="true">search</span>
              <input
                type="text"
                inputMode="search"
                value={episodeQuery}
                onChange={(e) => setEpisodeQuery(e.target.value)}
                placeholder="Search episode number or title"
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
                  <span className="material-symbols-outlined !text-base" aria-hidden="true">close</span>
                </button>
              )}
            </div>

            {episodeRanges.length > 1 && !episodeQuery.trim() && (
              <RangePicker ranges={episodeRanges} value={epRangeIndex} onChange={setEpRangeIndex} compact />
            )}

            {currentOutsideView && (
              <button
                type="button"
                onClick={() => setEpRangeIndex(currentRangeIdx)}
                className="w-full flex items-center justify-center gap-1.5 min-h-9 px-3 rounded-lg bg-primary/15 hover:bg-primary/25 border border-primary/40 text-primary hover:text-white text-[10px] font-black uppercase tracking-widest transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70"
              >
                <span className="material-symbols-outlined !text-sm" aria-hidden="true">my_location</span>
                Jump to EP {episodeNumber}
              </button>
            )}
          </div>

          <div ref={sidebarListRef} className="flex-1 min-h-0 overflow-y-auto hide-scrollbar p-2 space-y-1.5 overscroll-contain">
            {sidebarEpisodes.map(ep => {
              const isCurrent = ep.id === episodeId || ep.number === episodeNumber;
              const isWatched = watchHistory.includes(ep.id);
              return (
                <EpisodeRow
                  key={ep.id}
                  episode={ep}
                  current={isCurrent}
                  watched={isWatched}
                  lang={lang}
                  fallbackImage={anime?.image}
                  onSelect={() => goToEpisode(ep)}
                  rowRef={isCurrent ? currentRowRef : undefined}
                />
              );
            })}
            {episodeQuery.trim() && drawerMatches.length > 100 && (
              <p className="text-[9px] font-bold uppercase tracking-widest text-slate-500 text-center py-2">
                First 100 of {drawerMatches.length} matches. Refine the search.
              </p>
            )}
            {episodeQuery.trim() && drawerMatches.length === 0 && (
              <div className="text-center py-10 space-y-2">
                <span className="material-symbols-outlined !text-3xl text-slate-600" aria-hidden="true">search_off</span>
                <p className="text-[10px] font-black uppercase tracking-widest text-slate-500">
                  No episodes match "{episodeQuery.trim()}"
                </p>
              </div>
            )}
            {!episodeQuery.trim() && hideWatched && sidebarEpisodes.length === 0 && (
              <div className="text-center py-10 space-y-2">
                <span className="material-symbols-outlined !text-3xl text-slate-600" aria-hidden="true">visibility_off</span>
                <p className="text-[10px] font-black uppercase tracking-widest text-slate-500">
                  Every episode in this range is watched
                </p>
              </div>
            )}
            {!episodes.length && (
              <p className="text-slate-600 text-[10px] font-black uppercase tracking-widest text-center py-8">No episodes available</p>
            )}
          </div>

          <div className="p-3 border-t border-white/5">
            <button
              type="button"
              onClick={() => setShowSidebar(true)}
              aria-haspopup="dialog"
              aria-expanded={showSidebar}
              className="w-full min-h-10 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-[10px] font-black uppercase tracking-widest text-white transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70"
            >
              Open full episode list
            </button>
          </div>
        </aside>
      </div>

      {/* Slide-over episode drawer */}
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
                ? `${activeRange.label} of ${episodes.length}`
                : `${episodes.length} episode${episodes.length === 1 ? '' : 's'}`}
            </p>
          </div>
          <button
            type="button"
            onClick={closeSidebar}
            aria-label="Close episodes"
            className="size-10 flex items-center justify-center bg-white/5 rounded-xl border border-white/10 text-slate-400 hover:text-white hover:bg-white/10 transition-all shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70"
          >
            <span className="material-symbols-outlined" aria-hidden="true">close</span>
          </button>
        </div>

        <div className="relative mb-3">
          <span className="material-symbols-outlined !text-lg absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none" aria-hidden="true">search</span>
          <input
            type="text"
            inputMode="search"
            value={episodeQuery}
            onChange={(e) => setEpisodeQuery(e.target.value)}
            placeholder="Search by episode number or title"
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
              <span className="material-symbols-outlined !text-base" aria-hidden="true">close</span>
            </button>
          )}
        </div>

        {episodeRanges.length > 1 && !episodeQuery.trim() && (
          <div className="mb-3">
            <RangePicker ranges={episodeRanges} value={epRangeIndex} onChange={setEpRangeIndex} compact />
          </div>
        )}

        <div className="flex-1 overflow-y-auto hide-scrollbar space-y-1.5 -mx-1 px-1 pb-2 overscroll-contain">
          {drawerMatches.slice(0, 80).map(ep => {
            const isCurrent = ep.id === episodeId || ep.number === episodeNumber;
            const isWatched = watchHistory.includes(ep.id);
            return (
              <EpisodeRow
                key={ep.id}
                episode={ep}
                current={isCurrent}
                watched={isWatched}
                lang={lang}
                fallbackImage={anime?.image}
                onSelect={() => goToEpisode(ep)}
              />
            );
          })}
          {episodeQuery.trim() && drawerMatches.length > 80 && (
            <p className="text-[10px] font-bold uppercase tracking-widest text-slate-500 text-center py-2">
              First 80 of {drawerMatches.length} matches. Refine the search.
            </p>
          )}
          {episodeQuery.trim() && drawerMatches.length === 0 && (
            <div className="text-center py-10 space-y-2">
              <span className="material-symbols-outlined !text-3xl text-slate-600" aria-hidden="true">search_off</span>
              <p className="text-[10px] font-black uppercase tracking-widest text-slate-500">
                No episodes match "{episodeQuery.trim()}"
              </p>
            </div>
          )}
          {!episodes.length && (
            <p className="text-slate-600 text-[10px] font-black uppercase tracking-widest text-center py-8">No episodes available</p>
          )}
        </div>
      </aside>
    </div>
  );
};

export default Watch;
