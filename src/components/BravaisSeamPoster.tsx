import React, { useMemo } from 'react';
import { ListMusic, PanelLeftClose, Play, Shuffle } from 'lucide-react';
import type { CatalogTrack } from '../types/music';
import {
  BRAVAIS_POSTER_SHAPE_RISE,
  posterSafeArea,
  posterShapeClipPath,
  resolvePosterComposition,
  risePosterPoints,
  scrapWords,
  splitHeroWord,
} from '../wall/posterComposition';
import { CoverImg } from './CoverImg';

interface BravaisSeamPosterProps {
  playlistId: string;
  playlistName: string;
  tracks: readonly CatalogTrack[];
  currentTrack: CatalogTrack | null;
  searchQuery: string;
  width: number;
  height: number;
  tiltDeg: number;
  onPlayAll: () => void;
  onShuffleAll: () => void;
  onPlayTrack: (track: CatalogTrack) => void;
  onOpenDrawer: () => void;
  onCollapse: () => void;
}

const nameColumns = (name: string) => {
  const chars = [...name];
  const wide = chars.filter((c) => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(c)).length;
  return Math.max(2.5, wide * 1.04 + (chars.length - wide) * 0.62);
};

export const BravaisSeamPoster: React.FC<BravaisSeamPosterProps> = ({
  playlistId,
  playlistName,
  tracks,
  currentTrack,
  searchQuery,
  width,
  height,
  tiltDeg,
  onPlayAll,
  onShuffleAll,
  onPlayTrack,
  onOpenDrawer,
  onCollapse,
}) => {
  const composition = useMemo(() => resolvePosterComposition(playlistId), [playlistId]);
  const topTracks = useMemo(() => tracks.slice(0, 3), [tracks]);
  const scraps = useMemo(() => scrapWords(topTracks.map((t) => t.title)), [topTracks]);
  const safeArea = useMemo(
    () => posterSafeArea({ width, height, deg: tiltDeg }),
    [width, height, tiltDeg]
  );

  const portraitTrack =
    currentTrack && tracks.some((t) => t.id === currentTrack.id)
      ? currentTrack
      : tracks.find((t) => Boolean(t.coverUrl)) ?? tracks[0] ?? null;

  const clipPath = useMemo(() => posterShapeClipPath(composition.shape), [composition.shape]);
  const risenPoints = useMemo(() => {
    if (composition.shape.kind !== 'polygon') return null;
    return risePosterPoints(composition.shape.points)
      .map(([x, y]) => `${x},${y + BRAVAIS_POSTER_SHAPE_RISE}`)
      .join(' ');
  }, [composition.shape]);

  const cols = nameColumns(playlistName);
  const kicker = searchQuery.trim() ? 'SEARCH' : 'PLAYLIST';

  return (
    <section
      className="bravais-poster"
      aria-label={`${playlistName} 海报`}
      style={
        {
          '--bravais-poster-name-columns': cols.toFixed(2),
          '--bravais-poster-safe-scale': safeArea.scale.toFixed(4),
          '--bravais-poster-safe-y': `${safeArea.offsetY.toFixed(1)}px`,
        } as React.CSSProperties
      }
    >
      {/* Decorative Tempera collage backdrop */}
      <div className="bravais-poster-ground" aria-hidden="true">
        <div className="bravais-poster-backdrop">
          {portraitTrack && <CoverImg src={portraitTrack.coverUrl} alt="" eager />}
        </div>

        <div
          className="bravais-poster-shape-ghost"
          style={{
            clipPath,
            transform: `translate(${composition.ghost.x}px, ${composition.ghost.y}px)`,
          }}
        />

        <div className="bravais-poster-shape" style={{ clipPath }}>
          <div className="bravais-poster-portrait">
            {portraitTrack && <CoverImg src={portraitTrack.coverUrl} alt="" eager />}
          </div>
        </div>

        {composition.shape.kind === 'polygon' && risenPoints ? (
          <svg
            className="bravais-poster-shape-edge"
            viewBox={`0 0 100 ${100 + BRAVAIS_POSTER_SHAPE_RISE}`}
            preserveAspectRatio="none"
          >
            <polygon points={risenPoints} />
          </svg>
        ) : composition.shape.kind === 'circle' ? (
          <div
            className="bravais-poster-shape-ring"
            style={{
              left: `${composition.shape.cx}%`,
              top: `${composition.shape.cy + BRAVAIS_POSTER_SHAPE_RISE}cqh`,
            }}
          />
        ) : null}

        <div className="bravais-poster-grain" />

        {composition.through.map((line, i) => (
          <div
            key={i}
            className={`bravais-poster-through${i === 1 ? ' is-1' : ''}`}
            style={{ top: `${line.y}%`, transform: `rotate(${line.deg}deg)` }}
          />
        ))}

        <div className="bravais-poster-corners">
          <i className="is-tl" />
          <i className="is-tr" />
          <i className="is-bl" />
          <i className="is-br" />
        </div>

        <div className="bravais-poster-finder">
          <i className="is-l" />
          <i className="is-r" />
        </div>

        <div
          className="bravais-poster-hatch"
          data-side={composition.hatch.side}
          style={{ top: `${composition.hatch.y}%` }}
        >
          <i />
          <i />
        </div>

        <div
          className="bravais-poster-dots"
          style={{ left: `${composition.dots.x}%`, top: `${composition.dots.y}%` }}
        >
          ···
        </div>

        {scraps.map((word, idx) => {
          const spot = composition.scraps[idx];
          if (!spot) return null;
          return (
            <span
              key={word}
              className="bravais-poster-scrap"
              style={{
                left: `${spot.x}%`,
                top: `${spot.y}%`,
                fontSize: `${spot.size}cqh`,
                transform: `rotate(${spot.deg}deg)`,
                opacity: spot.opacity,
              }}
            >
              {word}
            </span>
          );
        })}
      </div>

      {/* Foreground interactive typography & actions */}
      <div className="bravais-poster-ui">
        <div className="bravais-poster-top">
          <div className="bravais-poster-crumbs">
            <span>MusicArch</span>
            <span>/</span>
            <span>Folia Bravais</span>
          </div>
          <button
            type="button"
            className="bravais-poster-collapse"
            onClick={onCollapse}
            aria-label="收起左侧海报"
            title="收起左侧海报"
          >
            <PanelLeftClose size={14} />
            <span>收起</span>
          </button>
        </div>

        <div className="bravais-poster-title">
          <span className="bravais-poster-kicker" aria-hidden="true">
            {kicker}
          </span>
          <h1 className="bravais-poster-name" data-text={playlistName} title={playlistName}>
            {playlistName}
          </h1>
        </div>

        <div className="bravais-poster-bottom">
          <div className="bravais-poster-count">
            <span className="bravais-poster-count-number" data-text={String(tracks.length)}>
              {tracks.length}
            </span>
            <span className="bravais-poster-count-unit">首曲目</span>
          </div>

          {topTracks.length > 0 && (
            <ol className="bravais-poster-songs" aria-label="精选曲目">
              {topTracks.map((tr, idx) => {
                const words = splitHeroWord(tr.title);
                return (
                  <li key={tr.id}>
                    <button
                      type="button"
                      className="bravais-poster-song"
                      onClick={() => onPlayTrack(tr)}
                      title={`播放 ${tr.title} — ${tr.artist}`}
                    >
                      <span className="bravais-poster-song-index">
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      <span className="bravais-poster-song-title">
                        {words.map((w, wi) => (
                          <span key={wi} className={w.hero ? 'is-hero' : undefined}>
                            {w.text}
                          </span>
                        ))}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          )}

          <div className="bravais-poster-actions">
            <div className="bravais-split-button">
              <button
                type="button"
                className="bravais-poster-button is-primary is-split-main"
                onClick={onPlayAll}
                disabled={tracks.length === 0}
              >
                <Play size={16} fill="currentColor" />
                <span>播放全部</span>
              </button>
              <button
                type="button"
                className="bravais-poster-button is-primary is-split-side"
                onClick={onShuffleAll}
                disabled={tracks.length === 0}
                aria-label="随机播放全部"
                title="随机播放全部"
              >
                <Shuffle size={16} />
              </button>
            </div>
            <button
              type="button"
              className="bravais-poster-button"
              onClick={onOpenDrawer}
            >
              <ListMusic size={16} />
              <span>曲目列表</span>
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};
