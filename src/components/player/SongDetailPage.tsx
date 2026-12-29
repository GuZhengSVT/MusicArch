import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import '../../styles/monetBackdrop.css';
import '../../styles/monetLyrics.css';
import '../../styles/playerDetail.css';
import '../../styles/playerPanel.css';
import {
  AudioLines,
  ChevronLeft,
  ChevronRight,
  Disc3,
  Eye,
  EyeOff,
  FileText,
  Layers,
  ListMusic,
  ListPlus,
  Loader2,
  Moon,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Sun,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { CatalogTrack, PlaylistMeta, TrackCumulativeStat } from '../../types/music';
import {
  PLACEHOLDER_COVER_URL,
  formatDurationMs,
  formatDurationSec,
  formatListenDuration,
} from '../../lib/dataLoader';
import { useTrackLyrics } from '../../lib/lyricsService';
import type { LyricSubtitleMode } from '../../lib/lyricsTypes';
import { collectBiliCandidates, playerEngine } from '../../lib/playerEngine';
import { resolveServiceRouteShortLabel } from '../../lib/playbackEndpoints';
import { useCoverPalette } from '../../lib/useCoverAccent';
import { usePlayerState, usePlayerTime } from '../../lib/usePlayer';
import { CoverImg } from '../CoverImg';
import { AudioWaveRail } from './AudioWaveRail';
import { MonetBackdrop } from './MonetBackdrop';
import { MonetLyricsRail } from './MonetLyricsRail';
import { PlayerSecondaryPanel } from './PlayerSecondaryPanel';
import {
  ROUTE_SHORT_LABEL,
  buildTrackCopyPayload,
  type AudioRailMode,
  type BackdropMode,
  type CoverFrameMode,
  type SecondaryPanelTab,
} from './playerDetailTypes';

const PREF_BACKDROP_KEY = 'musicarch.detail.backdropMode';
const PREF_FRAME_KEY = 'musicarch.detail.coverFrame';
const PREF_WAVE_KEY = 'musicarch.detail.audioRailMode';
const PREF_LYRIC_SUBTITLE_KEY = 'musicarch.detail.lyricSubtitleMode';
const PREF_LYRIC_OFFSET_PREFIX = 'musicarch.detail.lyricOffset.';

function readTrackOffsetMs(trackId: string): number {
  try {
    const raw = window.localStorage.getItem(`${PREF_LYRIC_OFFSET_PREFIX}${trackId}`);
    if (!raw) return 0;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) ? Math.max(-15000, Math.min(15000, parsed)) : 0;
  } catch {
    return 0;
  }
}

function writeTrackOffsetMs(trackId: string, offsetMs: number): void {
  try {
    const key = `${PREF_LYRIC_OFFSET_PREFIX}${trackId}`;
    if (offsetMs === 0) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, String(offsetMs));
  } catch {
    // ignore storage errors
  }
}

const BACKDROP_CYCLE: readonly BackdropMode[] = ['half-pane', 'full-overlay', 'minimal'];
const BACKDROP_LABEL: Record<BackdropMode, string> = {
  'half-pane': '莫奈半屏',
  'full-overlay': '全屏氛围',
  minimal: '极简暗场',
};

function readPref<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw && (allowed as readonly string[]).includes(raw)) {
      return raw as T;
    }
  } catch {
    // ignore storage errors
  }
  return fallback;
}

function writePref(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // ignore storage errors
  }
}

export interface SongDetailPageProps {
  /** The track being displayed on the playback detail stage. */
  track: CatalogTrack;
  /** Whether the detail page is pinned to a preview track different from live playback. */
  isPreviewingOther: boolean;
  playlists: readonly PlaylistMeta[];
  trackStat: TrackCumulativeStat | null;
  daylight: boolean;
  onToggleDaylight: () => void;
  onPlayTrack: (track: CatalogTrack) => void;
  onFollowCurrentTrack: () => void;
  onSelectPlaylist: (playlistId: string) => void;
  onLocateOnWall: (track: CatalogTrack) => void;
  onClose: () => void;
}

interface CrossfadeCoverProps {
  src?: string;
  alt: string;
}

/** Zero-flash crossfading cover stack inspired by Folia's MonetPortraitImage. */
const CrossfadeCover: React.FC<CrossfadeCoverProps> = ({ src, alt }) => {
  const targetSrc = src || PLACEHOLDER_COVER_URL;
  const [layers, setLayers] = useState<Array<{ key: number; url: string }>>(() => [
    { key: 1, url: targetSrc },
  ]);
  const seqRef = useRef(1);
  const activeUrlRef = useRef(targetSrc);

  useEffect(() => {
    activeUrlRef.current = targetSrc;
    let cancelled = false;

    const pushLayer = (resolvedUrl: string) => {
      if (cancelled || activeUrlRef.current !== targetSrc) return;
      setLayers((prev) => {
        if (prev[prev.length - 1]?.url === resolvedUrl) return prev;
        seqRef.current += 1;
        return [...prev.slice(-1), { key: seqRef.current, url: resolvedUrl }];
      });
    };

    if (targetSrc === PLACEHOLDER_COVER_URL) {
      pushLayer(PLACEHOLDER_COVER_URL);
      return;
    }

    const img = new Image();
    img.referrerPolicy = 'no-referrer';
    img.onload = () => pushLayer(targetSrc);
    img.onerror = () => pushLayer(PLACEHOLDER_COVER_URL);
    img.src = targetSrc;

    return () => {
      cancelled = true;
    };
  }, [targetSrc]);

  useEffect(() => {
    if (layers.length <= 1) return;
    const timer = window.setTimeout(() => {
      setLayers((prev) => (prev.length > 1 ? [prev[prev.length - 1]] : prev));
    }, 680);
    return () => window.clearTimeout(timer);
  }, [layers]);

  return (
    <div className="sd-cover-stack">
      {layers.map((layer, index) => (
        <img
          key={layer.key}
          src={layer.url}
          alt={index === layers.length - 1 ? alt : ''}
          aria-hidden={index !== layers.length - 1}
          referrerPolicy="no-referrer"
          decoding="async"
          draggable={false}
          className={`sd-cover-img${index === layers.length - 1 && layers.length > 1 ? ' is-entering' : ''}`}
        />
      ))}
    </div>
  );
};

export const SongDetailPage: React.FC<SongDetailPageProps> = ({
  track,
  isPreviewingOther,
  playlists,
  trackStat,
  daylight,
  onToggleDaylight,
  onPlayTrack,
  onFollowCurrentTrack,
  onSelectPlaylist,
  onLocateOnWall,
  onClose,
}) => {
  const player = usePlayerState();
  const time = usePlayerTime();
  const palette = useCoverPalette(track.coverUrl);

  const [backdropMode, setBackdropMode] = useState<BackdropMode>(() =>
    readPref(PREF_BACKDROP_KEY, BACKDROP_CYCLE, 'half-pane')
  );
  const [coverFrame, setCoverFrame] = useState<CoverFrameMode>(() =>
    readPref(PREF_FRAME_KEY, ['square', 'portrait'] as const, 'square')
  );
  const [audioRailMode, setAudioRailMode] = useState<AudioRailMode>(() =>
    readPref(PREF_WAVE_KEY, ['bars', 'line', 'off'] as const, 'bars')
  );
  const [lyricSubtitleMode, setLyricSubtitleMode] = useState<LyricSubtitleMode>(() =>
    readPref(
      PREF_LYRIC_SUBTITLE_KEY,
      ['translation', 'romanization', 'both', 'off'] as const,
      'translation'
    )
  );
  const [lyricOffsetMs, setLyricOffsetMs] = useState<number>(() => readTrackOffsetMs(track.id));
  const [isMobileStage, setIsMobileStage] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth <= 860 : false
  );
  const [mobileLyricsView, setMobileLyricsView] = useState(false);
  const [zenMode, setZenMode] = useState(false);
  const [zenHintVisible, setZenHintVisible] = useState(false);
  const [secondaryOpen, setSecondaryOpen] = useState(false);
  const [secondaryTab, setSecondaryTab] = useState<SecondaryPanelTab>('info');
  const [volumePopoverOpen, setVolumePopoverOpen] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [hoverSeekRatio, setHoverSeekRatio] = useState<number | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const zenHintTimerRef = useRef<number | null>(null);
  const volumeWrapRef = useRef<HTMLDivElement | null>(null);

  const showToast = useCallback((message: string) => {
    setToastMessage(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
      toastTimerRef.current = null;
    }, 1800);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      if (zenHintTimerRef.current !== null) window.clearTimeout(zenHintTimerRef.current);
    };
  }, []);

  const handleBackdropModeChange = useCallback((next: BackdropMode) => {
    setBackdropMode(next);
    writePref(PREF_BACKDROP_KEY, next);
  }, []);

  const handleCoverFrameChange = useCallback((next: CoverFrameMode) => {
    setCoverFrame(next);
    writePref(PREF_FRAME_KEY, next);
  }, []);

  const lyricsState = useTrackLyrics(track, player.serviceUrl);

  useEffect(() => {
    setLyricOffsetMs(readTrackOffsetMs(track.id));
  }, [track.id]);

  useEffect(() => {
    const onResize = () => setIsMobileStage(window.innerWidth <= 860);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const handleAudioRailModeChange = useCallback((next: AudioRailMode) => {
    setAudioRailMode(next);
    writePref(PREF_WAVE_KEY, next);
  }, []);

  const handleLyricSubtitleModeChange = useCallback((next: LyricSubtitleMode) => {
    setLyricSubtitleMode(next);
    writePref(PREF_LYRIC_SUBTITLE_KEY, next);
  }, []);

  const handleLyricOffsetChange = useCallback(
    (nextOffsetMs: number) => {
      const clamped = Math.max(-15000, Math.min(15000, Math.round(nextOffsetMs)));
      setLyricOffsetMs(clamped);
      writeTrackOffsetMs(track.id, clamped);
    },
    [track.id]
  );

  const cycleBackdropMode = useCallback(() => {
    const idx = BACKDROP_CYCLE.indexOf(backdropMode);
    const next = BACKDROP_CYCLE[(idx + 1) % BACKDROP_CYCLE.length];
    handleBackdropModeChange(next);
    showToast(`背景模式：${BACKDROP_LABEL[next]}`);
  }, [backdropMode, handleBackdropModeChange, showToast]);

  const toggleZenMode = useCallback(() => {
    setZenMode((prev) => {
      const next = !prev;
      if (next) {
        setSecondaryOpen(false);
        setVolumePopoverOpen(false);
        setZenHintVisible(true);
        if (zenHintTimerRef.current !== null) window.clearTimeout(zenHintTimerRef.current);
        zenHintTimerRef.current = window.setTimeout(() => setZenHintVisible(false), 2200);
      }
      return next;
    });
  }, []);

  const openSecondaryOnTab = useCallback((tab: SecondaryPanelTab) => {
    setZenMode(false);
    setVolumePopoverOpen(false);
    setSecondaryTab((currentTab) => {
      if (secondaryOpen && currentTab === tab) {
        setSecondaryOpen(false);
        return currentTab;
      }
      setSecondaryOpen(true);
      return tab;
    });
  }, [secondaryOpen]);

  // Close volume popover on outside click
  useEffect(() => {
    if (!volumePopoverOpen) return;
    const onDown = (e: PointerEvent) => {
      if (volumeWrapRef.current && !volumeWrapRef.current.contains(e.target as Node)) {
        setVolumePopoverOpen(false);
      }
    };
    window.addEventListener('pointerdown', onDown);
    return () => window.removeEventListener('pointerdown', onDown);
  }, [volumePopoverOpen]);

  const isCurrent = player.currentTrack?.id === track.id;
  const isTrackPlaying = isCurrent && player.status === 'playing';
  const isAnyPlaying = player.status === 'playing';
  const isAnyBuffering = player.buffering || player.status === 'loading';
  const isTrackBuffering = isCurrent && isAnyBuffering;

  const candidates = useMemo(
    () => (isCurrent ? player.biliCandidates : collectBiliCandidates(track)),
    [isCurrent, player.biliCandidates, track]
  );

  const activeCandidate = isCurrent
    ? candidates[player.biliCandidateIndex] ?? null
    : candidates[0] ?? null;

  const playlistEntries = useMemo(
    () =>
      track.playlists
        .map((pid) => {
          const found = playlists.find((p) => p.id === pid);
          return found ? { id: found.id, name: found.name } : { id: pid, name: pid };
        })
        .filter((item) => Boolean(item.name)),
    [track.playlists, playlists]
  );

  // Compute Next-Up track from queue (for Folia's bottom-left NowPlayingToast)
  const nextUpTrack = useMemo(() => {
    if (player.queue.length < 2) return null;
    const baseIdx = player.queueIndex >= 0 ? player.queueIndex : 0;
    const nextIdx = (baseIdx + 1) % player.queue.length;
    const candidate = player.queue[nextIdx];
    if (!candidate || candidate.id === track.id) return null;
    return candidate;
  }, [player.queue, player.queueIndex, track.id]);

  // Active playback bar timing (reflects live playback if playing/current, or inspected track's duration)
  const liveTrack = player.currentTrack ?? track;
  const durationSec = isCurrent
    ? time.durationSec > 0
      ? time.durationSec
      : player.durationSec > 0
        ? player.durationSec
        : track.durationMs / 1000
    : player.currentTrack
      ? time.durationSec > 0
        ? time.durationSec
        : player.durationSec
      : track.durationMs / 1000;

  const currentSec =
    player.currentTrack && durationSec > 0
      ? Math.min(time.currentTimeSec, durationSec)
      : 0;
  const progressPct =
    durationSec > 0 ? Math.min(100, Math.max(0, (currentSec / durationSec) * 100)) : 0;
  const canSeek =
    Boolean(player.currentTrack) &&
    (player.route === 'netease_audio' || player.route === 'bilibili_audio') &&
    durationSec > 0;
  const hasQueue = player.queue.length > 0;

  const handleSeekLyricLine = useCallback(
    (targetTimeSec: number) => {
      if (!isCurrent) {
        onPlayTrack(track);
        onFollowCurrentTrack();
        return;
      }
      if (canSeek) {
        playerEngine.seek(targetTimeSec);
        if (player.status !== 'playing') {
          playerEngine.togglePlay();
        }
      }
    },
    [isCurrent, onPlayTrack, track, onFollowCurrentTrack, canSeek, player.status]
  );

  const handleStagePlayPrimary = useCallback(() => {
    if (isCurrent) {
      playerEngine.togglePlay();
    } else {
      onPlayTrack(track);
      onFollowCurrentTrack();
    }
  }, [isCurrent, onPlayTrack, track, onFollowCurrentTrack]);

  const handleCapsulePlayToggle = useCallback(() => {
    if (!player.currentTrack) {
      onPlayTrack(track);
      onFollowCurrentTrack();
      return;
    }
    playerEngine.togglePlay();
  }, [player.currentTrack, onPlayTrack, track, onFollowCurrentTrack]);

  const handleCopyTrackTitle = useCallback(() => {
    const payload = buildTrackCopyPayload(track, activeCandidate);
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard
        .writeText(payload)
        .then(() => showToast('已复制曲目与链接'))
        .catch(() => showToast('复制失败'));
    }
  }, [track, activeCandidate, showToast]);

  // Folia-style keyboard shortcuts while playback detail page is open
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (zenMode) {
          setZenMode(false);
        } else if (volumePopoverOpen) {
          setVolumePopoverOpen(false);
        } else if (secondaryOpen) {
          setSecondaryOpen(false);
        } else {
          onClose();
        }
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const lower = e.key.toLowerCase();
      if (e.code === 'Space') {
        e.preventDefault();
        e.stopPropagation();
        handleStagePlayPrimary();
      } else if (lower === 'p' || lower === 'i') {
        e.preventDefault();
        e.stopPropagation();
        openSecondaryOnTab('info');
      } else if (lower === 'q') {
        e.preventDefault();
        e.stopPropagation();
        openSecondaryOnTab('queue');
      } else if (lower === 'h') {
        e.preventDefault();
        e.stopPropagation();
        toggleZenMode();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey) {
          onFollowCurrentTrack();
          playerEngine.next();
        } else if (canSeek) {
          playerEngine.seek(currentSec + 5);
        }
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey) {
          onFollowCurrentTrack();
          playerEngine.prev();
        } else if (canSeek) {
          playerEngine.seek(Math.max(0, currentSec - 5));
        }
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    zenMode,
    volumePopoverOpen,
    secondaryOpen,
    onClose,
    handleStagePlayPrimary,
    openSecondaryOnTab,
    toggleZenMode,
    onFollowCurrentTrack,
    canSeek,
    currentSec,
  ]);

  // Condensed route pill summary on the primary stage (leads into the secondary Info & Source page)
  const routePillSummary = useMemo(() => {
    const parts: string[] = [];
    if (track.source === 'demo') return '示例曲目 · 无音频';
    if (isCurrent) {
      const baseLabel = ROUTE_SHORT_LABEL[player.route];
      if (player.route === 'bilibili_audio') {
        const routeTag = resolveServiceRouteShortLabel(player.serviceRoute);
        parts.push(routeTag ? `${baseLabel} · ${routeTag}` : baseLabel);
      } else {
        parts.push(baseLabel);
      }
      if (isTrackBuffering) {
        parts.push('缓冲中');
      }
    } else {
      parts.push(track.source === 'bilibili' ? 'Bilibili 音源' : '网易云音乐');
    }
    if (!isTrackBuffering && candidates.length > 0) {
      if (isCurrent && player.route === 'bilibili_audio') {
        parts.push(`候选 ${player.biliCandidateIndex + 1}/${candidates.length}`);
      } else {
        parts.push(`${candidates.length} 个 B站候选`);
      }
    }
    return parts.join(' · ');
  }, [
    isCurrent,
    isTrackBuffering,
    player.route,
    player.serviceRoute,
    player.biliCandidateIndex,
    track.source,
    candidates.length,
  ]);

  const routeDotTone = useMemo(() => {
    if (isCurrent && player.route === 'unavailable') return 'is-err';
    if ((isCurrent && player.route === 'bilibili_audio') || (!isCurrent && track.source === 'bilibili')) {
      return 'is-bili';
    }
    if (isCurrent && player.route === 'netease_audio') return 'is-netease';
    return 'is-accent';
  }, [isCurrent, player.route, track.source]);

  const LoopIcon =
    player.loopMode === 'one' ? Repeat1 : player.loopMode === 'shuffle' ? Shuffle : Repeat;
  const loopLabel =
    player.loopMode === 'one' ? '单曲循环' : player.loopMode === 'shuffle' ? '随机播放' : '列表循环';

  const effectiveVol = player.muted ? 0 : Math.round(player.volume * 100);

  const rootStyle = useMemo(() => {
    const vars: Record<string, string> = {};
    if (palette) {
      vars['--detail-cover-accent'] = palette.accent;
      vars['--detail-cover-secondary'] = palette.secondary;
      vars['--detail-cover-ambient'] = palette.ambient;
    }
    return vars as React.CSSProperties;
  }, [palette]);

  const handleZenMouseMove = useCallback(() => {
    if (!zenMode) return;
    setZenHintVisible(true);
    if (zenHintTimerRef.current !== null) window.clearTimeout(zenHintTimerRef.current);
    zenHintTimerRef.current = window.setTimeout(() => setZenHintVisible(false), 1800);
  }, [zenMode]);

  return (
    <div
      className={`song-detail-root${daylight ? ' is-daylight' : ''}${zenMode ? ' is-zen' : ''}${secondaryOpen ? ' has-panel-open' : ''}`}
      style={rootStyle}
      role="dialog"
      aria-modal="true"
      aria-label={`${track.title} 歌曲播放详情页`}
      onMouseMove={handleZenMouseMove}
      onClick={(e) => {
        if (zenMode && !(e.target as Element).closest('button, a, input')) {
          setZenMode(false);
          return;
        }
        if (secondaryOpen && !(e.target as Element).closest('.fp-surface, .fp-handle, .fp-scrim, .sd-capsule, .sd-topbar, .sd-source-pill')) {
          setSecondaryOpen(false);
        }
      }}
    >
      {/* Layer 0: Folia Monet Ambient Backdrop */}
      <MonetBackdrop
        coverUrl={track.coverUrl}
        mode={backdropMode}
        daylight={daylight}
        isPlaying={isTrackPlaying || isAnyPlaying}
        palette={palette}
      />

      {/* Layer 1: Ephemeral Status Toast (Folia style) */}
      {toastMessage && (
        <div className="sd-toast" role="status" aria-live="polite">
          {toastMessage}
        </div>
      )}

      {/* Layer 2: Zen Mode Whisper Restore Pill */}
      {zenMode && (
        <button
          type="button"
          className={`sd-zen-restore${zenHintVisible ? ' is-visible' : ''}`}
          onClick={() => setZenMode(false)}
          aria-label="退出纯净舞台"
        >
          <Eye size={14} />
          <span>退出纯净舞台 (H)</span>
        </button>
      )}

      {/* Layer 3: Top Chrome Bar */}
      <header className={`sd-topbar${zenMode ? ' is-chrome-hidden' : ''}`}>
        <div className="sd-topbar-left">
          <button
            type="button"
            className="sd-glass-pill sd-back-btn"
            onClick={onClose}
            aria-label="返回海报墙"
            title="返回海报墙 (Esc)"
          >
            <ChevronLeft size={17} />
            <span>海报墙</span>
          </button>

          {isPreviewingOther && player.currentTrack && (
            <button
              type="button"
              className="sd-glass-pill sd-live-return-pill"
              onClick={onFollowCurrentTrack}
              title={`切回正在播放：${player.currentTrack.title}`}
            >
              <span className="sd-live-dot" aria-hidden="true" />
              <span className="sd-live-return-text">
                正在播放《{player.currentTrack.title}》
              </span>
              <ChevronRight size={14} />
            </button>
          )}
        </div>

        <div className="sd-topbar-right">
          {isMobileStage && (
            <button
              type="button"
              className={`sd-glass-icon-btn${mobileLyricsView ? ' is-active-icon' : ''}`}
              onClick={() => setMobileLyricsView((v) => !v)}
              aria-label={mobileLyricsView ? '切回封面视图' : '展开滚动歌词'}
              title={mobileLyricsView ? '切回封面视图' : '展开滚动歌词'}
            >
              {mobileLyricsView ? <Disc3 size={16} /> : <FileText size={16} />}
            </button>
          )}

          <button
            type="button"
            className="sd-glass-icon-btn"
            onClick={cycleBackdropMode}
            aria-label={`切换背景样式（当前：${BACKDROP_LABEL[backdropMode]}）`}
            title={`切换背景：${BACKDROP_LABEL[backdropMode]}`}
          >
            <Layers size={16} />
          </button>

          <button
            type="button"
            className="sd-glass-icon-btn"
            onClick={onToggleDaylight}
            aria-label={daylight ? '切换夜间模式' : '切换日间模式'}
            title={daylight ? '切换夜间模式' : '切换日间模式'}
          >
            {daylight ? <Moon size={16} /> : <Sun size={16} />}
          </button>

          <button
            type="button"
            className="sd-glass-icon-btn"
            onClick={toggleZenMode}
            aria-label="纯净舞台模式"
            title="纯净舞台 (H)"
          >
            <EyeOff size={16} />
          </button>

          <button
            type="button"
            className={`sd-glass-pill sd-secondary-trigger${secondaryOpen && secondaryTab === 'info' ? ' is-active' : ''}`}
            onClick={() => openSecondaryOnTab('info')}
            aria-expanded={secondaryOpen && secondaryTab === 'info'}
            title="打开曲目信息与音源二级页面 (P)"
          >
            <AudioLines size={15} />
            <span>信息与音源</span>
          </button>
        </div>
      </header>

      {/* Layer 4: Main Folia Monet Editorial Stage */}
      <section className={`sd-stage${isMobileStage && mobileLyricsView ? ' is-mobile-lyrics' : ''}`} aria-label="歌曲播放主舞台">
        <div className="sd-stage-inner">
          {/* Left Column: Editorial Typography + Folia Monet Lyrics Rail */}
          <div key={track.id} className="sd-editorial">
            <div className="sd-editorial-head">
              <div className="sd-artist-eyebrow">
                {track.artist || '未知歌手'}
              </div>

              <div className="sd-monet-rule" aria-hidden="true" />

              <div className="sd-title-block">
                <h1
                  className="sd-title"
                  onClick={handleCopyTrackTitle}
                  title="点击复制曲名、歌手与链接"
                >
                  {track.title}
                </h1>
                <div className="sd-subtitle">
                  <span>{track.album ? `《${track.album}》` : '单曲收录'}</span>
                  <span className="sd-subtitle-dur-wrap">
                    <span className="sd-subtitle-sep" aria-hidden="true">·</span>
                    <span className="sd-subtitle-dur">{formatDurationMs(track.durationMs)}</span>
                  </span>
                </div>
              </div>
            </div>

            {/* Folia Monet Synchronized Lyrics Rail (NetEase YRC/LRC priority) */}
            <MonetLyricsRail
              trackId={track.id}
              lyricsState={lyricsState}
              isCurrentTrack={isCurrent}
              isPlaying={isTrackPlaying}
              canSeek={canSeek}
              subtitleMode={lyricSubtitleMode}
              offsetMs={lyricOffsetMs}
              compactMobile={isMobileStage && !mobileLyricsView}
              onSeekLine={handleSeekLyricLine}
              onRetry={lyricsState.retry}
              onToggleMobileExpand={() => setMobileLyricsView((v) => !v)}
            />

            {/* Previewing another track? Provide direct primary playback CTA */}
            {!isCurrent && !(isMobileStage && mobileLyricsView) && (
              <div className="sd-preview-actions">
                <button
                  type="button"
                  className="sd-cta-btn is-primary"
                  onClick={handleStagePlayPrimary}
                >
                  <Play size={16} fill="currentColor" />
                  <span>立即播放此曲</span>
                </button>
                <button
                  type="button"
                  className="sd-cta-btn"
                  onClick={() => {
                    playerEngine.playNextInQueue(track);
                    showToast('已加入下一首播放');
                  }}
                >
                  <ListPlus size={16} />
                  <span>下一首播放</span>
                </button>
              </div>
            )}

            {/* Quiet Archive Chips & Folia Monet Description Capsule -> Secondary Info Page */}
            {!(isMobileStage && mobileLyricsView) && (
              <div className="sd-editorial-footer">
                <div className="sd-archive-strip">
                  {playlistEntries.map((pl) => (
                    <button
                      key={pl.id}
                      type="button"
                      className="sd-meta-chip is-interactive"
                      onClick={() => {
                        onSelectPlaylist(pl.id);
                        onClose();
                      }}
                      title={`切换到歌单：${pl.name}`}
                    >
                      {pl.name}
                    </button>
                  ))}

                  {trackStat && (
                    <span className="sd-meta-chip">
                      收听 {trackStat.playCount} 次 · {formatListenDuration(trackStat.totalListenMs)}
                      {trackStat.playRank && trackStat.playRank <= 50 ? ` · #${trackStat.playRank}` : ''}
                    </span>
                  )}
                </div>

                <div className="sd-source-pill-wrap">
                  <button
                    type="button"
                    className={`sd-source-pill${secondaryOpen && secondaryTab === 'info' ? ' is-open' : ''}`}
                    onClick={() => openSecondaryOnTab('info')}
                    aria-label="打开曲目信息与音源二级页面"
                  >
                    <span
                      className={`sd-route-dot ${routeDotTone}${isTrackBuffering ? ' is-buffering' : ''}`}
                      aria-hidden="true"
                    />
                    <span className="sd-source-pill-label">{routePillSummary}</span>
                    <span className="sd-source-pill-sep" aria-hidden="true">·</span>
                    <span className="sd-source-pill-cta">音源与详情</span>
                    <ChevronRight size={14} className="sd-source-pill-arrow" />
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Right Column: Monumental Folia Monet Artwork (hidden when mobile full-lyrics view active) */}
          {!(isMobileStage && mobileLyricsView) && (
            <div className="sd-artwork-col">
              <div
                className={`sd-artwork-frame is-${coverFrame}${isTrackPlaying ? ' is-playing' : ''}`}
                role="button"
                tabIndex={0}
                aria-label={isTrackPlaying ? '暂停播放' : isCurrent ? '继续播放' : '立即播放此曲'}
                onClick={handleStagePlayPrimary}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleStagePlayPrimary();
                  }
                }}
              >
                {coverFrame === 'portrait' && (
                  <span className="sd-artwork-hanger" aria-hidden="true" />
                )}
                <div className="sd-artwork-surface">
                  <CrossfadeCover src={track.coverUrl} alt={`${track.title} 封面`} />
                  <div className="sd-artwork-hover-veil" aria-hidden="true">
                    <span className="sd-artwork-hover-badge">
                      {isTrackBuffering ? (
                        <Loader2 size={24} className="sd-spin" />
                      ) : isTrackPlaying ? (
                        <Pause size={24} fill="currentColor" />
                      ) : (
                        <Play size={24} fill="currentColor" style={{ marginLeft: 3 }} />
                      )}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Layer 5: Folia Monet Bottom-Left Audio Wave Rail */}
      <div className="sd-wave-anchor" aria-hidden="true">
        <AudioWaveRail
          mode={audioRailMode}
          isPlaying={isTrackPlaying || isAnyPlaying}
          trackId={track.id}
          daylight={daylight}
          accentRgb={palette?.rgb}
        />
      </div>

      {/* Layer 6: Folia Bottom-Left Next-Up Pill (Desktop Wide) */}
      {nextUpTrack && !zenMode && (
        <aside className="sd-nextup-anchor" aria-label="接下来播放">
          <button
            type="button"
            className="sd-nextup-card"
            onClick={() => {
              onFollowCurrentTrack();
              playerEngine.playTrack(nextUpTrack, player.queue);
            }}
            title={`切到下一首：${nextUpTrack.title} — ${nextUpTrack.artist}`}
          >
            <div className="sd-nextup-cover">
              <CoverImg src={nextUpTrack.coverUrl} alt={nextUpTrack.title} eager />
            </div>
            <div className="sd-nextup-meta">
              <span className="sd-nextup-kicker">接下来播放</span>
              <strong className="sd-nextup-title">{nextUpTrack.title}</strong>
              <span className="sd-nextup-artist">{nextUpTrack.artist || '未知歌手'}</span>
            </div>
          </button>
        </aside>
      )}

      {/* Layer 7: Folia Bottom-Center Floating Playback Capsule */}
      <div className={`sd-capsule-anchor${zenMode ? ' is-chrome-hidden' : ''}`}>
        <section
          className="sd-capsule"
          data-playback-route={player.route}
          aria-label="播放详情控制条"
        >
          <button
            type="button"
            className="sd-play-btn"
            disabled={!track && !hasQueue}
            onClick={handleCapsulePlayToggle}
            aria-label={isAnyBuffering ? '缓冲中' : isAnyPlaying ? '暂停播放' : '开始播放'}
            title={isAnyBuffering ? player.statusMessage : isAnyPlaying ? '暂停 (Space)' : '播放 (Space)'}
          >
            {isAnyBuffering ? (
              <Loader2 size={19} className="sd-spin" />
            ) : isAnyPlaying ? (
              <Pause size={19} fill="currentColor" />
            ) : (
              <Play size={19} fill="currentColor" style={{ marginLeft: 2 }} />
            )}
          </button>

          <div className="sd-capsule-center">
            <div className="sd-capsule-top-row">
              <button
                type="button"
                className="sd-nav-btn"
                disabled={!hasQueue}
                onClick={() => {
                  onFollowCurrentTrack();
                  playerEngine.prev();
                }}
                aria-label="上一首"
                title="上一首 (Shift+←)"
              >
                <SkipBack size={15} />
              </button>

              <button
                type="button"
                className="sd-capsule-track"
                onClick={() => {
                  if (isPreviewingOther && player.currentTrack) {
                    onFollowCurrentTrack();
                  } else {
                    openSecondaryOnTab('info');
                  }
                }}
                title={
                  isPreviewingOther && player.currentTrack
                    ? `切回正在播放：${player.currentTrack.title}`
                    : `${liveTrack.title} · 点击打开信息与音源面板`
                }
              >
                <span className="sd-capsule-track-title">{liveTrack.title}</span>
                <span className="sd-capsule-track-artist">
                  {isAnyBuffering ? `· ${player.statusMessage}` : `· ${liveTrack.artist || '未知歌手'}`}
                </span>
              </button>

              <button
                type="button"
                className="sd-nav-btn"
                disabled={!hasQueue}
                onClick={() => {
                  onFollowCurrentTrack();
                  playerEngine.next();
                }}
                aria-label="下一首"
                title="下一首 (Shift+→)"
              >
                <SkipForward size={15} />
              </button>
            </div>

            <div className="sd-progress-row">
              <span className="sd-time">{formatDurationSec(currentSec)}</span>
              <div
                className={`sd-progress-track${canSeek ? '' : ' is-disabled'}`}
                onMouseMove={(e) => {
                  if (!canSeek) return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  if (rect.width <= 0) return;
                  const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
                  setHoverSeekRatio(ratio);
                }}
                onMouseLeave={() => setHoverSeekRatio(null)}
              >
                <div
                  className="sd-progress-fill"
                  style={{ width: `${progressPct.toFixed(2)}%` }}
                />
                {canSeek && hoverSeekRatio !== null && (
                  <span
                    className="sd-progress-tooltip"
                    style={{ left: `${(hoverSeekRatio * 100).toFixed(2)}%` }}
                  >
                    {formatDurationSec(hoverSeekRatio * durationSec)}
                  </span>
                )}
                <input
                  type="range"
                  min={0}
                  max={durationSec || 100}
                  step={0.2}
                  value={durationSec > 0 ? currentSec : 0}
                  disabled={!canSeek}
                  aria-label="播放进度"
                  className="sd-progress-range"
                  onChange={(e) => playerEngine.seek(Number(e.target.value))}
                />
              </div>
              <span className="sd-time">{formatDurationSec(durationSec)}</span>
            </div>
          </div>

          <div className="sd-capsule-slots">
            <button
              type="button"
              className={`sd-slot-btn${player.loopMode !== 'list' ? ' is-active' : ''}`}
              onClick={() => playerEngine.cycleLoopMode()}
              aria-label={loopLabel}
              title={loopLabel}
            >
              <LoopIcon size={16} />
            </button>

            <div className="sd-vol-wrap" ref={volumeWrapRef}>
              <button
                type="button"
                className={`sd-slot-btn${volumePopoverOpen ? ' is-active' : ''}`}
                onClick={() => setVolumePopoverOpen((v) => !v)}
                aria-label={`音量 ${effectiveVol}%`}
                title={`音量 ${effectiveVol}%`}
              >
                {player.muted || player.volume === 0 ? (
                  <VolumeX size={16} />
                ) : (
                  <Volume2 size={16} />
                )}
              </button>

              {volumePopoverOpen && (
                <div className="sd-vol-popover" role="dialog" aria-label="音量调节">
                  <button
                    type="button"
                    className="sd-slot-btn"
                    onClick={() => playerEngine.toggleMute()}
                    aria-label={player.muted ? '取消静音' : '静音'}
                  >
                    {player.muted || player.volume === 0 ? (
                      <VolumeX size={15} />
                    ) : (
                      <Volume2 size={15} />
                    )}
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={effectiveVol}
                    aria-label="音量大小"
                    className="sd-vol-slider"
                    onChange={(e) => playerEngine.setVolume(Number(e.target.value) / 100)}
                  />
                  <span className="sd-vol-val">{effectiveVol}%</span>
                </div>
              )}
            </div>

            <button
              type="button"
              className={`sd-slot-btn${secondaryOpen && secondaryTab === 'queue' ? ' is-active' : ''}`}
              onClick={() => openSecondaryOnTab('queue')}
              aria-label="播放队列"
              title="播放队列 (Q)"
            >
              <ListMusic size={16} />
            </button>

            <button
              type="button"
              className={`sd-slot-btn sd-slot-btn--mobile-hide${secondaryOpen && secondaryTab === 'info' ? ' is-active' : ''}`}
              onClick={() => openSecondaryOnTab('info')}
              aria-label="曲目信息与音源"
              title="曲目信息与音源 (P)"
            >
              <AudioLines size={16} />
            </button>
          </div>
        </section>
      </div>

      {/* Layer 8: Folia Secondary Page (UnifiedPanel + PanelHandle) */}
      <PlayerSecondaryPanel
        isOpen={secondaryOpen}
        activeTab={secondaryTab}
        onTabChange={setSecondaryTab}
        onToggleOpen={() => {
          setZenMode(false);
          setVolumePopoverOpen(false);
          setSecondaryOpen((v) => !v);
        }}
        onClose={() => setSecondaryOpen(false)}
        hiddenHandle={zenMode}
        track={track}
        playlists={playlists}
        trackStat={trackStat}
        daylight={daylight}
        backdropMode={backdropMode}
        coverFrame={coverFrame}
        audioRailMode={audioRailMode}
        zenMode={zenMode}
        lyricsState={lyricsState}
        lyricSubtitleMode={lyricSubtitleMode}
        lyricOffsetMs={lyricOffsetMs}
        onBackdropModeChange={handleBackdropModeChange}
        onCoverFrameChange={handleCoverFrameChange}
        onAudioRailModeChange={handleAudioRailModeChange}
        onLyricSubtitleModeChange={handleLyricSubtitleModeChange}
        onLyricOffsetChange={handleLyricOffsetChange}
        onRetryLyrics={lyricsState.retry}
        onToggleDaylight={onToggleDaylight}
        onToggleZenMode={toggleZenMode}
        onPlayTrack={(tr) => {
          onPlayTrack(tr);
          onFollowCurrentTrack();
        }}
        onSelectPlaylist={(pid) => {
          onSelectPlaylist(pid);
          onClose();
        }}
        onLocateOnWall={(tr) => {
          onLocateOnWall(tr);
          onClose();
        }}
        onCopySuccess={() => showToast('已复制曲目与链接')}
      />
    </div>
  );
};
