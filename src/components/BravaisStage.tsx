import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CatalogTrack } from '../types/music';
import {
  BRAVAIS_METRICS,
  BRAVAIS_NARROW_VIEWPORT_PX,
  BRAVAIS_OVERSCAN,
  collectWallSlots,
  getBlockSize,
  getBlockSlots,
  getBravaisScale,
  layoutFocusedBlock,
  parseWallSlotKey,
  slotTrackIndex,
  type WallSlot,
} from '../wall/wallSlots';
import { createWallReflowCurve } from '../wall/wallReflowMotion';
import {
  BRAVAIS_TILT_DEG,
  getTiltReach,
  withTilt,
} from '../wall/posterComposition';
import {
  CLICK_DRAG_SLOP_PX,
  INERTIA_FRICTION,
  rubberBandOffset,
} from '../wall/rubberBand';
import { BravaisTile } from './BravaisTile';
import { BravaisSeamPoster } from './BravaisSeamPoster';

interface BravaisStageProps {
  playlistId: string;
  playlistName: string;
  tracks: readonly CatalogTrack[];
  searchQuery: string;
  currentTrack: CatalogTrack | null;
  isPlaying: boolean;
  daylight: boolean;
  lightsOut: boolean;
  posterTint: boolean;
  tiltEnabled: boolean;
  locateRequest: { trackId: string; seq: number } | null;
  onPlayTrack: (track: CatalogTrack) => void;
  onPlayToggle: (track: CatalogTrack) => void;
  onPlayAll: () => void;
  onShuffleAll: () => void;
  onOpenDetail: (track: CatalogTrack) => void;
  onPlayNext: (track: CatalogTrack) => void;
  onOpenDrawer: () => void;
  onClearSearch: () => void;
}

interface PlacedSlot {
  slot: WallSlot;
  track: CatalogTrack;
  trackNumber: number;
}

export const BravaisStage: React.FC<BravaisStageProps> = ({
  playlistId,
  playlistName,
  tracks,
  searchQuery,
  currentTrack,
  isPlaying,
  daylight,
  lightsOut,
  posterTint,
  tiltEnabled,
  locateRequest,
  onPlayTrack,
  onPlayToggle,
  onPlayAll,
  onShuffleAll,
  onOpenDetail,
  onPlayNext,
  onOpenDrawer,
  onClearSearch,
}) => {
  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1440,
    height: typeof window !== 'undefined' ? window.innerHeight : 900,
  }));

  const isNarrow = viewport.width < BRAVAIS_NARROW_VIEWPORT_PX;
  const [seamOpenDesktop, setSeamOpenDesktop] = useState(true);
  const [seamOpenMobile, setSeamOpenMobile] = useState(false);
  const seamOpen = isNarrow ? seamOpenMobile : seamOpenDesktop;

  const setSeamOpen = useCallback(
    (open: boolean) => {
      if (isNarrow) setSeamOpenMobile(open);
      else setSeamOpenDesktop(open);
    },
    [isNarrow]
  );

  const scale = getBravaisScale(viewport.width);
  const blockSize = useMemo(() => getBlockSize(BRAVAIS_METRICS), []);

  const seamWidth = useMemo(() => {
    if (!seamOpen) return 0;
    if (isNarrow) return Math.min(viewport.width - 24, 420);
    return Math.max(430, Math.min(560, Math.round(viewport.width * 0.39)));
  }, [seamOpen, isNarrow, viewport.width]);

  const activeTiltDeg = !isNarrow && seamOpen && tiltEnabled ? BRAVAIS_TILT_DEG : 0;

  // Camera position (world coordinates at top-left of wall area)
  const initialCamX = seamOpen && !isNarrow ? -((seamWidth + 24) / scale) : -32;
  const [camera, setCamera] = useState<{ x: number; y: number }>(() => ({
    x: initialCamX,
    y: -48,
  }));
  const cameraRef = useRef(camera);
  cameraRef.current = camera;

  const [expandedSlotKey, setExpandedSlotKey] = useState<string | null>(null);
  const [focusedSlotKey, setFocusedSlotKey] = useState<string | null>(null);

  const velocityRef = useRef({ vx: 0, vy: 0 });
  const dragStateRef = useRef<{
    active: boolean;
    pointerId: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    lastTime: number;
    didDrag: boolean;
  }>({
    active: false,
    pointerId: -1,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    lastTime: 0,
    didDrag: false,
  });

  const rafRef = useRef<number | null>(null);

  // Resize listener
  useEffect(() => {
    const onResize = () => {
      setViewport({ width: window.innerWidth, height: window.innerHeight });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Reset expansion and recenter cleanly when playlist or search changes
  const isFiltered = searchQuery.trim().length > 0;
  useEffect(() => {
    setExpandedSlotKey(null);
    setFocusedSlotKey(null);
    const nextX = !isNarrow && seamOpenDesktop ? -((seamWidth + 24) / scale) : -28;
    const nextY = isNarrow ? -24 : -48;
    velocityRef.current = { vx: 0, vy: 0 };
    setCamera({ x: nextX, y: nextY });
  }, [playlistId, isFiltered]); // eslint-disable-line react-hooks/exhaustive-deps

  // Smooth pan / rubber-band bounds for filtered mode
  const filteredBlockCols = Math.max(1, Math.ceil(Math.sqrt(Math.max(1, Math.ceil(tracks.length / 12)))));
  const filteredBlockRows = Math.max(1, Math.ceil(Math.ceil(tracks.length / 12) / filteredBlockCols));

  const getFilteredBounds = useCallback(() => {
    const worldW = filteredBlockCols * blockSize.width;
    const worldH = filteredBlockRows * blockSize.height;
    const visibleWorldW = (viewport.width - (!isNarrow && seamOpen ? seamWidth : 0)) / scale;
    const visibleWorldH = viewport.height / scale;
    const minX = -(!isNarrow && seamOpen ? seamWidth / scale : 0) - Math.max(0, worldW - visibleWorldW * 0.7);
    const maxX = -(!isNarrow && seamOpen ? seamWidth / scale : 0) + visibleWorldW * 0.15;
    const minY = -Math.max(0, worldH - visibleWorldH * 0.7);
    const maxY = visibleWorldH * 0.15;
    return { minX, maxX, minY, maxY };
  }, [filteredBlockCols, filteredBlockRows, blockSize, viewport, isNarrow, seamOpen, seamWidth, scale]);

  // Inertia & spring-back loop
  const ensureInertiaLoop = useCallback(() => {
    if (rafRef.current !== null) return;
    const step = () => {
      const v = velocityRef.current;
      let nextX = cameraRef.current.x - v.vx / scale;
      let nextY = cameraRef.current.y - v.vy / scale;
      v.vx *= INERTIA_FRICTION;
      v.vy *= INERTIA_FRICTION;

      if (isFiltered) {
        const b = getFilteredBounds();
        const clampedX = Math.max(b.minX, Math.min(b.maxX, nextX));
        const clampedY = Math.max(b.minY, Math.min(b.maxY, nextY));
        nextX += (clampedX - nextX) * 0.16;
        nextY += (clampedY - nextY) * 0.16;
      }

      const moved =
        Math.abs(nextX - cameraRef.current.x) > 0.05 || Math.abs(nextY - cameraRef.current.y) > 0.05;
      const moving = Math.hypot(v.vx, v.vy) > 0.35;

      if (moved) {
        setCamera({ x: nextX, y: nextY });
      }

      if (moving || (isFiltered && moved)) {
        rafRef.current = requestAnimationFrame(step);
      } else {
        v.vx = 0;
        v.vy = 0;
        rafRef.current = null;
      }
    };
    rafRef.current = requestAnimationFrame(step);
  }, [scale, isFiltered, getFilteredBounds]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  // Locate a track from Corner Tools Hub
  useEffect(() => {
    if (!locateRequest) return;
    const idx = tracks.findIndex((t) => t.id === locateRequest.trackId);
    if (idx === -1) return;

    let col = 0;
    let row = 0;
    let slotIndex = 0;

    if (isFiltered) {
      const blockIdx = Math.floor(idx / 12);
      slotIndex = idx % 12;
      col = blockIdx % filteredBlockCols;
      row = Math.floor(blockIdx / filteredBlockCols);
    } else {
      // Find deterministic slot near origin
      outer: for (let r = -2; r <= 6; r += 1) {
        for (let c = 0; c <= 8; c += 1) {
          for (let s = 0; s < 12; s += 1) {
            if (slotTrackIndex(c, r, s, tracks.length) === idx) {
              col = c;
              row = r;
              slotIndex = s;
              break outer;
            }
          }
        }
      }
    }

    const blockSlots = getBlockSlots(col, row, BRAVAIS_METRICS);
    const targetSlot = blockSlots[slotIndex];
    if (!targetSlot) return;

    const wallCenterScreenX = (!isNarrow && seamOpen ? seamWidth : 0) + (viewport.width - (!isNarrow && seamOpen ? seamWidth : 0)) / 2;
    const wallCenterScreenY = viewport.height / 2;
    setCamera({
      x: targetSlot.centerX - wallCenterScreenX / scale,
      y: targetSlot.centerY - wallCenterScreenY / scale,
    });
    setExpandedSlotKey(targetSlot.key);
    setFocusedSlotKey(targetSlot.key);
  }, [locateRequest]); // eslint-disable-line react-hooks/exhaustive-deps

  // Pointer drag handlers
  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!e.isPrimary || e.button !== 0 || dragStateRef.current.active) return;
    dragStateRef.current.didDrag = false;
    if ((e.target as Element).closest('button')) return;
    velocityRef.current = { vx: 0, vy: 0 };
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    dragStateRef.current = {
      active: true,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      lastTime: performance.now(),
      didDrag: false,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag.active || drag.pointerId !== e.pointerId) return;

    if (!drag.didDrag) {
      if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) <= CLICK_DRAG_SLOP_PX) return;
      drag.didDrag = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }

    const dx = e.clientX - drag.lastX;
    const dy = e.clientY - drag.lastY;
    const now = performance.now();
    const dt = Math.max(1, now - drag.lastTime);

    drag.lastX = e.clientX;
    drag.lastY = e.clientY;
    drag.lastTime = now;

    // Project pointer delta onto un-tilted world coordinates
    const rad = (-activeTiltDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const worldDx = dx * cos - dy * sin;
    const worldDy = dx * sin + dy * cos;

    velocityRef.current = {
      vx: (worldDx / dt) * 16,
      vy: (worldDy / dt) * 16,
    };

    let nextX = cameraRef.current.x - worldDx / scale;
    let nextY = cameraRef.current.y - worldDy / scale;

    if (isFiltered) {
      const b = getFilteredBounds();
      nextX = rubberBandOffset(nextX, b.minX, b.maxX);
      nextY = rubberBandOffset(nextY, b.minY, b.maxY);
    }

    setCamera({ x: nextX, y: nextY });
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag.active || drag.pointerId !== e.pointerId) return;
    drag.active = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (drag.didDrag) {
      ensureInertiaLoop();
    }
  };

  // Mouse wheel / trackpad panning
  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const rad = (-activeTiltDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const wx = e.deltaX * cos - e.deltaY * sin;
    const wy = e.deltaX * sin + e.deltaY * cos;

    let nextX = cameraRef.current.x + wx / scale;
    let nextY = cameraRef.current.y + wy / scale;
    if (isFiltered) {
      const b = getFilteredBounds();
      nextX = rubberBandOffset(nextX, b.minX, b.maxX);
      nextY = rubberBandOffset(nextY, b.minY, b.maxY);
    }
    setCamera({ x: nextX, y: nextY });
  };

  // Compute expanded reflow map
  const parsedExpanded = useMemo(
    () => (expandedSlotKey ? parseWallSlotKey(expandedSlotKey) : null),
    [expandedSlotKey]
  );

  const reflowMap = useMemo(() => {
    const map = new Map<string, WallSlot>();
    if (!parsedExpanded) return map;
    const reflowed = layoutFocusedBlock(
      parsedExpanded.column,
      parsedExpanded.row,
      parsedExpanded.slotIndex,
      BRAVAIS_METRICS
    );
    if (reflowed) {
      for (const s of reflowed) {
        map.set(s.key, s);
      }
    }
    return map;
  }, [parsedExpanded]);

  const reflowCurve = useMemo(() => createWallReflowCurve(blockSize.width * 0.5), [blockSize.width]);
  const [animatingBlock, setAnimatingBlock] = useState<{ column: number; row: number } | null>(null);

  useEffect(() => {
    if (parsedExpanded) {
      setAnimatingBlock({ column: parsedExpanded.column, row: parsedExpanded.row });
      return;
    }
    if (!animatingBlock) return;
    const timer = window.setTimeout(() => setAnimatingBlock(null), reflowCurve.durationMs + 80);
    return () => window.clearTimeout(timer);
  }, [parsedExpanded, reflowCurve.durationMs]); // eslint-disable-line react-hooks/exhaustive-deps

  // Tilt pivot at right edge of seam, vertical center of viewport
  const tilt = useMemo(
    () => ({
      deg: activeTiltDeg,
      pivotX: !isNarrow && seamOpen ? seamWidth : viewport.width / 2,
      pivotY: viewport.height / 2,
    }),
    [activeTiltDeg, isNarrow, seamOpen, seamWidth, viewport.width, viewport.height]
  );

  // Visible world bounds + tilt bleed
  const visibleBounds = useMemo(() => {
    const reach = getTiltReach(viewport, tilt);
    const overscanWorld = BRAVAIS_OVERSCAN / scale;
    return {
      left: camera.x - reach.left / scale - overscanWorld,
      right: camera.x + (viewport.width + reach.right) / scale + overscanWorld,
      top: camera.y - reach.top / scale - overscanWorld,
      bottom: camera.y + (viewport.height + reach.bottom) / scale + overscanWorld,
    };
  }, [camera.x, camera.y, viewport, tilt, scale]);

  // Collect visible slots
  const placedSlots: PlacedSlot[] = useMemo(() => {
    if (tracks.length === 0) return [];

    if (isFiltered) {
      const items: PlacedSlot[] = [];
      for (let i = 0; i < tracks.length; i += 1) {
        const blockIdx = Math.floor(i / 12);
        const slotIndex = i % 12;
        const col = blockIdx % filteredBlockCols;
        const row = Math.floor(blockIdx / filteredBlockCols);
        const blockSlots = getBlockSlots(col, row, BRAVAIS_METRICS);
        const baseSlot = blockSlots[slotIndex];
        if (!baseSlot) continue;
        const finalSlot = reflowMap.get(baseSlot.key) ?? baseSlot;
        items.push({
          slot: finalSlot,
          track: tracks[i],
          trackNumber: i + 1,
        });
      }
      return items;
    }

    const baseSlots = collectWallSlots(visibleBounds, BRAVAIS_METRICS, 168);
    return baseSlots.map((base) => {
      const finalSlot = reflowMap.get(base.key) ?? base;
      const idx = slotTrackIndex(base.column, base.row, base.slotIndex, tracks.length);
      return {
        slot: finalSlot,
        track: tracks[idx],
        trackNumber: idx + 1,
      };
    });
  }, [tracks, isFiltered, filteredBlockCols, visibleBounds, reflowMap]);

  const handleActivateTile = useCallback(
    (slot: WallSlot, track: CatalogTrack) => {
      setFocusedSlotKey(slot.key);
      if (expandedSlotKey === slot.key) {
        setExpandedSlotKey(null);
        return;
      }
      setExpandedSlotKey(slot.key);

      // Ensure expanded card has breathing room inside viewport
      const wallLeftPx = !isNarrow && seamOpen ? seamWidth : 0;
      const minScreenX = wallLeftPx + 24;
      const maxScreenX = viewport.width - 24;
      const screenLeft = (slot.x - cameraRef.current.x) * scale;
      const screenRight = screenLeft + slot.width * scale;
      const screenTop = (slot.y - cameraRef.current.y) * scale;
      const screenBottom = screenTop + slot.height * scale;

      let shiftX = 0;
      let shiftY = 0;
      if (screenLeft < minScreenX) shiftX = (screenLeft - minScreenX) / scale;
      else if (screenRight > maxScreenX) shiftX = (screenRight - maxScreenX) / scale;

      if (screenTop < 28) shiftY = (screenTop - 28) / scale;
      else if (screenBottom > viewport.height - 96) shiftY = (screenBottom - (viewport.height - 96)) / scale;

      if (shiftX !== 0 || shiftY !== 0) {
        setCamera({
          x: cameraRef.current.x + shiftX * 0.7,
          y: cameraRef.current.y + shiftY * 0.7,
        });
      }
      void track;
    },
    [expandedSlotKey, isNarrow, seamOpen, seamWidth, viewport.width, viewport.height, scale]
  );

  // Keyboard navigation
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if (e.key === 'Escape' && expandedSlotKey) {
        setExpandedSlotKey(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [expandedSlotKey]);

  const worldTransform = withTilt(
    `translate3d(${(-camera.x * scale).toFixed(2)}px, ${(-camera.y * scale).toFixed(2)}px, 0) scale(${scale})`,
    tilt
  );

  const seamTrackTransform = !isNarrow && activeTiltDeg !== 0
    ? `translate(${tilt.pivotX}px, ${tilt.pivotY}px) rotate(${tilt.deg}deg) translate(${-tilt.pivotX}px, ${-tilt.pivotY}px)`
    : '';

  return (
    <main
      className={`lattice-root bravais-root has-vignette${daylight ? ' is-daylight' : ''}${
        lightsOut ? ' is-lights-out' : ''
      }${posterTint ? ' has-poster-tint' : ''}${seamOpen && !isNarrow ? ' has-poster-wall' : ''}`}
      data-playlist-id={playlistId}
      data-playlist-name={playlistName}
    >
      {/* Top concise context pill when seam is collapsed */}
      {!seamOpen && (
        <div className="bravais-top-pill">
          <strong>{playlistName}</strong>
          <span>·</span>
          <span>{tracks.length} 首</span>
          {searchQuery.trim() && (
            <button type="button" className="bravais-top-pill-btn" onClick={onClearSearch}>
              清除筛选
            </button>
          )}
        </div>
      )}

      {/* Interactive Poster Wall Canvas */}
      <div
        className="lattice-field"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) handlePointerUp(e);
        }}
        onWheel={handleWheel}
        onClickCapture={(e) => {
          if (e.detail > 0 && dragStateRef.current.didDrag) e.stopPropagation();
        }}
        onClick={(e) => {
          if (!(e.target as Element).closest('.bravais-tile-face')) {
            setExpandedSlotKey(null);
          }
        }}
      >
        <div className="lattice-world" style={{ transform: worldTransform }}>
          {placedSlots.map(({ slot, track, trackNumber }) => {
            const activeBlock = parsedExpanded ?? animatingBlock;
            const inReflowBlock =
              activeBlock !== null &&
              slot.column === activeBlock.column &&
              slot.row === activeBlock.row;
            return (
              <BravaisTile
                key={slot.key}
                slot={slot}
                track={track}
                trackNumber={trackNumber}
                expanded={slot.key === expandedSlotKey}
                isCurrent={currentTrack?.id === track.id}
                isPlaying={isPlaying}
                isFocused={slot.key === focusedSlotKey}
                inReflowBlock={inReflowBlock}
                reflowDurationMs={reflowCurve.durationMs}
                reflowEaseCss={reflowCurve.css}
                onActivate={handleActivateTile}
                onPlayToggle={onPlayToggle}
                onOpenDetail={onOpenDetail}
                onPlayNext={onPlayNext}
                onCollapse={() => setExpandedSlotKey(null)}
              />
            );
          })}
        </div>
      </div>

      {/* Empty Search Fallback */}
      {tracks.length === 0 && (
        <div className="bravais-empty-wall">
          <div className="bravais-empty-wall-card">
            <h3>没有匹配的曲目</h3>
            <p>当前筛选关键词“{searchQuery}”在歌单《{playlistName}》中未找到结果。</p>
            <button type="button" className="detail-btn is-primary" onClick={onClearSearch}>
              清除搜索条件
            </button>
          </div>
        </div>
      )}

      {/* Left Tempera Seam Poster */}
      {seamOpen ? (
        <div className="bravais-seam-track" style={{ transform: seamTrackTransform }}>
          <aside
            className="bravais-seam"
            data-bravais-seam="poster"
            style={{ width: seamWidth }}
          >
            <div className="bravais-seam-content">
              <BravaisSeamPoster
                playlistId={playlistId}
                playlistName={playlistName}
                tracks={tracks}
                currentTrack={currentTrack}
                searchQuery={searchQuery}
                width={seamWidth}
                height={viewport.height}
                tiltDeg={activeTiltDeg}
                onPlayAll={onPlayAll}
                onShuffleAll={onShuffleAll}
                onPlayTrack={onPlayTrack}
                onOpenDrawer={onOpenDrawer}
                onCollapse={() => setSeamOpen(false)}
              />
            </div>
          </aside>
        </div>
      ) : (
        <button
          type="button"
          className="bravais-seam-tab"
          onClick={() => setSeamOpen(true)}
          aria-label="展开歌单海报"
          title="展开歌单海报"
        >
          {playlistName}
        </button>
      )}
    </main>
  );
};
