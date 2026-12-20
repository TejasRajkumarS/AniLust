import { Anime } from '../types';
import { readJSON, writeJSON, removeKey } from './storage';

// Pure search helpers: query normalization, client-side ranking, local
// library matching, match highlighting, and recent-search storage.
// Kept dependency-light (types + storage only) so they can be unit-verified
// in isolation from React and the network.

/** Trim and collapse whitespace. Preserves the user's casing. */
export function normalizeQuery(query: string): string {
  return query.trim().replace(/\s+/g, ' ');
}

/** Lower-cased comparison form of a query. */
export function queryKey(query: string): string {
  return normalizeQuery(query).toLowerCase();
}

export function animeTitles(anime: Anime): string[] {
  const titles: string[] = [];
  const push = (value?: string | null) => {
    if (value && !titles.includes(value)) titles.push(value);
  };
  if (typeof anime.title === 'string') {
    push(anime.title);
  } else {
    push(anime.title?.english);
    push(anime.title?.romaji);
    push(anime.title?.native);
  }
  (anime.synonyms || []).forEach(push);
  return titles;
}

/** Collapse punctuation/separators into single spaces for forgiving matching. */
function cleanTextForMatch(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Relevance of an anime to a normalized, lower-cased query.
 * 100 exact title · 80 title prefix · 60 word prefix · 40 substring ·
 * 30 every query token matched somewhere · 25 compact (spaceless) match · 0 no match.
 * Synonym matches score slightly below the same match on a primary title.
 */
export function scoreAnime(anime: Anime, normalizedLowerQuery: string): number {
  const q = normalizedLowerQuery;
  if (!q) return 0;
  const qClean = cleanTextForMatch(q);
  const qCompact = qClean.replace(/\s+/g, '');

  const primary = typeof anime.title === 'string'
    ? [anime.title]
    : [anime.title?.english, anime.title?.romaji, anime.title?.native].filter(Boolean) as string[];
  const synonyms = anime.synonyms || [];

  const scoreFor = (candidates: string[], exact: number, prefix: number, word: number, contains: number): number => {
    let best = 0;
    for (const raw of candidates) {
      const t = raw.toLowerCase();
      const tClean = cleanTextForMatch(raw);
      if (t === q || (qClean && tClean === qClean)) best = Math.max(best, exact);
      else if (t.startsWith(q) || (qClean && tClean.startsWith(qClean))) best = Math.max(best, prefix);
      else if (
        t.split(/[^a-z0-9]+/i).some(wordFragment => wordFragment.startsWith(q)) ||
        (qClean && tClean.split(' ').some(wordFragment => wordFragment.startsWith(qClean)))
      ) best = Math.max(best, word);
      else if (t.includes(q) || (qClean && tClean.includes(qClean))) best = Math.max(best, contains);
    }
    return best;
  };

  let score = scoreFor(primary, 100, 80, 60, 40);
  score = Math.max(score, scoreFor(synonyms, 90, 70, 55, 35));

  if (score === 0) {
    const tokens = (qClean || q).split(/\s+/).filter(Boolean);
    const haystack = animeTitles(anime).map(cleanTextForMatch).join(' ');
    if (tokens.length > 1 && tokens.every(token => haystack.includes(token))) {
      score = 30;
    } else if (qCompact.length >= 4 && haystack.replace(/\s+/g, '').includes(qCompact)) {
      score = 25;
    }
  }
  return score;
}

function tieBreak(a: Anime, b: Anime): number {
  const byRating = (b.rating || 0) - (a.rating || 0);
  if (byRating !== 0) return byRating;
  return (b.popularity || 0) - (a.popularity || 0);
}

export interface RankOptions {
  /** Keep score-0 items at the end in original order (used for remote API hits). */
  keepUnmatched?: boolean;
}

/** Dedupe by id, rank best-first. Drops non-matches unless `keepUnmatched` is true. */
export function rankSearchResults(results: Anime[], query: string, options: RankOptions = {}): Anime[] {
  const q = queryKey(query);
  if (!q) return results;
  const seen = new Set<string>();
  const scored = results
    .filter(anime => {
      if (seen.has(anime.id)) return false;
      seen.add(anime.id);
      return true;
    })
    .map((anime, index) => ({ anime, index, score: scoreAnime(anime, q) }));

  const filtered = options.keepUnmatched
    ? scored
    : scored.filter(entry => entry.score > 0);

  return filtered
    .sort((a, b) => {
      const scoreDiff = b.score - a.score;
      if (scoreDiff !== 0) return scoreDiff;
      if (a.score === 0 && b.score === 0) return a.index - b.index;
      return tieBreak(a.anime, b.anime);
    })
    .map(entry => entry.anime);
}

/** Instant, offline matches from the user's own watchlist/favorites. */
export function searchLocalLibrary(query: string, libraries: Anime[][]): Anime[] {
  const merged: Anime[] = [];
  const seen = new Set<string>();
  for (const library of libraries) {
    for (const anime of library || []) {
      if (anime?.id && !seen.has(anime.id)) {
        seen.add(anime.id);
        merged.push(anime);
      }
    }
  }
  return rankSearchResults(merged, query);
}

export interface HighlightPart {
  text: string;
  match: boolean;
}

/** Split text around every (case-insensitive) query occurrence. */
export function splitByMatch(text: string, query: string): HighlightPart[] {
  const q = normalizeQuery(query);
  if (!q || !text) return [{ text, match: false }];
  const lowerText = text.toLowerCase();
  const lowerQuery = q.toLowerCase();
  const parts: HighlightPart[] = [];
  let from = 0;
  for (;;) {
    const at = lowerText.indexOf(lowerQuery, from);
    if (at === -1) break;
    if (at > from) parts.push({ text: text.slice(from, at), match: false });
    parts.push({ text: text.slice(at, at + q.length), match: true });
    from = at + q.length;
  }
  if (parts.length === 0) return [{ text, match: false }];
  if (from < text.length) parts.push({ text: text.slice(from), match: false });
  return parts;
}

export function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError'
    || (err instanceof Error && err.name === 'AbortError');
}

// ---------- Recent searches ----------

const RECENT_KEY = 'anilust_recent_searches';
const RECENT_LIMIT = 8;

export function getRecentSearches(): string[] {
  const saved = readJSON<string[]>(RECENT_KEY, []);
  return Array.isArray(saved) ? saved.filter(term => typeof term === 'string' && term.trim()) : [];
}

/** Most-recent-first, de-duplicated case-insensitively, capped at RECENT_LIMIT. */
export function addRecentSearch(query: string): string[] {
  const term = normalizeQuery(query);
  if (term.length < 2) return getRecentSearches();
  const key = term.toLowerCase();
  const next = [term, ...getRecentSearches().filter(saved => saved.toLowerCase() !== key)].slice(0, RECENT_LIMIT);
  writeJSON(RECENT_KEY, next);
  return next;
}

export function removeRecentSearch(query: string): string[] {
  const key = normalizeQuery(query).toLowerCase();
  const next = getRecentSearches().filter(saved => saved.toLowerCase() !== key);
  writeJSON(RECENT_KEY, next);
  return next;
}

export function clearRecentSearches(): void {
  removeKey(RECENT_KEY);
}
