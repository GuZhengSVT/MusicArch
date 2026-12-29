import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Music, RefreshCw } from 'lucide-react';
import type {
  LyricLine,
  LyricSubtitleMode,
  ParsedLyrics,
  TrackLyricsState,
} from '../../lib/lyricsTypes';
import { findActiveLyricIndex } from '../../lib/lyricsParser';
import { playerEngine } from '../../lib/playerEngine';
import { usePlayerTime } from '../../lib/usePlayer';

export interface MonetLyricsRailProps {
  trackId: string;
  lyricsState: TrackLyricsState;
  isCurrentTrack: boolean;
  isPlaying: boolean;
  canSeek: boolean;
  subtitleMode: LyricSubtitleMode;
  offsetMs: number;
  compactMobile?: boolean;
  onSeekLine: (timeSec: number) => void;
  onRetry: () => void;
  onToggleMobileExpand?: () => void;
}

const MANUAL_SCROLL_RESUME_MS = 3600;
const INTERLUDE_GAP_SEC = 5.5;

interface InterludeProgress {
  active: boolean;
  progress: number;
}

function computeInterludeState(
  lyrics: ParsedLyrics | null,
  activeIdx: number,
  effectiveTime: number
): InterludeProgress {
  if (!lyrics || !lyrics.isSynced || lyrics.lines.length === 0) {
    return { active: false, progress: 0 };
  }
  const first = lyrics.lines[0];
  if (activeIdx === -1 && first.startTime >= INTERLUDE_GAP_SEC && effectiveTime > 0.3 && effectiveTime < first.startTime) {
    return {
      active: true,
      progress: Math.min(1, Math.max(0, effectiveTime / first.startTime)),
    };
  }
  if (activeIdx >= 0 && activeIdx < lyrics.lines.length - 1) {
    const cur = lyrics.lines[activeIdx];
    const next = lyrics.lines[activeIdx + 1];
    const gap = next.startTime - cur.endTime;
    if (gap >= INTERLUDE_GAP_SEC && effectiveTime > cur.endTime + 0.4 && effectiveTime < next.startTime - 0.15) {
      return {
        active: true,
        progress: Math.min(1, Math.max(0, (effectiveTime - cur.endTime) / gap)),
      };
    }
  }
  return { active: false, progress: 0 };
}

function getLineSubtitleRows(
  line: LyricLine,
  mode: LyricSubtitleMode
): Array<{ role: 'romanization' | 'translation'; text: string }> {
  if (mode === 'off') return [];
  const rows: Array<{ role: 'romanization' | 'translation'; text: string }> = [];
  if (mode === 'both') {
    if (line.romanization) rows.push({ role: 'romanization', text: line.romanization });
    if (line.translation) rows.push({ role: 'translation', text: line.translation });
    return rows;
  }
  if (mode === 'romanization') {
    if (line.romanization) rows.push({ role: 'romanization', text: line.romanization });
    else if (line.translation) rows.push({ role: 'translation', text: line.translation });
    return rows;
  }
  // default: 'translation'
  if (line.translation) rows.push({ role: 'translation', text: line.translation });
  return rows;
}

export const MonetLyricsRail: React.FC<MonetLyricsRailProps> = ({
  trackId,
  lyricsState,
  isCurrentTrack,
  isPlaying,
  canSeek,
  subtitleMode,
  offsetMs,
  compactMobile = false,
  onSeekLine,
  onRetry,
  onToggleMobileExpand,
}) => {
  const time = usePlayerTime();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const lineRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const wordRefs = useRef<Map<string, HTMLSpanElement>>(new Map());
  const manualScrollTimerRef = useRef<number | null>(null);

  const [isManualScrolling, setIsManualScrolling] = useState(false);
  const [liveActiveIndex, setLiveActiveIndex] = useState(-1);
  const [interlude, setInterlude] = useState<InterludeProgress>({ active: false, progress: 0 });

  const lyrics = lyricsState.lyrics;
  const lines = lyrics?.lines ?? [];
  const offsetSec = offsetMs / 1000;

  // Baseline active line when paused or seeking (driven by usePlayerTime)
  const syncedIndexFromTime = useMemo(() => {
    if (!isCurrentTrack || !lyrics || !lyrics.isSynced || lines.length === 0) return -1;
    return findActiveLyricIndex(lines, time.currentTimeSec + offsetSec);
  }, [isCurrentTrack, lyrics, lines, time.currentTimeSec, offsetSec]);

  useEffect(() => {
    setLiveActiveIndex(syncedIndexFromTime);
    if (!isPlaying && isCurrentTrack) {
      setInterlude(computeInterludeState(lyrics, syncedIndexFromTime, time.currentTimeSec + offsetSec));
    } else if (!isCurrentTrack) {
      setInterlude({ active: false, progress: 0 });
    }
  }, [syncedIndexFromTime, isPlaying, isCurrentTrack, lyrics, time.currentTimeSec, offsetSec]);

  // Reset scroll state on track change
  useEffect(() => {
    setIsManualScrolling(false);
    lineRefs.current.clear();
    wordRefs.current.clear();
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
    if (manualScrollTimerRef.current !== null) {
      window.clearTimeout(manualScrollTimerRef.current);
      manualScrollTimerRef.current = null;
    }
  }, [trackId]);

  useEffect(() => {
    return () => {
      if (manualScrollTimerRef.current !== null) {
        window.clearTimeout(manualScrollTimerRef.current);
      }
    };
  }, []);

  // 60fps RAF loop ONLY while playing current track:
  // 1) Crisp zero-lag line advancement (better than 250ms HTMLAudio timeupdate)
  // 2) Smooth per-word karaoke gradient sweep for NetEase YRC via CSS custom property `--ly-p`
  useEffect(() => {
    if (!isCurrentTrack || !isPlaying || !lyrics || !lyrics.isSynced || lines.length === 0) {
      return;
    }

    let frameId = 0;
    let lastActiveIdx = -2;
    let lastInterludeActive = false;

    const tick = () => {
      const nowSec = playerEngine.getPreciseTimeSec() + offsetSec;
      const idx = findActiveLyricIndex(lines, nowSec);

      if (idx !== lastActiveIdx) {
        lastActiveIdx = idx;
        setLiveActiveIndex(idx);
      }

      const activeLine = idx >= 0 ? lines[idx] : null;
      if (activeLine?.words && activeLine.words.length > 0) {
        for (let wi = 0; wi < activeLine.words.length; wi += 1) {
          const word = activeLine.words[wi];
          const el = wordRefs.current.get(`${activeLine.id}:${wi}`);
          if (!el) continue;
          const dur = Math.max(0.04, word.endTime - word.startTime);
          const pct =
            nowSec <= word.startTime
              ? 0
              : nowSec >= word.endTime
                ? 100
                : ((nowSec - word.startTime) / dur) * 100;
          el.style.setProperty('--ly-p', `${pct.toFixed(1)}%`);
        }
      }

      const nextInterlude = computeInterludeState(lyrics, idx, nowSec);
      if (nextInterlude.active || lastInterludeActive) {
        lastInterludeActive = nextInterlude.active;
        setInterlude(nextInterlude);
      }

      frameId = window.requestAnimationFrame(tick);
    };

    frameId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [isCurrentTrack, isPlaying, lyrics, lines, offsetSec]);

  // Also paint static word sweep when paused / scrubbed on a YRC line
  useEffect(() => {
    if (isPlaying || !isCurrentTrack || liveActiveIndex < 0) return;
    const activeLine = lines[liveActiveIndex];
    if (!activeLine?.words) return;
    const nowSec = time.currentTimeSec + offsetSec;
    for (let wi = 0; wi < activeLine.words.length; wi += 1) {
      const word = activeLine.words[wi];
      const el = wordRefs.current.get(`${activeLine.id}:${wi}`);
      if (!el) continue;
      const dur = Math.max(0.04, word.endTime - word.startTime);
      const pct =
        nowSec <= word.startTime
          ? 0
          : nowSec >= word.endTime
            ? 100
            : ((nowSec - word.startTime) / dur) * 100;
      el.style.setProperty('--ly-p', `${pct.toFixed(1)}%`);
    }
  }, [isPlaying, isCurrentTrack, liveActiveIndex, lines, time.currentTimeSec, offsetSec]);

  // Auto-scroll active line cleanly into Folia's upper-middle focus band (~36% height)
  useEffect(() => {
    if (isManualScrolling || compactMobile) return;
    const container = scrollRef.current;
    if (!container || liveActiveIndex < 0) return;
    const target = lineRefs.current.get(liveActiveIndex);
    if (!target) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const targetTop =
      target.offsetTop - container.clientHeight * 0.34 + target.clientHeight * 0.5;
    container.scrollTo({
      top: Math.max(0, targetTop),
      behavior: prefersReduced ? 'auto' : 'smooth',
    });
  }, [liveActiveIndex, isManualScrolling, compactMobile, subtitleMode]);

  const markManualScroll = useCallback(() => {
    setIsManualScrolling(true);
    if (manualScrollTimerRef.current !== null) {
      window.clearTimeout(manualScrollTimerRef.current);
    }
    manualScrollTimerRef.current = window.setTimeout(() => {
      setIsManualScrolling(false);
      manualScrollTimerRef.current = null;
    }, MANUAL_SCROLL_RESUME_MS);
  }, []);

  const handleLineClick = useCallback(
    (line: LyricLine) => {
      if (!lyrics?.isSynced) return;
      if (canSeek || !isCurrentTrack) {
        setIsManualScrolling(false);
        if (manualScrollTimerRef.current !== null) {
          window.clearTimeout(manualScrollTimerRef.current);
          manualScrollTimerRef.current = null;
        }
        onSeekLine(Math.max(0, line.startTime - offsetSec));
      }
    },
    [lyrics?.isSynced, canSeek, isCurrentTrack, onSeekLine, offsetSec]
  );

  // Loading state
  if (lyricsState.status === 'loading') {
    return (
      <div className={`ml-rail is-state${compactMobile ? ' is-compact-mobile' : ''}`} aria-live="polite">
        <div className="ml-skeleton" aria-label="正在获取网易云歌词">
          <span className="ml-skeleton-bar" style={{ width: '58%' }} />
          <span className="ml-skeleton-bar is-hero" style={{ width: '76%' }} />
          <span className="ml-skeleton-bar" style={{ width: '46%' }} />
        </div>
      </div>
    );
  }

  // Error state
  if (lyricsState.status === 'error') {
    return (
      <div className={`ml-rail is-state${compactMobile ? ' is-compact-mobile' : ''}`}>
        <div className="ml-state-card">
          <span className="ml-state-text">{lyricsState.errorMessage || '歌词获取失败'}</span>
          <button type="button" className="ml-retry-btn" onClick={onRetry}>
            <RefreshCw size={13} />
            <span>重试</span>
          </button>
        </div>
      </div>
    );
  }

  // Pure music state
  if (lyrics?.pureMusic) {
    return (
      <div className={`ml-rail is-state${compactMobile ? ' is-compact-mobile' : ''}`}>
        <div className="ml-pure-music">
          <Music size={16} />
          <span>纯音乐 · 请静心欣赏</span>
        </div>
      </div>
    );
  }

  // Empty / unavailable state
  if (!lyrics || lines.length === 0) {
    return (
      <div className={`ml-rail is-state${compactMobile ? ' is-compact-mobile' : ''}`}>
        <div className="ml-pure-music is-muted">
          <span>暂无同步歌词</span>
        </div>
      </div>
    );
  }

  // Compact mobile 2-line preview (tap to expand into full mobile lyrics view!)
  if (compactMobile) {
    const focusIdx = liveActiveIndex >= 0 ? liveActiveIndex : 0;
    const activeLine = lines[focusIdx];
    const nextLine = lines[focusIdx + 1] ?? null;
    const subRows = activeLine ? getLineSubtitleRows(activeLine, subtitleMode) : [];

    return (
      <button
        type="button"
        className="ml-mobile-preview"
        onClick={onToggleMobileExpand}
        aria-label="展开完整滚动歌词"
      >
        {activeLine && (
          <div className="ml-mobile-preview-active">{activeLine.text}</div>
        )}
        {subRows[0] && (
          <div className="ml-mobile-preview-sub">{subRows[0].text}</div>
        )}
        {!subRows[0] && nextLine && (
          <div className="ml-mobile-preview-next">{nextLine.text}</div>
        )}
      </button>
    );
  }

  return (
    <div
      className={`ml-rail${isManualScrolling ? ' is-browsing' : ''}${!lyrics.isSynced ? ' is-unsynced' : ''}`}
      aria-label="同步歌词"
    >
      {interlude.active && (
        <div className="ml-interlude" aria-hidden="true">
          {[0, 1, 2].map((dotIdx) => {
            const lit = interlude.progress >= (dotIdx + 1) / 3.4;
            return <span key={dotIdx} className={`ml-interlude-dot${lit ? ' is-lit' : ''}`} />;
          })}
        </div>
      )}

      <div
        ref={scrollRef}
        className="ml-scroll"
        onWheel={markManualScroll}
        onTouchMove={markManualScroll}
      >
        <div className="ml-list">
          {lines.map((line, index) => {
            const isActive = lyrics.isSynced && isCurrentTrack && index === liveActiveIndex;
            const isPassed = lyrics.isSynced && isCurrentTrack && liveActiveIndex >= 0 && index < liveActiveIndex;
            const distance =
              lyrics.isSynced && isCurrentTrack && liveActiveIndex >= 0
                ? Math.abs(index - liveActiveIndex)
                : index === 0
                  ? 0
                  : Math.min(3, index);
            const depthClass = isActive
              ? 'is-active'
              : distance === 1
                ? 'is-near'
                : distance === 2
                  ? 'is-mid'
                  : 'is-far';
            const subRows = getLineSubtitleRows(line, subtitleMode);
            const hasWords = Boolean(isActive && line.words && line.words.length > 0);

            return (
              <button
                key={line.id}
                ref={(node) => {
                  if (node) lineRefs.current.set(index, node);
                  else lineRefs.current.delete(index);
                }}
                type="button"
                className={`ml-line ${depthClass}${isPassed ? ' is-passed' : ''}${line.isCredit ? ' is-credit' : ''}${lyrics.isSynced ? ' is-seekable' : ''}`}
                onClick={() => handleLineClick(line)}
                disabled={!lyrics.isSynced}
              >
                <span className="ml-line-text">
                  {hasWords && line.words ? (
                    line.words.map((word, wi) => (
                      <span
                        key={`${line.id}:${wi}`}
                        ref={(node) => {
                          const key = `${line.id}:${wi}`;
                          if (node) wordRefs.current.set(key, node);
                          else wordRefs.current.delete(key);
                        }}
                        className="ml-word"
                      >
                        {word.text}
                      </span>
                    ))
                  ) : (
                    line.text
                  )}
                </span>

                {subRows.length > 0 && (
                  <span className="ml-sub-stack">
                    {subRows.map((row) => (
                      <span
                        key={row.role}
                        className={`ml-sub-line is-${row.role}`}
                      >
                        {row.text}
                      </span>
                    ))}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
