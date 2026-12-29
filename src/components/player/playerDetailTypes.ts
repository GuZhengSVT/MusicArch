import type { BiliFallbackCandidate, CatalogTrack, PlaybackRoute } from '../../types/music';

export type BackdropMode = 'half-pane' | 'full-overlay' | 'minimal';

export type CoverFrameMode = 'square' | 'portrait';

export type AudioRailMode = 'bars' | 'line' | 'off';

export type SecondaryPanelTab = 'info' | 'queue' | 'controls';

export interface CoverPalette {
  /** Primary vibrant cover accent (e.g. `rgb(r g b)`). */
  accent: string;
  /** Secondary contrasting/harmonic swatch from the cover. */
  secondary: string;
  /** Deep tinted ambient tone derived from the cover. */
  ambient: string;
  /** Raw RGB tuple of the primary accent for canvas / alpha math. */
  rgb: readonly [number, number, number];
}

export const ROUTE_SHORT_LABEL: Record<PlaybackRoute, string> = {
  netease_audio: '网易云直连',
  bilibili_audio: 'Bilibili 纯音频',
  unavailable: '暂不可播',
  none: '未播放',
};

export const ROUTE_FULL_LABEL: Record<PlaybackRoute, string> = {
  netease_audio: '网易云外链直连 (<audio>)',
  bilibili_audio: 'Bilibili 纯音频流',
  unavailable: '暂不可播放',
  none: '未开始播放',
};

export const NETEASE_STATUS_SHORT: Record<string, { label: string; tone: 'ok' | 'warn' | 'err' | 'muted' }> = {
  playable: { label: '公开可播', tone: 'ok' },
  vip: { label: 'VIP 受限 · B站替补', tone: 'warn' },
  trial: { label: '仅试听 · B站替补', tone: 'warn' },
  unavailable: { label: '无公开音源', tone: 'err' },
  geo_uncertain: { label: '直连待确认', tone: 'muted' },
};

export function getNeteaseStatusMeta(status: string): { label: string; tone: 'ok' | 'warn' | 'err' | 'muted' } {
  if (!status) return { label: '非网易云曲目', tone: 'muted' };
  return NETEASE_STATUS_SHORT[status] ?? { label: status, tone: 'muted' };
}

export function getTrackExternalUrl(
  track: CatalogTrack,
  activeCandidate?: BiliFallbackCandidate | null
): string {
  if (track.source === 'demo') return '';
  if (track.source === 'bilibili' && activeCandidate) {
    const pageSuffix = activeCandidate.page > 1 ? `?p=${activeCandidate.page}` : '';
    return `https://www.bilibili.com/video/${activeCandidate.bvid}${pageSuffix}`;
  }
  if (track.source === 'bilibili' && track.bilibili) {
    const pageSuffix = track.bilibili.page > 1 ? `?p=${track.bilibili.page}` : '';
    return `https://www.bilibili.com/video/${track.bilibili.bvid}${pageSuffix}`;
  }
  return `https://music.163.com/#/song?id=${track.sourceId}`;
}

export function buildTrackCopyPayload(
  track: CatalogTrack,
  activeCandidate?: BiliFallbackCandidate | null
): string {
  const parts = [track.title, track.artist || '未知歌手', track.album].filter(Boolean);
  const line = parts.join(' - ');
  const url = getTrackExternalUrl(track, activeCandidate);
  return url ? `${line}\n${url}` : line;
}
