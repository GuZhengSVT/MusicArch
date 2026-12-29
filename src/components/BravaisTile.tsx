import React, { memo, useEffect, useRef } from 'react';
import { Info, ListPlus, Pause, Play, X } from 'lucide-react';
import type { CatalogTrack } from '../types/music';
import type { WallSlot } from '../wall/wallSlots';
import { BRAVAIS_METRICS } from '../wall/wallSlots';
import { WALL_REFLOW_CONTROLS_REVEAL } from '../wall/wallReflowMotion';
import { formatDurationMs } from '../lib/dataLoader';
import { useCoverAccent } from '../lib/useCoverAccent';
import { CoverImg } from './CoverImg';

const DOUBLE_CLICK_DELAY_MS = 300;

export interface BravaisTileProps {
  slot: WallSlot;
  track: CatalogTrack;
  trackNumber: number;
  expanded: boolean;
  isCurrent: boolean;
  isPlaying: boolean;
  isFocused: boolean;
  inReflowBlock: boolean;
  reflowDurationMs: number;
  reflowEaseCss: string;
  onActivate: (slot: WallSlot, track: CatalogTrack) => void;
  onPlayToggle: (track: CatalogTrack) => void;
  onOpenDetail: (track: CatalogTrack) => void;
  onPlayNext: (track: CatalogTrack) => void;
  onCollapse: () => void;
}

const BravaisTileInner: React.FC<BravaisTileProps> = ({
  slot,
  track,
  trackNumber,
  expanded,
  isCurrent,
  isPlaying,
  isFocused,
  inReflowBlock,
  reflowDurationMs,
  reflowEaseCss,
  onActivate,
  onPlayToggle,
  onOpenDetail,
  onPlayNext,
  onCollapse,
}) => {
  const clickTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(clickTimer.current), [track.id]);
  const coverAccent = useCoverAccent(expanded && !isCurrent ? track.coverUrl : undefined);

  const isUnavailable = track.source !== 'demo' && track.playbackMode === 'unavailable';
  const popX = ((slot.width + BRAVAIS_METRICS.gap * 2) / Math.max(slot.width, 1)).toFixed(4);
  const popY = ((slot.height + BRAVAIS_METRICS.gap * 2) / Math.max(slot.height, 1)).toFixed(4);

  const style: React.CSSProperties = {
    transform: `translate3d(${slot.x}px, ${slot.y}px, 0)`,
    width: slot.width,
    height: slot.height,
    '--bravais-pop-x': popX,
    '--bravais-pop-y': popY,
    ...(coverAccent ? { '--cover-accent': coverAccent } : {}),
    ...(inReflowBlock
      ? {
          '--bravais-reflow-duration': `${reflowDurationMs}ms`,
          '--bravais-reflow-ease': reflowEaseCss,
        }
      : {}),
    ...(expanded
      ? {
          '--bravais-focus-reveal-delay': `${WALL_REFLOW_CONTROLS_REVEAL.delayMs}ms`,
          '--bravais-focus-reveal-duration': `${WALL_REFLOW_CONTROLS_REVEAL.durationMs}ms`,
          '--bravais-focus-reveal-rise': `${WALL_REFLOW_CONTROLS_REVEAL.risePx}px`,
        }
      : {}),
  } as React.CSSProperties;

  return (
    <div
      className={`bravais-tile${inReflowBlock ? ' is-reflowing' : ''}${expanded ? ' is-expanded' : ''}${isFocused ? ' is-focused' : ''}`}
      style={style}
      data-bravais-slot={slot.key}
      data-track-id={track.id}
      data-bravais-expanded={expanded ? 'true' : undefined}
      data-bravais-current={isCurrent ? 'true' : undefined}
    >
      <article
        className={`lattice-poster bravais-tile-face${expanded ? ' is-expanded' : ''}${isFocused ? ' is-focused' : ''}${isCurrent ? ' is-current' : ''}${isUnavailable ? ' is-unavailable' : ''}`}
        role={expanded ? 'group' : 'button'}
        aria-label={`${track.title} · ${track.artist || '未知歌手'}`}
        aria-expanded={expanded}
        tabIndex={-1}
        onClick={(e) => {
          if ((e.target as Element).closest('button')) return;
          window.clearTimeout(clickTimer.current);
          if (e.detail === 0 || (e.nativeEvent instanceof PointerEvent && e.nativeEvent.pointerType === 'touch')) {
            onActivate(slot, track);
          } else if (e.detail === 1) {
            // Keep the cover in place until the browser can dispatch a double-click.
            clickTimer.current = window.setTimeout(() => onActivate(slot, track), DOUBLE_CLICK_DELAY_MS);
          }
        }}
        onDoubleClick={(e) => {
          if ((e.target as Element).closest('button')) return;
          window.clearTimeout(clickTimer.current);
          onPlayToggle(track);
        }}
      >
        <CoverImg src={track.coverUrl} alt={`${track.title} 封面`} className="lattice-poster-img" eager={expanded} />
        <span className="lattice-poster-shade" />
        <span className="lattice-poster-lights-out" />
        <span className="lattice-poster-tint" />

        <span className={`lattice-poster-badge is-index${isCurrent ? ' is-current' : ''}`}>
          {String(trackNumber).padStart(2, '0')}
        </span>

        {expanded ? (
          <div className="lattice-poster-copy bravais-focus-copy">
            <strong>{track.title}</strong>
            <small>{track.artist || '未知歌手'}</small>
            <div className="bravais-focus-meta">
              {track.album && (
                <>
                  <span>{track.album}</span>
                  <i>·</i>
                </>
              )}
              <span>{formatDurationMs(track.durationMs)}</span>
            </div>
            <div className="bravais-focus-actions">
              <button
                type="button"
                className="bravais-chrome-button is-primary is-icon"
                onClick={() => onPlayToggle(track)}
                aria-label={isCurrent && isPlaying ? '暂停播放' : '立即播放'}
                title={isCurrent && isPlaying ? '暂停播放' : '立即播放'}
              >
                {isCurrent && isPlaying ? (
                  <Pause size={20} fill="currentColor" />
                ) : (
                  <Play size={20} fill="currentColor" style={{ marginLeft: 2 }} />
                )}
              </button>
              <button
                type="button"
                className="bravais-chrome-button"
                data-action="open-detail"
                onClick={() => onOpenDetail(track)}
              >
                <Info size={18} />
                <span>详情</span>
              </button>
              <button
                type="button"
                className="bravais-chrome-button"
                onClick={() => onPlayNext(track)}
              >
                <ListPlus size={18} />
                <span>下一首</span>
              </button>
              <button
                type="button"
                className="bravais-chrome-button is-icon"
                onClick={onCollapse}
                aria-label="收起卡片"
                title="收起卡片"
              >
                <X size={18} />
              </button>
            </div>
          </div>
        ) : (
          <div className="lattice-poster-copy">
            <strong>{track.title}</strong>
            <small>{track.artist || '未知歌手'}</small>
          </div>
        )}
      </article>
    </div>
  );
};

export const BravaisTile = memo(BravaisTileInner);
