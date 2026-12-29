import type {
  CatalogPayload,
  CatalogTrack,
  MetaPayload,
  MusicArchData,
  PlaylistMeta,
  StatsPayload,
  TrackCumulativeStat,
} from '../types/music';

export const DEFAULT_PLAYLIST_NAME = import.meta.env.VITE_DEFAULT_PLAYLIST?.trim() || '我喜欢的音乐';
export const ALL_PLAYLIST_ID = '__all__';
export const PLACEHOLDER_COVER_URL = `${import.meta.env.BASE_URL}img/placeholder-cover.svg`;

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) {
    throw new Error(`加载数据失败 (${res.status}): ${url}`);
  }
  return res.json() as Promise<T>;
}

let statsLoadPromise: Promise<StatsPayload> | null = null;

export async function loadCoreMusicArchData(): Promise<Pick<MusicArchData, 'meta' | 'catalog'>> {
  const [meta, catalog] = await Promise.all([
    fetchJson<MetaPayload>(`${import.meta.env.BASE_URL}data/meta.json`),
    fetchJson<CatalogPayload>(`${import.meta.env.BASE_URL}data/catalog.json`),
  ]);
  for (const track of catalog.tracks) {
    if (track.source === 'demo') track.coverUrl = import.meta.env.BASE_URL + track.coverUrl;
  }
  return { meta, catalog };
}

export function loadMusicArchStats(forceReload = false): Promise<StatsPayload> {
  if (forceReload || !statsLoadPromise) {
    statsLoadPromise = fetchJson<StatsPayload>(
      `${import.meta.env.BASE_URL}data/stats.json`
    ).catch((err) => {
      statsLoadPromise = null;
      throw err;
    });
  }
  return statsLoadPromise;
}

export async function loadMusicArchData(): Promise<MusicArchData> {
  const [{ meta, catalog }, stats] = await Promise.all([
    loadCoreMusicArchData(),
    loadMusicArchStats(),
  ]);
  return { meta, catalog, stats };
}

export function resolveDefaultPlaylistId(playlists: readonly PlaylistMeta[]): string {
  const liked = playlists.find((p) => p.name.trim() === DEFAULT_PLAYLIST_NAME);
  if (liked) return liked.id;
  const firstLocal = playlists.find((p) => p.kind === 'local');
  if (firstLocal) return firstLocal.id;
  return playlists[0]?.id ?? ALL_PLAYLIST_ID;
}

export function filterTracksByPlaylist(
  tracks: readonly CatalogTrack[],
  playlistId: string
): CatalogTrack[] {
  if (!playlistId || playlistId === ALL_PLAYLIST_ID) {
    return [...tracks];
  }
  return tracks.filter((tr) => tr.playlists.includes(playlistId));
}

export function normalizeTrackLookupKey(title: string, artist: string): string {
  return `${title.trim().toLowerCase()}::${artist.trim().toLowerCase()}`;
}

export function buildTrackStatIndex(stats: StatsPayload): Map<string, TrackCumulativeStat> {
  const index = new Map<string, TrackCumulativeStat>();
  for (const row of stats.leaderboardByPlays) {
    const key = normalizeTrackLookupKey(row.title, row.artist);
    const prev = index.get(key);
    index.set(key, {
      playCount: row.playCount,
      totalListenMs: prev?.totalListenMs ?? 0,
      playRank: row.rank,
      durationRank: prev?.durationRank ?? null,
    });
  }
  for (const row of stats.leaderboardByDuration) {
    const key = normalizeTrackLookupKey(row.title, row.artist);
    const prev = index.get(key);
    index.set(key, {
      playCount: prev?.playCount ?? 0,
      totalListenMs: row.totalListenMs,
      playRank: prev?.playRank ?? null,
      durationRank: row.rank,
    });
  }
  return index;
}

export function formatDurationMs(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  return formatDurationSec(totalSec);
}

export function formatDurationSec(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '00:00';
  const total = Math.floor(sec);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatListenDuration(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) return `${hours} 小时 ${mins} 分`;
  if (mins > 0) return `${mins} 分 ${String(secs).padStart(2, '0')} 秒`;
  return `${secs} 秒`;
}
