import React, { useEffect } from 'react';

interface ShortcutItem {
  keys: string[];
  description: string;
}

const SHORTCUT_ITEMS: ShortcutItem[] = [
  { keys: ['Space', 'K'], description: 'Play / Pause' },
  { keys: ['F'], description: 'Toggle Fullscreen' },
  { keys: ['T'], description: 'Toggle Theater Mode' },
  { keys: ['M'], description: 'Mute / Unmute' },
  { keys: ['C'], description: 'Toggle Captions' },
  { keys: ['←', '→'], description: 'Seek -5s / +5s' },
  { keys: ['J', 'L'], description: 'Seek -10s / +10s' },
  { keys: ['↑', '↓'], description: 'Volume +10% / -10%' },
  { keys: ['<', '>'], description: 'Playback Speed' },
  { keys: ['0 – 9'], description: 'Jump to 0% – 90%' },
  { keys: ['Shift + N'], description: 'Next Episode' },
  { keys: ['Shift + P'], description: 'Previous Episode' },
];

interface WatchShortcutsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

/** Displays interactive player keyboard shortcuts triggered from the watch toolbar. */
export const WatchShortcutsModal: React.FC<WatchShortcutsModalProps> = ({ isOpen, onClose }) => {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="watch-shortcuts-title"
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-white/15 bg-[#0e0c14] p-5 sm:p-6 shadow-[0_24px_80px_-20px_rgba(168,85,247,0.4)] animate-fade-in"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-white/10 pb-3.5">
          <div className="flex items-center gap-2.5">
            <span className="material-symbols-outlined text-primary text-xl">keyboard</span>
            <h2 id="watch-shortcuts-title" className="text-base font-bold text-white">
              Keyboard Shortcuts
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close keyboard shortcuts"
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-white/5 text-white/70 hover:bg-white/10 hover:text-white transition-colors"
          >
            <span className="material-symbols-outlined text-lg">close</span>
          </button>
        </div>

        <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {SHORTCUT_ITEMS.map(item => (
            <div
              key={item.description}
              className="flex items-center justify-between gap-2 rounded-xl border border-white/5 bg-white/[0.03] px-3 py-2"
            >
              <span className="text-xs font-medium text-white/75">{item.description}</span>
              <div className="flex items-center gap-1 shrink-0">
                {item.keys.map((keyLabel, idx) => (
                  <React.Fragment key={keyLabel}>
                    {idx > 0 && <span className="text-[10px] text-white/35">/</span>}
                    <kbd className="inline-flex min-w-[26px] items-center justify-center rounded-md border border-white/15 bg-black/70 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-purple-200">
                      {keyLabel}
                    </kbd>
                  </React.Fragment>
                ))}
              </div>
            </div>
          ))}
        </div>

        <p className="mt-4 text-[11px] text-white/45 text-center">
          Shortcuts are paused automatically while typing in Search.
        </p>
      </div>
    </div>
  );
};
