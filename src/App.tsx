import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import type { CatalogPayload, CatalogTrack, MetaPayload, StatsPayload } from './types/music';
import {
  ALL_PLAYLIST_ID,
  buildTrackStatIndex,
  filterTracksByPlaylist,
  loadCoreMusicArchData,
  loadMusicArchStats,
  normalizeTrackLookupKey,
  resolveDefaultPlaylistId,
} from './lib/dataLoader';
import { playerEngine } from './lib/playerEngine';
import { useCoverAccent } from './lib/useCoverAccent';
import { usePlayerState } from './lib/usePlayer';
import { BravaisStage } from './components/BravaisStage';
import { FloatingPlayerCapsule } from './components/FloatingPlayerCapsule';
import { CornerToolsHub } from './components/CornerToolsHub';
import { TrackListDrawer } from './components/TrackListDrawer';

const loadSongDetailPage = () =>
  import('./components/player/SongDetailPage').then((m) => ({ default: m.SongDetailPage }));
const loadStatsOverlay = () =>
  import('./components/StatsOverlay').then((m) => ({ default: m.StatsOverlay }));

const LazySongDetailPage = React.lazy(loadSongDetailPage);
const LazyStatsOverlay = React.lazy(loadStatsOverlay);

function prefetchSongDetailPage(): void {
  void loadSongDetailPage();
}

interface CoreMusicArchData {
  meta: MetaPayload;
  catalog: CatalogPayload;
}

type DetailViewState =
  | { mode: 'closed' }
  | { mode: 'following' }
  | { mode: 'inspecting'; track: CatalogTrack };

export const App: React.FC = () => {
  const [data, setData] = useState<CoreMusicArchData | null>(null);
  const [stats, setStats] = useState<StatsPayload | null>(null);
  const [statsError, setStatsError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activePlaylistId, setActivePlaylistId] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState('');

  const [daylight, setDaylight] = useState(false);
  const [lightsOut, setLightsOut] = useState(false);
  const [posterTint, setPosterTint] = useState(import.meta.env.MODE === 'library');
  const [tiltEnabled, setTiltEnabled] = useState(true);

  const [detailView, setDetailView] = useState<DetailViewState>({ mode: 'closed' });
  const [showStats, setShowStats] = useState(() =>
    typeof window !== 'undefined' ? window.location.hash === '#stats' : false
  );
  const [showDrawer, setShowDrawer] = useState(false);
  const [locateRequest, setLocateRequest] = useState<{ trackId: string; seq: number } | null>(null);

  const player = usePlayerState();
  const coverAccent = useCoverAccent(player.currentTrack?.coverUrl);

  const ensureStatsLoaded = useCallback((forceReload = false) => {
    setStatsError(null);
    void loadMusicArchStats(forceReload)
      .then((loadedStats) => {
        setStats(loadedStats);
      })
      .catch((err) => {
        setStatsError(err instanceof Error ? err.message : '加载统计数据失败');
      });
  }, []);

  // Load critical-path catalog + meta first so the poster wall paints immediately
  useEffect(() => {
    let cancelled = false;
    loadCoreMusicArchData()
      .then((loaded) => {
        if (cancelled) return;
        setData(loaded);
        const defId = resolveDefaultPlaylistId(loaded.catalog.playlists);
        setActivePlaylistId(defId);
        const defTracks = filterTracksByPlaylist(loaded.catalog.tracks, defId);
        playerEngine.setQueue(defTracks);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : '加载曲库数据失败');
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Load stats.json on demand immediately when stats/detail is open, otherwise after first paint idle
  useEffect(() => {
    if (!data || stats) return;
    if (showStats || detailView.mode !== 'closed') {
      ensureStatsLoaded();
      return;
    }

    type IdleWindow = Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    const win = window as IdleWindow;
    if (typeof win.requestIdleCallback === 'function') {
      const idleId = win.requestIdleCallback(() => ensureStatsLoaded(), { timeout: 1500 });
      return () => {
        win.cancelIdleCallback?.(idleId);
      };
    }
    const timer = window.setTimeout(() => ensureStatsLoaded(), 600);
    return () => window.clearTimeout(timer);
  }, [data, stats, showStats, detailView.mode, ensureStatsLoaded]);

  // Silently warm up SongDetailPage chunk once a track starts playing
  useEffect(() => {
    if (player.currentTrack) {
      prefetchSongDetailPage();
    }
  }, [player.currentTrack]);

  // Sync daylight class onto document root for portal/global overlays
  useEffect(() => {
    document.documentElement.classList.toggle('is-daylight', daylight);
  }, [daylight]);

  useEffect(() => {
    if (!coverAccent) return;

    const { style } = document.documentElement;
    style.setProperty('--cover-accent', coverAccent);
    return () => {
      style.removeProperty('--cover-accent');
    };
  }, [coverAccent]);

  // Support #stats URL hash navigation
  useEffect(() => {
    const onHash = () => {
      setShowStats(window.location.hash === '#stats');
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const statIndex = useMemo(
    () => (stats ? buildTrackStatIndex(stats) : new Map()),
    [stats]
  );

  const activePlaylistName = useMemo(() => {
    if (!data) return '音乐档案';
    if (activePlaylistId === ALL_PLAYLIST_ID) return '全部公开曲库';
    return (
      data.catalog.playlists.find((p) => p.id === activePlaylistId)?.name ?? '音乐档案'
    );
  }, [data, activePlaylistId]);

  const playlistTracks = useMemo(() => {
    if (!data) return [];
    return filterTracksByPlaylist(data.catalog.tracks, activePlaylistId);
  }, [data, activePlaylistId]);

  const visibleTracks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return playlistTracks;
    return playlistTracks.filter((tr) =>
      `${tr.title} ${tr.artist} ${tr.album}`.toLowerCase().includes(q)
    );
  }, [playlistTracks, searchQuery]);

  const handlePlayTrack = useCallback(
    (track: CatalogTrack) => {
      const qTracks = visibleTracks.some((t) => t.id === track.id)
        ? visibleTracks
        : data?.catalog.tracks ?? [track];
      playerEngine.playTrack(track, qTracks);
    },
    [visibleTracks, data]
  );

  const handlePlayToggle = useCallback(
    (track: CatalogTrack) => {
      if (player.currentTrack?.id === track.id) {
        playerEngine.togglePlay();
      } else {
        handlePlayTrack(track);
      }
    },
    [player.currentTrack?.id, handlePlayTrack]
  );

  const handlePlayAll = useCallback(() => {
    if (visibleTracks.length === 0) return;
    playerEngine.playTrack(visibleTracks[0], visibleTracks);
  }, [visibleTracks]);

  const handleShuffleAll = useCallback(() => {
    if (visibleTracks.length === 0) return;
    const pool = [...visibleTracks];
    for (let i = pool.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    playerEngine.playTrack(pool[0], pool);
  }, [visibleTracks]);

  const handleOpenStats = useCallback(() => {
    void loadStatsOverlay();
    if (!stats) {
      ensureStatsLoaded();
    }
    setShowStats(true);
    if (window.location.hash !== '#stats') {
      window.history.replaceState(null, '', '#stats');
    }
  }, [stats, ensureStatsLoaded]);

  const handleCloseStats = useCallback(() => {
    setShowStats(false);
    if (window.location.hash === '#stats') {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  }, []);

  const handleLocateTrack = useCallback((track: CatalogTrack) => {
    setLocateRequest((prev) => ({
      trackId: track.id,
      seq: (prev?.seq ?? 0) + 1,
    }));
  }, []);

  const handleLocateCurrent = useCallback(() => {
    if (!player.currentTrack) return;
    handleLocateTrack(player.currentTrack);
  }, [player.currentTrack, handleLocateTrack]);

  const handleOpenDetail = useCallback(
    (track: CatalogTrack) => {
      prefetchSongDetailPage();
      if (!stats) {
        ensureStatsLoaded();
      }
      if (player.currentTrack?.id === track.id) {
        setDetailView({ mode: 'following' });
      } else {
        setDetailView({ mode: 'inspecting', track });
      }
    },
    [player.currentTrack?.id, stats, ensureStatsLoaded]
  );

  const handleFollowCurrentTrack = useCallback(() => {
    setDetailView({ mode: 'following' });
  }, []);

  const handleCloseDetail = useCallback(() => {
    setDetailView({ mode: 'closed' });
  }, []);

  if (error) {
    return (
      <div className="bravais-empty-wall" style={{ background: '#070707', color: '#f7f4ee' }}>
        <div className="bravais-empty-wall-card">
          <h3>数据加载失败</h3>
          <p>{error}</p>
          <button
            type="button"
            className="detail-btn is-primary"
            onClick={() => window.location.reload()}
          >
            重新加载
          </button>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div
        className="lattice-root"
        style={{ display: 'grid', placeItems: 'center', fontSize: 14, opacity: 0.7 }}
      >
        正在载入 MusicArch 个人曲库...
      </div>
    );
  }

  const activeDetailTrack: CatalogTrack | null =
    detailView.mode === 'following'
      ? player.currentTrack
      : detailView.mode === 'inspecting'
        ? detailView.track
        : null;

  const isPreviewingOther =
    detailView.mode === 'inspecting' &&
    Boolean(player.currentTrack && player.currentTrack.id !== detailView.track.id);

  const detailStat = activeDetailTrack
    ? statIndex.get(normalizeTrackLookupKey(activeDetailTrack.title, activeDetailTrack.artist)) ?? null
    : null;

  const detailLoadingFallback = (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 82,
        display: 'grid',
        placeItems: 'center',
        background: 'var(--bg-color)',
        color: 'var(--text-secondary)',
        fontSize: 14,
        letterSpacing: '0.02em',
      }}
    >
      正在展开播放详情...
    </div>
  );

  const statsLoadingFallback = (
    <div className="overlay-backdrop" role="dialog" aria-modal="true" aria-label="听歌统计加载中" onClick={handleCloseStats}>
      <div
        className="overlay-modal"
        style={{ maxWidth: 420, padding: '28px 24px', textAlign: 'center' }}
        onClick={(e) => e.stopPropagation()}
      >
        <p style={{ margin: 0, fontSize: 14, color: 'var(--text-secondary)' }}>
          {statsError ? `统计数据加载失败：${statsError}` : '正在加载听歌统计...'}
        </p>
        {statsError && (
          <div style={{ marginTop: 16, display: 'flex', justifyContent: 'center', gap: 10 }}>
            <button
              type="button"
              className="detail-btn is-primary"
              onClick={() => ensureStatsLoaded(true)}
            >
              重试
            </button>
            <button type="button" className="detail-btn" onClick={handleCloseStats}>
              关闭
            </button>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <>
      <BravaisStage
        playlistId={activePlaylistId}
        playlistName={activePlaylistName}
        tracks={visibleTracks}
        searchQuery={searchQuery}
        currentTrack={player.currentTrack}
        isPlaying={player.status === 'playing'}
        daylight={daylight}
        lightsOut={lightsOut}
        posterTint={posterTint}
        tiltEnabled={tiltEnabled}
        locateRequest={locateRequest}
        onPlayTrack={handlePlayTrack}
        onPlayToggle={handlePlayToggle}
        onPlayAll={handlePlayAll}
        onShuffleAll={handleShuffleAll}
        onOpenDetail={handleOpenDetail}
        onPlayNext={(tr) => playerEngine.playNextInQueue(tr)}
        onOpenDrawer={() => setShowDrawer(true)}
        onClearSearch={() => setSearchQuery('')}
      />

      {!activeDetailTrack && (
        <>
          <FloatingPlayerCapsule
            onOpenDetail={handleOpenDetail}
            onPrefetchDetail={prefetchSongDetailPage}
          />

          <CornerToolsHub
            playlists={data.catalog.playlists}
            activePlaylistId={activePlaylistId}
            totalTrackCount={data.catalog.tracks.length}
            searchQuery={searchQuery}
            meta={data.meta}
            daylight={daylight}
            lightsOut={lightsOut}
            posterTint={posterTint}
            tiltEnabled={tiltEnabled}
            onSelectPlaylist={(pid) => {
              setActivePlaylistId(pid);
              setSearchQuery('');
            }}
            onSearchChange={setSearchQuery}
            onToggleDaylight={() => setDaylight((v) => !v)}
            onToggleLightsOut={() => setLightsOut((v) => !v)}
            onTogglePosterTint={() => setPosterTint((v) => !v)}
            onToggleTilt={() => setTiltEnabled((v) => !v)}
            onLocateCurrent={handleLocateCurrent}
            onShufflePlay={handleShuffleAll}
            onOpenStats={handleOpenStats}
            onOpenDrawer={() => setShowDrawer(true)}
          />
        </>
      )}

      {activeDetailTrack && (
        <Suspense fallback={detailLoadingFallback}>
          <LazySongDetailPage
            track={activeDetailTrack}
            isPreviewingOther={isPreviewingOther}
            playlists={data.catalog.playlists}
            trackStat={detailStat}
            daylight={daylight}
            onToggleDaylight={() => setDaylight((v) => !v)}
            onPlayTrack={handlePlayTrack}
            onFollowCurrentTrack={handleFollowCurrentTrack}
            onSelectPlaylist={(pid) => {
              setActivePlaylistId(pid);
              setSearchQuery('');
            }}
            onLocateOnWall={(tr) => {
              if (
                activePlaylistId !== ALL_PLAYLIST_ID &&
                !tr.playlists.includes(activePlaylistId)
              ) {
                setActivePlaylistId(tr.playlists[0] ?? ALL_PLAYLIST_ID);
                setSearchQuery('');
              }
              handleLocateTrack(tr);
            }}
            onClose={handleCloseDetail}
          />
        </Suspense>
      )}

      {showStats &&
        (stats ? (
          <Suspense fallback={statsLoadingFallback}>
            <LazyStatsOverlay
              stats={stats}
              tracks={data.catalog.tracks}
              onPlayTrack={handlePlayTrack}
              onClose={handleCloseStats}
            />
          </Suspense>
        ) : (
          statsLoadingFallback
        ))}

      {showDrawer && (
        <TrackListDrawer
          playlistName={activePlaylistName}
          tracks={visibleTracks}
          currentTrackId={player.currentTrack?.id ?? null}
          onPlayTrack={handlePlayTrack}
          onOpenDetail={(tr) => {
            setShowDrawer(false);
            handleOpenDetail(tr);
          }}
          onClose={() => setShowDrawer(false)}
        />
      )}
    </>
  );
};
