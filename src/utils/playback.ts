import { readJSON, writeJSON, removeKey } from './storage';
import type { SkipRange } from '../types';

// Playback position store.
//
// `anime_history` only records *which* episodes were opened. This store keeps
// *where* the user actually stopped in the latest episode of each anime, so
// Continue Watching can show the timestamp and the player can resume.
//
// Shape: { [animeId]: PlaybackProgress } — the most recent episode per anime.

export interface PlaybackProgress {
  episodeId: string;
  /** Seconds into the episode when playback was last persisted. */
  position: number;
  /** Episode duration in seconds (0 when unknown, e.g. live streams). */
  duration: number;
  updatedAt: number;
}

const PROGRESS_KEY = 'anime_playback_progress';
const AUTO_NEXT_KEY = 'anilust_auto_next';

/** Auto-advance to the next episode when the current one ends (default ON). */
export function getAutoNextPreference(): boolean {
  return readJSON<boolean>(AUTO_NEXT_KEY, true) !== false;
}

export function setAutoNextPreference(enabled: boolean): void {
  writeJSON(AUTO_NEXT_KEY, enabled);
}

function isValidEntry(value: unknown): value is PlaybackProgress {
  if (!value || typeof value !== 'object') return false;
  const entry = value as PlaybackProgress;
  return typeof entry.episodeId === 'string'
    && entry.episodeId.length > 0
    && Number.isFinite(entry.position)
    && entry.position >= 0
    && Number.isFinite(entry.duration)
    && entry.duration >= 0;
}

export function readProgressMap(): Record<string, PlaybackProgress> {
  const raw = readJSON<Record<string, PlaybackProgress>>(PROGRESS_KEY, {});
  if (!raw || typeof raw !== 'object') return {};
  const clean: Record<string, PlaybackProgress> = {};
  for (const [animeId, entry] of Object.entries(raw)) {
    if (isValidEntry(entry)) clean[animeId] = entry;
  }
  return clean;
}

export function getProgress(animeId: string | number): PlaybackProgress | null {
  return readProgressMap()[String(animeId)] || null;
}

export function saveProgress(animeId: string | number, progress: PlaybackProgress): void {
  if (!isValidEntry(progress)) return;
  const map = readProgressMap();
  map[String(animeId)] = progress;
  writeJSON(PROGRESS_KEY, map);
}

export function clearProgress(animeId: string | number): void {
  const map = readProgressMap();
  if (!(String(animeId) in map)) return;
  delete map[String(animeId)];
  if (Object.keys(map).length === 0) removeKey(PROGRESS_KEY);
  else writeJSON(PROGRESS_KEY, map);
}

/** Clamped watched fraction (0–1). 0 when duration is unknown. */
export function progressRatio(progress: PlaybackProgress | null | undefined): number {
  if (!progress || !Number.isFinite(progress.duration) || progress.duration <= 0) return 0;
  return Math.min(1, Math.max(0, progress.position / progress.duration));
}

/** True once the stored position is within the final 5% of the episode. */
export function isNearlyFinished(progress: PlaybackProgress | null | undefined): boolean {
  return progressRatio(progress) >= 0.95;
}

// ---------- Skip intro / outro ----------

/**
 * Validate an upstream intro/outro range. Upstream may omit it, send nulls,
 * or send nonsense — only a finite range of at least 1 second survives.
 */
export function normalizeSkipRange(
  range?: { start?: number | null; end?: number | null } | null
): SkipRange | undefined {
  if (!range) return undefined;
  const start = Number(range.start);
  const end = Number(range.end);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return undefined;
  if (start < 0 || end - start < 1) return undefined;
  return { start, end };
}

/** Which skip prompt (if any) should be offered at `time` (seconds). */
export function getActiveSkipRange(
  time: number,
  ranges: { intro?: SkipRange | null; outro?: SkipRange | null }
): 'intro' | 'outro' | null {
  if (!Number.isFinite(time)) return null;
  const within = (range?: SkipRange | null) =>
    !!range && time >= range.start && time < range.end;
  if (within(ranges.intro)) return 'intro';
  if (within(ranges.outro)) return 'outro';
  return null;
}

/**
 * Target playback time after a relative seek, clamped to [0, duration].
 * Unknown/zero duration clamps at 0 only (duration may not have loaded yet).
 */
export function getSeekTarget(current: number, delta: number, duration: number): number {
  const base = Number.isFinite(current) ? current : 0;
  const step = Number.isFinite(delta) ? delta : 0;
  const max = Number.isFinite(duration) && duration > 0 ? duration : Infinity;
  return Math.min(max, Math.max(0, base + step));
}

/**
 * Seconds → clock label: 65 → "1:05", 3725 → "1:02:05".
 * Invalid/negative input formats as "0:00".
 */
export function formatPlaybackTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}
