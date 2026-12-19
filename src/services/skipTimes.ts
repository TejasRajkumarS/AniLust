import { SkipRange } from '../types';
import { normalizeSkipRange } from '../utils/playback';

// Skip timings (opening / ending) from the public AniSkip API.
//
// Aniraku's `/api/v1/stream` response only contains `{ qualities, sources }`
// (verified live) — it never sends intro/outro ranges. AniSkip supplies them
// by MyAnimeList id + episode number, and requires an `episodeLength` query
// param (it answers 400 without one). The API sends `Access-Control-Allow-
// Origin: *`, so the browser can call it directly.

export interface SkipTimes {
  intro?: SkipRange;
  outro?: SkipRange;
}

const ANISKIP_BASE = 'https://api.aniskip.com/v2/skip-times';
const ANISKIP_TIMEOUT_MS = 8000;

const cache = new Map<string, SkipTimes>();

/**
 * Fetch intro (op) / outro (ed) ranges for an episode.
 * Returns `{}` when nothing is found or the service is unavailable — skip
 * prompts simply stay hidden. Network/abort errors propagate to the caller.
 */
export async function fetchSkipTimes(
  malId: number,
  episode: number,
  episodeLength: number,
  signal?: AbortSignal
): Promise<SkipTimes> {
  if (!Number.isFinite(malId) || malId <= 0) return {};
  if (!Number.isFinite(episode) || episode <= 0) return {};
  if (!Number.isFinite(episodeLength) || episodeLength <= 0) return {};

  const length = Math.round(episodeLength);
  const key = `${malId}-${episode}-${length}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const params = new URLSearchParams();
  params.append('types[]', 'op');
  params.append('types[]', 'ed');
  params.set('episodeLength', String(length));

  // AniSkip occasionally stalls; bound the request and abort on either signal.
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), ANISKIP_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort);

  try {
    const res = await fetch(`${ANISKIP_BASE}/${malId}/${episode}?${params.toString()}`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    // 404 = AniSkip has no data for this episode.
    if (!res.ok) {
      if (res.status === 404) {
        cache.set(key, {});
        return {};
      }
      return {};
    }

    const json = await res.json();
    const times: SkipTimes = {};
    if (json?.found && Array.isArray(json.results)) {
      for (const result of json.results) {
        const interval = result?.interval;
        if (!interval) continue;
        const range = normalizeSkipRange({ start: interval.startTime, end: interval.endTime });
        if (!range) continue;
        if (result.skipType === 'op' && !times.intro) times.intro = range;
        else if (result.skipType === 'ed' && !times.outro) times.outro = range;
      }
    }
    cache.set(key, times);
    return times;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', onAbort);
  }
}

/** Visible for tests — clear the in-memory cache between cases. */
export function clearSkipTimesCache(): void {
  cache.clear();
}
