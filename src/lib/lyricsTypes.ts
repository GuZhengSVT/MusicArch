export type LyricSourceKind =
  | 'netease_yrc'
  | 'netease_lrc'
  | 'netease_search_yrc'
  | 'netease_search_lrc'
  | 'lrclib'
  | 'none';

export type LyricSubtitleMode = 'translation' | 'romanization' | 'both' | 'off';

export interface LyricWord {
  text: string;
  startTime: number;
  endTime: number;
}

export interface LyricLine {
  id: string;
  startTime: number;
  endTime: number;
  text: string;
  translation?: string;
  romanization?: string;
  /** Present when word-level timing (e.g., NetEase YRC) is available. */
  words?: LyricWord[];
  /** True for credit/staff lines at the start (e.g., 作词/作曲). */
  isCredit?: boolean;
}

export interface ParsedLyrics {
  source: LyricSourceKind;
  matchedNeteaseId?: string;
  hasWordSync: boolean;
  isSynced: boolean;
  pureMusic: boolean;
  hasTranslation: boolean;
  hasRomanization: boolean;
  lines: LyricLine[];
}

export interface TrackLyricsState {
  status: 'idle' | 'loading' | 'ready' | 'empty' | 'error';
  lyrics: ParsedLyrics | null;
  errorMessage: string | null;
}

export function getLyricSourceLabel(source: LyricSourceKind, pureMusic = false): string {
  if (pureMusic) return '网易云 · 纯音乐';
  switch (source) {
    case 'netease_yrc':
      return '网易云音乐 · 逐字歌词';
    case 'netease_lrc':
      return '网易云音乐 · 同步歌词';
    case 'netease_search_yrc':
      return '网易云匹配 · 逐字歌词';
    case 'netease_search_lrc':
      return '网易云匹配 · 同步歌词';
    case 'lrclib':
      return 'LRCLIB 备用歌词';
    case 'none':
    default:
      return '暂无歌词';
  }
}
