import React, { useEffect, useRef, useState } from 'react';
import { SkipRange } from '../types';
import { formatPlaybackTime } from '../utils/playback';
import type { SubtitlePosition, SubtitleSize, SubtitleStyle } from './SubtitleOverlay';

export interface PlayerQualityOption {
  index: number;
  label: string;
  height?: number;
}

export interface PlayerSubtitleOption {
  key: string;
  label: string;
}

interface VideoControlsOverlayProps {
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  bufferedEnd: number;
  volume: number;
  muted: boolean;
  playbackRate: number;
  isFullscreen: boolean;
  theaterWide: boolean;
  pipSupported: boolean;
  controlsVisible: boolean;
  hasStream: boolean;
  subLoading: boolean;
  title: string;
  downloadUrl?: string;
  qualities: PlayerQualityOption[];
  selectedQuality: number;
  onQualityChange: (index: number) => void;
  subtitles: PlayerSubtitleOption[];
  activeSubKey: string;
  onSelectSubKey: (key: string) => void;
  onToggleCaptions: () => void;
  subSize: SubtitleSize;
  onSubSizeChange: (size: SubtitleSize) => void;
  subStyle: SubtitleStyle;
  onSubStyleChange: (style: SubtitleStyle) => void;
  subPosition: SubtitlePosition;
  onSubPositionChange: (pos: SubtitlePosition) => void;
  introRange?: SkipRange | null;
  outroRange?: SkipRange | null;
  settingsOpen: boolean;
  onToggleSettings: () => void;
  onCloseSettings: () => void;
  onTogglePlay: () => void;
  onSeekTo: (time: number) => void;
  onSeekDelta: (delta: number) => void;
  onVolumeChange: (volume: number) => void;
  onToggleMute: () => void;
  onPlaybackRateChange: (rate: number) => void;
  onTogglePip: () => void;
  onToggleTheater: () => void;
  onToggleFullscreen: () => void;
  onUserActivity: () => void;
}

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2];

/** Re:Anime-inspired floating pill player controls, custom seek bar, and settings popover. */
export const VideoControlsOverlay: React.FC<VideoControlsOverlayProps> = ({
  isPlaying,
  currentTime,
  duration,
  bufferedEnd,
  volume,
  muted,
  playbackRate,
  isFullscreen,
  theaterWide,
  pipSupported,
  controlsVisible,
  hasStream,
  subLoading,
  title,
  downloadUrl,
  qualities,
  selectedQuality,
  onQualityChange,
  subtitles,
  activeSubKey,
  onSelectSubKey,
  onToggleCaptions,
  subSize,
  onSubSizeChange,
  subStyle,
  onSubStyleChange,
  subPosition,
  onSubPositionChange,
  introRange,
  outroRange,
  settingsOpen,
  onToggleSettings,
  onCloseSettings,
  onTogglePlay,
  onSeekTo,
  onSeekDelta,
  onVolumeChange,
  onToggleMute,
  onPlaybackRateChange,
  onTogglePip,
  onToggleTheater,
  onToggleFullscreen,
  onUserActivity,
}) => {
  const seekBarRef = useRef<HTMLDivElement>(null);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [scrubPercent, setScrubPercent] = useState<number | null>(null);
  const [hoverState, setHoverState] = useState<{ percent: number; time: number } | null>(null);
  const [settingsTab, setSettingsTab] = useState<'quality' | 'speed' | 'captions'>('quality');

  const safeDuration = duration > 0 && Number.isFinite(duration) ? duration : 0;
  const displayPercent =
    scrubPercent !== null
      ? scrubPercent
      : safeDuration > 0
        ? Math.min(100, Math.max(0, (currentTime / safeDuration) * 100))
        : 0;
  const bufferedPercent =
    safeDuration > 0 ? Math.min(100, Math.max(0, (bufferedEnd / safeDuration) * 100)) : 0;
  const captionsActive = activeSubKey !== 'off' && subtitles.length > 0;
  const effectiveVolume = muted ? 0 : volume;
  const volumeIcon =
    muted || volume === 0 ? 'volume_off' : volume < 0.5 ? 'volume_down' : 'volume_up';

  const getPointerRatio = (clientX: number): number => {
    const el = seekBarRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  };

  useEffect(() => {
    if (!isScrubbing) return;
    const handleMove = (e: PointerEvent) => {
      const ratio = getPointerRatio(e.clientX);
      setScrubPercent(ratio * 100);
      if (safeDuration > 0) {
        setHoverState({ percent: ratio * 100, time: ratio * safeDuration });
      }
      onUserActivity();
    };
    const handleUp = (e: PointerEvent) => {
      const ratio = getPointerRatio(e.clientX);
      setIsScrubbing(false);
      setScrubPercent(null);
      setHoverState(null);
      if (safeDuration > 0) {
        onSeekTo(ratio * safeDuration);
      }
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };
  }, [isScrubbing, onSeekTo, onUserActivity, safeDuration]);

  const handleSeekPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (safeDuration <= 0) return;
    e.stopPropagation();
    const ratio = getPointerRatio(e.clientX);
    setIsScrubbing(true);
    setScrubPercent(ratio * 100);
    setHoverState({ percent: ratio * 100, time: ratio * safeDuration });
    onUserActivity();
  };

  const handleSeekPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (safeDuration <= 0 || isScrubbing) return;
    const ratio = getPointerRatio(e.clientX);
    setHoverState({ percent: ratio * 100, time: ratio * safeDuration });
  };

  const handleSeekKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (safeDuration <= 0) return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      e.stopPropagation();
      onSeekDelta(-5);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      e.stopPropagation();
      onSeekDelta(5);
    }
  };

  const renderSkipMarker = (range: SkipRange | null | undefined, label: string, colorClass: string) => {
    if (!range || safeDuration <= 0 || range.end <= range.start) return null;
    const leftPct = Math.min(100, Math.max(0, (range.start / safeDuration) * 100));
    const widthPct = Math.min(100 - leftPct, ((range.end - range.start) / safeDuration) * 100);
    if (widthPct <= 0.2) return null;
    return (
      <span
        aria-hidden="true"
        title={label}
        style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
        className={`absolute inset-y-0 rounded-full ${colorClass} pointer-events-none`}
      />
    );
  };

  const shown = controlsVisible || !isPlaying || settingsOpen || isScrubbing;

  return (
    <>
      {/* Subtle bottom gradient behind controls */}
      <div
        className={`pointer-events-none absolute inset-x-0 bottom-0 h-32 bg-gradient-to-t from-black/90 via-black/45 to-transparent transition-opacity duration-200 ${
          shown ? 'opacity-100' : 'opacity-0'
        }`}
      />

      {/* Top center subtitle loading badge */}
      {subLoading && (
        <div className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 rounded-full border border-white/15 bg-black/80 px-3.5 py-1.5 text-[11px] font-medium text-white/90 backdrop-blur-md shadow-lg">
          <span className="h-3 w-3 rounded-full border-2 border-primary/40 border-t-primary animate-spin" />
          <span>Preparing subtitles…</span>
        </div>
      )}

      {/* Center Play trigger when paused & stream ready */}
      {!isPlaying && hasStream && (
        <button
          type="button"
          onClick={e => {
            e.stopPropagation();
            onTogglePlay();
          }}
          aria-label="Play video"
          className="absolute inset-0 z-10 m-auto flex h-11 w-11 sm:h-16 sm:w-16 items-center justify-center rounded-full border border-primary/40 bg-black/65 text-white shadow-[0_0_24px_rgba(168,85,247,0.45)] backdrop-blur-md transition-transform hover:scale-105 hover:bg-primary active:scale-95"
        >
          <span className="material-symbols-outlined text-2xl sm:text-4xl translate-x-0.5">
            play_arrow
          </span>
        </button>
      )}

      {/* Bottom Seek Bar + Floating Corner Pills */}
      <div
        onClick={e => e.stopPropagation()}
        onPointerMove={onUserActivity}
        className={`absolute inset-x-0 bottom-0 z-20 px-2.5 sm:px-4 pb-2 sm:pb-3.5 pt-1.5 transition-all duration-200 ${
          shown ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2 pointer-events-none'
        }`}
      >
        {/* Interactive full-width seek bar */}
        <div
          ref={seekBarRef}
          role="slider"
          tabIndex={0}
          aria-label="Seek video timeline"
          aria-valuemin={0}
          aria-valuemax={Math.round(safeDuration)}
          aria-valuenow={Math.round(currentTime)}
          aria-valuetext={`${formatPlaybackTime(currentTime)} of ${formatPlaybackTime(safeDuration)}`}
          onPointerDown={handleSeekPointerDown}
          onPointerMove={handleSeekPointerMove}
          onPointerLeave={() => {
            if (!isScrubbing) setHoverState(null);
          }}
          onKeyDown={handleSeekKeyDown}
          className="group/seek relative mb-1 sm:mb-2 flex h-4 sm:h-5 w-full cursor-pointer items-center touch-none select-none focus:outline-none"
        >
          {hoverState && safeDuration > 0 && (
            <div
              style={{
                left: `clamp(26px, ${hoverState.percent}%, calc(100% - 26px))`,
              }}
              className="pointer-events-none -translate-x-1/2 absolute -top-7 rounded-md border border-white/15 bg-black/90 px-2 py-0.5 font-mono text-[11px] font-semibold text-white shadow-lg"
            >
              {formatPlaybackTime(hoverState.time)}
            </div>
          )}

          <div className="relative h-1 group-hover/seek:h-1.5 transition-all duration-150 w-full rounded-full bg-white/20">
            <div
              style={{ width: `${bufferedPercent}%` }}
              className="absolute inset-y-0 left-0 rounded-full bg-white/30"
            />
            {renderSkipMarker(introRange, 'Opening / Intro', 'bg-amber-400/55')}
            {renderSkipMarker(outroRange, 'Ending / Outro', 'bg-fuchsia-400/55')}
            <div
              style={{ width: `${displayPercent}%` }}
              className="absolute inset-y-0 left-0 rounded-full bg-gradient-to-r from-primary to-fuchsia-400"
            />
            <span
              style={{ left: `${displayPercent}%` }}
              className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 h-3.5 w-3.5 rounded-full border-2 border-primary bg-white shadow-[0_0_10px_rgba(168,85,247,0.9)] transition-transform ${
                isScrubbing ? 'scale-110 opacity-100' : 'scale-75 opacity-0 group-hover/seek:scale-100 group-hover/seek:opacity-100'
              }`}
            />
          </div>
        </div>

        {/* Corner floating pill groups */}
        <div className="relative flex items-center justify-between gap-2">
          {/* Left Floating Pill: Play/Pause, Volume, Time */}
          <div className="flex items-center gap-1 rounded-full border border-white/15 bg-black/75 px-2 py-1 backdrop-blur-md shadow-lg">
            <button
              type="button"
              onClick={onTogglePlay}
              aria-label={isPlaying ? 'Pause' : 'Play'}
              title={isPlaying ? 'Pause (Space / K)' : 'Play (Space / K)'}
              className="flex h-7 w-7 items-center justify-center rounded-full text-white hover:bg-white/15 transition-colors"
            >
              <span className="material-symbols-outlined text-[19px]">
                {isPlaying ? 'pause' : 'play_arrow'}
              </span>
            </button>

            <div className="flex items-center group/vol">
              <button
                type="button"
                onClick={onToggleMute}
                aria-label={muted ? 'Unmute' : 'Mute'}
                title={muted ? 'Unmute (M)' : 'Mute (M)'}
                className="flex h-7 w-7 items-center justify-center rounded-full text-white/90 hover:bg-white/15 hover:text-white transition-colors"
              >
                <span className="material-symbols-outlined text-[18px]">
                  {volumeIcon}
                </span>
              </button>
              <div className="hidden sm:flex items-center overflow-hidden transition-all duration-150 w-0 opacity-0 group-hover/vol:w-16 group-hover/vol:ml-1 group-hover/vol:mr-1 group-hover/vol:opacity-100 group-focus-within/vol:w-16 group-focus-within/vol:ml-1 group-focus-within/vol:mr-1 group-focus-within/vol:opacity-100">
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={effectiveVolume}
                  aria-label="Volume"
                  onChange={e => onVolumeChange(parseFloat(e.target.value))}
                  style={{
                    background: `linear-gradient(to right, #a855f7 ${Math.round(
                      effectiveVolume * 100
                    )}%, rgba(255,255,255,0.22) ${Math.round(effectiveVolume * 100)}%)`,
                  }}
                  className="w-16 player-volume-range"
                />
              </div>
            </div>

            <div className="pl-0.5 pr-1.5 font-mono text-[11px] font-medium tabular-nums text-white/90 whitespace-nowrap">
              <span>{formatPlaybackTime(currentTime)}</span>
              <span className="mx-1 text-white/40">/</span>
              <span className="text-white/60">{formatPlaybackTime(safeDuration)}</span>
            </div>
          </div>

          {/* Right Floating Pill: -10s, +10s, +85s, CC, PiP, Download, Settings, Theater, Fullscreen */}
          <div className="flex items-center gap-0.5 rounded-full border border-white/15 bg-black/75 px-1.5 sm:px-2 py-1 backdrop-blur-md shadow-lg">
            <button
              type="button"
              onClick={() => onSeekDelta(-10)}
              aria-label="Rewind 10 seconds"
              title="Rewind 10s (J)"
              className="flex h-7 w-7 items-center justify-center rounded-full text-white/85 hover:bg-white/15 hover:text-white transition-colors"
            >
              <span className="material-symbols-outlined text-[18px]">replay_10</span>
            </button>

            <button
              type="button"
              onClick={() => onSeekDelta(10)}
              aria-label="Forward 10 seconds"
              title="Forward 10s (L)"
              className="flex h-7 w-7 items-center justify-center rounded-full text-white/85 hover:bg-white/15 hover:text-white transition-colors"
            >
              <span className="material-symbols-outlined text-[18px]">forward_10</span>
            </button>

            <button
              type="button"
              onClick={() => onSeekDelta(85)}
              aria-label="Skip 85 seconds"
              title="Skip +85s (Opening jump)"
              className="hidden sm:flex h-7 items-center justify-center rounded-full px-1.5 text-[11px] font-bold tracking-tight text-white/85 hover:bg-white/15 hover:text-primary transition-colors"
            >
              +85s
            </button>

            <button
              type="button"
              onClick={onToggleCaptions}
              disabled={subtitles.length === 0}
              aria-label={captionsActive ? 'Turn captions off' : 'Turn captions on'}
              title={
                subtitles.length === 0
                  ? 'No subtitles available for this source'
                  : 'Toggle Captions (C)'
              }
              className={`flex h-7 w-7 items-center justify-center rounded-full transition-colors disabled:opacity-35 disabled:cursor-not-allowed ${
                captionsActive
                  ? 'bg-primary/25 text-purple-200 ring-1 ring-primary/60'
                  : 'text-white/85 hover:bg-white/15 hover:text-white'
              }`}
            >
              <span className="material-symbols-outlined text-[18px]">
                {captionsActive ? 'closed_caption' : 'closed_caption_disabled'}
              </span>
            </button>

            {pipSupported && (
              <button
                type="button"
                onClick={onTogglePip}
                aria-label="Picture in Picture"
                title="Picture in Picture"
                className="hidden md:flex h-7 w-7 items-center justify-center rounded-full text-white/85 hover:bg-white/15 hover:text-white transition-colors"
              >
                <span className="material-symbols-outlined text-[18px]">
                  picture_in_picture_alt
                </span>
              </button>
            )}

            {downloadUrl && (
              <a
                href={downloadUrl}
                target="_blank"
                rel="noopener noreferrer"
                download={`${title.replace(/[^a-z0-9-_]+/gi, '_')}.mp4`}
                aria-label="Download episode"
                title="Download episode"
                className="hidden md:flex h-7 w-7 items-center justify-center rounded-full text-white/85 hover:bg-white/15 hover:text-white transition-colors"
              >
                <span className="material-symbols-outlined text-[18px]">download</span>
              </a>
            )}

            <button
              type="button"
              onClick={onToggleSettings}
              aria-label="Player settings"
              aria-expanded={settingsOpen}
              title="Quality, Speed & Subtitles"
              className={`flex h-7 w-7 items-center justify-center rounded-full transition-colors ${
                settingsOpen
                  ? 'bg-primary text-white'
                  : 'text-white/85 hover:bg-white/15 hover:text-white'
              }`}
            >
              <span className="material-symbols-outlined text-[18px]">settings</span>
            </button>

            <button
              type="button"
              onClick={onToggleTheater}
              aria-label={theaterWide ? 'Exit theater mode' : 'Enter theater mode'}
              title="Theater Mode (T)"
              className={`hidden sm:flex h-7 w-7 items-center justify-center rounded-full transition-colors ${
                theaterWide
                  ? 'bg-primary/25 text-purple-200'
                  : 'text-white/85 hover:bg-white/15 hover:text-white'
              }`}
            >
              <span className="material-symbols-outlined text-[18px]">
                {theaterWide ? 'crop_16_9' : 'width_wide'}
              </span>
            </button>

            <button
              type="button"
              onClick={onToggleFullscreen}
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
              title="Fullscreen (F)"
              className="flex h-7 w-7 items-center justify-center rounded-full text-white/90 hover:bg-white/15 hover:text-white transition-colors"
            >
              <span className="material-symbols-outlined text-[19px]">
                {isFullscreen ? 'fullscreen_exit' : 'fullscreen'}
              </span>
            </button>
          </div>

          {/* Anchored Settings Popover (Quality / Speed / Subtitles) */}
          {settingsOpen && (
            <div
              role="dialog"
              aria-label="Playback settings"
              className="absolute right-0 bottom-11 z-30 w-56 sm:w-64 max-w-[calc(100vw-2rem)] rounded-2xl border border-white/15 bg-[#0e0b16]/95 p-3 shadow-[0_18px_50px_-10px_rgba(0,0,0,0.9)] backdrop-blur-xl animate-fade-in"
            >
                <div className="mb-2.5 flex items-center justify-between gap-1 rounded-xl bg-white/5 p-1">
                  {(['quality', 'speed', 'captions'] as const).map(tab => (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setSettingsTab(tab)}
                      className={`flex-1 rounded-lg py-1 text-[11px] font-bold uppercase tracking-wider transition-colors ${
                        settingsTab === tab
                          ? 'bg-primary text-white shadow-sm'
                          : 'text-white/60 hover:text-white'
                      }`}
                    >
                      {tab === 'captions' ? 'CC' : tab}
                    </button>
                  ))}
                </div>

                <div className="max-h-48 overflow-y-auto space-y-1 pr-0.5">
                  {settingsTab === 'quality' && (
                    <>
                      {qualities.length === 0 ? (
                        <p className="px-2 py-2 text-xs text-white/50">
                          Auto quality active
                        </p>
                      ) : (
                        qualities.map(q => (
                          <button
                            key={q.index}
                            type="button"
                            onClick={() => {
                              onQualityChange(q.index);
                              onCloseSettings();
                            }}
                            className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
                              selectedQuality === q.index
                                ? 'bg-primary/20 text-purple-200 border border-primary/40'
                                : 'text-white/75 hover:bg-white/10 hover:text-white'
                            }`}
                          >
                            <span>{q.label}</span>
                            {selectedQuality === q.index && (
                              <span className="material-symbols-outlined text-sm text-primary">
                                check
                              </span>
                            )}
                          </button>
                        ))
                      )}
                    </>
                  )}

                  {settingsTab === 'speed' &&
                    SPEED_OPTIONS.map(rate => (
                      <button
                        key={rate}
                        type="button"
                        onClick={() => {
                          onPlaybackRateChange(rate);
                          onCloseSettings();
                        }}
                        className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
                          playbackRate === rate
                            ? 'bg-primary/20 text-purple-200 border border-primary/40'
                            : 'text-white/75 hover:bg-white/10 hover:text-white'
                        }`}
                      >
                        <span>{rate === 1 ? 'Normal (1x)' : `${rate}x`}</span>
                        {playbackRate === rate && (
                          <span className="material-symbols-outlined text-sm text-primary">
                            check
                          </span>
                        )}
                      </button>
                    ))}

                  {settingsTab === 'captions' && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          onSelectSubKey('off');
                          onCloseSettings();
                        }}
                        className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
                          activeSubKey === 'off'
                            ? 'bg-primary/20 text-purple-200 border border-primary/40'
                            : 'text-white/75 hover:bg-white/10 hover:text-white'
                        }`}
                      >
                        <span>Off</span>
                        {activeSubKey === 'off' && (
                          <span className="material-symbols-outlined text-sm text-primary">
                            check
                          </span>
                        )}
                      </button>

                      {subtitles.length === 0 ? (
                        <p className="px-2.5 py-2 text-xs text-white/45">
                          No subtitle tracks available
                        </p>
                      ) : (
                        subtitles.map(sub => (
                          <button
                            key={sub.key}
                            type="button"
                            onClick={() => {
                              onSelectSubKey(sub.key);
                              onCloseSettings();
                            }}
                            className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium transition-colors ${
                              activeSubKey === sub.key
                                ? 'bg-primary/20 text-purple-200 border border-primary/40'
                                : 'text-white/75 hover:bg-white/10 hover:text-white'
                            }`}
                          >
                            <span className="truncate">{sub.label}</span>
                            {activeSubKey === sub.key && (
                              <span className="material-symbols-outlined text-sm text-primary shrink-0">
                                check
                              </span>
                            )}
                          </button>
                        ))
                      )}

                      <div className="mt-2.5 pt-2.5 border-t border-white/10 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-white/55">
                            Size
                          </span>
                          <div className="flex items-center gap-1 rounded-lg bg-white/5 p-0.5">
                            {([
                              { id: 'sm', label: 'S' },
                              { id: 'md', label: 'M' },
                              { id: 'lg', label: 'L' },
                            ] as const).map(opt => (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => onSubSizeChange(opt.id)}
                                className={`rounded-md px-2 py-0.5 text-[10px] font-bold transition-colors ${
                                  subSize === opt.id
                                    ? 'bg-primary text-white'
                                    : 'text-white/60 hover:text-white'
                                }`}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-white/55">
                            Style
                          </span>
                          <div className="flex items-center gap-1 rounded-lg bg-white/5 p-0.5">
                            {([
                              { id: 'outline', label: 'Edge' },
                              { id: 'glass', label: 'Glass' },
                              { id: 'box', label: 'Box' },
                            ] as const).map(opt => (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => onSubStyleChange(opt.id)}
                                className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold transition-colors ${
                                  subStyle === opt.id
                                    ? 'bg-primary text-white'
                                    : 'text-white/60 hover:text-white'
                                }`}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-white/55">
                            Place
                          </span>
                          <div className="flex items-center gap-1 rounded-lg bg-white/5 p-0.5">
                            {([
                              { id: 'low', label: 'Low' },
                              { id: 'mid', label: 'Mid' },
                              { id: 'high', label: 'High' },
                            ] as const).map(opt => (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => onSubPositionChange(opt.id)}
                                className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold transition-colors ${
                                  subPosition === opt.id
                                    ? 'bg-primary text-white'
                                    : 'text-white/60 hover:text-white'
                                }`}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </div>
            )}
        </div>
      </div>
    </>
  );
};
