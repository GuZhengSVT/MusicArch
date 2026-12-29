import React, { useEffect, useState } from 'react';
import {
  BarChart3,
  CircleHelp,
  ListMusic,
  ListOrdered,
  LocateFixed,
  Moon,
  Search,
  Settings2,
  Shuffle,
  Sun,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { MetaPayload, PlaylistMeta } from '../types/music';
import { ALL_PLAYLIST_ID } from '../lib/dataLoader';
import { playerEngine } from '../lib/playerEngine';
import { usePlayerState } from '../lib/usePlayer';

const SOURCE_URL = import.meta.env.VITE_SOURCE_URL || 'https://github.com/GuZhengSVT/MusicArch';
const FOLIA_PROJECT_URL = 'https://github.com/chthollyphile/folia-major';

interface CornerToolsHubProps {
  playlists: readonly PlaylistMeta[];
  activePlaylistId: string;
  totalTrackCount: number;
  searchQuery: string;
  meta: MetaPayload;
  daylight: boolean;
  lightsOut: boolean;
  posterTint: boolean;
  tiltEnabled: boolean;
  onSelectPlaylist: (playlistId: string) => void;
  onSearchChange: (q: string) => void;
  onToggleDaylight: () => void;
  onToggleLightsOut: () => void;
  onTogglePosterTint: () => void;
  onToggleTilt: () => void;
  onLocateCurrent: () => void;
  onShufflePlay: () => void;
  onOpenStats: () => void;
  onOpenDrawer: () => void;
}

export const CornerToolsHub: React.FC<CornerToolsHubProps> = ({
  playlists,
  activePlaylistId,
  totalTrackCount,
  searchQuery,
  meta,
  daylight,
  lightsOut,
  posterTint,
  tiltEnabled,
  onSelectPlaylist,
  onSearchChange,
  onToggleDaylight,
  onToggleLightsOut,
  onTogglePosterTint,
  onToggleTilt,
  onLocateCurrent,
  onShufflePlay,
  onOpenStats,
  onOpenDrawer,
}) => {
  const player = usePlayerState();
  const [isOpen, setIsOpen] = useState(false);
  const [showQueue, setShowQueue] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );

  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const effectiveVol = player.muted ? 0 : Math.round(player.volume * 100);

  return (
    <div className={`lattice-tools${isMobile ? ' is-docked-mobile' : ''}`}>
      {isOpen && (
        <div className="lattice-tools-stack">
          <div className="lattice-tools-panel" role="dialog" aria-label="控制与导航中心">
            {/* 6-column quick action bar */}
            <div className="lattice-tools-quick">
              <button
                type="button"
                className="lattice-tools-quick-action"
                disabled={!player.currentTrack}
                onClick={() => {
                  onLocateCurrent();
                  setIsOpen(false);
                }}
                aria-label="定位当前播放"
                title="定位当前播放"
              >
                <LocateFixed size={18} />
              </button>
              <button
                type="button"
                className="lattice-tools-quick-action"
                onClick={onShufflePlay}
                aria-label="随机播放当前歌单"
                title="随机播放当前歌单"
              >
                <Shuffle size={18} />
              </button>
              <button
                type="button"
                className={`lattice-tools-quick-action${showQueue ? ' is-active' : ''}`}
                onClick={() => setShowQueue((v) => !v)}
                aria-label="播放队列"
                title="播放队列"
              >
                <ListOrdered size={18} />
              </button>
              <button
                type="button"
                className="lattice-tools-quick-action"
                onClick={() => {
                  onOpenStats();
                  setIsOpen(false);
                }}
                aria-label="播放统计"
                title="播放统计"
              >
                <BarChart3 size={18} />
              </button>
              <button
                type="button"
                className="lattice-tools-quick-action"
                onClick={() => {
                  onOpenDrawer();
                  setIsOpen(false);
                }}
                aria-label="曲目列表"
                title="曲目列表"
              >
                <ListMusic size={18} />
              </button>
              <button
                type="button"
                className="lattice-tools-quick-action"
                onClick={onToggleDaylight}
                aria-label={daylight ? '切换夜间模式' : '切换日间模式'}
                title={daylight ? '切换夜间模式' : '切换日间模式'}
              >
                {daylight ? <Moon size={18} /> : <Sun size={18} />}
              </button>
            </div>

            {/* Volume slider */}
            <div className="lattice-tools-slider">
              <button
                type="button"
                className="lattice-tools-slider-icon"
                onClick={() => playerEngine.toggleMute()}
                aria-label={player.muted ? '取消静音' : '静音'}
                title={player.muted ? '取消静音' : '静音'}
              >
                {player.muted || player.volume === 0 ? <VolumeX size={17} /> : <Volume2 size={17} />}
              </button>
              <input
                type="range"
                min={0}
                max={100}
                value={effectiveVol}
                aria-label="音量"
                onChange={(e) => playerEngine.setVolume(Number(e.target.value) / 100)}
              />
              <span className="lattice-tools-value">{effectiveVol}%</span>
            </div>

            {/* Search filter */}
            <div className="lattice-tools-section-label">曲目搜索与筛选</div>
            <div className="lattice-tools-search">
              <Search size={15} style={{ opacity: 0.6, flex: 'none' }} />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder="搜索曲名、歌手或专辑..."
                aria-label="搜索曲名、歌手或专辑"
              />
              {searchQuery && (
                <button
                  type="button"
                  className="lattice-tools-search-clear"
                  onClick={() => onSearchChange('')}
                  aria-label="清除搜索"
                >
                  <X size={12} />
                </button>
              )}
            </div>

            {/* Playlist selector */}
            <div className="lattice-tools-section-label">歌单切换</div>
            <div className="lattice-tools-playlists">
              {playlists.map((pl) => (
                <button
                  key={pl.id}
                  type="button"
                  className={`lattice-tools-action${activePlaylistId === pl.id ? ' is-selected' : ''}`}
                  onClick={() => onSelectPlaylist(pl.id)}
                >
                  <span className="lattice-tools-action-left">
                    <span>{pl.name}</span>
                  </span>
                  <span className="lattice-tools-value">{pl.trackCount}</span>
                </button>
              ))}
              <button
                type="button"
                className={`lattice-tools-action${activePlaylistId === ALL_PLAYLIST_ID ? ' is-selected' : ''}`}
                onClick={() => onSelectPlaylist(ALL_PLAYLIST_ID)}
              >
                <span className="lattice-tools-action-left">
                  <span>全部公开曲库</span>
                </span>
                <span className="lattice-tools-value">{totalTrackCount}</span>
              </button>
            </div>

            {/* Secondary pages */}
            <div className="lattice-tools-section-label">视图与外观</div>
            <button
              type="button"
              className="lattice-tools-action"
              onClick={() => {
                onOpenStats();
                setIsOpen(false);
              }}
            >
              <span className="lattice-tools-action-left">
                <BarChart3 size={16} />
                <span>播放统计与排行榜</span>
              </span>
              <span className="lattice-tools-value">{meta.counts.statTrackCount} 首</span>
            </button>

            <button type="button" className="lattice-tools-action" onClick={onTogglePosterTint}>
              <span className="lattice-tools-action-left">
                <span>海报色彩融合</span>
              </span>
              <span className={`lattice-tools-toggle${posterTint ? ' is-on' : ''}`}>
                <span />
              </span>
            </button>

            {!isMobile && (
              <button type="button" className="lattice-tools-action" onClick={onToggleTilt}>
                <span className="lattice-tools-action-left">
                  <span>Bravais -10° 倾斜视角</span>
                </span>
                <span className={`lattice-tools-toggle${tiltEnabled ? ' is-on' : ''}`}>
                  <span />
                </span>
              </button>
            )}

            {/* Lights toggle + Help */}
            <div className="lattice-tools-help-section">
              <button
                type="button"
                className="lattice-tools-lights-toggle"
                onClick={onToggleLightsOut}
                aria-label="切换墙面开灯或熄灯"
              >
                <span className={!lightsOut ? 'is-active' : ''}>开灯</span>
                <span className={lightsOut ? 'is-active' : ''}>熄灯</span>
              </button>

              <button
                type="button"
                className="lattice-tools-help-trigger"
                onClick={() => setShowHelp((v) => !v)}
                aria-label="操作说明"
                aria-expanded={showHelp}
              >
                <CircleHelp size={17} />
              </button>

              {showHelp && (
                <div className="lattice-tools-help">
                  <ul>
                    <li>拖拽画布或滚轮自由平铺浏览曲目墙</li>
                    <li>单击卡片原地 6×6 展开并重排相邻块</li>
                    <li>双击卡片直接播放；点详情或底栏进入播放页</li>
                    <li>播放页内按 P 开关信息音源，按 H 切换纯净舞台</li>
                  </ul>
                </div>
              )}
            </div>

            <div className="lattice-tools-footer">
              <span>快照 {meta.snapshotDate}</span>
              <a className="lattice-tools-attribution-link" href={SOURCE_URL} target="_blank" rel="noopener noreferrer">MusicArch 源码</a>
            </div>

            <div className="lattice-tools-attribution">
              <span>部分代码改编自 Folia · <a className="lattice-tools-attribution-link" href={import.meta.env.BASE_URL + 'LICENSE.txt'} target="_blank" rel="noopener noreferrer">AGPL-3.0</a></span>
              <a
                href={FOLIA_PROJECT_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="lattice-tools-attribution-link"
              >
                {FOLIA_PROJECT_URL}
              </a>
            </div>
          </div>

          {showQueue && (
            <div className="lattice-tools-queue-island" aria-label="播放队列">
              <div className="queue-island-header">
                <span>当前队列 ({player.queue.length})</span>
                <button
                  type="button"
                  className="lattice-tools-search-clear"
                  onClick={() => setShowQueue(false)}
                  aria-label="关闭队列"
                >
                  <X size={12} />
                </button>
              </div>
              <div className="queue-island-list">
                {player.queue.length === 0 ? (
                  <div style={{ padding: '12px 8px', fontSize: 12, opacity: 0.6 }}>队列为空</div>
                ) : (
                  player.queue.slice(0, 50).map((item, idx) => {
                    const isCur = player.currentTrack?.id === item.id;
                    return (
                      <div
                        key={`${item.id}:${idx}`}
                        className={`queue-island-row${isCur ? ' is-current' : ''}`}
                        onClick={() => playerEngine.playTrack(item, player.queue)}
                      >
                        <span style={{ opacity: 0.5, width: 20, fontSize: 11 }}>{idx + 1}</span>
                        <span className="queue-island-text">
                          {item.title} · {item.artist}
                        </span>
                        <button
                          type="button"
                          className="lattice-tools-search-clear"
                          onClick={(e) => {
                            e.stopPropagation();
                            playerEngine.removeFromQueue(idx);
                          }}
                          aria-label="从队列移除"
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>
      )}

      <button
        type="button"
        className="lattice-tools-fab"
        onClick={() => setIsOpen((v) => !v)}
        aria-label={isOpen ? '关闭菜单' : '打开菜单'}
        aria-expanded={isOpen}
        title="歌单、搜索、统计与设置"
      >
        {isOpen ? <X size={20} /> : <Settings2 size={20} />}
      </button>
    </div>
  );
};
