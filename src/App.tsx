import React, { useState, useEffect, Suspense, lazy } from 'react';
import { HashRouter as Router, Routes, Route, Link } from 'react-router-dom';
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
  return (
    <div className="flex flex-col md:flex-row min-h-[100dvh]">
      <Sidebar />
      <div className="flex-1 flex flex-col relative h-[100dvh] overflow-hidden min-w-0">
        <header className="sticky top-0 right-0 px-3 sm:px-6 md:px-8 py-3.5 md:py-5 flex items-center justify-between gap-3 md:gap-4 z-40 bg-gradient-to-b from-background-dark via-background-dark/95 to-transparent backdrop-blur-md">
          <div className="md:hidden shrink-0">
            <Link to="/" aria-label="Anilust Home"><Logo size="sm" showText={false} /></Link>
          </div>
          <div className="flex-1 flex justify-center md:justify-start min-w-0">
            <SearchBar />
          </div>
          <div className="flex items-center gap-3 md:gap-4 shrink-0">
            <button
              onClick={() => showToast(BACKEND_URL ? 'Streaming relay connected (1080p active)' : 'Direct mode. Set the backend to stream episodes.')}
              aria-label="System status"
              title="System status"
              className="size-10 md:size-11 rounded-full bg-white/5 border border-white/10 flex items-center justify-center text-slate-400 hover:text-white hover:border-primary/40 transition-all"
            >
              <span className="material-symbols-outlined !text-xl md:!text-2xl">notifications</span>
            </button>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto overflow-x-hidden hide-scrollbar">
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