import React, { useEffect, useState } from 'react';
import DOMPurify from 'dompurify';
import { decodeSubtitleEntities } from '../utils/subtitles';

export type SubtitleSize = 'sm' | 'md' | 'lg';
export type SubtitleStyle = 'outline' | 'glass' | 'box';
export type SubtitlePosition = 'low' | 'mid' | 'high';

interface RenderedCue {
  id: string;
  html: string;
  placement: 'top' | 'middle' | 'bottom';
}

interface SubtitleOverlayProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  active: boolean;
  controlsVisible: boolean;
  isFullscreen: boolean;
  size: SubtitleSize;
  styleMode: SubtitleStyle;
  position: SubtitlePosition;
  syncKey: string;
}

function classifyPlacement(cue: TextTrackCue): 'top' | 'middle' | 'bottom' {
  const vttCue = cue as VTTCue;
  const line = vttCue.line;
  if (typeof line === 'number') {
    if (line >= 0 && line <= 30) return 'top';
    if (line > 30 && line <= 65) return 'middle';
  }
  return 'bottom';
}

function formatCueHtml(rawText: string): string {
  // Strip WebVTT voice/class wrappers (`<v Speaker>`, `<c.color>`, timestamps `<00:01.000>`) while keeping i/b/u
  const stripped = rawText
    .replace(/<\/?(?:c(?:\.[^>\s]+)?|v(?:\s+[^>]*)?|lang(?:\s+[^>]*)?|rt|ruby|bdi)>/gi, '')
    .replace(/<\d{2,}:\d{2}(?::\d{2})?\.\d{3}>/g, '')
    .trim();
  const decoded = decodeSubtitleEntities(stripped);
  return DOMPurify.sanitize(decoded, {
    ALLOWED_TAGS: ['i', 'b', 'u'],
    ALLOWED_ATTR: [],
  });
}

/**
 * Custom HTML subtitle renderer driven by native `video.textTracks` cues.
 * Lifts above player controls automatically, separates top-aligned OP/sign cues,
 * and avoids boxy browser native caption chrome.
 */
export const SubtitleOverlay: React.FC<SubtitleOverlayProps> = ({
  videoRef,
  active,
  controlsVisible,
  isFullscreen,
  size,
  styleMode,
  position,
  syncKey,
}) => {
  const [cues, setCues] = useState<RenderedCue[]>([]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !active) {
      setCues([]);
      return;
    }

    const attachedTracks = new Set<TextTrack>();
    let lastSig = '';

    const readActiveCues = () => {
      const collected: RenderedCue[] = [];
      const seen = new Set<string>();
      const tracks = video.textTracks;
      for (let i = 0; i < tracks.length; i += 1) {
        const track = tracks[i];
        if (track.mode === 'disabled' || !track.activeCues) continue;
        for (let j = 0; j < track.activeCues.length; j += 1) {
          const cue = track.activeCues[j] as VTTCue;
          const raw = cue.text || '';
          if (!raw.trim()) continue;
          const placement = classifyPlacement(cue);
          const html = formatCueHtml(raw);
          if (!html) continue;
          const dedupKey = `${placement}:${html}`;
          if (seen.has(dedupKey)) continue;
          seen.add(dedupKey);
          collected.push({
            id: `${i}-${j}-${cue.startTime}-${cue.endTime}`,
            html,
            placement,
          });
        }
      }
      const nextSig = collected.map(c => `${c.placement}|${c.html}`).join('||');
      if (nextSig !== lastSig) {
        lastSig = nextSig;
        setCues(collected);
      }
    };

    const bindTracks = () => {
      const tracks = video.textTracks;
      for (let i = 0; i < tracks.length; i += 1) {
        const t = tracks[i];
        if (!attachedTracks.has(t)) {
          t.addEventListener('cuechange', readActiveCues);
          attachedTracks.add(t);
        }
      }
      readActiveCues();
    };

    bindTracks();
    const timerA = window.setTimeout(bindTracks, 150);
    const timerB = window.setTimeout(bindTracks, 450);
    video.textTracks?.addEventListener?.('addtrack', bindTracks);
    video.textTracks?.addEventListener?.('change', bindTracks);
    video.addEventListener('seeked', readActiveCues);
    video.addEventListener('timeupdate', readActiveCues);

    return () => {
      window.clearTimeout(timerA);
      window.clearTimeout(timerB);
      video.textTracks?.removeEventListener?.('addtrack', bindTracks);
      video.textTracks?.removeEventListener?.('change', bindTracks);
      video.removeEventListener('seeked', readActiveCues);
      video.removeEventListener('timeupdate', readActiveCues);
      attachedTracks.forEach(t => t.removeEventListener('cuechange', readActiveCues));
    };
  }, [videoRef, active, syncKey]);

  if (!active || cues.length === 0) return null;

  const topCues = cues.filter(c => c.placement === 'top');
  const midCues = cues.filter(c => c.placement === 'middle');
  const bottomCues = cues.filter(c => c.placement === 'bottom');

  const sizeClass = isFullscreen
    ? {
        sm: 'text-[18px] sm:text-[22px] lg:text-[24px]',
        md: 'text-[21px] sm:text-[26px] lg:text-[30px]',
        lg: 'text-[25px] sm:text-[32px] lg:text-[38px]',
      }[size]
    : {
        sm: 'text-[12px] sm:text-[15px] lg:text-[18px]',
        md: 'text-[14px] sm:text-[18px] lg:text-[22px]',
        lg: 'text-[16px] sm:text-[22px] lg:text-[27px]',
      }[size];

  const surfaceClass = {
    outline: 'subtitle-cue-outline bg-transparent px-2 py-0.5 text-white',
    glass:
      'rounded-xl border border-white/10 bg-black/70 px-3.5 py-1.5 text-white backdrop-blur-md shadow-[0_6px_24px_rgba(0,0,0,0.65)]',
    box: 'rounded-md bg-black/88 px-3 py-1 text-white shadow-lg',
  }[styleMode];

  const bottomOffsetClass = controlsVisible
    ? isFullscreen
      ? 'bottom-24 sm:bottom-28'
      : 'bottom-[68px] sm:bottom-[86px]'
    : position === 'low'
      ? 'bottom-2.5 sm:bottom-5'
      : position === 'high'
        ? 'bottom-12 sm:bottom-20'
        : 'bottom-5 sm:bottom-9';

  const renderCueList = (items: RenderedCue[]) => (
    <div className="flex flex-col items-center gap-1.5 max-w-[90%] sm:max-w-[82%] mx-auto">
      {items.map(cue => (
        <div
          key={cue.id}
          data-subtitle-cue="true"
          className={`inline-block text-center font-bold leading-[1.35] tracking-[0.01em] whitespace-pre-line break-words ${sizeClass} ${surfaceClass}`}
          dangerouslySetInnerHTML={{ __html: cue.html }}
        />
      ))}
    </div>
  );

  return (
    <div
      data-subtitle-overlay="true"
      aria-live="off"
      className="pointer-events-none absolute inset-0 z-[15] overflow-hidden select-none"
    >
      {topCues.length > 0 && (
        <div className="absolute inset-x-0 top-3 sm:top-5 px-3 sm:px-6 flex justify-center">
          {renderCueList(topCues)}
        </div>
      )}

      {midCues.length > 0 && (
        <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 px-3 sm:px-6 flex justify-center">
          {renderCueList(midCues)}
        </div>
      )}

      {bottomCues.length > 0 && (
        <div
          className={`absolute inset-x-0 ${bottomOffsetClass} px-3 sm:px-6 flex justify-center transition-[bottom] duration-200 ease-out`}
        >
          {renderCueList(bottomCues)}
        </div>
      )}
    </div>
  );
};
