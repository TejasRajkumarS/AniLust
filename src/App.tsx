import React, { useState, useEffect, useRef, Suspense, lazy } from 'react';
import { HashRouter as Router, Routes, Route, Link, useLocation } from 'react-router-dom';
import Sidebar from './components/Sidebar';
import Logo from './components/Logo';
import SearchBar from './components/SearchBar';
import { BACKEND_URL } from './config/api';

// Lazy load pages for code splitting
const Home = lazy(() => import('./pages/Home'));
const AnimeDetails = lazy(() => import('./pages/AnimeDetails'));
const Watch = lazy(() => import('./pages/Watch'));
const Watchlist = lazy(() => import('./pages/Watchlist'));
const Favorites = lazy(() => import('./pages/Favorites'));
const Trending = lazy(() => import('./pages/Trending'));
const Search = lazy(() => import('./pages/Search'));

export const Toast: React.FC<{ message: string; show: boolean; onClose: () => void }> = ({ message, show, onClose }) => {
  useEffect(() => {
    if (show) {
      const timer = setTimeout(onClose, 3000);
      return () => clearTimeout(timer);
    }
  }, [show, onClose]);

  if (!show) return null;

  return (
    <div className="fixed bottom-24 md:bottom-8 left-1/2 -translate-x-1/2 z-[200] animate-bounce-in">
      <div className="glass-effect border border-primary/30 text-white px-6 py-3 rounded-2xl shadow-2xl shadow-primary/20 flex items-center gap-3">
        <span className="material-symbols-outlined text-primary">check_circle</span>
        <span className="font-bold text-sm tracking-tight">{message}</span>
      </div>
    </div>
  );
};

const MainLayout: React.FC<{ children: React.ReactNode; showToast: (msg: string) => void }> = ({ children, showToast }) => {
  const mainRef = useRef<HTMLElement>(null);
  const { pathname, search } = useLocation();

  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0, left: 0 });
  }, [pathname, search]);

  return (
    <div className="flex flex-col h-[100dvh] overflow-hidden bg-background-dark">
      {/* Re:Anime-inspired Full-Width Top Navbar */}
      <header className="shrink-0 h-16 md:h-[72px] px-3 sm:px-5 lg:px-6 flex items-center justify-between gap-3 md:gap-5 z-50 border-b border-white/[0.06] bg-background-dark/90 backdrop-blur-xl">
        <div className="flex items-center gap-3 sm:gap-5 flex-1 min-w-0">
          <Link to="/" aria-label="Anilust Home" className="shrink-0">
            <Logo layout="horizontal" size="sm" showText={false} className="sm:hidden" />
            <Logo layout="horizontal" size="md" className="hidden sm:flex" />
          </Link>
          <div className="flex-1 min-w-0">
            <SearchBar />
          </div>
        </div>

        <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
          <div className="hidden lg:flex items-center rounded-lg border border-white/10 bg-[#0d0b14] px-2.5 h-9 text-[11px] font-black uppercase tracking-wider text-slate-300">
            <span className="h-2 w-2 rounded-full bg-primary mr-2 animate-pulse" aria-hidden="true" />
            1080P HD
          </div>

          <button
            type="button"
            onClick={() => showToast(BACKEND_URL ? 'Streaming relay connected (1080p active)' : 'Direct mode. Set the backend to stream episodes.')}
            aria-label="System status"
            title="System status"
            className="size-9 md:size-10 rounded-xl bg-white/[0.04] border border-white/10 flex items-center justify-center text-slate-300 hover:text-white hover:border-primary/40 transition-all"
          >
            <span className="material-symbols-outlined !text-[20px]">notifications</span>
          </button>

          <Link
            to="/watchlist"
            className="hidden sm:inline-flex items-center gap-1.5 h-9 md:h-10 px-3.5 md:px-4 rounded-xl bg-[#9333ea] hover:bg-[#7e22ce] text-white text-xs font-black uppercase tracking-wider shadow-lg shadow-primary/25 transition-all"
          >
            <span className="material-symbols-outlined !text-[17px]" aria-hidden="true">bookmark</span>
            <span>My List</span>
          </Link>
        </div>
      </header>

      <div className="flex-1 flex min-h-0 overflow-hidden relative">
        <Sidebar showToast={showToast} />
        <main ref={mainRef} className="flex-1 overflow-y-auto overflow-x-hidden hide-scrollbar min-w-0">
          {children}
        </main>
      </div>
    </div>
  );
};

const App: React.FC = () => {
  const [toast, setToast] = useState({ show: false, message: '' });

  const showToast = (message: string) => setToast({ show: true, message });

  // Wraps a page in MainLayout
  const withLayout = (page: React.ReactNode) => (
    <MainLayout showToast={showToast}>{page}</MainLayout>
  );

  return (
    <Router>
      <Suspense fallback={<div className="flex items-center justify-center h-screen"><div className="animate-spin rounded-full h-10 w-10 border-t-2 border-primary"></div></div>}>
        <Routes>
          <Route path="/" element={withLayout(<Home showToast={showToast} />)} />
          <Route path="/info/:id" element={withLayout(<AnimeDetails showToast={showToast} />)} />
          <Route path="/watchlist" element={withLayout(<Watchlist showToast={showToast} />)} />
          <Route path="/favorites" element={withLayout(<Favorites showToast={showToast} />)} />
          <Route path="/trending" element={withLayout(<Trending />)} />
          <Route path="/search" element={withLayout(<Search />)} />
          <Route path="/watch/:episodeId" element={withLayout(<Watch />)} />
        </Routes>
      </Suspense>
      <Toast show={toast.show} message={toast.message} onClose={() => setToast({ ...toast, show: false })} />
    </Router>
  );
};

export default App;