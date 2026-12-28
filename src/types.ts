export interface Anime {
  id: string;
  title: string | { english?: string; native?: string; romaji?: string };
  synonyms?: string[];
  image: string;
  cover?: string;
  description?: string;
  status?: string;
  releaseDate?: string;
  genres?: string[];
  rating?: number;
  type?: string;
  episodes?: Episode[];
  totalEpisodes?: number;
  trailer?: {
    id: string;
    site: string;
    thumbnail: string;
  };
  /** AniList popularity (higher = more popular). Search results only. */
  popularity?: number;
  /** MyAnimeList id (from AniList), used for AniSkip intro/outro timings. */
  malId?: number;
}

export interface Episode {
  id: string;
  number: number;
  title?: string;
  image?: string;
  description?: string;
  url?: string;
  isFiller?: boolean;
}

export interface AnimeRelation {
  relationType: string;
  anime: Anime;
}

export interface SearchResult {
  currentPage: number;
  hasNextPage: boolean;
  results: Anime[];
  /** Total matching titles on AniList, when the API reported it. */
  total?: number;
  lastPage?: number;
}

/** AniList MediaSort values accepted by the `media(sort:)` argument. */
export type SearchSort =
  | 'SEARCH_MATCH'
  | 'POPULARITY_DESC'
  | 'SCORE_DESC'
  | 'START_DATE_DESC'
  | 'START_DATE';

export interface SearchOptions {
  page?: number;
  perPage?: number;
  sort?: SearchSort;
  genres?: string[];
  /** AniList formats: TV, TV_SHORT, MOVIE, SPECIAL, OVA, ONA, MUSIC. */
  formats?: string[];
  /** AniList statuses: FINISHED, RELEASING, NOT_YET_RELEASED, CANCELLED, HIATUS. */
  statuses?: string[];
  seasonYearGreater?: number;
  seasonYearLesser?: number;
  /** Aborts the in-flight request; stale searches are cancelled, not rendered. */
  signal?: AbortSignal;
}

export interface StreamSource {
  url: string;
  isM3U8: boolean;
  quality: string;
}

/** Intro/outro window in seconds from the start of the episode. */
export interface SkipRange {
  start: number;
  end: number;
}

export interface StreamData {
  headers: Record<string, string>;
  sources: StreamSource[];
  download: string;
  subtitles?: Array<{
    url: string;
    lang: string;
    label?: string;
    kind: string;
  }>;
  intro?: SkipRange;
  outro?: SkipRange;
}

export interface EpisodeServer {
  name: string;
  provider?: string;
  url: string;
  sources?: StreamSource[];
  subtitles?: StreamData['subtitles'];
  headers?: Record<string, string>;
}

export interface User {
  id: string;
  username: string;
  email: string;
  avatar?: string;
  role?: string;
}