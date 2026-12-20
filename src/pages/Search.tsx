import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { anirakuService } from '../services/anirakuService';
import { Anime, SearchOptions } from '../types';
import AnimeCard from '../components/AnimeCard';
import { readJSON } from '../utils/storage';
import {
  normalizeQuery,
  searchLocalLibrary,
  addRecentSearch,
  isAbortError,
} from '../utils/search';

const SkeletonCard: React.FC = () => (
  <div className="w-full animate-pulse">
    <div className="aspect-[3/4.2] rounded-[1.5rem] sm:rounded-[1.8rem] bg-slate-800/50 mb-3 shadow-lg border border-white/5"></div>
    <div className="h-4 bg-slate-800/50 rounded-md w-3/4 mb-2"></div>
    <div className="h-3 bg-slate-800/30 rounded-md w-1/2"></div>
  </div>
);

const GENRES = [
  'Action', 'Adventure', 'Comedy', 'Drama', 'Fantasy', 'Horror', 'Mecha',
  'Mystery', 'Psychological', 'Romance', 'Sci-Fi', 'Slice of Life', 'Sports',
  'Supernatural', 'Thriller',
];

const FORMATS: { value: string; label: string }[] = [
  { value: '', label: 'All formats' },
  { value: 'TV', label: 'TV' },
  { value: 'MOVIE', label: 'Movies' },
  { value: 'OVA', label: 'OVA' },
  { value: 'ONA', label: 'ONA' },
  { value: 'SPECIAL', label: 'Specials' },
  { value: 'TV_SHORT', label: 'Shorts' },
  { value: 'MUSIC', label: 'Music' },
];

const STATUSES: { value: string; label: string }[] = [
  { value: '', label: 'Any status' },
  { value: 'FINISHED', label: 'Finished' },
  { value: 'RELEASING', label: 'Airing' },
  { value: 'NOT_YET_RELEASED', label: 'Upcoming' },
];

const SORTS: { value: string; label: string }[] = [
  { value: 'SEARCH_MATCH', label: 'Best match' },
  { value: 'POPULARITY_DESC', label: 'Most popular' },
  { value: 'SCORE_DESC', label: 'Top rated' },
  { value: 'START_DATE_DESC', label: 'Newest' },
  { value: 'START_DATE', label: 'Oldest' },
];

const YEARS: { value: string; label: string; greater?: number; lesser?: number }[] = [
  { value: '', label: 'All years' },
  { value: '2020s', label: '2020s', greater: 2020 },
  { value: '2010s', label: '2010s', greater: 2010, lesser: 2019 },
  { value: '2000s', label: '2000s', greater: 2000, lesser: 2009 },
  { value: 'classics', label: 'Before 2000', lesser: 1999 },
];

const selectClass =
  'bg-white/5 border border-white/10 rounded-2xl px-4 py-2.5 text-xs font-bold text-slate-300 outline-none focus:ring-2 focus:ring-primary cursor-pointer [&>option]:bg-[#121212]';

/**
 * Dedicated search results page (/search?q=…).
 *
 * Query + filters live in the URL (shareable, back-button friendly).
 * Changing any of them resets to page 1; "Load more" appends, de-duplicated.
 * With no query it browses trending titles through the same pipeline.
 */
const Search: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const query = normalizeQuery(searchParams.get('q') || '');
  const sort = searchParams.get('sort') || 'SEARCH_MATCH';
  const format = searchParams.get('format') || '';
  const status = searchParams.get('status') || '';
  const genre = searchParams.get('genre') || '';
  const year = searchParams.get('year') || '';

  const [draft, setDraft] = useState(query);
  const [results, setResults] = useState<Anime[]>([]);
  const [total, setTotal] = useState<number | undefined>(undefined);
  const [hasNextPage, setHasNextPage] = useState(false);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [loadMoreError, setLoadMoreError] = useState(false);
  const loadingRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // Keep the page input in sync when arriving from the header search.
  useEffect(() => {
    setDraft(query);
  }, [query]);

  const updateParam = (key: string, value: string) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev);
      if (value) next.set(key, value);
      else next.delete(key);
      next.delete('page');
      return next;
    }, { replace: true });
  };

  const submitDraft = (value: string) => {
    const cleaned = normalizeQuery(value);
    if (cleaned.length >= 2) addRecentSearch(cleaned);
    setSearchParams(cleaned ? { q: cleaned } : {}, { replace: true });
  };

  const libraryMatches = useMemo(() => {
    if (query.length < 2) return [];
    const libraries = [readJSON<Anime[]>('watchlist', []), readJSON<Anime[]>('favorites', [])];
    return searchLocalLibrary(query, libraries);
  }, [query]);
  const libraryIds = useMemo(() => new Set(libraryMatches.map(anime => anime.id)), [libraryMatches]);

  const searchOptions = useMemo<SearchOptions>(() => {
    const yearPreset = YEARS.find(preset => preset.value === year);
    return {
      perPage: 24,
      sort: (SORTS.some(option => option.value === sort) ? sort : 'SEARCH_MATCH') as SearchOptions['sort'],
      genres: genre ? [genre] : undefined,
      formats: format ? [format] : undefined,
      statuses: status ? [status] : undefined,
      seasonYearGreater: yearPreset?.greater,
      seasonYearLesser: yearPreset?.lesser,
    };
  }, [sort, format, status, genre, year]);

  const filterKey = `${query}|${sort}|${format}|${status}|${genre}|${year}`;

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    loadingRef.current = true;
    setLoading(true);
    setError(false);
    setLoadMoreError(false);
    setPage(1);

    anirakuService.search(query, 1, { ...searchOptions, signal: controller.signal })
      .then(data => {
        if (cancelled || controller.signal.aborted) return;
        setResults(data.results);
        setTotal(data.total);
        setHasNextPage(data.hasNextPage);
      })
      .catch(err => {
        if (cancelled || isAbortError(err)) return;
        console.error(err);
        setResults([]);
        setError(true);
      })
      .finally(() => {
        if (!cancelled && !controller.signal.aborted) {
          loadingRef.current = false;
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey, retryCount]);

  const loadMore = async () => {
    if (loadingRef.current || !hasNextPage) return;
    loadingRef.current = true;
    setLoading(true);
    setLoadMoreError(false);
    const nextPage = page + 1;
    try {
      const data = await anirakuService.search(query, nextPage, searchOptions);
      setResults(prev => {
        const seen = new Set(prev.map(anime => anime.id));
        return [...prev, ...data.results.filter(anime => !seen.has(anime.id))];
      });
      setHasNextPage(data.hasNextPage);
      setPage(nextPage);
    } catch (err) {
      console.error(err);
      setLoadMoreError(true);
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  };

  const activeFilters: { label: string; clear: () => void }[] = [];
  if (genre) activeFilters.push({ label: genre, clear: () => updateParam('genre', '') });
  const formatLabel = FORMATS.find(option => option.value === format)?.label;
  if (format && formatLabel) activeFilters.push({ label: formatLabel, clear: () => updateParam('format', '') });
  const statusLabel = STATUSES.find(option => option.value === status)?.label;
  if (status && statusLabel) activeFilters.push({ label: statusLabel, clear: () => updateParam('status', '') });
  const yearLabel = YEARS.find(option => option.value === year)?.label;
  if (year && yearLabel) activeFilters.push({ label: yearLabel, clear: () => updateParam('year', '') });
  const sortLabel = SORTS.find(option => option.value === sort)?.label;
  const hasNonDefaultSort = sort && sort !== 'SEARCH_MATCH';

  const clearAllFilters = () => {
    setSearchParams(query ? { q: query } : {}, { replace: true });
  };

  return (
    <div className="px-4 py-6 sm:p-8 md:p-12 pb-28 md:pb-24">
      <div className="flex items-center gap-3.5 sm:gap-4 mb-8">
        <div className="size-12 sm:size-14 bg-primary rounded-2xl sm:rounded-[1.5rem] flex items-center justify-center text-white shadow-2xl shadow-primary/40 shrink-0">
          <span className="material-symbols-outlined !text-2xl sm:!text-3xl">search</span>
        </div>
        <div className="min-w-0">
          <h1 className="text-2xl sm:text-4xl font-black text-white tracking-tight truncate">
            {query ? <>Results for "{query}"</> : 'Search the Multiverse'}
          </h1>
          <p className="text-xs sm:text-base text-slate-500 font-medium">
            {loading && results.length === 0
              ? 'Scanning the multiverse...'
              : error
                ? 'Something interrupted the scan.'
                : total != null && query
                  ? `${total.toLocaleString()} titles found`
                  : query
                    ? `${results.length} titles found`
                    : 'Browse trending titles, or type above to search.'}
          </p>
        </div>
      </div>

      {/* Page-local search input (synced to the URL on submit) */}
      <form
        className="relative max-w-xl mb-6"
        onSubmit={(event) => { event.preventDefault(); submitDraft(draft); }}
      >
        <span className="material-symbols-outlined absolute left-4 top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none">search</span>
        <input
          ref={inputRef}
          type="text"
          value={draft}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="Search title, romaji, or synonym..."
          aria-label="Search anime"
          className={`w-full bg-white/5 border border-white/10 rounded-full py-3 pl-12 text-sm text-white focus:ring-2 focus:ring-primary focus:bg-white/10 outline-none transition-all placeholder:text-slate-500 ${draft ? 'pr-32' : 'pr-24'}`}
        />
        <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1.5">
          {draft && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => { setDraft(''); submitDraft(''); inputRef.current?.focus(); }}
              className="size-8 flex items-center justify-center rounded-full text-slate-400 hover:text-white hover:bg-white/10 transition-colors"
            >
              <span className="material-symbols-outlined !text-lg">close</span>
            </button>
          )}
          <button
            type="submit"
            className="bg-primary hover:bg-primary/90 text-white text-[11px] font-black uppercase tracking-widest px-4 py-2 rounded-full transition-colors"
          >
            Search
          </button>
        </div>
      </form>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2 sm:gap-3 mb-4">
        <select aria-label="Sort results" className={selectClass} value={sort} onChange={(e) => updateParam('sort', e.target.value)}>
          {SORTS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
        <select aria-label="Filter by format" className={selectClass} value={format} onChange={(e) => updateParam('format', e.target.value)}>
          {FORMATS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
        <select aria-label="Filter by status" className={selectClass} value={status} onChange={(e) => updateParam('status', e.target.value)}>
          {STATUSES.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
        <select aria-label="Filter by year" className={selectClass} value={year} onChange={(e) => updateParam('year', e.target.value)}>
          {YEARS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
        {(activeFilters.length > 0 || hasNonDefaultSort) && (
          <button onClick={clearAllFilters} className="text-[11px] font-black uppercase tracking-widest text-slate-400 hover:text-white bg-white/5 hover:bg-white/10 border border-white/10 px-4 py-2.5 rounded-2xl transition-all">
            Clear filters
          </button>
        )}
      </div>

      <div className="flex items-center gap-2 overflow-x-auto hide-scrollbar pb-4 mb-2">
        <button
          onClick={() => updateParam('genre', '')}
          className={`px-5 py-2.5 rounded-xl text-[10px] font-black tracking-widest uppercase transition-all whitespace-nowrap border ${!genre ? 'bg-primary border-primary text-white shadow-lg shadow-primary/20' : 'bg-white/5 border-white/10 text-slate-500 hover:text-white'}`}
        >
          All genres
        </button>
        {GENRES.map(name => (
          <button
            key={name}
            onClick={() => updateParam('genre', genre === name ? '' : name)}
            className={`px-5 py-2.5 rounded-xl text-[10px] font-black tracking-widest uppercase transition-all whitespace-nowrap border ${genre === name ? 'bg-primary border-primary text-white shadow-lg shadow-primary/20' : 'bg-white/5 border-white/10 text-slate-500 hover:text-white'}`}
          >
            {name}
          </button>
        ))}
      </div>

      {activeFilters.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 mb-6">
          <span className="text-[10px] font-black uppercase tracking-widest text-slate-500">Active:</span>
          {activeFilters.map(filter => (
            <button key={filter.label} onClick={filter.clear} className="flex items-center gap-1.5 bg-primary/15 border border-primary/30 text-primary text-[11px] font-black px-3 py-1.5 rounded-full hover:bg-primary/25 transition-all">
              {filter.label}
              <span className="material-symbols-outlined !text-sm">close</span>
            </button>
          ))}
          {hasNonDefaultSort && sortLabel && (
            <span className="text-[11px] font-bold text-slate-500">Sorted by {sortLabel.toLowerCase()}</span>
          )}
        </div>
      )}

      {/* Instant library matches */}
      {libraryMatches.length > 0 && (
        <section className="mb-10">
          <h2 className="text-xs font-black uppercase tracking-[0.2em] text-slate-400 mb-4 flex items-center gap-2">
            <span className="material-symbols-outlined text-primary !text-lg">bookmark</span>
            In your library
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-4 md:gap-6">
            {libraryMatches.map(anime => <AnimeCard key={anime.id} anime={anime} variant="horizontal" />)}
          </div>
        </section>
      )}

      {/* Remote results */}
      {error && results.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-24 text-center">
          <div className="size-24 bg-red-500/10 rounded-full flex items-center justify-center mb-8 border border-red-500/20">
            <span className="material-symbols-outlined text-red-500 text-5xl">cloud_off</span>
          </div>
          <h2 className="text-2xl font-black text-white mb-4 uppercase tracking-tighter">Unable to search</h2>
          <p className="text-slate-500 max-w-sm mx-auto mb-10 text-sm leading-relaxed font-bold uppercase tracking-widest">
            The anime API may be temporarily unavailable. Check your connection and try again.
          </p>
          <button onClick={() => setRetryCount(count => count + 1)} className="bg-primary text-white font-black px-10 py-5 rounded-[2rem] shadow-xl hover:bg-primary/90 transition-all uppercase tracking-[0.2em] text-[10px]">
            Retry
          </button>
        </div>
      ) : !loading && results.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-24 text-center">
          <div className="size-24 bg-white/5 rounded-[2.5rem] flex items-center justify-center mb-8 border border-white/10">
            <span className="material-symbols-outlined text-5xl text-slate-700">search_off</span>
          </div>
          <h2 className="text-2xl font-black text-white mb-4 uppercase tracking-tighter">No signals found</h2>
          <p className="text-slate-500 max-w-sm mx-auto mb-10 text-sm font-medium leading-relaxed">
            Nothing matched{query ? <> "<span className="text-slate-300">{query}</span>"</> : ''} with these filters.
            Try a different title or clear the filters.
          </p>
          <button
            onClick={() => {
              if (activeFilters.length > 0 || hasNonDefaultSort) clearAllFilters();
              else { setDraft(''); submitDraft(''); }
            }}
            className="bg-primary hover:bg-primary/90 text-white font-black px-10 py-5 rounded-[2rem] shadow-xl transition-all uppercase tracking-[0.2em] text-[10px]"
          >
            {activeFilters.length > 0 || hasNonDefaultSort ? 'Clear filters' : 'Browse trending'}
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-4 sm:gap-6 md:gap-8 animate-fade-in">
          {results.map(anime => (
            <AnimeCard key={anime.id} anime={anime} />
          ))}
          {loading && Array.from({ length: results.length === 0 ? 12 : 6 }).map((_, i) => (
            <SkeletonCard key={`skeleton-${i}`} />
          ))}
        </div>
      )}

      {loadMoreError && (
        <div className="text-center mt-10">
          <p className="text-red-400 text-xs font-black uppercase tracking-widest mb-4">Couldn't load more results</p>
          <button onClick={loadMore} className="bg-white/5 hover:bg-white/10 text-white font-black px-8 py-3.5 rounded-[1.5rem] border border-white/10 transition-all uppercase tracking-widest text-[11px]">
            Retry
          </button>
        </div>
      )}

      {!loading && !loadMoreError && hasNextPage && results.length > 0 && (
        <div className="flex justify-center mt-20">
          <button onClick={loadMore} className="bg-white/5 hover:bg-white/10 text-white font-black px-12 py-5 rounded-[2rem] border border-white/10 transition-all active:scale-95 tracking-widest uppercase text-sm flex items-center gap-3">
            Load more results
            <span className="material-symbols-outlined text-sm">expand_more</span>
          </button>
        </div>
      )}

      {!loading && !hasNextPage && results.length > 0 && (
        <div className="text-center mt-20 text-slate-500 font-bold uppercase tracking-[0.2em] text-[10px]">
          {libraryIds.size > 0 ? 'End of remote results. Library matches shown above' : 'End of the Multiverse Reached'}
        </div>
      )}
    </div>
  );
};

export default Search;
