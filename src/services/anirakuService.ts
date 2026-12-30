import { Anime, AnimeRelation, SearchResult, SearchOptions, Episode, StreamData, EpisodeServer } from '../types';
import { API_CONFIG, BACKEND_URL, ANIRAKU_PROXY_BASE, ANILIST_GRAPHQL_URL, requireBackend } from '../config/api';
import { normalizeSubtitleLang } from '../utils/subtitles';
import { normalizeQuery, rankSearchResults } from '../utils/search';
import { normalizeSkipRange } from '../utils/playback';

interface AnirakuAnimeRecord {
  id: number;
  idMal: number | null;
  title: {
    romaji: string | null;
    english: string | null;
    native: string | null;
    userPreferred: string | null;
  };
  description: string;
  format: string;
  status: string;
  episodes: number | null;
  duration: number | null;
  genres: string[];
  averageScore: number | null;
  popularity?: number | null;
  season?: string | null;
  seasonYear: number | null;
  nextAiringEpisode: {
    episode: number;
    airingAt: number;
  } | null;
  isAdult: boolean;
  synonyms?: string[] | null;
  coverImage: {
    extraLarge: string;
    large: string;
  };
  bannerImage: string;
  trailer: {
    id: string;
    site: string;
    thumbnail: string;
  } | null;
}

interface AnirakuEpisode {
  number: number;
  title: string;
  thumbnail: string;
  description: string;
  airdate: string;
}

interface AnirakuStreamSource {
  url: string;
  type: string;
  quality: string;
  subtitles?: Array<{ url: string; lang: string; label: string }>;
  verification?: string;
}

interface AnirakuServer {
  name: string;
  provider: string;
  lang: 'sub' | 'dub';
  sources: AnirakuStreamSource[];
  headers?: Record<string, string>;
  downloads?: Array<{ url: string; label: string }>;
}

interface AnirakuStreamResult {
  sources: AnirakuStreamSource[];
  headers: Record<string, string>;
  qualities: string[];
  servers: AnirakuServer[];
  downloads: Array<{ url: string; label: string }>;
  intro?: { start: number; end: number };
  outro?: { start: number; end: number };
}

function normalizeTrailer(
  trailer?: { id?: string | null; site?: string | null; thumbnail?: string | null } | null
): Anime['trailer'] {
  const id = trailer?.id?.trim();
  if (!id) return undefined;
  return {
    id,
    site: (trailer?.site || 'youtube').trim().toLowerCase(),
    thumbnail: trailer?.thumbnail?.trim() || '',
  };
}

function mapAnirakuToAnime(data: AnirakuAnimeRecord, episodes: AnirakuEpisode[] = []): Anime {
  const mappedEpisodes: Episode[] = episodes.map(ep => ({
    id: `${data.id}-ep-${ep.number}`,
    number: ep.number,
    title: ep.title || `Episode ${ep.number}`,
    image: ep.thumbnail,
    description: ep.description,
    isFiller: false,
  }));

  return {
    id: data.id.toString(),
    title: {
      english: data.title.english || data.title.romaji || 'Unknown',
      romaji: data.title.romaji || 'Unknown',
      native: data.title.native || 'Unknown',
    },
    synonyms: [],
    image: data.coverImage?.extraLarge || data.coverImage?.large || '',
    cover: data.bannerImage || data.coverImage?.extraLarge || '',
    description: data.description || '',
    status: data.status || 'UNKNOWN',
    releaseDate: data.seasonYear ? `${data.seasonYear}` : undefined,
    genres: data.genres || [],
    rating: data.averageScore || 0,
    type: data.format || 'TV',
    episodes: mappedEpisodes,
    totalEpisodes: mappedEpisodes.length,
    malId: typeof data.idMal === 'number' && data.idMal > 0 ? data.idMal : undefined,
    trailer: normalizeTrailer(data.trailer),
  };
}

function mapAnirakuSearchToAnime(data: AnirakuAnimeRecord): Anime {
  return {
    id: data.id.toString(),
    title: {
      english: data.title.english || data.title.romaji || 'Unknown',
      romaji: data.title.romaji || 'Unknown',
      native: data.title.native || 'Unknown',
    },
    // Search/browse queries fetch synonyms + popularity so the UI can
    // match/rank alternative titles; detail queries may omit them.
    synonyms: data.synonyms || [],
    image: data.coverImage?.extraLarge || data.coverImage?.large || '',
    cover: data.bannerImage || data.coverImage?.extraLarge || '',
    description: data.description || '',
    status: data.status || 'UNKNOWN',
    releaseDate: data.seasonYear ? `${data.seasonYear}` : undefined,
    genres: data.genres || [],
    rating: data.averageScore || 0,
    type: data.format || 'TV',
    totalEpisodes: data.episodes ?? undefined,
    popularity: data.popularity ?? undefined,
    malId: typeof data.idMal === 'number' && data.idMal > 0 ? data.idMal : undefined,
    trailer: normalizeTrailer(data.trailer),
  };
}

interface CacheEntry<T> {
  data: T;
  timestamp: number;
}

const cache = new Map<string, CacheEntry<any>>();
const CACHE_TTL = 5 * 60 * 1000;

function getCached<T>(key: string, fetcher: () => Promise<T>, forceRefresh = false): Promise<T> {
  const cached = cache.get(key);
  if (!forceRefresh && cached && Date.now() - cached.timestamp < CACHE_TTL) {
    return Promise.resolve(cached.data);
  }
  return fetcher().then(data => {
    cache.set(key, { data, timestamp: Date.now() });
    return data;
  });
}

class RequestTimeoutError extends Error {
  constructor(url: string, timeoutMs: number) {
    super(`Request to ${url} timed out after ${Math.round(timeoutMs / 1000)}s`);
    this.name = 'TimeoutError';
  }
}

async function fetchWithTimeout(url: string, options: RequestInit = {}, timeoutMs = 15000): Promise<Response> {
  const callerSignal = options.signal ?? undefined;
  if (callerSignal?.aborted) {
    throw callerSignal.reason ?? new DOMException('Aborted', 'AbortError');
  }

  const controller = new AbortController();
  let timedOut = false;
  const onCallerAbort = () => controller.abort(callerSignal?.reason);
  callerSignal?.addEventListener('abort', onCallerAbort, { once: true });
  const timer = timeoutMs > 0
    ? window.setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs)
    : undefined;

  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (timedOut && !callerSignal?.aborted) {
      throw new RequestTimeoutError(url, timeoutMs);
    }
    throw err;
  } finally {
    if (timer !== undefined) window.clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
  }
}

async function fetchJson(url: string, options: RequestInit = {}, timeoutMs = 15000): Promise<any> {
  const res = await fetchWithTimeout(url, {
    ...options,
    headers: { 'Accept': 'application/json', ...options.headers },
  }, timeoutMs);
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  return res.json();
}

function resolveAnirakuMediaUrl(rawUrl: string): string {
  if (!rawUrl) return '';
  if (rawUrl.startsWith('/')) {
    return new URL(rawUrl, ANIRAKU_PROXY_BASE).toString();
  }
  return rawUrl;
}

function mapStreamSources(rawSources: AnirakuStreamSource[] | undefined, headers: Record<string, string>) {
  const hasCustomHeaders = Object.keys(headers).length > 0;
  const toPlayableUrl = (rawUrl: string): string => {
    const resolved = resolveAnirakuMediaUrl(rawUrl);
    if (!resolved) return '';
    // Aniraku's tokenized proxy URLs reject cross-origin browser requests
    // unless they carry Aniraku's own Origin/Referer, which only our backend
    // can attach. Route them through it whenever a backend is configured.
    if (resolved.startsWith(`${ANIRAKU_PROXY_BASE}/api/v1/proxy`)) {
      return BACKEND_URL ? anirakuService.buildProxyUrl(resolved) : resolved;
    }
    return hasCustomHeaders ? anirakuService.buildProxyUrl(resolved, headers) : resolved;
  };

  return (rawSources || []).map(s => ({
    url: toPlayableUrl(s.url),
    isM3U8: s.type === 'hls' || /\.m3u8(\?|$)/i.test(s.url),
    quality: s.quality || 'auto',
  }));
}

function mapStreamSubtitles(rawSubs: AnirakuStreamSource['subtitles']) {
  return (rawSubs || [])
    .filter(sub => sub?.url && !/thumbnail/i.test(sub.label || sub.lang || ''))
    .map(sub => ({
      url: resolveAnirakuMediaUrl(sub.url),
      lang: normalizeSubtitleLang(sub.lang, sub.label),
      label: (sub.label || sub.lang || 'Subtitles').trim(),
      kind: 'captions',
    }));
}

// "Failed to fetch" is the browser's generic TypeError for any network-level
// failure (connection refused, DNS, CORS). Translate it into an actionable
// message instead of surfacing the raw string on the error screen.
function describeFailure(err: unknown): string {
  const target = BACKEND_URL || 'the AniLust backend';
  if (err instanceof Error && err.name === 'TimeoutError') {
    return `Streaming backend at ${target} timed out. It may be waking up or temporarily offline — please try again in a moment.`;
  }
  if (err instanceof TypeError || /failed to fetch|networkerror|load failed/i.test(String(err))) {
    return `Cannot reach the backend at ${target}. Start it with "npm start" inside server/, or unset VITE_BACKEND_URL to browse in direct mode.`;
  }
  return err instanceof Error ? err.message : String(err);
}

// Backend-less metadata fallback. Aniraku is CORS-blocked and must go through
// the backend, but AniList GraphQL is callable directly — so when the backend
// is down or unconfigured, load anime metadata from AniList instead of dying.
// Episode lists / playback still require the backend (episodes: [] here).
const ANILIST_MEDIA_QUERY = `
  query ($id: Int) {
    Media(id: $id, type: ANIME) {
      id
      title { romaji english native }
      synonyms
      description
      format
      status
      episodes
      genres
      averageScore
      seasonYear
      coverImage { extraLarge large }
      bannerImage
      idMal
      trailer { id site thumbnail }
    }
  }
`;

function mapAnilistMediaToAnime(media: any): Anime {
  return {
    id: media.id.toString(),
    title: {
      english: media.title?.english || media.title?.romaji || 'Unknown',
      romaji: media.title?.romaji || 'Unknown',
      native: media.title?.native || 'Unknown',
    },
    synonyms: media.synonyms || [],
    image: media.coverImage?.extraLarge || media.coverImage?.large || '',
    cover: media.bannerImage || media.coverImage?.extraLarge || '',
    description: media.description || '',
    status: media.status || 'UNKNOWN',
    releaseDate: media.seasonYear ? `${media.seasonYear}` : undefined,
    genres: media.genres || [],
    rating: media.averageScore || 0,
    type: media.format || 'TV',
    episodes: [],
    totalEpisodes: 0,
    malId: typeof media.idMal === 'number' && media.idMal > 0 ? media.idMal : undefined,
    trailer: normalizeTrailer(media.trailer),
  };
}

const ANILIST_EXTRAS_QUERY = `
  query ($id: Int) {
    Media(id: $id, type: ANIME) {
      idMal
      trailer { id site thumbnail }
    }
  }
`;

interface AnilistExtras {
  trailer?: Anime['trailer'];
  malId?: number;
}

// Aniraku's payload is AniList-shaped but omits `idMal` (verified live), so
// fetch the trailer + MAL id directly from AniList in parallel with details.
async function fetchAnilistExtras(id: string | number): Promise<AnilistExtras> {
  const mediaId = parseInt(String(id), 10);
  if (!Number.isFinite(mediaId)) return {};
  try {
    const res = await fetchWithTimeout(ANILIST_GRAPHQL_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ query: ANILIST_EXTRAS_QUERY, variables: { id: mediaId } }),
    }, 12000);
    if (!res.ok) return {};
    const json = await res.json();
    const media = json?.data?.Media;
    if (!media) return {};
    return {
      trailer: normalizeTrailer(media.trailer),
      malId: typeof media.idMal === 'number' && media.idMal > 0 ? media.idMal : undefined,
    };
  } catch {
    return {};
  }
}

async function fetchAnilistInfoFallback(id: string | number): Promise<Anime> {
  const mediaId = parseInt(String(id), 10);
  if (!Number.isFinite(mediaId)) throw new Error(`Invalid anime id: ${id}`);
  try {
    const res = await fetchWithTimeout(ANILIST_GRAPHQL_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ query: ANILIST_MEDIA_QUERY, variables: { id: mediaId } }),
    }, 15000);
    if (!res.ok) throw new Error(`AniList request failed: ${res.status}`);
    const json = await res.json();
    if (json.errors) throw new Error(json.errors[0]?.message || 'AniList error');
    if (!json.data?.Media) throw new Error('Anime not found on AniList');
    return mapAnilistMediaToAnime(json.data.Media);
  } catch (err) {
    if (err instanceof TypeError || (err instanceof Error && err.name === 'TimeoutError')) {
      throw new Error('Unable to load anime metadata from AniList. Check your connection and try again.');
    }
    throw err instanceof Error ? err : new Error(String(err));
  }
}

let lastPrewarmAt = 0;

export const anirakuService = {
  /** Fire-and-forget ping to wake a sleeping backend (deduplicated per 5 min). */
  prewarmBackend: () => {
    if (!API_CONFIG.health) return;
    const now = Date.now();
    if (now - lastPrewarmAt < 5 * 60 * 1000) return;
    lastPrewarmAt = now;
    fetch(API_CONFIG.health, { mode: 'cors' }).catch(() => {});
  },
  // ========== CATALOG ==========

  /** Fast direct AniList metadata lookup (no backend dependency). */
  getAnilistInfo: (id: string | number): Promise<Anime> => fetchAnilistInfoFallback(id),

  // GET /api/v1/anime/{id} — full anime info + episodes (via backend proxy).
  // Falls back to direct AniList GraphQL metadata when the backend is
  // unreachable or unconfigured, so details pages degrade instead of dying
  // (episodes/playback still need the backend). Fallback results are not
  // cached, so recovery is instant once the backend is back.
  getInfo: async (
    id: string | number,
    options: { timeoutMs?: number; forceRefresh?: boolean } = {}
  ): Promise<Anime> => {
    let backendError: unknown;
    const timeoutMs = options.timeoutMs ?? 12000;
    try {
      requireBackend('Anime details');
      const cacheKey = `aniraku-info-${id}`;
      const cached = cache.get(cacheKey);
      if (!options.forceRefresh && cached && Date.now() - cached.timestamp < CACHE_TTL) {
        return cached.data;
      }

      const [animeRes, episodesRes, extrasRes] = await Promise.allSettled([
        fetchJson(`${API_CONFIG.aniraku}/anime/${id}`, {}, timeoutMs),
        fetchJson(`${API_CONFIG.aniraku}/anime/${id}/episodes`, {}, timeoutMs),
        fetchAnilistExtras(id),
      ]);

      if (animeRes.status === 'rejected') {
        throw new Error(describeFailure(animeRes.reason));
      }

      const episodes = episodesRes.status === 'fulfilled' ? (episodesRes.value.episodes || []) : [];
      const result = mapAnirakuToAnime(animeRes.value, episodes);
      if (extrasRes.status === 'fulfilled') {
        const extras = extrasRes.value;
        if (!result.trailer && extras.trailer) result.trailer = extras.trailer;
        if (extras.malId) result.malId = extras.malId;
      }
      if (episodesRes.status === 'fulfilled' && episodes.length > 0) {
        cache.set(cacheKey, { data: result, timestamp: Date.now() });
      }
      return result;
    } catch (err) {
      backendError = err;
    }

    try {
      return await fetchAnilistInfoFallback(id);
    } catch (fallbackErr) {
      const fallbackError = fallbackErr instanceof Error ? fallbackErr : new Error(String(fallbackErr));
      // Prefer the AniList verdict for unknown ids (backend 404), and its
      // error when no backend is configured. Otherwise the backend error is
      // the actionable one ("start the server").
      const preferFallback = !backendError
        || (backendError instanceof Error && /\b404\b/.test(backendError.message));
      throw preferFallback ? fallbackError : backendError;
    }
  },

  // GET /api/v1/anime/{id}/episodes (via backend proxy)
  getEpisodes: async (id: string | number, timeoutMs = 25000): Promise<AnirakuEpisode[]> => {
    requireBackend('Episode list');
    const data = await fetchJson(`${API_CONFIG.aniraku}/anime/${id}/episodes`, {}, timeoutMs);
    return data.episodes || [];
  },

  // GET /api/v1/anime/{id}/similar (via backend proxy)
  getSimilar: async (id: string | number, page = 1, perPage = 12): Promise<SearchResult> => {
    requireBackend('Similar anime');
    const url = new URL(`${API_CONFIG.aniraku}/anime/${id}/similar`);
    url.searchParams.set('page', String(page));
    url.searchParams.set('perPage', String(perPage));
    const data = await fetchJson(url.toString());
    return {
      currentPage: data.pageInfo?.currentPage || page,
      hasNextPage: data.pageInfo?.hasNextPage || false,
      results: (data.media || []).map(mapAnirakuSearchToAnime),
    };
  },

  // Fetches anime relations preserving relationType (PREQUEL, SEQUEL, etc.).
  // Prefers direct AniList GraphQL (fast, avoids backend cold starts) and
  // falls back to the backend `/anime/{id}/relations` proxy if needed.
  getRelationsWithTypes: async (id: string | number, signal?: AbortSignal): Promise<AnimeRelation[]> => {
    const cacheKey = `aniraku-relations-v2-${id}`;
    const cached = cache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
      return cached.data;
    }

    const normalizeEdges = (edges: any[]): AnimeRelation[] => {
      const seen = new Set<string>();
      const out: AnimeRelation[] = [];
      for (const edge of edges) {
        const node = edge?.node;
        if (!node || !node.id) continue;
        if (node.type && node.type !== 'ANIME') continue;
        const key = String(node.id);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          relationType: String(edge?.relationType || 'OTHER').toUpperCase(),
          anime: mapAnirakuSearchToAnime(node),
        });
      }
      return out;
    };

    const query = `
      query ($id: Int) {
        Media(id: $id, type: ANIME) {
          relations {
            edges {
              relationType(version: 2)
              node {
                id
                idMal
                type
                format
                status
                episodes
                averageScore
                seasonYear
                title { english romaji native }
                coverImage { extraLarge large }
                bannerImage
              }
            }
          }
        }
      }
    `;

    try {
      const numericId = typeof id === 'number' ? id : parseInt(String(id), 10);
      if (Number.isFinite(numericId) && numericId > 0) {
        const data = await anirakuService.queryAnilist(query, { id: numericId }, signal);
        const edges = Array.isArray(data?.Media?.relations?.edges) ? data.Media.relations.edges : [];
        const mapped = normalizeEdges(edges);
        cache.set(cacheKey, { data: mapped, timestamp: Date.now() });
        return mapped;
      }
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') throw err;
    }

    if (!BACKEND_URL) return [];
    const data = await fetchJson(`${API_CONFIG.aniraku}/anime/${id}/relations`, { signal });
    const edges = Array.isArray(data?.edges)
      ? data.edges
      : Array.isArray(data?.media)
        ? data.media.map((node: any) => ({ relationType: 'OTHER', node }))
        : [];
    const mapped = normalizeEdges(edges);
    cache.set(cacheKey, { data: mapped, timestamp: Date.now() });
    return mapped;
  },

  // GET /api/v1/anime/{id}/relations (via backend proxy or AniList)
  getRelations: async (id: string | number): Promise<SearchResult> => {
    const relations = await anirakuService.getRelationsWithTypes(id);
    return {
      currentPage: 1,
      hasNextPage: false,
      results: relations.map(r => r.anime),
    };
  },

  // POST — AniList GraphQL. Calls AniList directly (CORS-enabled) so search
  // and browsing stay fast even if the streaming backend is sleeping/offline;
  // falls back to `${BACKEND_URL}/api/anilist` only if direct fetch fails.
  queryAnilist: async (query: string, variables: any = {}, signal?: AbortSignal): Promise<any> => {
    const postTo = async (endpoint: string, timeoutMs: number) => {
      const res = await fetchWithTimeout(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify({ query, variables }),
        signal,
      }, timeoutMs);
      if (!res.ok) throw new Error(`AniList request failed: ${res.status}`);
      const json = await res.json();
      if (json.errors) throw new Error(json.errors[0]?.message || 'AniList error');
      return json.data;
    };

    try {
      return await postTo(ANILIST_GRAPHQL_URL, 15000);
    } catch (err) {
      if (signal?.aborted) throw err;
      if (BACKEND_URL) {
        try {
          return await postTo(`${BACKEND_URL}/api/anilist`, 15000);
        } catch {
          // Throw the primary error below if the fallback also fails.
        }
      }
      throw err;
    }
  },

  // ========== SEARCH / BROWSE (via AniList GraphQL) ==========

  search: async (queryStr: string, page = 1, options: SearchOptions = {}): Promise<SearchResult> => {
    const term = normalizeQuery(queryStr);
    const perPage = Math.min(50, Math.max(1, options.perPage ?? 20));
    // SEARCH_MATCH is meaningless without a term — fall back to popularity
    // so the same call can power an unfiltered browse.
    const sort = options.sort ?? (term ? 'SEARCH_MATCH' : 'POPULARITY_DESC');
    const effectiveSort = sort === 'SEARCH_MATCH' && !term ? 'POPULARITY_DESC' : sort;
    const cacheKey = [
      'aniraku-search',
      term.toLowerCase(),
      page,
      perPage,
      effectiveSort,
      (options.genres || []).join(','),
      (options.formats || []).join(','),
      (options.statuses || []).join(','),
      options.seasonYearGreater ?? '',
      options.seasonYearLesser ?? '',
    ].join('-');
    return getCached(cacheKey, async () => {
      const query = `
        query ($page: Int, $perPage: Int, $search: String, $sort: [MediaSort], $genre: [String], $format: [MediaFormat], $status: [MediaStatus], $yearGreater: FuzzyDateInt, $yearLesser: FuzzyDateInt) {
          Page(page: $page, perPage: $perPage) {
            pageInfo { total currentPage perPage lastPage hasNextPage }
            media(search: $search, type: ANIME, isAdult: false, sort: $sort, genre_in: $genre, format_in: $format, status_in: $status, startDate_greater: $yearGreater, startDate_lesser: $yearLesser) {
              id title { english romaji native }
              synonyms
              coverImage { extraLarge large }
              bannerImage
              description
              status
              genres
              averageScore
              popularity
              episodes
              format
              seasonYear
              trailer { id site thumbnail }
            }
          }
        }
      `;
      const runQuery = (searchTerm: string | undefined) => anirakuService.queryAnilist(query, {
        page,
        perPage,
        search: searchTerm,
        sort: [effectiveSort],
        genre: options.genres?.length ? options.genres : undefined,
        format: options.formats?.length ? options.formats : undefined,
        status: options.statuses?.length ? options.statuses : undefined,
        // Page.media has no seasonYear_greater/lesser args (verified live);
        // year ranges go through startDate_* FuzzyDateInts (YYYYMMDD).
        yearGreater: options.seasonYearGreater != null ? options.seasonYearGreater * 10000 + 101 : undefined,
        yearLesser: options.seasonYearLesser != null ? options.seasonYearLesser * 10000 + 1231 : undefined,
      }, options.signal);

      let activeTerm = term;
      let data = await runQuery(term || undefined);

      // If a camelCase glued query (e.g. "onePunch") yields nothing on page 1,
      // retry once with spaces between word boundaries.
      if (page === 1 && term && !(data.Page?.media?.length) && !options.signal?.aborted) {
        const splitCamel = term.replace(/([a-z])([A-Z])/g, '$1 $2').trim();
        if (splitCamel !== term) {
          const retry = await runQuery(splitCamel);
          if (retry.Page?.media?.length) {
            data = retry;
            activeTerm = splitCamel;
          }
        }
      }

      const mapped: Anime[] = (data.Page.media || []).map(mapAnirakuSearchToAnime);
      // Re-rank best-match results locally (exact/prefix/synonym matches first),
      // keeping unmatched AniList hits at the bottom instead of dropping them.
      const results = activeTerm && effectiveSort === 'SEARCH_MATCH'
        ? rankSearchResults(mapped, activeTerm, { keepUnmatched: true })
        : mapped;
      return {
        currentPage: page,
        hasNextPage: data.Page.pageInfo.hasNextPage,
        total: data.Page.pageInfo.total,
        lastPage: data.Page.pageInfo.lastPage,
        results,
      };
    });
  },

  getTrending: async (page = 1): Promise<SearchResult> => {
    return getCached(`aniraku-trending-${page}`, async () => {
      const query = `
        query ($page: Int) {
          Page(page: $page, perPage: 20) {
            pageInfo { hasNextPage }
            media(sort: TRENDING_DESC, type: ANIME, isAdult: false) {
              id title { english romaji native }
              coverImage { extraLarge large }
              bannerImage
              description
              status
              genres
              averageScore
              format
              seasonYear
              trailer { id site thumbnail }
            }
          }
        }
      `;
      const data = await anirakuService.queryAnilist(query, { page });
      return {
        currentPage: page,
        hasNextPage: data.Page.pageInfo.hasNextPage,
        results: data.Page.media.map(mapAnirakuSearchToAnime),
      };
    });
  },

  getRecent: async (page = 1): Promise<SearchResult> => {
    return getCached(`aniraku-recent-${page}`, async () => {
      const query = `
        query ($page: Int) {
          Page(page: $page, perPage: 20) {
            pageInfo { hasNextPage }
            media(sort: POPULARITY_DESC, type: ANIME, isAdult: false) {
              id title { english romaji native }
              coverImage { extraLarge large }
              bannerImage
              description
              status
              genres
              averageScore
              format
              seasonYear
              trailer { id site thumbnail }
            }
          }
        }
      `;
      const data = await anirakuService.queryAnilist(query, { page });
      return {
        currentPage: page,
        hasNextPage: data.Page.pageInfo.hasNextPage,
        results: data.Page.media.map(mapAnirakuSearchToAnime),
      };
    });
  },

  getByGenre: async (genre: string, page = 1): Promise<SearchResult> => {
    return getCached(`aniraku-genre-${genre}-${page}`, async () => {
      const query = `
        query ($page: Int, $genre: [String]) {
          Page(page: $page, perPage: 20) {
            pageInfo { hasNextPage }
            media(genre_in: $genre, sort: POPULARITY_DESC, type: ANIME, isAdult: false) {
              id title { english romaji native }
              coverImage { extraLarge large }
              bannerImage
              description
              status
              genres
              averageScore
              format
              seasonYear
              trailer { id site thumbnail }
            }
          }
        }
      `;
      const data = await anirakuService.queryAnilist(query, { page, genre: [genre] });
      return {
        currentPage: page,
        hasNextPage: data.Page.pageInfo.hasNextPage,
        results: data.Page.media.map(mapAnirakuSearchToAnime),
      };
    });
  },

  // ========== STREAMING ==========

  // POST /api/v1/stream (via backend proxy)
  getStream: async (animeId: number, episode: number, lang: 'sub' | 'dub' = 'sub', provider?: string, signal?: AbortSignal): Promise<StreamData> => {
    requireBackend('Episode playback');
    let res: Response;
    try {
      res = await fetchWithTimeout(`${API_CONFIG.aniraku}/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify({ animeId, episode, lang, provider: provider || '', refresh: false }),
        signal,
      }, 45000);
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') throw err;
      throw new Error(describeFailure(err));
    }

    if (!res.ok) throw new Error(`Stream resolution failed: ${res.status}`);
    const data: AnirakuStreamResult = await res.json();
    const headers = data.headers || {};

    return {
      headers,
      sources: mapStreamSources(data.sources, headers),
      download: resolveAnirakuMediaUrl(data.downloads?.[0]?.url || ''),
      subtitles: mapStreamSubtitles(data.sources?.[0]?.subtitles),
      // Optional skip timings (seconds) from the provider; omitted when the
      // provider doesn't supply valid ranges.
      intro: normalizeSkipRange(data.intro),
      outro: normalizeSkipRange(data.outro),
    };
  },

  // GET /api/v1/servers (via backend proxy)
  getServers: async (animeId: number, episode: number, lang: 'sub' | 'dub' = 'sub', signal?: AbortSignal): Promise<EpisodeServer[]> => {
    requireBackend('Episode servers');
    const url = new URL(`${API_CONFIG.aniraku}/servers`);
    url.searchParams.set('animeId', String(animeId));
    url.searchParams.set('episode', String(episode));
    url.searchParams.set('lang', lang);
    const data: AnirakuServer[] = await fetchJson(url.toString(), { signal }, 25000);

    return data.map(s => {
      const headers = s.headers || {};
      const sources = mapStreamSources(s.sources, headers);
      const subtitles = mapStreamSubtitles(s.sources?.[0]?.subtitles);

      return {
        name: s.name,
        provider: s.provider,
        url: sources[0]?.url || '',
        sources,
        subtitles,
        headers,
      };
    });
  },

  // GET /api/v1/proxy — build proxy URL for media files. Pass the stream's
  // `headers` (e.g. { Referer: ... }) so CDNs that reject hot-linking answer.
  buildProxyUrl: (mediaUrl: string, headers?: Record<string, string>): string => {
    requireBackend('Media proxy');
    const params = new URLSearchParams({ url: mediaUrl });
    if (headers && Object.keys(headers).length > 0) {
      params.set('headers', JSON.stringify(headers));
    }
    return `${API_CONFIG.aniraku}/proxy?${params.toString()}`;
  },

  // Health check (backend /health)
  healthCheck: async () => {
    requireBackend('Health check');
    const res = await fetch(API_CONFIG.health);
    return res.json();
  },

  // Clear cache
  clearCache: (pattern?: string) => {
    if (pattern) {
      const keysToDelete: string[] = [];
      cache.forEach((_, key) => { if (key.includes(pattern)) keysToDelete.push(key); });
      keysToDelete.forEach(key => cache.delete(key));
    } else {
      cache.clear();
    }
  },
};