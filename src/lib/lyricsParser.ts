import type {
  LyricLine,
  LyricSourceKind,
  LyricWord,
  ParsedLyrics,
} from './lyricsTypes';

export interface NeteaseLyricsApiPayload {
  ok?: boolean;
  matchedBySearch?: boolean;
  matchedSongId?: string;
  pureMusic?: boolean;
  lrc?: string;
  yrc?: string;
  tlyric?: string;
  romalrc?: string;
  ytlrc?: string;
}

export interface ParseLrcOptions {
  source?: LyricSourceKind;
  matchedNeteaseId?: string;
  translation?: string;
  romanization?: string;
  plainFallback?: string;
}

interface TimedSubtitleEntry {
  startTime: number;
  text: string;
}

const CREDIT_LINE_RE =
  /^(作词|作曲|编曲|制作人|原唱|演唱|混音|母带|词|曲|和声|吉他|贝斯|鼓|录音|监制|策划|统筹|出品|Lyricist|Composer|Arranger|Producer)\s*[:：]/i;

const PURE_MUSIC_LINE_RE = /^(?:纯音乐(?:[，,\s]*请欣赏)?|pure\s*music|instrumental)$/i;

const LRC_META_TAG_RE = /^\[(ti|ar|al|au|by|re|ve|length|id|hash|sign|qq|total):[^\]]*\]$/i;
const LRC_OFFSET_TAG_RE = /^\[offset:\s*([+-]?\d+)\s*\]$/i;
const LRC_TIMESTAMP_RE = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
const ENHANCED_WORD_TAG_RE = /<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>/g;
const YRC_LINE_RE = /^\[(\d+),(\d+)\](.*)$/;
const YRC_WORD_HEADER_RE = /\((\d+),(\d+)(?:,\d+)?\)/g;

const SUBTITLE_PAIR_WINDOW_SEC = 1.0;

function parseFractionalSeconds(rawFrac: string | undefined): number {
  if (!rawFrac) return 0;
  if (rawFrac.length === 1) return Number(rawFrac) / 10;
  if (rawFrac.length === 2) return Number(rawFrac) / 100;
  return Number(rawFrac.slice(0, 3)) / 1000;
}

function parseTimestampSec(minStr: string, secStr: string, fracStr: string | undefined): number {
  const mins = Number(minStr);
  const secs = Number(secStr);
  const frac = parseFractionalSeconds(fracStr);
  if (!Number.isFinite(mins) || !Number.isFinite(secs) || !Number.isFinite(frac)) {
    return 0;
  }
  return mins * 60 + secs + frac;
}

function isCreditText(text: string, startTime: number): boolean {
  return startTime <= 8 && CREDIT_LINE_RE.test(text.trim());
}

function isPureMusicLines(lines: readonly LyricLine[]): boolean {
  if (lines.length === 0) return false;
  const contentLines = lines.filter((line) => !line.isCredit);
  if (contentLines.length === 0) return false;
  return contentLines.every((line) => PURE_MUSIC_LINE_RE.test(line.text.trim()));
}

function makePureMusicResult(
  source: LyricSourceKind,
  matchedNeteaseId?: string
): ParsedLyrics {
  return {
    source,
    matchedNeteaseId,
    hasWordSync: false,
    isSynced: false,
    pureMusic: true,
    hasTranslation: false,
    hasRomanization: false,
    lines: [],
  };
}

function parseJsonMetadataLine(rawLine: string): { startTime: number; text: string } | null {
  if (!rawLine.startsWith('{')) return null;
  try {
    const parsed: unknown = JSON.parse(rawLine);
    if (!parsed || typeof parsed !== 'object') return null;
    const rec = parsed as { t?: unknown; c?: unknown };
    if (typeof rec.t !== 'number' || !Number.isFinite(rec.t) || !Array.isArray(rec.c)) {
      return null;
    }
    const text = rec.c
      .map((item) => {
        if (item && typeof item === 'object' && typeof (item as { tx?: unknown }).tx === 'string') {
          return (item as { tx: string }).tx;
        }
        return '';
      })
      .join('')
      .trim();
    if (!text) return null;
    return {
      startTime: Math.max(0, rec.t / 1000),
      text,
    };
  } catch {
    return null;
  }
}

function trimEdgeWords(words: LyricWord[]): LyricWord[] {
  const result = words.map((w) => ({ ...w }));
  while (result.length > 0) {
    const trimmed = result[0].text.replace(/^\s+/, '');
    if (trimmed.length === 0) {
      result.shift();
    } else {
      result[0].text = trimmed;
      break;
    }
  }
  while (result.length > 0) {
    const last = result[result.length - 1];
    const trimmed = last.text.replace(/\s+$/, '');
    if (trimmed.length === 0) {
      result.pop();
    } else {
      last.text = trimmed;
      break;
    }
  }
  return result;
}

function parseYrcWordTokens(body: string): LyricWord[] {
  const matches = Array.from(body.matchAll(YRC_WORD_HEADER_RE));
  if (matches.length === 0) return [];

  const words: LyricWord[] = [];
  for (let i = 0; i < matches.length; i += 1) {
    const current = matches[i];
    const matchIndex = current.index ?? 0;
    const textStart = matchIndex + current[0].length;
    const textEnd = i + 1 < matches.length ? (matches[i + 1].index ?? body.length) : body.length;
    const text = body.slice(textStart, textEnd);
    const startMs = Number(current[1]);
    const durMs = Number(current[2]);
    const startTime = Number.isFinite(startMs) ? Math.max(0, startMs / 1000) : 0;
    const duration = Number.isFinite(durMs) ? Math.max(0, durMs / 1000) : 0;
    words.push({
      text,
      startTime,
      endTime: startTime + duration,
    });
  }
  return trimEdgeWords(words);
}

function parseEnhancedLrcWords(
  body: string,
  offsetSec: number
): { text: string; words: LyricWord[] } | null {
  const matches = Array.from(body.matchAll(ENHANCED_WORD_TAG_RE));
  if (matches.length === 0) return null;

  const words: LyricWord[] = [];
  for (let i = 0; i < matches.length; i += 1) {
    const current = matches[i];
    const matchIndex = current.index ?? 0;
    const textStart = matchIndex + current[0].length;
    const textEnd = i + 1 < matches.length ? (matches[i + 1].index ?? body.length) : body.length;
    const text = body.slice(textStart, textEnd);
    const startTime = Math.max(0, parseTimestampSec(current[1], current[2], current[3]) - offsetSec);
    words.push({
      text,
      startTime,
      endTime: startTime,
    });
  }

  for (let i = 0; i < words.length; i += 1) {
    if (i + 1 < words.length) {
      words[i].endTime = Math.max(words[i].startTime, words[i + 1].startTime);
    } else {
      words[i].endTime = words[i].startTime + 0.5;
    }
  }

  const trimmedWords = trimEdgeWords(words);
  const joined = trimmedWords.map((w) => w.text).join('').trim();
  if (!joined) return null;
  return { text: joined, words: trimmedWords };
}

function parseTimedSubtitleLines(raw: string | undefined): TimedSubtitleEntry[] {
  if (!raw || !raw.trim()) return [];
  const rawLines = raw.split(/\r?\n/);
  let offsetSec = 0;
  const entries: TimedSubtitleEntry[] = [];

  for (const line of rawLines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const offsetMatch = trimmed.match(LRC_OFFSET_TAG_RE);
    if (offsetMatch) {
      const ms = Number(offsetMatch[1]);
      if (Number.isFinite(ms)) offsetSec = ms / 1000;
      continue;
    }
    if (LRC_META_TAG_RE.test(trimmed)) continue;

    const jsonMeta = parseJsonMetadataLine(trimmed);
    if (jsonMeta) continue;

    const timestamps: number[] = [];
    LRC_TIMESTAMP_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = LRC_TIMESTAMP_RE.exec(trimmed)) !== null) {
      timestamps.push(Math.max(0, parseTimestampSec(m[1], m[2], m[3]) - offsetSec));
    }
    if (timestamps.length === 0) continue;

    const text = trimmed.replace(LRC_TIMESTAMP_RE, '').trim();
    if (!text || text === '//') continue;

    for (const startTime of timestamps) {
      entries.push({ startTime, text });
    }
  }

  entries.sort((a, b) => a.startTime - b.startTime);
  return entries;
}

/**
 * Folia's greedy closest-pair algorithm within ±1.0s:
 * each lyric line and each subtitle entry is paired at most once,
 * smallest timestamp difference first.
 */
function attachSubtitles(
  lines: LyricLine[],
  subtitles: readonly TimedSubtitleEntry[],
  field: 'translation' | 'romanization'
): boolean {
  if (lines.length === 0 || subtitles.length === 0) return false;

  const pairs: Array<{ lineIdx: number; subIdx: number; diff: number; isCredit: boolean }> = [];
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    const lineTime = lines[lineIdx].startTime;
    const isCredit = Boolean(lines[lineIdx].isCredit);
    for (let subIdx = 0; subIdx < subtitles.length; subIdx += 1) {
      const diff = Math.abs(lineTime - subtitles[subIdx].startTime);
      if (diff <= SUBTITLE_PAIR_WINDOW_SEC) {
        pairs.push({ lineIdx, subIdx, diff, isCredit });
      }
    }
  }

  pairs.sort((a, b) => {
    if (a.diff !== b.diff) return a.diff - b.diff;
    if (a.isCredit !== b.isCredit) return a.isCredit ? 1 : -1;
    if (a.lineIdx !== b.lineIdx) return a.lineIdx - b.lineIdx;
    return a.subIdx - b.subIdx;
  });

  const usedLines = new Set<number>();
  const usedSubs = new Set<number>();
  let attachedAny = false;

  for (const pair of pairs) {
    if (usedLines.has(pair.lineIdx) || usedSubs.has(pair.subIdx)) continue;
    usedLines.add(pair.lineIdx);
    usedSubs.add(pair.subIdx);
    lines[pair.lineIdx][field] = subtitles[pair.subIdx].text;
    attachedAny = true;
  }

  return attachedAny;
}

function finalizeEndTimes(lines: LyricLine[], spacerTimes: readonly number[] = []): void {
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    let nextTime: number | null = null;
    for (let j = i + 1; j < lines.length; j += 1) {
      if (lines[j].startTime > line.startTime) {
        nextTime = lines[j].startTime;
        break;
      }
    }

    let computedEnd = nextTime !== null ? nextTime : line.startTime + 6;
    for (const spacer of spacerTimes) {
      if (spacer > line.startTime && spacer < computedEnd) {
        computedEnd = spacer;
        break;
      }
    }

    if (line.endTime <= line.startTime) {
      line.endTime = computedEnd;
    }

    if (line.words && line.words.length > 0) {
      const lastWord = line.words[line.words.length - 1];
      if (lastWord.endTime <= lastWord.startTime || lastWord.endTime < line.endTime) {
        if (lastWord.endTime <= lastWord.startTime) {
          lastWord.endTime = Math.max(lastWord.startTime, line.endTime);
        }
      }
    }
  }
}

function parseYrcLines(yrc: string): LyricLine[] {
  const rawLines = yrc.split(/\r?\n/);
  const parsed: Array<LyricLine & { order: number }> = [];
  let order = 0;

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const jsonMeta = parseJsonMetadataLine(trimmed);
    if (jsonMeta) {
      parsed.push({
        id: '',
        startTime: jsonMeta.startTime,
        endTime: jsonMeta.startTime,
        text: jsonMeta.text,
        isCredit: true,
        order: order++,
      });
      continue;
    }

    const yrcMatch = trimmed.match(YRC_LINE_RE);
    if (!yrcMatch) continue;

    const startMs = Number(yrcMatch[1]);
    const durMs = Number(yrcMatch[2]);
    const body = yrcMatch[3];
    if (!Number.isFinite(startMs) || !Number.isFinite(durMs)) continue;

    const startTime = Math.max(0, startMs / 1000);
    const endTime = startTime + Math.max(0, durMs / 1000);
    const words = parseYrcWordTokens(body);
    const text = words.length > 0 ? words.map((w) => w.text).join('').trim() : body.trim();
    if (!text) continue;

    const credit = isCreditText(text, startTime);
    parsed.push({
      id: '',
      startTime,
      endTime,
      text,
      ...(words.length > 0 && !credit ? { words } : {}),
      ...(credit ? { isCredit: true } : {}),
      order: order++,
    });
  }

  parsed.sort((a, b) => (a.startTime !== b.startTime ? a.startTime - b.startTime : a.order - b.order));
  const lines: LyricLine[] = parsed.map(({ order: _order, ...line }, idx) => ({
    ...line,
    id: `yrc-${idx}`,
  }));

  finalizeEndTimes(lines);
  return lines;
}

function parsePlainLines(plain: string): LyricLine[] {
  const rawLines = plain.split(/\r?\n/);
  const lines: LyricLine[] = [];
  let idx = 0;

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed || LRC_META_TAG_RE.test(trimmed) || LRC_OFFSET_TAG_RE.test(trimmed)) continue;
    const jsonMeta = parseJsonMetadataLine(trimmed);
    if (jsonMeta) {
      lines.push({
        id: `plain-${idx++}`,
        startTime: 0,
        endTime: 0,
        text: jsonMeta.text,
        isCredit: true,
      });
      continue;
    }
    const credit = idx < 6 && CREDIT_LINE_RE.test(trimmed);
    lines.push({
      id: `plain-${idx++}`,
      startTime: 0,
      endTime: 0,
      text: trimmed,
      ...(credit ? { isCredit: true } : {}),
    });
  }

  return lines;
}

export function parseLrcLyrics(
  lrc: string,
  options?: ParseLrcOptions
): ParsedLyrics | null {
  const source: LyricSourceKind = options?.source ?? 'netease_lrc';
  const matchedNeteaseId = options?.matchedNeteaseId;

  const rawText = typeof lrc === 'string' ? lrc : '';
  const rawLines = rawText.split(/\r?\n/);
  let offsetSec = 0;
  const timedItems: Array<LyricLine & { order: number }> = [];
  const spacerTimes: number[] = [];
  let order = 0;

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const offsetMatch = trimmed.match(LRC_OFFSET_TAG_RE);
    if (offsetMatch) {
      const ms = Number(offsetMatch[1]);
      if (Number.isFinite(ms)) offsetSec = ms / 1000;
      continue;
    }

    if (LRC_META_TAG_RE.test(trimmed)) continue;

    const jsonMeta = parseJsonMetadataLine(trimmed);
    if (jsonMeta) {
      timedItems.push({
        id: '',
        startTime: jsonMeta.startTime,
        endTime: jsonMeta.startTime,
        text: jsonMeta.text,
        isCredit: true,
        order: order++,
      });
      continue;
    }

    const timestamps: number[] = [];
    LRC_TIMESTAMP_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = LRC_TIMESTAMP_RE.exec(trimmed)) !== null) {
      timestamps.push(Math.max(0, parseTimestampSec(m[1], m[2], m[3]) - offsetSec));
    }
    if (timestamps.length === 0) continue;

    const body = trimmed.replace(LRC_TIMESTAMP_RE, '');
    const enhanced = parseEnhancedLrcWords(body, offsetSec);
    const cleanText = enhanced ? enhanced.text : body.trim();

    if (!cleanText) {
      for (const ts of timestamps) {
        spacerTimes.push(ts);
      }
      continue;
    }

    for (const startTime of timestamps) {
      const credit = isCreditText(cleanText, startTime);
      timedItems.push({
        id: '',
        startTime,
        endTime: startTime,
        text: cleanText,
        ...(enhanced && !credit ? { words: enhanced.words.map((w) => ({ ...w })) } : {}),
        ...(credit ? { isCredit: true } : {}),
        order: order++,
      });
    }
  }

  if (timedItems.length > 0) {
    timedItems.sort((a, b) =>
      a.startTime !== b.startTime ? a.startTime - b.startTime : a.order - b.order
    );
    spacerTimes.sort((a, b) => a - b);

    const lines: LyricLine[] = timedItems.map(({ order: _order, ...line }, idx) => ({
      ...line,
      id: `lrc-${idx}`,
    }));

    finalizeEndTimes(lines, spacerTimes);

    if (isPureMusicLines(lines)) {
      return makePureMusicResult(source, matchedNeteaseId);
    }

    const tSubs = parseTimedSubtitleLines(options?.translation);
    const rSubs = parseTimedSubtitleLines(options?.romanization);
    const hasTranslation = attachSubtitles(lines, tSubs, 'translation');
    const hasRomanization = attachSubtitles(lines, rSubs, 'romanization');
    const hasWordSync = lines.some(
      (line) => !line.isCredit && Array.isArray(line.words) && line.words.length > 0
    );

    return {
      source,
      matchedNeteaseId,
      hasWordSync,
      isSynced: true,
      pureMusic: false,
      hasTranslation,
      hasRomanization,
      lines,
    };
  }

  const fallbackSourceText = rawText.trim() || options?.plainFallback?.trim() || '';
  if (!fallbackSourceText) return null;

  const plainLines = parsePlainLines(fallbackSourceText);
  if (plainLines.length === 0) return null;
  if (isPureMusicLines(plainLines)) {
    return makePureMusicResult(source, matchedNeteaseId);
  }

  return {
    source,
    matchedNeteaseId,
    hasWordSync: false,
    isSynced: false,
    pureMusic: false,
    hasTranslation: false,
    hasRomanization: false,
    lines: plainLines,
  };
}

export function parseNeteaseLyricsPayload(
  payload: NeteaseLyricsApiPayload
): ParsedLyrics | null {
  if (!payload || typeof payload !== 'object') return null;

  const matchedBySearch = Boolean(payload.matchedBySearch);
  const matchedNeteaseId = payload.matchedSongId ? String(payload.matchedSongId) : undefined;
  const lrcSource: LyricSourceKind = matchedBySearch ? 'netease_search_lrc' : 'netease_lrc';
  const yrcSource: LyricSourceKind = matchedBySearch ? 'netease_search_yrc' : 'netease_yrc';

  if (payload.pureMusic === true) {
    return makePureMusicResult(lrcSource, matchedNeteaseId);
  }

  if (typeof payload.yrc === 'string' && payload.yrc.trim().length > 0) {
    const yrcLines = parseYrcLines(payload.yrc);
    if (yrcLines.length > 0) {
      if (isPureMusicLines(yrcLines)) {
        return makePureMusicResult(lrcSource, matchedNeteaseId);
      }
      const transText =
        typeof payload.ytlrc === 'string' && payload.ytlrc.trim().length > 0
          ? payload.ytlrc
          : payload.tlyric;
      const tSubs = parseTimedSubtitleLines(transText);
      const rSubs = parseTimedSubtitleLines(payload.romalrc);
      const hasTranslation = attachSubtitles(yrcLines, tSubs, 'translation');
      const hasRomanization = attachSubtitles(yrcLines, rSubs, 'romanization');
      const hasWordSync = yrcLines.some(
        (line) => !line.isCredit && Array.isArray(line.words) && line.words.length > 0
      );

      return {
        source: hasWordSync ? yrcSource : lrcSource,
        matchedNeteaseId,
        hasWordSync,
        isSynced: true,
        pureMusic: false,
        hasTranslation,
        hasRomanization,
        lines: yrcLines,
      };
    }
  }

  if (typeof payload.lrc === 'string' && payload.lrc.trim().length > 0) {
    return parseLrcLyrics(payload.lrc, {
      source: lrcSource,
      matchedNeteaseId,
      translation: payload.tlyric,
      romanization: payload.romalrc,
    });
  }

  return null;
}

export function findActiveLyricIndex(
  lines: readonly LyricLine[],
  timeSec: number
): number {
  if (lines.length === 0 || !Number.isFinite(timeSec)) {
    return -1;
  }

  const target = timeSec + 0.05;
  if (lines[0].startTime > target) {
    return -1;
  }

  let low = 0;
  let high = lines.length - 1;
  let active = -1;

  while (low <= high) {
    const mid = (low + high) >>> 1;
    if (lines[mid].startTime <= target) {
      active = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return active;
}
