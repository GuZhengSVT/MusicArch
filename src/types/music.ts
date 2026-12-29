export type TrackSource = 'demo' | 'netease' | 'bilibili';

export type PlaybackMode = 'netease' | 'bilibili_fallback' | 'bilibili' | 'unavailable';

export interface BiliNativeInfo {
  bvid: string;
  aid: number;
  cid: number;
  page: number;
  part: string;
  durationSec: number;
  uploader: string;
  embedVerified: boolean;
}

export interface BiliFallbackCandidate {
  bvid: string;
  aid: number;
  cid: number;
  page: number;
  part: string;
  title: string;
  durationSec: number;
  uploader: string;
  score: number;
  isMv: boolean;
}

export interface PlaylistMeta {
  id: string;
  name: string;
  kind: 'local' | 'favorite';
  source: string;
  trackCount: number;
}

export interface CatalogTrack {
  id: string;
  source: TrackSource;
  sourceId: string;
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  coverUrl: string;
  playlists: string[];
  neteaseStatus: string;
  playbackMode: PlaybackMode;
  bilibili: BiliNativeInfo | null;
  fallbacks: BiliFallbackCandidate[];
}

export interface MetaPayload {
  snapshotDate: string;
  counts: {
    trackCount: number;
    playlistCount: number;
    neteaseDirectCount: number;
    biliFallbackCount: number;
    bilibiliDirectCount: number;
    unavailableCount: number;
    statTrackCount: number;
    activeDays: number;
  };
}

export interface CatalogPayload {
  snapshotDate: string;
  playlists: PlaylistMeta[];
  tracks: CatalogTrack[];
}

export interface DailyStat {
  date: string;
  plays: number;
  listenMs: number;
}

export interface MonthlyStat {
  month: string;
  plays: number;
  listenMs: number;
  activeDays: number;
}

export interface LeaderboardPlayItem {
  rank: number;
  title: string;
  artist: string;
  playCount: number;
}

export interface LeaderboardDurationItem {
  rank: number;
  title: string;
  artist: string;
  totalListenMs: number;
}

export interface StatsPayload {
  snapshotDate: string;
  cumulativeSummary: {
    trackCount: number;
    totalPlays: number;
    totalListenMs: number;
  };
  bucketSummary: {
    activeDays: number;
    startDate: string;
    endDate: string;
    totalPlays: number;
    totalListenMs: number;
  };
  daily: DailyStat[];
  monthly: MonthlyStat[];
  leaderboardByPlays: LeaderboardPlayItem[];
  leaderboardByDuration: LeaderboardDurationItem[];
}

export interface MusicArchData {
  meta: MetaPayload;
  catalog: CatalogPayload;
  stats: StatsPayload;
}

export interface TrackCumulativeStat {
  playCount: number;
  totalListenMs: number;
  playRank: number | null;
  durationRank: number | null;
}

export type PlaybackRoute =
  | 'none'
  | 'netease_audio'
  | 'bilibili_audio'
  | 'unavailable';

export type ServiceRouteKind = 'direct' | 'cf' | 'custom' | 'none';

export type EndpointPreference = 'auto' | 'direct' | 'cf';

export type BiliAudioQuality = 'high' | 'balanced';

export type LoopMode = 'list' | 'one' | 'shuffle';

export type PlayerStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'error';

export interface PlayerStateSnapshot {
  currentTrack: CatalogTrack | null;
  queue: CatalogTrack[];
  queueIndex: number;
  route: PlaybackRoute;
  status: PlayerStatus;
  buffering: boolean;
  statusMessage: string;
  loopMode: LoopMode;
  volume: number;
  muted: boolean;
  biliCandidates: BiliFallbackCandidate[];
  biliCandidateIndex: number;
  resolvingDynamic: boolean;
  serviceUrl: string;
  serviceRoute: ServiceRouteKind;
  endpointPreference: EndpointPreference;
  hasDualEndpoints: boolean;
  biliQuality: BiliAudioQuality;
  durationSec: number;
}

export interface PlayerTimeSnapshot {
  currentTimeSec: number;
  durationSec: number;
}
