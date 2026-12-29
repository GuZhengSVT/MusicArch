import type {
  BiliAudioQuality,
  BiliFallbackCandidate,
  CatalogTrack,
  EndpointPreference,
  LoopMode,
  PlaybackRoute,
  PlayerStateSnapshot,
  PlayerTimeSnapshot,
  ServiceRouteKind,
} from '../types/music';
import { PLACEHOLDER_COVER_URL } from './dataLoader';
import {
  ensureOptimalPlaybackEndpoint,
  getAlternateEndpoint,
  getPlaybackEndpointSelection,
  markEndpointFailed,
  setEndpointPreference as persistEndpointPreference,
  subscribeEndpointChanges,
  warmPlaybackEndpointProbe,
} from './playbackEndpoints';

const STORAGE_VOLUME_KEY = 'musicarch.player.volume';
const STORAGE_MUTED_KEY = 'musicarch.player.muted';
const STORAGE_LOOP_KEY = 'musicarch.player.loopMode';
const STORAGE_BILI_QUALITY_KEY = 'musicarch.player.biliQuality';
const STALL_WATCHDOG_MS = 10_000;

function safeStorageGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeStorageSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // ignore storage errors in restricted contexts
  }
}

export function resolvePlaybackServiceUrl(): string {
  return getPlaybackEndpointSelection().url;
}

function formatBiliPlayingMessage(routeKind: ServiceRouteKind): string {
  if (routeKind === 'direct') return '正在播放 Bilibili 纯音频 · 直连';
  if (routeKind === 'cf') return '正在播放 Bilibili 纯音频 · Cloudflare';
  return '正在播放 Bilibili 纯音频';
}

function formatBiliLoadingMessage(routeKind: ServiceRouteKind): string {
  if (routeKind === 'direct') return '正在缓冲 Bilibili 纯音频 · 直连...';
  if (routeKind === 'cf') return '正在缓冲 Bilibili 纯音频 · Cloudflare...';
  return '正在缓冲 Bilibili 纯音频...';
}

export function collectBiliCandidates(track: CatalogTrack): BiliFallbackCandidate[] {
  const list: BiliFallbackCandidate[] = [];
  if (track.bilibili) {
    list.push({
      bvid: track.bilibili.bvid,
      aid: track.bilibili.aid,
      cid: track.bilibili.cid,
      page: track.bilibili.page || 1,
      part: track.bilibili.part || track.title,
      title: track.title,
      durationSec: track.bilibili.durationSec || Math.round(track.durationMs / 1000),
      uploader: track.bilibili.uploader || '',
      score: 100,
      isMv: false,
    });
  }
  for (const fb of track.fallbacks || []) {
    if (!list.some((x) => x.bvid === fb.bvid && x.cid === fb.cid)) {
      list.push(fb);
    }
  }
  return list;
}

type Listener = () => void;

class PlayerEngine {
  private audio: HTMLAudioElement;
  private stateListeners = new Set<Listener>();
  private timeListeners = new Set<Listener>();
  private dynamicCandidateCache = new Map<string, BiliFallbackCandidate[]>();
  private attemptId = 0;
  private stallWatchdogTimer: number | null = null;
  private triedAlternateForAttempt = false;
  private pendingResumeSec = 0;

  private state: PlayerStateSnapshot;
  private timeState: PlayerTimeSnapshot = { currentTimeSec: 0, durationSec: 0 };

  constructor() {
    this.audio = new Audio();
    this.audio.preload = 'metadata';

    const savedVol = parseFloat(safeStorageGet(STORAGE_VOLUME_KEY) || '0.8');
    const volume = Number.isFinite(savedVol) ? Math.min(1, Math.max(0, savedVol)) : 0.8;
    const muted = safeStorageGet(STORAGE_MUTED_KEY) === 'true';
    const savedLoop = safeStorageGet(STORAGE_LOOP_KEY);
    const loopMode: LoopMode =
      savedLoop === 'one' || savedLoop === 'shuffle' || savedLoop === 'list' ? savedLoop : 'list';
    const savedQuality = safeStorageGet(STORAGE_BILI_QUALITY_KEY);
    const biliQuality: BiliAudioQuality = savedQuality === 'balanced' ? 'balanced' : 'high';
    const endpoint = getPlaybackEndpointSelection();

    this.audio.volume = volume;
    this.audio.muted = muted;

    this.state = {
      currentTrack: null,
      queue: [],
      queueIndex: -1,
      route: 'none',
      status: 'idle',
      buffering: false,
      statusMessage: import.meta.env.MODE === 'library' ? '选择一首曲目开始聆听' : '示例曲库不含音频',
      loopMode,
      volume,
      muted,
      biliCandidates: [],
      biliCandidateIndex: 0,
      resolvingDynamic: false,
      serviceUrl: endpoint.url,
      serviceRoute: endpoint.route,
      endpointPreference: endpoint.preference,
      hasDualEndpoints: endpoint.hasDualEndpoints,
      biliQuality,
      durationSec: 0,
    };

    this.bindAudioEvents();
    subscribeEndpointChanges(() => this.syncEndpointState());
    warmPlaybackEndpointProbe();
  }

  private clearStallWatchdog(): void {
    if (this.stallWatchdogTimer !== null) {
      window.clearTimeout(this.stallWatchdogTimer);
      this.stallWatchdogTimer = null;
    }
  }

  private armStallWatchdog(activeAttempt: number): void {
    if (this.stallWatchdogTimer !== null) return;
    const startSec = Number.isFinite(this.audio.currentTime) ? this.audio.currentTime : 0;
    this.stallWatchdogTimer = window.setTimeout(() => {
      this.stallWatchdogTimer = null;
      if (activeAttempt !== this.attemptId || this.audio.paused) return;
      const nowSec = Number.isFinite(this.audio.currentTime) ? this.audio.currentTime : 0;
      const stillStuck = this.audio.readyState < 3 && Math.abs(nowSec - startSec) < 0.2;
      if (!stillStuck) return;

      if (this.state.route === 'bilibili_audio' && !this.triedAlternateForAttempt) {
        const alt = getAlternateEndpoint(this.state.serviceUrl);
        if (alt && this.state.currentTrack) {
          this.triedAlternateForAttempt = true;
          markEndpointFailed(this.state.serviceUrl);
          void this.playBiliCandidate(
            activeAttempt,
            this.state.currentTrack,
            this.state.biliCandidates,
            this.state.biliCandidateIndex,
            alt.url,
            alt.route,
            nowSec > 1 ? nowSec : 0
          );
          return;
        }
      }

      this.patchState({
        buffering: true,
        statusMessage:
          this.state.route === 'bilibili_audio'
            ? '网络较慢，正在持续缓冲 Bilibili 音频...'
            : '网络较慢，正在持续缓冲音频...',
      });
    }, STALL_WATCHDOG_MS);
  }

  private syncEndpointState(): void {
    const ep = getPlaybackEndpointSelection();
    if (
      ep.url !== this.state.serviceUrl ||
      ep.route !== this.state.serviceRoute ||
      ep.preference !== this.state.endpointPreference ||
      ep.hasDualEndpoints !== this.state.hasDualEndpoints
    ) {
      this.patchState({
        serviceUrl: ep.url,
        serviceRoute: ep.route,
        endpointPreference: ep.preference,
        hasDualEndpoints: ep.hasDualEndpoints,
      });
    }
  }

  private bindAudioEvents(): void {
    this.audio.addEventListener('timeupdate', () => {
      this.timeState = {
        currentTimeSec: Number.isFinite(this.audio.currentTime) ? this.audio.currentTime : 0,
        durationSec:
          Number.isFinite(this.audio.duration) && this.audio.duration > 0
            ? this.audio.duration
            : this.state.durationSec,
      };
      this.emitTime();
    });

    this.audio.addEventListener('durationchange', () => {
      const dur = Number.isFinite(this.audio.duration) && this.audio.duration > 0 ? this.audio.duration : 0;
      if (dur > 0 && dur !== this.state.durationSec) {
        this.patchState({ durationSec: dur });
      }
      this.timeState = {
        currentTimeSec: Number.isFinite(this.audio.currentTime) ? this.audio.currentTime : 0,
        durationSec: dur || this.state.durationSec,
      };
      this.emitTime();
    });

    this.audio.addEventListener('loadedmetadata', () => {
      const tr = this.state.currentTrack;
      if (!tr) return;
      const dur = Number.isFinite(this.audio.duration) ? this.audio.duration : 0;
      if (this.pendingResumeSec > 0 && dur > 2) {
        const target = Math.min(this.pendingResumeSec, Math.max(0, dur - 1));
        this.pendingResumeSec = 0;
        try {
          this.audio.currentTime = target;
        } catch {
          // ignore seek failure on initial metadata
        }
      }
      if (
        this.state.route === 'netease_audio' &&
        tr.durationMs > 60_000 &&
        dur > 0 &&
        dur < Math.min(45, (tr.durationMs / 1000) * 0.5)
      ) {
        // NetEase returned a truncated trial clip -> escalate to Bilibili fallback
        void this.handleNetEaseFailure(this.attemptId, '检测到网易云试听片段，自动切换 Bilibili 音源');
      }
    });

    this.audio.addEventListener('waiting', () => {
      if (!this.state.currentTrack || this.audio.paused) return;
      if (this.state.route === 'netease_audio' || this.state.route === 'bilibili_audio') {
        const msg =
          this.state.route === 'bilibili_audio'
            ? 'Bilibili 音频缓冲中...'
            : '音频缓冲中...';
        this.patchState({ buffering: true, statusMessage: msg });
        this.armStallWatchdog(this.attemptId);
      }
    });

    this.audio.addEventListener('stalled', () => {
      if (!this.state.currentTrack || this.audio.paused || this.audio.readyState >= 3) return;
      if (this.state.route === 'netease_audio' || this.state.route === 'bilibili_audio') {
        const msg =
          this.state.route === 'bilibili_audio'
            ? '网络波动，正在缓冲 Bilibili 音频...'
            : '网络波动，正在缓冲音频...';
        this.patchState({ buffering: true, statusMessage: msg });
        this.armStallWatchdog(this.attemptId);
      }
    });

    this.audio.addEventListener('canplay', () => {
      this.clearStallWatchdog();
      if (this.state.buffering) {
        const isPlayingNow = !this.audio.paused;
        const msg = isPlayingNow
          ? this.state.route === 'bilibili_audio'
            ? formatBiliPlayingMessage(this.state.serviceRoute)
            : '正在播放网易云直连音频'
          : this.state.statusMessage;
        this.patchState({ buffering: false, statusMessage: msg });
      }
    });

    this.audio.addEventListener('canplaythrough', () => {
      this.clearStallWatchdog();
      if (this.state.buffering) {
        this.patchState({ buffering: false });
      }
    });

    this.audio.addEventListener('playing', () => {
      this.clearStallWatchdog();
      if (this.state.route === 'netease_audio' || this.state.route === 'bilibili_audio') {
        const msg =
          this.state.route === 'bilibili_audio'
            ? formatBiliPlayingMessage(this.state.serviceRoute)
            : '正在播放网易云直连音频';
        this.patchState({ status: 'playing', buffering: false, statusMessage: msg });
      }
    });

    this.audio.addEventListener('pause', () => {
      this.clearStallWatchdog();
      if (
        !this.audio.ended &&
        (this.state.route === 'netease_audio' || this.state.route === 'bilibili_audio') &&
        (this.state.status === 'playing' || this.state.buffering)
      ) {
        this.patchState({ status: 'paused', buffering: false, statusMessage: '已暂停' });
      }
    });

    this.audio.addEventListener('ended', () => {
      this.clearStallWatchdog();
      if (this.state.loopMode === 'one') {
        this.audio.currentTime = 0;
        void this.audio.play().catch(() => undefined);
        return;
      }
      this.next();
    });

    this.audio.addEventListener('error', () => {
      this.clearStallWatchdog();
      const activeAttempt = this.attemptId;
      if (!this.state.currentTrack) return;
      if (this.state.route === 'netease_audio') {
        void this.handleNetEaseFailure(activeAttempt, '网易云直连加载失败，尝试切换 Bilibili 音源');
      } else if (this.state.route === 'bilibili_audio') {
        const { currentTrack, biliCandidates, biliCandidateIndex, serviceUrl, serviceRoute } = this.state;
        const resumeAt = Number.isFinite(this.audio.currentTime) && this.audio.currentTime > 1
          ? this.audio.currentTime
          : 0;
        if (!this.triedAlternateForAttempt) {
          const alt = getAlternateEndpoint(serviceUrl);
          if (alt) {
            this.triedAlternateForAttempt = true;
            markEndpointFailed(serviceUrl);
            void this.playBiliCandidate(
              activeAttempt,
              currentTrack,
              biliCandidates,
              biliCandidateIndex,
              alt.url,
              alt.route,
              resumeAt
            );
            return;
          }
        }
        this.triedAlternateForAttempt = false;
        void this.playBiliCandidate(
          activeAttempt,
          currentTrack,
          biliCandidates,
          biliCandidateIndex + 1,
          serviceUrl,
          serviceRoute
        );
      }
    });
  }

  private emitState(): void {
    for (const listener of this.stateListeners) listener();
  }

  private emitTime(): void {
    for (const listener of this.timeListeners) listener();
  }

  private patchState(partial: Partial<PlayerStateSnapshot>): void {
    this.state = { ...this.state, ...partial };
    this.emitState();
  }

  subscribeState = (listener: Listener): (() => void) => {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  };

  subscribeTime = (listener: Listener): (() => void) => {
    this.timeListeners.add(listener);
    return () => this.timeListeners.delete(listener);
  };

  getState = (): PlayerStateSnapshot => this.state;

  getTime = (): PlayerTimeSnapshot => this.timeState;

  /** Live high-precision media clock for 60fps word-level lyric sweep without React re-renders. */
  getPreciseTimeSec = (): number => {
    if (Number.isFinite(this.audio.currentTime) && this.audio.currentTime >= 0) {
      return this.audio.currentTime;
    }
    return this.timeState.currentTimeSec;
  };

  refreshServiceUrl(): void {
    this.syncEndpointState();
  }

  setEndpointPreference(pref: EndpointPreference): void {
    const ep = persistEndpointPreference(pref);
    this.syncEndpointState();
    // If actively listening to a Bilibili stream, reconnect on the selected route seamlessly
    if (
      this.state.currentTrack &&
      this.state.route === 'bilibili_audio' &&
      this.state.biliCandidates.length > 0 &&
      pref !== 'auto'
    ) {
      const resumeSec = Number.isFinite(this.audio.currentTime) ? this.audio.currentTime : 0;
      const myAttempt = ++this.attemptId;
      this.triedAlternateForAttempt = false;
      void this.playBiliCandidate(
        myAttempt,
        this.state.currentTrack,
        this.state.biliCandidates,
        this.state.biliCandidateIndex,
        ep.url,
        ep.route,
        resumeSec
      );
    }
  }

  setBiliQuality(quality: BiliAudioQuality): void {
    if (quality === this.state.biliQuality) return;
    safeStorageSet(STORAGE_BILI_QUALITY_KEY, quality);
    this.patchState({ biliQuality: quality });
    if (
      this.state.currentTrack &&
      this.state.route === 'bilibili_audio' &&
      this.state.biliCandidates.length > 0 &&
      this.state.serviceUrl
    ) {
      const resumeSec = Number.isFinite(this.audio.currentTime) ? this.audio.currentTime : 0;
      const myAttempt = ++this.attemptId;
      this.triedAlternateForAttempt = false;
      void this.playBiliCandidate(
        myAttempt,
        this.state.currentTrack,
        this.state.biliCandidates,
        this.state.biliCandidateIndex,
        this.state.serviceUrl,
        this.state.serviceRoute,
        resumeSec
      );
    }
  }

  setQueue(tracks: readonly CatalogTrack[], playIndex = -1): void {
    const queue = [...tracks];
    if (playIndex >= 0 && playIndex < queue.length) {
      this.patchState({ queue, queueIndex: playIndex });
      void this.startTrack(queue[playIndex]);
    } else {
      this.patchState({ queue });
    }
  }

  playTrack(track: CatalogTrack, queueTracks?: readonly CatalogTrack[]): void {
    let queue = queueTracks ? [...queueTracks] : [...this.state.queue];
    let idx = queue.findIndex((t) => t.id === track.id);
    if (idx === -1) {
      queue = [track, ...queue];
      idx = 0;
    }
    this.patchState({ queue, queueIndex: idx });
    void this.startTrack(track);
  }

  playNextInQueue(track: CatalogTrack): void {
    const queue = [...this.state.queue];
    const existingIdx = queue.findIndex((t) => t.id === track.id);
    if (existingIdx === this.state.queueIndex && this.state.currentTrack) return;

    if (existingIdx !== -1) {
      queue.splice(existingIdx, 1);
    }
    let currentIdx = this.state.currentTrack
      ? queue.findIndex((t) => t.id === this.state.currentTrack!.id)
      : -1;
    const insertAt = currentIdx >= 0 ? currentIdx + 1 : 0;
    queue.splice(insertAt, 0, track);
    if (currentIdx === -1 && this.state.currentTrack) {
      currentIdx = 0;
    }
    this.patchState({ queue, queueIndex: currentIdx });
    if (!this.state.currentTrack) {
      void this.startTrack(track);
    }
  }

  removeFromQueue(index: number): void {
    if (index < 0 || index >= this.state.queue.length) return;
    const queue = [...this.state.queue];
    const removed = queue.splice(index, 1)[0];
    let nextIdx = this.state.queueIndex;
    if (index < nextIdx) nextIdx -= 1;
    if (removed && this.state.currentTrack?.id === removed.id) {
      if (queue.length === 0) {
        this.stop();
        return;
      }
      const clamped = Math.min(index, queue.length - 1);
      this.patchState({ queue, queueIndex: clamped });
      void this.startTrack(queue[clamped]);
      return;
    }
    this.patchState({ queue, queueIndex: nextIdx });
  }

  moveQueueItem(fromIndex: number, toIndex: number): void {
    const queue = [...this.state.queue];
    if (
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= queue.length ||
      toIndex >= queue.length ||
      fromIndex === toIndex
    ) {
      return;
    }
    const [item] = queue.splice(fromIndex, 1);
    queue.splice(toIndex, 0, item);
    const curId = this.state.currentTrack?.id;
    const nextIdx = curId ? queue.findIndex((t) => t.id === curId) : this.state.queueIndex;
    this.patchState({ queue, queueIndex: nextIdx });
  }

  shuffleQueue(): void {
    if (this.state.queue.length < 2) return;
    const cur = this.state.currentTrack;
    const rest = this.state.queue.filter((t) => t.id !== cur?.id);
    for (let i = rest.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [rest[i], rest[j]] = [rest[j], rest[i]];
    }
    const nextQueue = cur ? [cur, ...rest] : rest;
    this.patchState({ queue: nextQueue, queueIndex: cur ? 0 : -1 });
  }

  stop(): void {
    this.attemptId += 1;
    this.clearStallWatchdog();
    this.pendingResumeSec = 0;
    this.triedAlternateForAttempt = false;
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    this.timeState = { currentTimeSec: 0, durationSec: 0 };
    this.emitTime();
    this.patchState({
      currentTrack: null,
      queue: [],
      queueIndex: -1,
      route: 'none',
      status: 'idle',
      buffering: false,
      statusMessage: import.meta.env.MODE === 'library' ? '选择一首曲目开始聆听' : '示例曲库不含音频',
      biliCandidates: [],
      biliCandidateIndex: 0,
      resolvingDynamic: false,
      durationSec: 0,
    });
  }

  private async startTrack(track: CatalogTrack): Promise<void> {
    const myAttempt = ++this.attemptId;
    this.clearStallWatchdog();
    this.pendingResumeSec = 0;
    this.triedAlternateForAttempt = false;

    const initialEndpoint = getPlaybackEndpointSelection();
    const cachedDynamic = this.dynamicCandidateCache.get(track.id);
    const initialCandidates = cachedDynamic ?? collectBiliCandidates(track);
    const fallbackDurationSec = track.durationMs > 0 ? track.durationMs / 1000 : 0;

    this.timeState = { currentTimeSec: 0, durationSec: fallbackDurationSec };
    this.emitTime();
    this.updateMediaSession(track);

    this.audio.pause();
    this.audio.preload = 'auto';

    if (track.playbackMode === 'unavailable' && initialCandidates.length === 0) {
      this.audio.removeAttribute('src');
      this.audio.load();
      this.patchState({
        currentTrack: track,
        route: 'unavailable',
        status: 'error',
        buffering: false,
        statusMessage: track.source === 'demo' ? '示例曲目不含音频' : '当前曲目无可用公开音源',
        biliCandidates: [],
        biliCandidateIndex: 0,
        resolvingDynamic: false,
        serviceUrl: initialEndpoint.url,
        serviceRoute: initialEndpoint.route,
        durationSec: fallbackDurationSec,
      });
      if (track.source !== 'demo' && initialEndpoint.url) {
        const best = await ensureOptimalPlaybackEndpoint();
        if (myAttempt !== this.attemptId) return;
        await this.resolveDynamicAndPlay(myAttempt, track, best.url, best.route);
      }
      return;
    }

    if (track.source === 'netease' && track.playbackMode === 'netease') {
      this.patchState({
        currentTrack: track,
        route: 'netease_audio',
        status: 'loading',
        buffering: true,
        statusMessage: '正在加载网易云音频...',
        biliCandidates: initialCandidates,
        biliCandidateIndex: 0,
        resolvingDynamic: false,
        serviceUrl: initialEndpoint.url,
        serviceRoute: initialEndpoint.route,
        durationSec: fallbackDurationSec,
      });
      this.audio.src = `https://music.163.com/song/media/outer/url?id=${encodeURIComponent(track.sourceId)}.mp3`;
      this.audio.load();
      await this.tryPlayAudio(myAttempt, 'netease_audio');
      return;
    }

    if (initialCandidates.length > 0) {
      this.patchState({
        currentTrack: track,
        route: 'bilibili_audio',
        status: 'loading',
        buffering: true,
        statusMessage: initialEndpoint.hasDualEndpoints
          ? '正在择优选路并缓冲 Bilibili 音频...'
          : formatBiliLoadingMessage(initialEndpoint.route),
        biliCandidates: initialCandidates,
        biliCandidateIndex: 0,
        resolvingDynamic: false,
        serviceUrl: initialEndpoint.url,
        serviceRoute: initialEndpoint.route,
        durationSec: fallbackDurationSec,
      });
      const best = await ensureOptimalPlaybackEndpoint();
      if (myAttempt !== this.attemptId) return;
      await this.playBiliCandidate(myAttempt, track, initialCandidates, 0, best.url, best.route);
      return;
    }

    if (initialEndpoint.url) {
      this.patchState({
        currentTrack: track,
        route: 'unavailable',
        status: 'loading',
        buffering: true,
        statusMessage: '正在通过后端匹配同录音 Bilibili 音源...',
        biliCandidates: [],
        biliCandidateIndex: 0,
        resolvingDynamic: true,
        serviceUrl: initialEndpoint.url,
        serviceRoute: initialEndpoint.route,
        durationSec: fallbackDurationSec,
      });
      const best = await ensureOptimalPlaybackEndpoint();
      if (myAttempt !== this.attemptId) return;
      await this.resolveDynamicAndPlay(myAttempt, track, best.url, best.route);
      return;
    }

    this.patchState({
      currentTrack: track,
      route: 'unavailable',
      status: 'error',
      buffering: false,
      statusMessage: '未找到可用公开音源',
      biliCandidates: [],
      biliCandidateIndex: 0,
      resolvingDynamic: false,
      serviceUrl: initialEndpoint.url,
      serviceRoute: initialEndpoint.route,
      durationSec: fallbackDurationSec,
    });
  }

  private async tryPlayAudio(myAttempt: number, route: PlaybackRoute): Promise<void> {
    const src = this.audio.src;
    try {
      await this.audio.play();
      if (myAttempt !== this.attemptId || route !== this.state.route || src !== this.audio.src) return;
      this.clearStallWatchdog();
      this.patchState({
        route,
        status: 'playing',
        buffering: false,
        statusMessage:
          route === 'bilibili_audio'
            ? formatBiliPlayingMessage(this.state.serviceRoute)
            : '正在播放网易云直连音频',
      });
    } catch (err) {
      if (myAttempt !== this.attemptId || route !== this.state.route || src !== this.audio.src) return;
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError') {
        this.clearStallWatchdog();
        this.patchState({
          route,
          status: 'paused',
          buffering: false,
          statusMessage: '已就绪 — 点击播放键开始播放',
        });
      }
      // Network/decode errors are handled by audio `error` event listener
    }
  }

  private async playBiliCandidate(
    myAttempt: number,
    track: CatalogTrack,
    candidates: BiliFallbackCandidate[],
    index: number,
    serviceUrl: string,
    serviceRoute: ServiceRouteKind = getPlaybackEndpointSelection().route,
    resumeSec = 0
  ): Promise<void> {
    if (myAttempt !== this.attemptId) return;
    this.clearStallWatchdog();
    const cand = candidates[index];
    if (!cand || !serviceUrl) {
      this.pendingResumeSec = 0;
      this.patchState({
        currentTrack: track,
        route: 'unavailable',
        status: 'error',
        buffering: false,
        statusMessage: serviceUrl ? 'Bilibili 纯音频暂不可用' : 'Bilibili 纯音频服务未配置',
        biliCandidates: candidates,
        biliCandidateIndex: Math.max(0, Math.min(index, candidates.length - 1)),
        resolvingDynamic: false,
        serviceUrl,
        serviceRoute,
        durationSec: track.durationMs / 1000,
      });
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.audio.load();
      return;
    }

    const durationSec = cand.durationSec > 0 ? cand.durationSec : track.durationMs / 1000;
    this.pendingResumeSec = resumeSec > 0 ? resumeSec : 0;
    this.timeState = { currentTimeSec: resumeSec > 0 ? resumeSec : 0, durationSec };
    this.emitTime();

    this.patchState({
      currentTrack: track,
      route: 'bilibili_audio',
      status: 'loading',
      buffering: true,
      statusMessage: formatBiliLoadingMessage(serviceRoute),
      biliCandidates: candidates,
      biliCandidateIndex: index,
      resolvingDynamic: false,
      serviceUrl,
      serviceRoute,
      durationSec,
    });
    const params = new URLSearchParams({ bvid: cand.bvid });
    if (cand.cid > 0) params.set('cid', String(cand.cid));
    if (this.state.biliQuality === 'balanced') params.set('quality', 'balanced');
    this.audio.preload = 'auto';
    this.audio.src = `${serviceUrl}/bili-audio?${params.toString()}`;
    this.audio.load();
    this.armStallWatchdog(myAttempt);
    await this.tryPlayAudio(myAttempt, 'bilibili_audio');
  }

  private async handleNetEaseFailure(myAttempt: number, reason: string): Promise<void> {
    if (myAttempt !== this.attemptId) return;
    const track = this.state.currentTrack;
    if (!track) return;

    const best = await ensureOptimalPlaybackEndpoint();
    if (myAttempt !== this.attemptId) return;

    const candidates = this.state.biliCandidates;
    if (candidates.length > 0) {
      await this.playBiliCandidate(myAttempt, track, candidates, 0, best.url, best.route);
      return;
    }

    if (best.url) {
      this.patchState({
        resolvingDynamic: true,
        status: 'loading',
        buffering: true,
        statusMessage: reason,
        serviceUrl: best.url,
        serviceRoute: best.route,
      });
      await this.resolveDynamicAndPlay(myAttempt, track, best.url, best.route);
      return;
    }

    this.patchState({
      route: 'unavailable',
      status: 'error',
      buffering: false,
      statusMessage: '网易云直连受限且暂无 Bilibili 备选音频',
    });
  }

  private async resolveDynamicAndPlay(
    myAttempt: number,
    track: CatalogTrack,
    serviceUrl: string,
    serviceRoute: ServiceRouteKind = getPlaybackEndpointSelection().route
  ): Promise<void> {
    const qs = new URLSearchParams({
      title: track.title,
      artist: track.artist,
      durationMs: String(track.durationMs || 0),
    });

    const fetchResolve = async (base: string) => {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 12_000);
      try {
        const res = await fetch(`${base}/resolve?${qs.toString()}`, { signal: controller.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as { ok?: boolean; candidates?: BiliFallbackCandidate[] };
      } finally {
        window.clearTimeout(timer);
      }
    };

    try {
      let activeUrl = serviceUrl;
      let activeRoute = serviceRoute;
      let json: { ok?: boolean; candidates?: BiliFallbackCandidate[] };
      try {
        json = await fetchResolve(activeUrl);
      } catch (primaryErr) {
        const alt = getAlternateEndpoint(activeUrl);
        if (!alt) throw primaryErr;
        markEndpointFailed(activeUrl);
        activeUrl = alt.url;
        activeRoute = alt.route;
        json = await fetchResolve(activeUrl);
      }
      if (myAttempt !== this.attemptId) return;

      const resolved = Array.isArray(json.candidates) ? json.candidates : [];
      if (resolved.length > 0) {
        this.dynamicCandidateCache.set(track.id, resolved);
        await this.playBiliCandidate(myAttempt, track, resolved, 0, activeUrl, activeRoute);
        return;
      }
      this.patchState({
        route: 'unavailable',
        status: 'error',
        buffering: false,
        statusMessage: '未匹配到同录音 Bilibili 公开音源',
        resolvingDynamic: false,
      });
    } catch {
      if (myAttempt !== this.attemptId) return;
      this.patchState({
        route: 'unavailable',
        status: 'error',
        buffering: false,
        statusMessage: '动态回退解析请求失败',
        resolvingDynamic: false,
      });
    }
  }

  async retryDynamicResolve(): Promise<void> {
    const track = this.state.currentTrack;
    const best = await ensureOptimalPlaybackEndpoint();
    if (!track || !best.url) return;
    const myAttempt = ++this.attemptId;
    this.triedAlternateForAttempt = false;
    this.patchState({
      resolvingDynamic: true,
      status: 'loading',
      buffering: true,
      statusMessage: '正在重新搜索 Bilibili 候选...',
      serviceUrl: best.url,
      serviceRoute: best.route,
    });
    await this.resolveDynamicAndPlay(myAttempt, track, best.url, best.route);
  }

  switchBiliCandidate(index: number): void {
    const track = this.state.currentTrack;
    if (!track || index < 0 || index >= this.state.biliCandidates.length) return;
    const myAttempt = ++this.attemptId;
    this.triedAlternateForAttempt = false;
    const ep = getPlaybackEndpointSelection();
    void this.playBiliCandidate(myAttempt, track, this.state.biliCandidates, index, ep.url, ep.route);
  }

  togglePlay(): void {
    if (!this.state.currentTrack) {
      if (this.state.queue.length > 0) {
        this.playTrack(this.state.queue[0], this.state.queue);
      }
      return;
    }

    if (this.state.route === 'unavailable' || this.state.route === 'none') {
      void this.startTrack(this.state.currentTrack);
      return;
    }

    if (this.audio.paused) {
      void this.audio.play().catch(() => undefined);
    } else {
      this.audio.pause();
    }
  }

  seek(timeSec: number): void {
    if (this.state.route !== 'netease_audio' && this.state.route !== 'bilibili_audio') return;
    const maxDur = Number.isFinite(this.audio.duration) && this.audio.duration > 0
      ? this.audio.duration
      : this.state.durationSec;
    const clamped = Math.max(0, Math.min(timeSec, maxDur || timeSec));
    this.audio.currentTime = clamped;
    this.timeState = {
      currentTimeSec: clamped,
      durationSec: maxDur || this.state.durationSec,
    };
    this.emitTime();
  }

  prev(): void {
    const { queue, queueIndex, loopMode } = this.state;
    if (!queue.length) return;
    if (loopMode === 'shuffle' && queue.length > 1) {
      this.next();
      return;
    }
    const prevIdx = queueIndex <= 0 ? queue.length - 1 : queueIndex - 1;
    this.patchState({ queueIndex: prevIdx });
    void this.startTrack(queue[prevIdx]);
  }

  next(): void {
    const { queue, queueIndex, loopMode } = this.state;
    if (!queue.length) return;
    let nextIdx = queueIndex + 1;
    if (loopMode === 'shuffle' && queue.length > 1) {
      do {
        nextIdx = Math.floor(Math.random() * queue.length);
      } while (nextIdx === queueIndex);
    } else if (nextIdx >= queue.length) {
      nextIdx = 0;
    }
    this.patchState({ queueIndex: nextIdx });
    void this.startTrack(queue[nextIdx]);
  }

  cycleLoopMode(): void {
    const order: LoopMode[] = ['list', 'one', 'shuffle'];
    const idx = order.indexOf(this.state.loopMode);
    const nextMode = order[(idx + 1) % order.length];
    safeStorageSet(STORAGE_LOOP_KEY, nextMode);
    this.patchState({ loopMode: nextMode });
  }

  setVolume(vol: number): void {
    const clamped = Math.min(1, Math.max(0, vol));
    this.audio.volume = clamped;
    this.audio.muted = clamped === 0;
    safeStorageSet(STORAGE_VOLUME_KEY, String(clamped));
    safeStorageSet(STORAGE_MUTED_KEY, String(this.audio.muted));
    this.patchState({ volume: clamped, muted: this.audio.muted });
  }

  toggleMute(): void {
    const nextMuted = !this.audio.muted;
    this.audio.muted = nextMuted;
    safeStorageSet(STORAGE_MUTED_KEY, String(nextMuted));
    this.patchState({ muted: nextMuted });
  }

  private updateMediaSession(track: CatalogTrack): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      const artwork = track.coverUrl
        ? [{ src: track.coverUrl, sizes: '512x512', type: 'image/jpeg' }]
        : [{ src: PLACEHOLDER_COVER_URL, sizes: '320x320', type: 'image/svg+xml' }];
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist || '未知歌手',
        album: track.album || 'MusicArch',
        artwork,
      });
      navigator.mediaSession.setActionHandler('play', () => this.togglePlay());
      navigator.mediaSession.setActionHandler('pause', () => this.togglePlay());
      navigator.mediaSession.setActionHandler('previoustrack', () => this.prev());
      navigator.mediaSession.setActionHandler('nexttrack', () => this.next());
    } catch {
      // ignore unsupported MediaSession operations
    }
  }
}

export const playerEngine = new PlayerEngine();
