import React, { useState, useEffect, useMemo, useRef, useId, useCallback } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { anirakuService } from '../services/anirakuService';
import { Anime } from '../types';
import { readJSON } from '../utils/storage';
import {
  normalizeQuery,
  searchLocalLibrary,
  splitByMatch,
  isAbortError,
  getRecentSearches,
  addRecentSearch,
  removeRecentSearch,
  clearRecentSearches,
} from '../utils/search';

const MIN_LENGTH = 2;
const REMOTE_LIMIT = 6;
const LIBRARY_LIMIT = 3;
const DEBOUNCE_MS = 250;

function animeDisplayTitle(anime: Anime): string {
  if (typeof anime.title === 'string') return anime.title;
  return anime.title?.english || anime.title?.romaji || anime.title?.native || 'Unknown';
}

const HighlightedTitle: React.FC<{ title: string; query: string }> = ({ title, query }) => (
  <>
    {splitByMatch(title, query).map((part, i) =>
      part.match
        ? <mark key={i} className="bg-transparent text-primary">{part.text}</mark>
        : <span key={i}>{part.text}</span>
    )}
  </>
);

interface SearchBarProps {
  placeholder?: string;
  autoFocus?: boolean;
}

/**
 * Header search with instant local-library matches, remote AniList results,
 * recent searches, trending suggestions, full keyboard navigation, and
 * correct cancellation of stale requests.
 */
const SearchBar: React.FC<SearchBarProps> = ({ placeholder = 'Search anime...', autoFocus = false }) => {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Anime[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [isOpen, setIsOpen] = useState(false);
  const [isExpandedMobile, setIsExpandedMobile] = useState(false);
  const [highlighted, setHighlighted] = useState(-1);
  const [recents, setRecents] = useState<string[]>([]);
  const [trending, setTrending] = useState<Anime[]>([]);
  const [library, setLibrary] = useState<Anime[]>([]);
  const searchRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const trendingRequestedRef = useRef(false);
  const navigate = useNavigate();
  const location = useLocation();
  const listId = useId().replace(/[^a-zA-Z0-9_-]/g, '');

  const term = normalizeQuery(query);
  const localMatches = useMemo(
    () => (term.length >= MIN_LENGTH ? searchLocalLibrary(term, [library]).slice(0, LIBRARY_LIMIT) : []),
    [term, library]
  );
  // Remote hits already shown from the library are not repeated.
  const visibleResults = useMemo(() => {
    const localIds = new Set(localMatches.map(anime => anime.id));
    return results.filter(anime => !localIds.has(anime.id));
  }, [results, localMatches]);
  const combined = useMemo(() => [...localMatches, ...visibleResults], [localMatches, visibleResults]);
  const showSeeAllRow = term.length >= MIN_LENGTH && !loading && (!error || combined.length > 0);
  // Keyboard list: anime rows + (optionally) the "see all results" footer row.
  // When idle (no/short query) the navigable rows are the trending titles.
  const idleOptions = term.length < MIN_LENGTH ? trending : [];
  const optionCount = combined.length + idleOptions.length + (showSeeAllRow ? 1 : 0);

  useEffect(() => {
    setHighlighted(-1);
  }, [results, term]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (searchRef.current && !searchRef.current.contains(event.target as Node)) {
        setIsOpen(false);
        setIsExpandedMobile(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const loadLibraryAndRecents = useCallback(() => {
    setLibrary([...readJSON<Anime[]>('watchlist', []), ...readJSON<Anime[]>('favorites', [])]);
    setRecents(getRecentSearches());
  }, []);

  // Debounced remote search. Each run aborts the previous request and any
  // late response for a superseded query is discarded.
  useEffect(() => {
    if (term.length < MIN_LENGTH) {
      setResults([]);
      setError(false);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const data = await anirakuService.search(term, 1, { perPage: 12, signal: controller.signal });
        if (controller.signal.aborted) return;
        setResults(data.results.slice(0, REMOTE_LIMIT));
        setError(false);
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) return;
        setResults([]);
        setError(true);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [term, retryCount]);

  const closePanel = useCallback(() => {
    setIsOpen(false);
    setIsExpandedMobile(false);
    setHighlighted(-1);
  }, []);

  useEffect(() => {
    closePanel();
  }, [location.pathname, location.search, closePanel]);

  useEffect(() => {
    const onGlobalKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onGlobalKey);
    return () => window.removeEventListener('keydown', onGlobalKey);
  }, []);

  const openPanel = () => {
    loadLibraryAndRecents();
    setIsOpen(true);
    if (window.matchMedia('(max-width: 767px)').matches) setIsExpandedMobile(true);
    if (!trendingRequestedRef.current) {
      trendingRequestedRef.current = true;
      anirakuService.getTrending(1)
        .then(data => setTrending((data.results || []).slice(0, 5)))
        .catch(() => {
          trendingRequestedRef.current = false;
          setTrending([]);
        });
    }
  };

  const goToSearchPage = (value: string) => {
    const cleaned = normalizeQuery(value);
    if (cleaned.length >= MIN_LENGTH) setRecents(addRecentSearch(cleaned));
    closePanel();
    setQuery('');
    navigate(cleaned ? `/search?q=${encodeURIComponent(cleaned)}` : '/search');
  };

  const openAnime = (anime: Anime) => {
    if (term.length >= MIN_LENGTH) setRecents(addRecentSearch(term));
    closePanel();
    setQuery('');
    navigate(`/info/${anime.id}`);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const showPanel = isOpen && (term.length >= MIN_LENGTH || term.length === 0) && optionCount > 0;
      if (!showPanel) return;
      event.preventDefault();
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      setHighlighted(prev => {
        if (prev === -1) return delta === 1 ? 0 : optionCount - 1;
        return (prev + delta + optionCount) % optionCount;
      });
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (highlighted >= 0 && highlighted < combined.length) {
        openAnime(combined[highlighted]);
      } else if (highlighted >= combined.length && highlighted < combined.length + idleOptions.length) {
        openAnime(idleOptions[highlighted - combined.length]);
      } else {
        goToSearchPage(term);
      }
    } else if (event.key === 'Escape') {
      closePanel();
      inputRef.current?.blur();
    }
  };

  const isSearching = term.length >= MIN_LENGTH;
  const showPanel = isOpen && (isSearching || term.length === 0);
  const hasListbox = showPanel && ((isSearching && combined.length > 0) || (!isSearching && trending.length > 0));

  const renderAnimeRow = (anime: Anime, index: number, inLibrary: boolean) => {
    const title = animeDisplayTitle(anime);
    const meta = [
      anime.type || 'TV',
      anime.releaseDate,
      anime.rating && anime.rating > 0 ? `★ ${(anime.rating / 10).toFixed(1)}` : '',
      anime.status && anime.status !== 'UNKNOWN' ? anime.status : '',
    ].filter(Boolean).join(' · ');
    const isActive = highlighted === index;
    return (
      <button
        key={`${anime.id}-${index}`}
        id={`${listId}-opt-${index}`}
        role="option"
        aria-selected={isActive}
        onMouseEnter={() => setHighlighted(index)}
        onClick={() => openAnime(anime)}
        className={`w-full flex items-center gap-4 p-3 rounded-2xl transition-all group text-left ${isActive ? 'bg-white/15 shadow-[inset_0_1px_0_rgba(255,255,255,0.18),inset_0_0_0_1px_rgba(255,255,255,0.08)]' : 'hover:bg-white/10'}`}
      >
        <div className="size-14 rounded-xl overflow-hidden shrink-0 border border-white/5 bg-slate-800">
          <img src={anime.image} alt="" className="w-full h-full object-cover group-hover:scale-110 transition-transform duration-500" />
        </div>
        <div className="flex-1 min-w-0">
          <h4 className="text-sm font-black text-white truncate group-hover:text-primary transition-colors">
            <HighlightedTitle title={title} query={term} />
          </h4>
          <p className="text-[10px] font-black text-purple-300 uppercase tracking-widest truncate">{meta}</p>
          {anime.genres && anime.genres.length > 0 && (
            <p className="text-[10px] text-slate-300 truncate mt-0.5">{anime.genres.slice(0, 3).join(' · ')}</p>
          )}
        </div>
        {inLibrary && (
          <span className="flex items-center gap-1 text-[9px] font-black uppercase tracking-widest text-primary bg-primary/10 border border-primary/30 px-2 py-1 rounded-full shrink-0">
            <span className="material-symbols-outlined !text-xs">bookmark</span> Library
          </span>
        )}
        <span className="material-symbols-outlined text-slate-600 !text-lg shrink-0">north_west</span>
      </button>
    );
  };

  return (
    <div
      className={`relative transition-all duration-300 ${isExpandedMobile ? 'max-md:fixed max-md:inset-x-0 max-md:top-0 max-md:bg-background-dark max-md:p-3.5 max-md:z-[110] w-full md:max-w-[380px] lg:max-w-[420px]' : 'w-full md:max-w-[380px] lg:max-w-[420px]'}`}
      ref={searchRef}
    >
      <div className="relative group flex items-center">
        {isExpandedMobile && (
          <button onClick={closePanel} aria-label="Close search" className="mr-3 text-slate-400 md:hidden">
            <span className="material-symbols-outlined">arrow_back</span>
          </button>
        )}
        <div className="relative flex-1">
          <span className={`material-symbols-outlined !text-[18px] absolute left-3.5 top-1/2 -translate-y-1/2 transition-colors ${loading ? 'text-primary animate-pulse' : 'text-slate-400 group-focus-within:text-primary'}`}>
            {loading ? 'sync' : 'search'}
          </span>
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded={showPanel}
            aria-controls={hasListbox ? listId : undefined}
            aria-activedescendant={highlighted >= 0 ? `${listId}-opt-${highlighted}` : undefined}
            aria-autocomplete="list"
            autoComplete="off"
            spellCheck={false}
            className="glass-input w-full h-10 bg-[#0d0b14]/90 border border-white/10 hover:border-white/20 rounded-xl pl-10 pr-16 text-sm text-white outline-none transition-all placeholder:text-slate-500"
            placeholder={placeholder}
            value={query}
            autoFocus={autoFocus}
            onChange={(e) => { setQuery(e.target.value); setIsOpen(true); }}
            onFocus={openPanel}
            onKeyDown={handleKeyDown}
          />
          {query ? (
            <button
              aria-label="Clear search"
              onMouseDown={(e) => { e.preventDefault(); setQuery(''); inputRef.current?.focus(); }}
              className="material-symbols-outlined absolute right-3 top-1/2 -translate-y-1/2 text-slate-500 hover:text-white !text-lg transition-colors"
            >
              close
            </button>
          ) : (
            <div
              aria-hidden="true"
              className="hidden sm:flex items-center gap-1 pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2"
            >
              <kbd className="inline-flex h-5 items-center rounded border border-white/10 bg-white/[0.04] px-1.5 font-mono text-[10px] font-semibold text-slate-400">
                Ctrl
              </kbd>
              <kbd className="inline-flex h-5 w-5 items-center justify-center rounded border border-white/10 bg-white/[0.04] font-mono text-[10px] font-semibold text-slate-400">
                K
              </kbd>
            </div>
          )}
        </div>
      </div>

      {showPanel && (
        <div className="glass-frosted absolute left-0 right-0 top-full mt-3 border border-white/20 rounded-3xl overflow-hidden z-[110] animate-fade-in max-h-[70vh] overflow-y-auto max-md:mx-4">
          {/* Specular sheen that stays at the top of the frosted panel while scrolling */}
          <div aria-hidden="true" className="pointer-events-none sticky top-0 z-10 h-8 -mb-8 bg-gradient-to-b from-white/5 to-transparent" />
          <div className="p-2">
            {!isSearching ? (
              <>
                {recents.length > 0 && (
                  <div className="mb-2">
                    <div className="flex items-center justify-between px-3 pt-2 pb-1">
                      <p className="text-[10px] font-black uppercase tracking-widest text-slate-300">Recent searches</p>
                      <button
                        className="text-[10px] font-black uppercase tracking-widest text-slate-500 hover:text-white"
                        onMouseDown={(e) => { e.preventDefault(); clearRecentSearches(); setRecents([]); inputRef.current?.focus(); }}
                      >
                        Clear all
                      </button>
                    </div>
                    {recents.map(recent => (
                      <div key={recent} className="w-full flex items-center gap-2 px-3 py-2 rounded-xl hover:bg-white/5 group">
                        <button className="flex-1 flex items-center gap-3 text-left min-w-0" onClick={() => goToSearchPage(recent)}>
                          <span className="material-symbols-outlined text-slate-500 !text-lg shrink-0">history</span>
                          <span className="text-sm font-bold text-slate-300 truncate">{recent}</span>
                        </button>
                        <button
                          aria-label={`Remove ${recent} from recent searches`}
                          className="material-symbols-outlined text-slate-500 hover:text-white !text-base shrink-0 opacity-70 md:opacity-0 md:group-hover:opacity-100 transition-opacity"
                          onMouseDown={(e) => { e.preventDefault(); setRecents(removeRecentSearch(recent)); }}
                        >
                          close
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {trending.length > 0 && (
                  <div>
                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-300 px-3 pt-2 pb-1">Trending now</p>
                    <div role="listbox" id={listId} aria-label="Trending anime">
                      {trending.map((anime, i) => renderAnimeRow(anime, i, false))}
                    </div>
                  </div>
                )}
                {recents.length === 0 && trending.length === 0 && (
                  <p className="p-6 text-center text-xs font-bold uppercase tracking-widest text-slate-300">
                    Type at least {MIN_LENGTH} characters to search the multiverse
                  </p>
                )}
              </>
            ) : loading && combined.length === 0 ? (
              <div className="p-8 text-center" role="status">
                <div className="animate-spin size-6 border-2 border-primary border-t-transparent rounded-full mx-auto mb-2"></div>
                <p className="text-[10px] font-black uppercase tracking-widest text-slate-300">Scanning Nodes</p>
              </div>
            ) : error && combined.length === 0 ? (
              <div className="p-6 text-center">
                <span className="material-symbols-outlined text-red-400 text-4xl mb-2 block">cloud_off</span>
                <p className="text-xs font-black uppercase tracking-widest text-slate-400 mb-1">Search unavailable</p>
                <p className="text-[11px] text-slate-500 mb-4">Couldn't reach the anime database. Check your connection.</p>
                <button
                  className="bg-primary text-white text-[11px] font-black uppercase tracking-widest px-5 py-2.5 rounded-full hover:bg-primary/90"
                  onClick={() => setRetryCount(count => count + 1)}
                >
                  Retry
                </button>
              </div>
            ) : combined.length > 0 ? (
              <>
                {localMatches.length > 0 && (
                  <p className="text-[10px] font-black uppercase tracking-widest text-slate-300 px-3 pt-2 pb-1">In your library</p>
                )}
                <div role="listbox" id={listId} aria-label="Search suggestions">
                  {combined.map((anime, i) => renderAnimeRow(anime, i, i < localMatches.length))}
                </div>
              </>
            ) : (
              <div className="p-6 text-center">
                <p className="text-xs font-bold uppercase tracking-widest text-slate-300">No matching titles found</p>
                <p className="text-[11px] text-slate-600 mt-2">Try a different title, romaji, or native name.</p>
              </div>
            )}

            {isSearching && showSeeAllRow && (
              <button
                id={`${listId}-opt-${combined.length}`}
                role="option"
                aria-selected={highlighted === combined.length}
                onMouseEnter={() => setHighlighted(combined.length)}
                onClick={() => goToSearchPage(term)}
                className={`w-full flex items-center justify-center gap-2 mt-1 px-3 py-3 rounded-2xl text-[11px] font-black uppercase tracking-widest transition-all ${highlighted === combined.length ? 'bg-primary/85 text-white backdrop-blur-md shadow-[inset_0_1px_0_rgba(255,255,255,0.35),inset_0_-1px_0_rgba(0,0,0,0.2)]' : 'bg-white/10 text-slate-200 hover:bg-white/15 shadow-[inset_0_1px_0_rgba(255,255,255,0.15)] backdrop-blur-md'}`}
              >
                See all results for "{term}"
                <span className="material-symbols-outlined !text-base">arrow_forward</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default SearchBar;
