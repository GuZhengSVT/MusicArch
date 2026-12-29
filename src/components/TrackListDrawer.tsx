import React from 'react';
import { Info, X } from 'lucide-react';
import type { CatalogTrack } from '../types/music';
import { formatDurationMs } from '../lib/dataLoader';
import { CoverImg } from './CoverImg';

interface TrackListDrawerProps {
  playlistName: string;
  tracks: readonly CatalogTrack[];
  currentTrackId: string | null;
  onPlayTrack: (track: CatalogTrack) => void;
  onOpenDetail: (track: CatalogTrack) => void;
  onClose: () => void;
}

export const TrackListDrawer: React.FC<TrackListDrawerProps> = ({
  playlistName,
  tracks,
  currentTrackId,
  onPlayTrack,
  onOpenDetail,
  onClose,
}) => {
  return (
    <div
      className="drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`${playlistName} 曲目列表`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="drawer-panel">
        <div className="overlay-header" style={{ marginBottom: 4 }}>
          <div>
            <h2 style={{ margin: '0 0 2px', fontSize: 18, fontWeight: 800 }}>{playlistName}</h2>
            <div style={{ fontSize: 12, opacity: 0.65 }}>{tracks.length} 首曲目 · 单击播放</div>
          </div>
          <button
            type="button"
            className="overlay-close-btn"
            onClick={onClose}
            aria-label="关闭曲目列表"
          >
            <X size={18} />
          </button>
        </div>

        <div className="drawer-list">
          {tracks.map((tr, idx) => {
            const isCur = tr.id === currentTrackId;
            return (
              <div
                key={tr.id}
                className={`drawer-row${isCur ? ' is-current' : ''}`}
                role="button"
                tabIndex={0}
                onClick={() => onPlayTrack(tr)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onPlayTrack(tr);
                  }
                }}
              >
                <span style={{ width: 26, fontSize: 11.5, opacity: 0.55, fontVariantNumeric: 'tabular-nums' }}>
                  {String(idx + 1).padStart(2, '0')}
                </span>
                <CoverImg src={tr.coverUrl} alt={tr.title} />
                <div className="drawer-row-main">
                  <strong>{tr.title}</strong>
                  <span>
                    {tr.artist || '未知歌手'} · {formatDurationMs(tr.durationMs)}
                  </span>
                </div>
                <button
                  type="button"
                  className="overlay-close-btn"
                  style={{ width: 30, height: 30 }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenDetail(tr);
                  }}
                  aria-label={`查看 ${tr.title} 详情`}
                  title="详情与音源"
                >
                  <Info size={14} />
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
