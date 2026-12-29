import React, { useMemo, useState } from 'react';
import { Play, Search, X } from 'lucide-react';
import type { CatalogTrack, StatsPayload } from '../types/music';
import { formatListenDuration, normalizeTrackLookupKey } from '../lib/dataLoader';

interface StatsOverlayProps {
  stats: StatsPayload;
  tracks: readonly CatalogTrack[];
  onPlayTrack: (track: CatalogTrack) => void;
  onClose: () => void;
}

export const StatsOverlay: React.FC<StatsOverlayProps> = ({
  stats,
  tracks,
  onPlayTrack,
  onClose,
}) => {
  const [granularity, setGranularity] = useState<'daily' | 'monthly'>('daily');
  const [metric, setMetric] = useState<'listenMs' | 'plays'>('listenMs');
  const [lbTab, setLbTab] = useState<'duration' | 'plays'>('duration');
  const [lbSearch, setLbSearch] = useState('');
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const trackByTitleArtist = useMemo(() => {
    const map = new Map<string, CatalogTrack>();
    for (const t of tracks) {
      map.set(normalizeTrackLookupKey(t.title, t.artist), t);
    }
    return map;
  }, [tracks]);

  const series = useMemo(() => {
    if (granularity === 'daily') {
      return stats.daily.map((d) => ({
        label: d.date,
        shortLabel: d.date.slice(5),
        plays: d.plays,
        listenMs: d.listenMs,
      }));
    }
    return stats.monthly.map((m) => ({
      label: `${m.month} (${m.activeDays} 天)`,
      shortLabel: m.month,
      plays: m.plays,
      listenMs: m.listenMs,
    }));
  }, [granularity, stats.daily, stats.monthly]);

  const maxVal = useMemo(() => {
    let mx = 1;
    for (const pt of series) {
      const val = metric === 'listenMs' ? pt.listenMs : pt.plays;
      if (val > mx) mx = val;
    }
    return mx;
  }, [series, metric]);

  const activePoint =
    hoveredIdx !== null && series[hoveredIdx]
      ? series[hoveredIdx]
      : series[series.length - 1] ?? null;

  const filteredLeaderboard = useMemo(() => {
    const q = lbSearch.trim().toLowerCase();
    if (lbTab === 'duration') {
      return stats.leaderboardByDuration
        .filter((row) => !q || `${row.title} ${row.artist}`.toLowerCase().includes(q))
        .slice(0, 60);
    }
    return stats.leaderboardByPlays
      .filter((row) => !q || `${row.title} ${row.artist}`.toLowerCase().includes(q))
      .slice(0, 60);
  }, [lbTab, lbSearch, stats.leaderboardByDuration, stats.leaderboardByPlays]);

  const chartW = 860;
  const chartH = 200;
  const barGap = series.length > 20 ? 3 : 12;
  const barW = Math.max(4, (chartW - 24 - barGap * Math.max(0, series.length - 1)) / Math.max(1, series.length));

  return (
    <div
      className="overlay-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="个人听歌统计"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="overlay-modal is-wide">
        <div className="overlay-header">
          <div>
            <h2 style={{ margin: '0 0 4px', fontSize: 22, fontWeight: 850 }}>{tracks[0]?.source === 'demo' ? '听歌统计 · 模拟数据' : '个人听歌统计档案'}</h2>
            <div style={{ fontSize: 12.5, opacity: 0.7 }}>
              快照 {stats.snapshotDate} · {stats.daily.length
                ? `${stats.bucketSummary.startDate} 至 ${stats.bucketSummary.endDate}` : '未提供按日统计'}
            </div>
          </div>
          <button
            type="button"
            className="overlay-close-btn"
            onClick={onClose}
            aria-label="关闭统计页面"
          >
            <X size={18} />
          </button>
        </div>

        <div className="stats-note">
          <strong>数据口径说明：</strong>
          “累计单曲统计”（共 {stats.cumulativeSummary.trackCount} 首曲目 /{' '}
          {stats.cumulativeSummary.totalPlays} 次播放）与“按日分桶统计”（{stats.bucketSummary.activeDays}{' '}
          个活跃日 / {stats.bucketSummary.totalPlays} 次播放）来自 NeriPlayer 两组独立同步结构，展示时严格区分，不做累加。
        </div>

        <div className="stats-kpi-grid">
          <div className="stats-kpi-card">
            <div className="stats-kpi-label">累计记录曲目</div>
            <div className="stats-kpi-val">{stats.cumulativeSummary.trackCount} 首</div>
            <div className="stats-kpi-sub">累计单曲总表</div>
          </div>
          <div className="stats-kpi-card">
            <div className="stats-kpi-label">累计播放次数</div>
            <div className="stats-kpi-val">{stats.cumulativeSummary.totalPlays} 次</div>
            <div className="stats-kpi-sub">累计单曲统计口径</div>
          </div>
          <div className="stats-kpi-card">
            <div className="stats-kpi-label">累计收听时长</div>
            <div className="stats-kpi-val">
              {formatListenDuration(stats.cumulativeSummary.totalListenMs)}
            </div>
            <div className="stats-kpi-sub">分桶总计 {formatListenDuration(stats.bucketSummary.totalListenMs)}</div>
          </div>
          <div className="stats-kpi-card">
            <div className="stats-kpi-label">日分桶活跃天数</div>
            <div className="stats-kpi-val">{stats.bucketSummary.activeDays} 天</div>
            <div className="stats-kpi-sub">覆盖 {stats.monthly.length} 个自然月</div>
          </div>
        </div>

        <div className="stats-toolbar">
          <div className="stats-seg" role="group" aria-label="时间粒度">
            <button
              type="button"
              className={granularity === 'daily' ? 'is-active' : ''}
              onClick={() => {
                setGranularity('daily');
                setHoveredIdx(null);
              }}
            >
              按日趋势 ({stats.daily.length})
            </button>
            <button
              type="button"
              className={granularity === 'monthly' ? 'is-active' : ''}
              onClick={() => {
                setGranularity('monthly');
                setHoveredIdx(null);
              }}
            >
              按月汇总 ({stats.monthly.length})
            </button>
          </div>

          <div className="stats-seg" role="group" aria-label="统计指标">
            <button
              type="button"
              className={metric === 'listenMs' ? 'is-active' : ''}
              onClick={() => setMetric('listenMs')}
            >
              收听时长
            </button>
            <button
              type="button"
              className={metric === 'plays' ? 'is-active' : ''}
              onClick={() => setMetric('plays')}
            >
              播放次数
            </button>
          </div>
        </div>

        <div className="stats-chart-wrap">
          <svg
            className="stats-chart-svg"
            viewBox={`0 0 ${chartW} ${chartH}`}
            preserveAspectRatio="none"
            role="img"
            aria-label="听歌趋势柱状图"
          >
            {series.map((pt, idx) => {
              const val = metric === 'listenMs' ? pt.listenMs : pt.plays;
              const h = Math.max(3, (val / maxVal) * (chartH - 24));
              const x = 12 + idx * (barW + barGap);
              const y = chartH - 12 - h;
              const active = hoveredIdx === idx;
              return (
                <rect
                  key={pt.label}
                  x={x}
                  y={y}
                  width={barW}
                  height={h}
                  rx={Math.min(4, barW / 2)}
                  fill="var(--text-accent)"
                  opacity={hoveredIdx === null || active ? 0.92 : 0.35}
                  style={{ cursor: 'pointer', transition: 'opacity 120ms ease' }}
                  onMouseEnter={() => setHoveredIdx(idx)}
                  onClick={() => setHoveredIdx(idx)}
                />
              );
            })}
          </svg>
          {activePoint && (
            <div className="stats-chart-tooltip">
              <span>日期：{activePoint.label}</span>
              <span>
                播放 {activePoint.plays} 次 · 时长 {formatListenDuration(activePoint.listenMs)}
              </span>
            </div>
          )}
        </div>

        <div className="stats-toolbar">
          <div className="stats-seg" role="group" aria-label="排行榜排序方式">
            <button
              type="button"
              className={lbTab === 'duration' ? 'is-active' : ''}
              onClick={() => setLbTab('duration')}
            >
              按收听时长排行
            </button>
            <button
              type="button"
              className={lbTab === 'plays' ? 'is-active' : ''}
              onClick={() => setLbTab('plays')}
            >
              按播放次数排行
            </button>
          </div>

          <div className="lattice-tools-search" style={{ width: 'min(260px, 100%)' }}>
            <Search size={14} style={{ opacity: 0.6 }} />
            <input
              type="search"
              value={lbSearch}
              onChange={(e) => setLbSearch(e.target.value)}
              placeholder="筛选排行榜曲目..."
              aria-label="筛选排行榜曲目"
            />
          </div>
        </div>

        <div className="stats-lb-list">
          {filteredLeaderboard.map((row) => {
            const matched = trackByTitleArtist.get(normalizeTrackLookupKey(row.title, row.artist));
            const metricText =
              'totalListenMs' in row
                ? formatListenDuration(row.totalListenMs)
                : `${row.playCount} 次`;
            return (
              <div key={`${lbTab}:${row.rank}:${row.title}`} className="stats-lb-row">
                <span className="stats-lb-rank">#{row.rank}</span>
                <div className="stats-lb-main">
                  <div className="stats-lb-title">{row.title}</div>
                  <div className="stats-lb-artist">{row.artist || '未知歌手'}</div>
                </div>
                <span className="stats-lb-metric">{metricText}</span>
                {matched && (
                  <button
                    type="button"
                    className="overlay-close-btn"
                    style={{ width: 32, height: 32 }}
                    onClick={() => {
                      onPlayTrack(matched);
                      onClose();
                    }}
                    aria-label={`播放 ${row.title}`}
                    title={`播放 ${row.title}`}
                  >
                    <Play size={14} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
