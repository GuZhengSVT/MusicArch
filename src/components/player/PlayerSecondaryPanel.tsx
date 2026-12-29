import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AudioLines,
  Check,
  Copy,
  Crosshair,
  ExternalLink,
  ListMusic,
  ListPlus,
  Minus,
  Moon,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  Repeat1,
  RotateCcw,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash2,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type {
  BiliAudioQuality,
  CatalogTrack,
  EndpointPreference,
  LoopMode,
  PlaylistMeta,
  TrackCumulativeStat,
} from '../../types/music';
import { formatDurationMs, formatListenDuration } from '../../lib/dataLoader';
import {
  getLyricSourceLabel,
  type LyricSubtitleMode,
  type TrackLyricsState,
} from '../../lib/lyricsTypes';
import { resolveServiceRouteLabel } from '../../lib/playbackEndpoints';
import { collectBiliCandidates, playerEngine } from '../../lib/playerEngine';
import { usePlayerState } from '../../lib/usePlayer';
import { CoverImg } from '../CoverImg';
import {
  buildTrackCopyPayload,
  getNeteaseStatusMeta,
  getTrackExternalUrl,
  ROUTE_FULL_LABEL,
  type AudioRailMode,
  type BackdropMode,
  type CoverFrameMode,
  type SecondaryPanelTab,
} from './playerDetailTypes';
import '../../styles/playerPanel.css';

export interface PlayerSecondaryPanelProps {
  isOpen: boolean;
  activeTab: SecondaryPanelTab;
  onTabChange: (tab: SecondaryPanelTab) => void;
  onToggleOpen: () => void;
  onClose: () => void;
  hiddenHandle?: boolean;
  track: CatalogTrack;
  playlists: readonly PlaylistMeta[];
  trackStat: TrackCumulativeStat | null;
  daylight: boolean;
  backdropMode: BackdropMode;
  coverFrame: CoverFrameMode;
  audioRailMode: AudioRailMode;
  zenMode: boolean;
  lyricsState: TrackLyricsState;
  lyricSubtitleMode: LyricSubtitleMode;
  lyricOffsetMs: number;
  onBackdropModeChange: (mode: BackdropMode) => void;
  onCoverFrameChange: (mode: CoverFrameMode) => void;
  onAudioRailModeChange: (mode: AudioRailMode) => void;
  onLyricSubtitleModeChange: (mode: LyricSubtitleMode) => void;
  onLyricOffsetChange: (offsetMs: number) => void;
  onRetryLyrics: () => void;
  onToggleDaylight: () => void;
  onToggleZenMode: () => void;
  onPlayTrack: (track: CatalogTrack) => void;
  onSelectPlaylist: (playlistId: string) => void;
  onLocateOnWall: (track: CatalogTrack) => void;
  onCopySuccess: () => void;
}

interface SegmentOption<T extends string> {
  value: T;
  label: string;
  icon?: React.ReactNode;
  badge?: string | number | null;
}

interface FoliaSegmentsProps<T extends string> {
  value: T;
  options: readonly SegmentOption<T>[];
  onChange: (value: T) => void;
  size?: 'm' | 'l';
  ariaLabel: string;
  isTabList?: boolean;
}

const LOOP_ORDER: readonly LoopMode[] = ['list', 'one', 'shuffle'];
const MAX_QUEUE_RENDER = 120;
const EXIT_ANIMATION_MS = 200;

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to textarea fallback
  }
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

function FoliaSegments<T extends string>({
  value,
  options,
  onChange,
  size = 'm',
  ariaLabel,
  isTabList = false,
}: FoliaSegmentsProps<T>): React.ReactElement {
  const activeIndex = Math.max(
    0,
    options.findIndex((opt) => opt.value === value)
  );

  return (
    <div
      role={isTabList ? 'tablist' : 'group'}
      aria-label={ariaLabel}
      className={`fp-segments fp-segments--${size}`}
      style={
        {
          '--fp-seg-count': options.length,
          '--fp-seg-index': activeIndex,
        } as React.CSSProperties
      }
    >
      <span className="fp-segments-thumb" aria-hidden="true" />
      {options.map((opt) => {
        const selected = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role={isTabList ? 'tab' : undefined}
            aria-selected={isTabList ? selected : undefined}
            aria-pressed={isTabList ? undefined : selected}
            className={`fp-seg-btn fp-focus-inside${selected ? ' is-selected' : ''}`}
            onClick={() => {
              if (!selected) onChange(opt.value);
            }}
          >
            {opt.icon}
            <span className="fp-seg-label">{opt.label}</span>
            {opt.badge !== undefined && opt.badge !== null && (
              <span className="fp-seg-badge fp-mono">{opt.badge}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

const LOOP_OPTIONS: readonly SegmentOption<LoopMode>[] = [
  { value: 'list', label: '列表循环', icon: <Repeat size={13} /> },
  { value: 'one', label: '单曲循环', icon: <Repeat1 size={13} /> },
  { value: 'shuffle', label: '随机播放', icon: <Shuffle size={13} /> },
];

const BACKDROP_OPTIONS: readonly SegmentOption<BackdropMode>[] = [
  { value: 'half-pane', label: '莫奈半屏' },
  { value: 'full-overlay', label: '全屏氛围' },
  { value: 'minimal', label: '极简暗场' },
];

const COVER_FRAME_OPTIONS: readonly SegmentOption<CoverFrameMode>[] = [
  { value: 'square', label: '方形唱片' },
  { value: 'portrait', label: '竖版画框' },
];

const AUDIO_RAIL_OPTIONS: readonly SegmentOption<AudioRailMode>[] = [
  { value: 'bars', label: '律动条' },
  { value: 'line', label: '流光线' },
  { value: 'off', label: '关闭' },
];

const LYRIC_SUBTITLE_OPTIONS: readonly SegmentOption<LyricSubtitleMode>[] = [
  { value: 'translation', label: '译文' },
  { value: 'romanization', label: '罗马音' },
  { value: 'both', label: '双轨' },
  { value: 'off', label: '原词' },
];

const ENDPOINT_PREF_OPTIONS: readonly SegmentOption<EndpointPreference>[] = [
  { value: 'auto', label: '自动选路' },
  { value: 'direct', label: '直连 VPS' },
  { value: 'cf', label: 'Cloudflare' },
];

const BILI_QUALITY_OPTIONS: readonly SegmentOption<BiliAudioQuality>[] = [
  { value: 'high', label: '高音质' },
  { value: 'balanced', label: '省流均衡' },
];

export const PlayerSecondaryPanel: React.FC<PlayerSecondaryPanelProps> = ({
  isOpen,
  activeTab,
  onTabChange,
  onToggleOpen,
  onClose,
  hiddenHandle = false,
  track,
  playlists,
  trackStat,
  daylight,
  backdropMode,
  coverFrame,
  audioRailMode,
  zenMode,
  lyricsState,
  lyricSubtitleMode,
  lyricOffsetMs,
  onBackdropModeChange,
  onCoverFrameChange,
  onAudioRailModeChange,
  onLyricSubtitleModeChange,
  onLyricOffsetChange,
  onRetryLyrics,
  onToggleDaylight,
  onToggleZenMode,
  onPlayTrack,
  onSelectPlaylist,
  onLocateOnWall,
  onCopySuccess,
}) => {
  const player = usePlayerState();
  const [rendered, setRendered] = useState(isOpen);
  const [copied, setCopied] = useState(false);
  const [queuedNext, setQueuedNext] = useState(false);
  const [queueHasMoreBelow, setQueueHasMoreBelow] = useState(false);

  const bodyScrollRef = useRef<HTMLDivElement>(null);
  const queueListRef = useRef<HTMLDivElement>(null);
  const activeQueueRowRef = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<number | null>(null);
  const queueTimerRef = useRef<number | null>(null);
  const sheetDragStartYRef = useRef<number | null>(null);

  const isCurrent = player.currentTrack?.id === track.id;
  const candidates = useMemo(
    () => (isCurrent ? player.biliCandidates : collectBiliCandidates(track)),
    [isCurrent, player.biliCandidates, track]
  );
  const activeCand = isCurrent ? candidates[player.biliCandidateIndex] : candidates[0];

  const playlistItems = useMemo(() => {
    const map = new Map(playlists.map((p) => [p.id, p.name]));
    return track.playlists.map((pid) => ({
      id: pid,
      name: map.get(pid) || pid,
    }));
  }, [playlists, track.playlists]);

  const externalUrl = useMemo(
    () => getTrackExternalUrl(track, activeCand),
    [track, activeCand]
  );

  const neteaseStatusMeta = useMemo(
    () => (track.neteaseStatus ? getNeteaseStatusMeta(track.neteaseStatus) : null),
    [track.neteaseStatus]
  );

  // Mount/unmount surface cleanly around open/close CSS animations
  useEffect(() => {
    if (isOpen) {
      setRendered(true);
      return;
    }
    const timer = window.setTimeout(() => setRendered(false), EXIT_ANIMATION_MS);
    return () => window.clearTimeout(timer);
  }, [isOpen]);

  // Reset transient feedback icons when inspected track changes
  useEffect(() => {
    setCopied(false);
    setQueuedNext(false);
  }, [track.id]);

  // Clean up feedback timers on unmount
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (queueTimerRef.current !== null) window.clearTimeout(queueTimerRef.current);
    };
  }, []);

  // Scroll panel body back to top on tab switch
  useEffect(() => {
    if (isOpen && bodyScrollRef.current) {
      bodyScrollRef.current.scrollTop = 0;
    }
  }, [isOpen, activeTab]);

  // Compute bounded 120-item queue window around current track so large queues stay fast
  const queueSlice = useMemo(() => {
    const total = player.queue.length;
    if (total <= MAX_QUEUE_RENDER) {
      return { start: 0, items: player.queue };
    }
    const curIdx = player.currentTrack
      ? player.queue.findIndex((item) => item.id === player.currentTrack!.id)
      : -1;
    const start =
      curIdx >= MAX_QUEUE_RENDER - 20
        ? Math.min(Math.max(0, curIdx - 40), total - MAX_QUEUE_RENDER)
        : 0;
    return {
      start,
      items: player.queue.slice(start, start + MAX_QUEUE_RENDER),
    };
  }, [player.queue, player.currentTrack]);

  const updateQueueFade = useCallback(() => {
    const el = queueListRef.current;
    if (!el) {
      setQueueHasMoreBelow(false);
      return;
    }
    setQueueHasMoreBelow(el.scrollHeight - el.scrollTop - el.clientHeight > 6);
  }, []);

  // Auto-scroll current playing track into view when opening the queue tab
  useEffect(() => {
    if (!isOpen || activeTab !== 'queue') return;
    const frame = requestAnimationFrame(() => {
      const container = queueListRef.current;
      const activeRow = activeQueueRowRef.current;
      if (container && activeRow) {
        const targetTop = Math.max(0, activeRow.offsetTop - activeRow.offsetHeight);
        container.scrollTop = targetTop;
      }
      updateQueueFade();
    });
    return () => cancelAnimationFrame(frame);
  }, [isOpen, activeTab, player.currentTrack?.id, player.queueIndex, queueSlice.start, queueSlice.items.length, updateQueueFade]);

  const handleCopyTrack = useCallback(async () => {
    const payload = buildTrackCopyPayload(track, activeCand);
    const ok = await copyTextToClipboard(payload);
    if (!ok) return;
    setCopied(true);
    onCopySuccess();
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopied(false);
    }, 1600);
  }, [track, activeCand, onCopySuccess]);

  const handleQueueNextCurrent = useCallback(() => {
    playerEngine.playNextInQueue(track);
    setQueuedNext(true);
    if (queueTimerRef.current !== null) window.clearTimeout(queueTimerRef.current);
    queueTimerRef.current = window.setTimeout(() => {
      queueTimerRef.current = null;
      setQueuedNext(false);
    }, 1200);
  }, [track]);

  const handleSetLoopMode = useCallback(
    (target: LoopMode) => {
      const curIdx = LOOP_ORDER.indexOf(player.loopMode);
      const tgtIdx = LOOP_ORDER.indexOf(target);
      if (curIdx === -1 || tgtIdx === -1 || curIdx === tgtIdx) return;
      const steps = (tgtIdx - curIdx + LOOP_ORDER.length) % LOOP_ORDER.length;
      for (let i = 0; i < steps; i += 1) {
        playerEngine.cycleLoopMode();
      }
    },
    [player.loopMode]
  );

  const handleGrabberPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    sheetDragStartYRef.current = e.clientY;
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const handleGrabberPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const startY = sheetDragStartYRef.current;
    sheetDragStartYRef.current = null;
    if (startY === null) return;
    const deltaY = e.clientY - startY;
    if (deltaY > 44 || Math.abs(deltaY) < 8) {
      onClose();
    }
  };

  const handleGrabberPointerCancel = () => {
    sheetDragStartYRef.current = null;
  };

  const effectiveVolume = player.muted ? 0 : player.volume;
  const volumePercent = Math.round(effectiveVolume * 100);

  const tabOptions = useMemo<readonly SegmentOption<SecondaryPanelTab>[]>(
    () => [
      {
        value: 'info',
        label: '信息音源',
        icon: <AudioLines size={14} />,
        badge: candidates.length > 0 ? candidates.length : null,
      },
      {
        value: 'queue',
        label: '播放队列',
        icon: <ListMusic size={14} />,
        badge:
          player.queue.length > 0
            ? player.queue.length > 999
              ? '999+'
              : player.queue.length
            : null,
      },
      {
        value: 'controls',
        label: '外观控制',
        icon: <SlidersHorizontal size={14} />,
      },
    ],
    [candidates.length, player.queue.length]
  );

  const routeLabel = ROUTE_FULL_LABEL[isCurrent ? player.route : 'none'];
  const animState = isOpen ? 'open' : 'closing';

  return (
    <div className={`fp-root${daylight ? ' is-daylight' : ''}`}>
      {/* Mobile translucent scrim */}
      {rendered && (
        <div
          className="fp-scrim"
          data-state={animState}
          aria-hidden="true"
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
        />
      )}

      {/* Floating Glass PanelShell */}
      {rendered && (
        <div
          className="fp-shell-anchor"
          onClick={(e) => e.stopPropagation()}
        >
          <section
            role="dialog"
            aria-label={`${track.title} 曲目信息与控制面板`}
            data-state={animState}
            className={`fp-surface${hiddenHandle ? ' is-bare' : ''}`}
          >
            {/* Mobile Sheet Drag Grabber */}
            <div
              className="fp-sheet-grabber-zone"
              role="button"
              tabIndex={0}
              aria-label="收起面板"
              onPointerDown={handleGrabberPointerDown}
              onPointerUp={handleGrabberPointerUp}
              onPointerCancel={handleGrabberPointerCancel}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onClose();
                }
              }}
            >
              <span className="fp-sheet-grabber" />
            </div>

            {/* Compact Folded Song Header */}
            <header className="fp-header">
              <div className="fp-cover-wrap">
                <CoverImg
                  src={track.coverUrl}
                  alt={track.title}
                  className="fp-cover-img"
                  eager
                />
                <span className="fp-cover-ring" aria-hidden="true" />
              </div>

              <div className="fp-header-meta">
                <h3 className="fp-header-title" title={track.title}>
                  {track.title}
                </h3>
                <div
                  className="fp-header-sub"
                  title={`${track.artist || '未知歌手'} · ${formatDurationMs(track.durationMs)}`}
                >
                  {track.artist || '未知歌手'} · {formatDurationMs(track.durationMs)}
                </div>
              </div>

              <div className="fp-header-actions">
                <button
                  type="button"
                  className={`fp-icon-btn${queuedNext ? ' is-confirmed' : ''}`}
                  title="下一首播放"
                  aria-label="下一首播放"
                  onClick={handleQueueNextCurrent}
                >
                  {queuedNext ? <Check size={15} /> : <ListPlus size={15} />}
                </button>

                <button
                  type="button"
                  className={`fp-icon-btn${copied ? ' is-confirmed' : ''}`}
                  title={copied ? '已复制曲目信息' : '复制曲目信息'}
                  aria-label="复制曲目信息"
                  onClick={() => void handleCopyTrack()}
                >
                  {copied ? <Check size={15} /> : <Copy size={15} />}
                </button>

                {externalUrl && <a
                  href={externalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="fp-icon-btn"
                  title={track.source === 'bilibili' ? '前往 Bilibili' : '前往网易云'}
                  aria-label={track.source === 'bilibili' ? '前往 Bilibili' : '前往网易云'}
                >
                  <ExternalLink size={15} />
                </a>}

                <button
                  type="button"
                  className="fp-icon-btn"
                  title="在海报墙定位"
                  aria-label="在海报墙定位"
                  onClick={() => onLocateOnWall(track)}
                >
                  <Crosshair size={15} />
                </button>
              </div>
            </header>

            <div className="fp-body-divider" aria-hidden="true" />

            {/* Scrollable Tab Body */}
            <div ref={bodyScrollRef} className="fp-scroll">
              {activeTab === 'info' && (
                <div key="tab-info" className="fp-tab-pane">
                  {!isCurrent && (
                    <div className="fp-noncurrent-bar">
                      <button
                        type="button"
                        className="fp-action-btn is-primary"
                        onClick={() => onPlayTrack(track)}
                      >
                        <Play size={14} />
                        <span>立即播放此曲</span>
                      </button>
                      <button
                        type="button"
                        className="fp-action-btn"
                        onClick={handleQueueNextCurrent}
                      >
                        <ListPlus size={14} />
                        <span>下一首播放</span>
                      </button>
                    </div>
                  )}

                  {/* Condensed Folia FactList */}
                  <dl className="fp-facts">
                    {track.album && (
                      <>
                        <dt>专辑</dt>
                        <dd>
                          <span className="fp-fact-truncate" title={track.album}>
                            {track.album}
                          </span>
                        </dd>
                      </>
                    )}

                    {playlistItems.length > 0 && (
                      <>
                        <dt>所属歌单</dt>
                        <dd>
                          <div className="fp-playlist-pills">
                            {playlistItems.map((pl) => (
                              <button
                                key={pl.id}
                                type="button"
                                className="fp-pill-btn"
                                title={`切换到歌单：${pl.name}`}
                                onClick={() => onSelectPlaylist(pl.id)}
                              >
                                {pl.name}
                              </button>
                            ))}
                          </div>
                        </dd>
                      </>
                    )}

                    {trackStat && (
                      <>
                        <dt>个人收听</dt>
                        <dd>
                          <span className="fp-fact-inline">
                            <span>
                              {trackStat.playCount} 次 ·{' '}
                              {formatListenDuration(trackStat.totalListenMs)}
                            </span>
                            {trackStat.playRank !== null && (
                              <span
                                className="fp-rank-chip fp-mono"
                                title={`按播放次数排名第 ${trackStat.playRank}`}
                              >
                                次数 #{trackStat.playRank}
                              </span>
                            )}
                            {trackStat.durationRank !== null && (
                              <span
                                className="fp-rank-chip fp-mono"
                                title={`按累计时长排名第 ${trackStat.durationRank}`}
                              >
                                时长 #{trackStat.durationRank}
                              </span>
                            )}
                          </span>
                        </dd>
                      </>
                    )}

                    <dt>原始来源</dt>
                    <dd>
                      <span className="fp-fact-inline">
                        <span
                          className={`fp-source-dot ${
                            track.source === 'bilibili' ? 'is-bilibili' : 'is-netease'
                          }`}
                          aria-hidden="true"
                        />
                        <span>{track.source === 'demo' ? '虚构示例' : track.source === 'bilibili' ? 'Bilibili' : '网易云音乐'}</span>
                        <span className="fp-source-id fp-mono">{track.sourceId}</span>
                      </span>
                    </dd>

                    {neteaseStatusMeta && (
                      <>
                        <dt>网易云状态</dt>
                        <dd>
                          <span className={`fp-tone-${neteaseStatusMeta.tone}`}>
                            {neteaseStatusMeta.label}
                          </span>
                        </dd>
                      </>
                    )}

                    <dt>当前通道</dt>
                    <dd>
                      <span className={`fp-fact-inline${isCurrent ? ' fp-route-live' : ''}`}>
                        {isCurrent && (
                          <span
                            className={`fp-route-dot${
                              player.buffering || player.status === 'loading'
                                ? ' is-loading'
                                : player.status === 'error' || player.route === 'unavailable'
                                  ? ' is-error'
                                  : ''
                            }`}
                            aria-hidden="true"
                          />
                        )}
                        <span className="fp-fact-truncate" title={routeLabel}>
                          {routeLabel}
                        </span>
                      </span>
                      {isCurrent && player.statusMessage && (
                        <span className="fp-status-sub" title={player.statusMessage}>
                          {player.statusMessage}
                        </span>
                      )}
                    </dd>

                    {player.serviceUrl && (
                      <>
                        <dt>音频线路</dt>
                        <dd>
                          <span className="fp-fact-inline">
                            <span className="fp-fact-truncate">
                              {resolveServiceRouteLabel(player.serviceRoute)}
                            </span>
                            {player.hasDualEndpoints && (
                              <span className="fp-rank-chip fp-mono">
                                {player.endpointPreference === 'auto' ? '自动' : '手动'}
                              </span>
                            )}
                          </span>
                        </dd>
                      </>
                    )}

                    <dt>歌词来源</dt>
                    <dd>
                      <span className="fp-fact-inline">
                        <span className="fp-fact-truncate">
                          {lyricsState.status === 'loading'
                            ? '正在获取网易云歌词...'
                            : lyricsState.lyrics
                              ? getLyricSourceLabel(
                                  lyricsState.lyrics.source,
                                  lyricsState.lyrics.pureMusic
                                )
                              : lyricsState.status === 'error'
                                ? '获取失败'
                                : '暂无歌词'}
                        </span>
                        {(lyricsState.status === 'error' || lyricsState.status === 'empty') && (
                          <button
                            type="button"
                            className="fp-pill-btn"
                            onClick={onRetryLyrics}
                            title="重新获取网易云歌词"
                          >
                            重试
                          </button>
                        )}
                      </span>
                    </dd>
                  </dl>

                  <div className="fp-group-line" aria-hidden="true" />

                  {/* Ultra-condensed Bilibili Audio Candidates */}
                  <div className="fp-section-head">
                    <div className="fp-section-title-group">
                      <span className="fp-section-title">Bilibili 同录音源</span>
                      <span className="fp-count-badge fp-mono">{candidates.length}</span>
                    </div>

                    {player.serviceUrl && (
                      <button
                        type="button"
                        className="fp-inline-btn"
                        disabled={player.resolvingDynamic}
                        onClick={() => {
                          if (!isCurrent) onPlayTrack(track);
                          void playerEngine.retryDynamicResolve();
                        }}
                      >
                        <RefreshCw
                          size={12}
                          className={player.resolvingDynamic ? 'fp-spin' : undefined}
                        />
                        <span>{player.resolvingDynamic ? '解析中' : '动态匹配'}</span>
                      </button>
                    )}
                  </div>

                  {candidates.length > 0 ? (
                    <div className="fp-cand-list" role="list">
                      {candidates.map((cand, idx) => {
                        const selected = isCurrent && player.biliCandidateIndex === idx;
                        const labelTitle = cand.title || cand.part || cand.bvid;
                        const metaText = `${cand.bvid} · P${cand.page || 1} · ${cand.uploader || '未知UP'} · ${cand.score}分`;
                        return (
                          <button
                            key={`${cand.bvid}:${cand.cid}:${idx}`}
                            type="button"
                            role="listitem"
                            aria-current={selected ? 'true' : undefined}
                            className={`fp-cand-row${selected ? ' is-active' : ''}`}
                            onClick={() => {
                              if (!isCurrent) {
                                onPlayTrack(track);
                              }
                              playerEngine.switchBiliCandidate(idx);
                            }}
                          >
                            {selected && <span className="fp-accent-bar" aria-hidden="true" />}
                            <div className="fp-cand-main">
                              <span className="fp-cand-title" title={labelTitle}>
                                {labelTitle}
                              </span>
                              <span className="fp-cand-meta" title={metaText}>
                                {metaText}
                              </span>
                            </div>
                            <span className="fp-dur-pill fp-mono">{cand.durationSec}s</span>
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="fp-cand-empty">
                      <span>暂无预匹配候选</span>
                      {player.serviceUrl && (
                        <button
                          type="button"
                          className="fp-inline-btn"
                          disabled={player.resolvingDynamic}
                          onClick={() => {
                            if (!isCurrent) onPlayTrack(track);
                            void playerEngine.retryDynamicResolve();
                          }}
                        >
                          <RefreshCw
                            size={12}
                            className={player.resolvingDynamic ? 'fp-spin' : undefined}
                          />
                          <span>{player.resolvingDynamic ? '正在匹配' : '动态匹配'}</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}

              {activeTab === 'queue' && (
                <div key="tab-queue" className="fp-tab-pane">
                  {player.queue.length === 0 ? (
                    <div className="fp-empty-state">
                      <ListMusic size={26} />
                      <strong>播放队列为空</strong>
                      <span>从曲库或海报墙点选一首曲目开始播放</span>
                    </div>
                  ) : (
                    <>
                      <div className="fp-queue-head">
                        <span className="fp-queue-title">
                          <span>播放队列</span>
                          <span className="fp-queue-count fp-mono">{player.queue.length}</span>
                        </span>

                        <button
                          type="button"
                          className="fp-icon-btn fp-icon-btn--sm"
                          title="随机打乱队列"
                          aria-label="随机打乱队列"
                          disabled={player.queue.length < 2}
                          onClick={() => playerEngine.shuffleQueue()}
                        >
                          <Shuffle size={14} />
                        </button>
                      </div>

                      <div
                        ref={queueListRef}
                        className={`fp-queue-list${queueHasMoreBelow ? ' has-more-below' : ''}`}
                        role="list"
                        onScroll={updateQueueFade}
                      >
                        {queueSlice.items.map((item, localIdx) => {
                          const realIdx = queueSlice.start + localIdx;
                          const isActive =
                            player.currentTrack?.id === item.id &&
                            (player.queueIndex === realIdx ||
                              player.queue[player.queueIndex]?.id !== item.id);
                          const showEq = isActive && player.status === 'playing';
                          return (
                            <div
                              key={`${item.id}-${realIdx}`}
                              ref={isActive ? activeQueueRowRef : undefined}
                              role="listitem"
                              tabIndex={0}
                              className={`fp-queue-row${isActive ? ' is-active' : ''}`}
                              onClick={() => playerEngine.playTrack(item, player.queue)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  playerEngine.playTrack(item, player.queue);
                                }
                              }}
                            >
                              {isActive && <span className="fp-accent-bar" aria-hidden="true" />}

                              <div className="fp-queue-thumb">
                                <CoverImg src={item.coverUrl} alt={item.title} />
                                {showEq && (
                                  <span className="fp-queue-playing-badge" aria-hidden="true">
                                    <span className="fp-eq-bar" />
                                    <span className="fp-eq-bar" />
                                    <span className="fp-eq-bar" />
                                  </span>
                                )}
                              </div>

                              <div className="fp-queue-main">
                                <span className="fp-queue-row-title" title={item.title}>
                                  {item.title}
                                </span>
                                <span
                                  className="fp-queue-row-sub"
                                  title={`${item.artist || '未知歌手'} · ${formatDurationMs(item.durationMs)}`}
                                >
                                  {item.artist || '未知歌手'} · {formatDurationMs(item.durationMs)}
                                </span>
                              </div>

                              <div className="fp-queue-actions">
                                <button
                                  type="button"
                                  className="fp-icon-btn fp-icon-btn--sm"
                                  title="下一首播放"
                                  aria-label={`下一首播放 ${item.title}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    playerEngine.playNextInQueue(item);
                                  }}
                                >
                                  <ListPlus size={14} />
                                </button>
                                <button
                                  type="button"
                                  className="fp-icon-btn fp-icon-btn--sm"
                                  title="从队列移除"
                                  aria-label={`移除 ${item.title}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    playerEngine.removeFromQueue(realIdx);
                                  }}
                                >
                                  <Trash2 size={14} />
                                </button>
                              </div>
                            </div>
                          );
                        })}

                        {player.queue.length > MAX_QUEUE_RENDER && (
                          <div className="fp-queue-window-note fp-mono">
                            已显示第 {queueSlice.start + 1}–{queueSlice.start + queueSlice.items.length}{' '}
                            首 · 共 {player.queue.length} 首
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}

              {activeTab === 'controls' && (
                <div key="tab-controls" className="fp-tab-pane fp-controls">
                  {/* Volume Row */}
                  <div className="fp-volume-row">
                    <button
                      type="button"
                      className="fp-icon-btn"
                      title={player.muted || effectiveVolume === 0 ? '取消静音' : '静音'}
                      aria-label={player.muted || effectiveVolume === 0 ? '取消静音' : '静音'}
                      onClick={() => playerEngine.toggleMute()}
                    >
                      {player.muted || effectiveVolume === 0 ? (
                        <VolumeX size={16} />
                      ) : effectiveVolume < 0.5 ? (
                        <Volume1 size={16} />
                      ) : (
                        <Volume2 size={16} />
                      )}
                    </button>

                    <div
                      className="fp-slider-wrap"
                      style={{ '--fp-vol-pct': `${volumePercent}%` } as React.CSSProperties}
                    >
                      <div className="fp-slider-track" aria-hidden="true">
                        <div className="fp-slider-fill" />
                      </div>
                      <input
                        type="range"
                        className="fp-slider-input"
                        min={0}
                        max={1}
                        step={0.01}
                        value={effectiveVolume}
                        aria-label="音量"
                        aria-valuetext={`${volumePercent}%`}
                        onChange={(e) => playerEngine.setVolume(parseFloat(e.target.value))}
                      />
                    </div>

                    <span className="fp-vol-readout fp-mono">{volumePercent}%</span>
                  </div>

                  {/* Loop Mode */}
                  <div className="fp-ctrl-group">
                    <span className="fp-ctrl-label">播放模式</span>
                    <FoliaSegments
                      value={player.loopMode}
                      options={LOOP_OPTIONS}
                      onChange={handleSetLoopMode}
                      ariaLabel="播放模式"
                    />
                  </div>

                  {/* Playback Service Route & Bilibili Audio Quality */}
                  {player.hasDualEndpoints && (
                    <div className="fp-ctrl-group">
                      <span className="fp-ctrl-label">音频线路</span>
                      <FoliaSegments
                        value={player.endpointPreference}
                        options={ENDPOINT_PREF_OPTIONS}
                        onChange={(pref) => playerEngine.setEndpointPreference(pref)}
                        ariaLabel="音频线路选择"
                      />
                    </div>
                  )}

                  {player.serviceUrl && (
                    <div className="fp-ctrl-group">
                      <span className="fp-ctrl-label">B站音质</span>
                      <FoliaSegments
                        value={player.biliQuality}
                        options={BILI_QUALITY_OPTIONS}
                        onChange={(q) => playerEngine.setBiliQuality(q)}
                        ariaLabel="B站音质选择"
                      />
                    </div>
                  )}

                  <div className="fp-group-line" aria-hidden="true" />

                  {/* Stage Backdrop */}
                  <div className="fp-ctrl-group">
                    <span className="fp-ctrl-label">舞台背景</span>
                    <FoliaSegments
                      value={backdropMode}
                      options={BACKDROP_OPTIONS}
                      onChange={onBackdropModeChange}
                      ariaLabel="舞台背景"
                    />
                  </div>

                  {/* Cover Frame */}
                  <div className="fp-ctrl-group">
                    <span className="fp-ctrl-label">封面画框</span>
                    <FoliaSegments
                      value={coverFrame}
                      options={COVER_FRAME_OPTIONS}
                      onChange={onCoverFrameChange}
                      ariaLabel="封面画框"
                    />
                  </div>

                  {/* Audio Wave Rail */}
                  <div className="fp-ctrl-group">
                    <span className="fp-ctrl-label">声波光轨</span>
                    <FoliaSegments
                      value={audioRailMode}
                      options={AUDIO_RAIL_OPTIONS}
                      onChange={onAudioRailModeChange}
                      ariaLabel="声波光轨"
                    />
                  </div>

                  <div className="fp-group-line" aria-hidden="true" />

                  {/* Lyric Subtitle Mode */}
                  <div className="fp-ctrl-group">
                    <span className="fp-ctrl-label">歌词副轨</span>
                    <FoliaSegments
                      value={lyricSubtitleMode}
                      options={LYRIC_SUBTITLE_OPTIONS}
                      onChange={onLyricSubtitleModeChange}
                      ariaLabel="歌词副轨显示"
                    />
                  </div>

                  {/* Lyric Timeline Offset Stepper (useful when Bilibili audio intro differs) */}
                  <div className="fp-ctrl-group">
                    <div className="fp-offset-head">
                      <span className="fp-ctrl-label">歌词偏移</span>
                      <span className="fp-offset-val fp-mono">
                        {lyricOffsetMs === 0
                          ? '0.0s'
                          : `${lyricOffsetMs > 0 ? '+' : ''}${(lyricOffsetMs / 1000).toFixed(1)}s`}
                      </span>
                    </div>
                    <div className="fp-offset-row">
                      <button
                        type="button"
                        className="fp-offset-btn"
                        onClick={() => onLyricOffsetChange(Math.max(-15000, lyricOffsetMs - 200))}
                        aria-label="歌词推迟 0.2 秒"
                        title="歌词推迟 0.2s"
                      >
                        <Minus size={13} />
                        <span>0.2s</span>
                      </button>
                      <button
                        type="button"
                        className="fp-offset-btn is-reset"
                        disabled={lyricOffsetMs === 0}
                        onClick={() => onLyricOffsetChange(0)}
                        aria-label="重置歌词偏移"
                        title="重置偏移"
                      >
                        <RotateCcw size={12} />
                        <span>重置</span>
                      </button>
                      <button
                        type="button"
                        className="fp-offset-btn"
                        onClick={() => onLyricOffsetChange(Math.min(15000, lyricOffsetMs + 200))}
                        aria-label="歌词提前 0.2 秒"
                        title="歌词提前 0.2s"
                      >
                        <Plus size={13} />
                        <span>0.2s</span>
                      </button>
                    </div>
                  </div>

                  <div className="fp-group-line" aria-hidden="true" />

                  {/* Quick Toggles Row */}
                  <div className="fp-toggle-grid">
                    <button
                      type="button"
                      aria-pressed={daylight}
                      className={`fp-toggle-tile${daylight ? ' is-active' : ''}`}
                      onClick={onToggleDaylight}
                    >
                      <span className="fp-toggle-tile-left">
                        {daylight ? <Sun size={14} /> : <Moon size={14} />}
                        <span>{daylight ? '日间模式' : '夜间模式'}</span>
                      </span>
                      <span className="fp-toggle-dot" aria-hidden="true" />
                    </button>

                    <button
                      type="button"
                      aria-pressed={zenMode}
                      className={`fp-toggle-tile${zenMode ? ' is-active' : ''}`}
                      onClick={onToggleZenMode}
                    >
                      <span className="fp-toggle-tile-left">
                        <Sparkles size={14} />
                        <span>纯净舞台</span>
                      </span>
                      <kbd className="fp-kbd fp-mono">H</kbd>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Bottom Folia TabDock */}
            <div className="fp-dock">
              <FoliaSegments
                size="l"
                isTabList
                value={activeTab}
                options={tabOptions}
                onChange={onTabChange}
                ariaLabel="面板标签页"
              />
            </div>
          </section>
        </div>
      )}

      {/* Bottom-Right Floating Glass Handle (Folia PanelHandle) */}
      <button
        type="button"
        aria-expanded={isOpen}
        aria-label={isOpen ? '关闭信息与控制面板' : '打开信息与控制面板'}
        title={isOpen ? '关闭面板' : '信息音源 · 队列 · 控制'}
        className={`fp-handle${isOpen ? ' is-open' : ''}${hiddenHandle ? ' is-hidden' : ''}`}
        onClick={(e) => {
          e.stopPropagation();
          onToggleOpen();
        }}
      >
        <span className="fp-handle-icon" aria-hidden="true">
          {isOpen ? <X size={19} /> : <SlidersHorizontal size={18} />}
        </span>
      </button>
    </div>
  );
};
