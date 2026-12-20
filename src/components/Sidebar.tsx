import React, { useState } from 'react';
import { useLocation, Link } from 'react-router-dom';
import { BACKEND_URL } from '../config/api';

interface SidebarProps {
  showToast?: (msg: string) => void;
}

const DESKTOP_NAV_ITEMS = [
  { name: 'Home', icon: 'home', path: '/' },
  { name: 'Search', icon: 'search', path: '/search' },
  { name: 'Trending', icon: 'trending_up', path: '/trending' },
  { name: 'My List', icon: 'bookmark', path: '/watchlist' },
  { name: 'Favorites', icon: 'favorite', path: '/favorites' },
];

const MOBILE_NAV_ITEMS = [
  { name: 'Home', icon: 'home', path: '/' },
  { name: 'Trending', icon: 'trending_up', path: '/trending' },
  { name: 'My List', icon: 'add_box', path: '/watchlist' },
  { name: 'Favorites', icon: 'favorite', path: '/favorites' },
];

const Sidebar: React.FC<SidebarProps> = ({ showToast }) => {
  const location = useLocation();
  const [hidden, setHidden] = useState(false);

  const isActive = (path: string) => location.pathname === path;

  return (
    <>
      {/* Re:Anime Slim Left Icon Rail for Laptop & Desktop */}
      {hidden ? (
        <button
          type="button"
          onClick={() => setHidden(false)}
          aria-label="Show sidebar"
          title="Show sidebar"
          className="hidden md:flex fixed left-2 bottom-6 z-50 size-9 items-center justify-center rounded-xl border border-white/10 bg-[#0d0b14]/90 text-slate-400 hover:text-white hover:border-primary/40 backdrop-blur-md transition-all shadow-lg"
        >
          <span className="material-symbols-outlined !text-lg">chevron_right</span>
        </button>
      ) : (
        <aside
          aria-label="Primary rail"
          className="hidden md:flex w-16 flex-shrink-0 border-r border-white/[0.06] bg-background-dark/60 flex-col items-center justify-between py-4 select-none z-40"
        >
          <div aria-hidden="true" className="h-2" />

          <div className="flex flex-col items-center gap-1.5">
            {DESKTOP_NAV_ITEMS.map(item => {
              const active = isActive(item.path);
              return (
                <Link
                  key={item.path}
                  to={item.path}
                  aria-label={item.name}
                  title={item.name}
                  className={`group relative flex size-10 items-center justify-center rounded-xl border transition-all ${
                    active
                      ? 'bg-primary/15 border-primary/45 text-primary shadow-[0_0_20px_rgba(168,85,247,0.28)]'
                      : 'border-transparent text-slate-400 hover:bg-white/[0.07] hover:text-white'
                  }`}
                >
                  <span className={`material-symbols-outlined !text-[21px] ${active ? 'fill-1' : ''}`}>
                    {item.icon}
                  </span>
                  <span className="pointer-events-none absolute left-full ml-3 whitespace-nowrap rounded-lg border border-white/15 bg-[#0e0b16] px-2.5 py-1 text-[11px] font-bold text-white opacity-0 -translate-x-1 group-hover:opacity-100 group-hover:translate-x-0 transition-all shadow-xl z-50">
                    {item.name}
                  </span>
                </Link>
              );
            })}

            <div className="my-2 h-px w-6 bg-white/10" aria-hidden="true" />

            <button
              type="button"
              onClick={() => setHidden(true)}
              aria-label="Hide sidebar"
              title="Hide sidebar"
              className="group relative flex size-10 items-center justify-center rounded-xl text-slate-500 hover:bg-white/[0.07] hover:text-white transition-all"
            >
              <span className="material-symbols-outlined !text-[20px]">chevron_left</span>
              <span className="pointer-events-none absolute left-full ml-3 whitespace-nowrap rounded-lg border border-white/15 bg-[#0e0b16] px-2.5 py-1 text-[11px] font-bold text-white opacity-0 -translate-x-1 group-hover:opacity-100 group-hover:translate-x-0 transition-all shadow-xl z-50">
                Hide sidebar
              </span>
            </button>
          </div>

          <div className="flex flex-col items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                showToast?.(
                  BACKEND_URL
                    ? 'Streaming relay connected (1080p active)'
                    : 'Direct mode. Set backend to stream episodes.'
                )
              }
              aria-label="Server status"
              title="Server status"
              className="group relative flex size-10 items-center justify-center rounded-xl text-slate-400 hover:bg-white/[0.07] hover:text-primary transition-all"
            >
              <span className="material-symbols-outlined !text-[20px]">monitoring</span>
              <span className="pointer-events-none absolute left-full ml-3 whitespace-nowrap rounded-lg border border-white/15 bg-[#0e0b16] px-2.5 py-1 text-[11px] font-bold text-white opacity-0 -translate-x-1 group-hover:opacity-100 group-hover:translate-x-0 transition-all shadow-xl z-50">
                Node Status
              </span>
            </button>
          </div>
        </aside>
      )}

      {/* Mobile Floating Frosted Bubble Bottom Navigation */}
      <div className="md:hidden pointer-events-none fixed inset-x-0 bottom-[max(0.85rem,env(safe-area-inset-bottom))] z-[100] px-4 flex justify-center">
        <nav
          aria-label="Mobile navigation"
          className="pointer-events-auto glass-mobile-bubble w-full max-w-[380px] rounded-full border border-white/20 p-1.5 flex items-center justify-between gap-1"
        >
          {MOBILE_NAV_ITEMS.map(item => {
            const active = isActive(item.path);
            return (
              <Link
                key={item.path}
                to={item.path}
                aria-current={active ? 'page' : undefined}
                className={`flex-1 flex flex-col items-center justify-center gap-0.5 rounded-full py-2 px-2 transition-all ${
                  active
                    ? 'bg-primary/25 border border-primary/45 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_4px_16px_rgba(168,85,247,0.3)]'
                    : 'border border-transparent text-slate-300 hover:text-white hover:bg-white/[0.06]'
                }`}
              >
                <span className={`material-symbols-outlined !text-[21px] ${active ? 'fill-1 text-primary' : ''}`}>
                  {item.icon}
                </span>
                <span className="text-[9px] font-black uppercase tracking-widest leading-none">
                  {item.name}
                </span>
              </Link>
            );
          })}
        </nav>
      </div>
    </>
  );
};

export default Sidebar;
