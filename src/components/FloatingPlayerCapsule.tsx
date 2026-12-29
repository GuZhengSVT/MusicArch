import React, { useEffect, useRef, useState } from 'react';
import {
  Loader2,
  Maximize2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
} from 'lucide-react';
import type { CatalogTrack } from '../types/music';
import { formatDurationSec } from '../lib/dataLoader';
import { playerEngine } from '../lib/playerEngine';
import { usePlayerState, usePlayerTime } from '../lib/usePlayer';
import { TOUCH_STRAY_CLICK_MS, TOUCH_TAP_SLOP_PX } from '../wall/rubberBand';
import { CoverImg } from './CoverImg';

interface FloatingPlayerCapsuleProps {
  onOpenDetail: (track: CatalogTrack) => void;
  onPrefetchDetail?: () => void;
}

export const FloatingPlayerCapsule: React.FC<FloatingPlayerCapsuleProps> = ({
  onOpenDetail,
  onPrefetchDetail,
}) => {
  const player = usePlayerState();
  const time = usePlayerTime();

  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );
  const [compactExpanded, setCompactExpanded] = useState(false);

  const pressRef = useRef<{ x: number; y: number } | null>(null);
  const swallowClickUntilRef = useRef(0);

  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const track = player.currentTrack;
  const duration = time.durationSec > 0 ? time.durationSec : player.durationSec;
  const current = Math.min(time.currentTimeSec, duration || time.currentTimeSec);
  const progressPct = duration > 0 ? Math.min(100, Math.max(0, (current / duration) * 100)) : 0;

  const isPlaying = player.status === 'playing';
  const isBuffering = player.buffering || player.status === 'loading';
  const canSeek =
    (player.route === 'netease_audio' || player.route === 'bilibili_audio') && duration > 0;
  const hasQueue = player.queue.length > 0;

  const LoopIcon =
    player.loopMode === 'one' ? Repeat1 : player.loopMode === 'shuffle' ? Shuffle : Repeat;
  const loopLabel =
    player.loopMode === 'one' ? '单曲循环' : player.loopMode === 'shuffle' ? '随机播放' : '列表循环';

  const handleCompactPointerDown = (e: React.PointerEvent) => {
    if ((e.target as Element).closest('button, input')) {
      pressRef.current = null;
      return;
    }
    pressRef.current = { x: e.clientX, y: e.clientY };
  };

  const handleCompactPointerUp = (e: React.PointerEvent) => {
    const press = pressRef.current;
    pressRef.current = null;
    if (!press || (e.target as Element).closest('button, input')) return;
    if (Math.hypot(e.clientX - press.x, e.clientY - press.y) < TOUCH_TAP_SLOP_PX) {
      setCompactExpanded((v) => !v);
      swallowClickUntilRef.current = performance.now() + TOUCH_STRAY_CLICK_MS;
    }
  };

  const handleClickCapture = (e: React.MouseEvent) => {
    if (performance.now() < swallowClickUntilRef.current) {
      swallowClickUntilRef.current = 0;
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const progressBar = (
    <div className="capsule-progress-row">
      <span className="capsule-time">{formatDurationSec(current)}</span>
      <div className={`capsule-progress-track${canSeek ? '' : ' is-disabled'}`}>
        <div
          className="capsule-progress-fill"
          style={{ width: `${progressPct.toFixed(2)}%` }}
        />
        <input
          type="range"
          min={0}
          max={duration || 100}
          step={0.2}
          value={duration > 0 ? current : 0}
          disabled={!canSeek}
          aria-label="播放进度"
          className="capsule-progress-range"
          onChange={(e) => playerEngine.seek(Number(e.target.value))}
          onClick={(e) => e.stopPropagation()}
        />
      </div>
      <span className="capsule-time">{formatDurationSec(duration)}</span>
    </div>
  );

  if (isMobile) {
    return (
      <div className="compact-capsule-anchor">
          <section
          className={`compact-capsule${compactExpanded ? ' is-expanded' : ''}`}
          data-playback-route={player.route}
          aria-label="悬浮播放控制器"
          onPointerDown={(e) => {
            onPrefetchDetail?.();
            handleCompactPointerDown(e);
          }}
          onPointerUp={handleCompactPointerUp}
          onClickCapture={handleClickCapture}
        >
          {compactExpanded && (
            <div className="compact-capsule-expanded-body">
              <div className="capsule-title-row">
                <button
                  type="button"
                  className="capsule-nav-icon"
                  disabled={!hasQueue}
                  onClick={() => playerEngine.prev()}
                  aria-label="上一首"
                >
                  <SkipBack size={15} />
                </button>
                <button
                  type="button"
                  className="capsule-track-btn"
                  disabled={!track}
                  onClick={() => track && onOpenDetail(track)}
                >
                  <span className="capsule-track-title">
                    {track ? track.title : 'MusicArch'}
                  </span>
                </button>
                <button
                  type="button"
                  className="capsule-nav-icon"
                  disabled={!hasQueue}
                  onClick={() => playerEngine.next()}
                  aria-label="下一首"
                >
                  <SkipForward size={15} />
                </button>
              </div>
              {progressBar}
            </div>
          )}

          <div className="compact-capsule-bottom-row">
            <button
              type="button"
              className="capsule-cover-btn"
              disabled={!track}
              onClick={() => track && onOpenDetail(track)}
              aria-label="打开歌曲播放详情页"
            >
              <CoverImg src={track?.coverUrl} alt={track?.title || '封面'} eager />
            </button>

            <div className="compact-capsule-meta">
              <strong>{track ? track.title : 'MusicArch'}</strong>
              <span>
                {isBuffering
                  ? player.statusMessage
                  : track
                    ? track.artist || player.statusMessage
                    : player.statusMessage}
              </span>
            </div>

            {compactExpanded && (
              <>
                <button
                  type="button"
                  className={`capsule-slot-btn${player.loopMode !== 'list' ? ' is-active' : ''}`}
                  onClick={() => playerEngine.cycleLoopMode()}
                  aria-label={loopLabel}
                  title={loopLabel}
                >
                  <LoopIcon size={16} />
                </button>
                <button
                  type="button"
                  className="capsule-slot-btn"
                  disabled={!track}
                  onClick={() => track && onOpenDetail(track)}
                  aria-label="歌曲播放详情页"
                  title="歌曲播放详情页"
                >
                  <Maximize2 size={15} />
                </button>
              </>
            )}

            <button
              type="button"
              className="capsule-play-btn"
              style={{ width: 40, height: 40 }}
              disabled={!track && !hasQueue}
              onClick={() => playerEngine.togglePlay()}
              aria-label={isBuffering ? '缓冲中' : isPlaying ? '暂停' : '播放'}
              title={isBuffering ? player.statusMessage : isPlaying ? '暂停' : '播放'}
            >
              {isBuffering ? (
                <Loader2 size={18} className="capsule-spin" />
              ) : isPlaying ? (
                <Pause size={18} fill="currentColor" />
              ) : (
                <Play size={18} fill="currentColor" style={{ marginLeft: 2 }} />
              )}
            </button>

            <span aria-hidden="true" className="compact-companion-divider" />
            <span aria-hidden="true" className="compact-companion-spacer" />
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="floating-capsule-anchor">
      <section
        className="floating-capsule"
        data-playback-route={player.route}
        aria-label="悬浮播放控制器"
        onPointerEnter={onPrefetchDetail}
        onFocusCapture={onPrefetchDetail}
      >
        <div className="floating-capsule-desktop">
          <button
            type="button"
            className="capsule-play-btn"
            disabled={!track && !hasQueue}
            onClick={() => playerEngine.togglePlay()}
            aria-label={isBuffering ? '缓冲中' : isPlaying ? '暂停播放' : '开始播放'}
            title={isBuffering ? player.statusMessage : isPlaying ? '暂停播放' : '开始播放'}
          >
            {isBuffering ? (
              <Loader2 size={19} className="capsule-spin" />
            ) : isPlaying ? (
              <Pause size={19} fill="currentColor" />
            ) : (
              <Play size={19} fill="currentColor" style={{ marginLeft: 2 }} />
            )}
          </button>

          <div className="capsule-center">
            <div className="capsule-title-row">
              <button
                type="button"
                className="capsule-nav-icon"
                disabled={!hasQueue}
                onClick={() => playerEngine.prev()}
                aria-label="上一首"
                title="上一首"
              >
                <SkipBack size={15} />
              </button>

              <button
                type="button"
                className="capsule-track-btn"
                disabled={!track}
                onClick={() => track && onOpenDetail(track)}
                title={track ? `${track.title} — 打开歌曲播放详情页` : player.statusMessage}
              >
                <span className="capsule-track-title">
                  {track ? track.title : 'MusicArch'}
                </span>
                <span className="capsule-track-artist">
                  {isBuffering
                    ? `· ${player.statusMessage}`
                    : track
                      ? `· ${track.artist || '未知歌手'}`
                      : `· ${player.statusMessage}`}
                </span>
              </button>

              <button
                type="button"
                className="capsule-nav-icon"
                disabled={!hasQueue}
                onClick={() => playerEngine.next()}
                aria-label="下一首"
                title="下一首"
              >
                <SkipForward size={15} />
              </button>
            </div>

            {progressBar}
          </div>

          <div className="capsule-slots">
            <button
              type="button"
              className="capsule-cover-btn"
              disabled={!track}
              onClick={() => track && onOpenDetail(track)}
              aria-label="打开歌曲播放详情页"
              title="打开歌曲播放详情页"
            >
              <CoverImg src={track?.coverUrl} alt={track?.title || '封面'} eager />
            </button>
            <button
              type="button"
              className={`capsule-slot-btn${player.loopMode !== 'list' ? ' is-active' : ''}`}
              onClick={() => playerEngine.cycleLoopMode()}
              aria-label={loopLabel}
              title={loopLabel}
            >
              <LoopIcon size={17} />
            </button>
            <button
              type="button"
              className="capsule-slot-btn"
              disabled={!track}
              onClick={() => track && onOpenDetail(track)}
              aria-label="展开歌曲播放详情页"
              title="展开歌曲播放详情页"
            >
              <Maximize2 size={16} />
            </button>
          </div>
        </div>
      </section>
    </div>
  );
};
