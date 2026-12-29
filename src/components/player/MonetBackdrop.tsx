import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { useMonetDrift } from '../../lib/monetDrift';
import type { BackdropMode, CoverPalette } from './playerDetailTypes';

export interface MonetBackdropProps {
  coverUrl?: string;
  mode: BackdropMode;
  daylight: boolean;
  isPlaying: boolean;
  palette: CoverPalette | null;
}

interface CrossfadeState {
  activeUrl: string | null;
  previousUrl: string | null;
  /** True for the initial paint frame of a newly swapped active image so opacity transitions 0 -> 1. */
  activeEntering: boolean;
  /** True when clearing to no cover so the previous layer fades smoothly to 0. */
  previousFadingOut: boolean;
}

const CROSSFADE_MS = 750;
const CLEANUP_DELAY_MS = CROSSFADE_MS + 60;

export function MonetBackdrop({
  coverUrl,
  mode,
  daylight,
  isPlaying,
  palette,
}: MonetBackdropProps) {
  const driftRef = useRef<HTMLDivElement | null>(null);
  const grainFilterId = useId();

  const [crossfade, setCrossfade] = useState<CrossfadeState>(() => ({
    activeUrl: coverUrl ?? null,
    previousUrl: null,
    activeEntering: false,
    previousFadingOut: false,
  }));

  const currentActiveRef = useRef<string | null>(crossfade.activeUrl);
  currentActiveRef.current = crossfade.activeUrl;

  const showPhotoWash = mode !== 'minimal';
  const driftStrength = mode === 'full-overlay' ? 0.85 : 1;

  useMonetDrift(driftRef, showPhotoWash && isPlaying && Boolean(crossfade.activeUrl), driftStrength);

  useEffect(() => {
    const targetUrl = coverUrl ?? null;
    const currentUrl = currentActiveRef.current;
    if (targetUrl === currentUrl) {
      return;
    }

    let cancelled = false;
    let rafA = 0;
    let rafB = 0;
    let cleanupTimer = 0;

    const triggerFadeToEmpty = () => {
      if (!currentUrl) {
        setCrossfade({
          activeUrl: null,
          previousUrl: null,
          activeEntering: false,
          previousFadingOut: false,
        });
        return;
      }

      setCrossfade({
        activeUrl: null,
        previousUrl: currentUrl,
        activeEntering: false,
        previousFadingOut: false,
      });

      rafA = window.requestAnimationFrame(() => {
        if (cancelled) return;
        rafB = window.requestAnimationFrame(() => {
          if (cancelled) return;
          setCrossfade((prev) =>
            prev.previousUrl === currentUrl && prev.activeUrl === null
              ? { ...prev, previousFadingOut: true }
              : prev
          );
          cleanupTimer = window.setTimeout(() => {
            if (cancelled) return;
            setCrossfade((prev) =>
              prev.activeUrl === null
                ? {
                    activeUrl: null,
                    previousUrl: null,
                    activeEntering: false,
                    previousFadingOut: false,
                  }
                : prev
            );
          }, CLEANUP_DELAY_MS);
        });
      });
    };

    const commitDecodedCover = (loadedUrl: string) => {
      if (cancelled) return;
      const baseUrl = currentActiveRef.current;

      setCrossfade({
        activeUrl: loadedUrl,
        previousUrl: baseUrl && baseUrl !== loadedUrl ? baseUrl : null,
        activeEntering: true,
        previousFadingOut: false,
      });

      rafA = window.requestAnimationFrame(() => {
        if (cancelled) return;
        rafB = window.requestAnimationFrame(() => {
          if (cancelled) return;
          setCrossfade((prev) =>
            prev.activeUrl === loadedUrl ? { ...prev, activeEntering: false } : prev
          );
          cleanupTimer = window.setTimeout(() => {
            if (cancelled) return;
            setCrossfade((prev) =>
              prev.activeUrl === loadedUrl ? { ...prev, previousUrl: null } : prev
            );
          }, CLEANUP_DELAY_MS);
        });
      });
    };

    if (!showPhotoWash) {
      setCrossfade({
        activeUrl: targetUrl,
        previousUrl: null,
        activeEntering: false,
        previousFadingOut: false,
      });
      return;
    }

    if (!targetUrl) {
      triggerFadeToEmpty();
      return () => {
        cancelled = true;
        if (rafA) window.cancelAnimationFrame(rafA);
        if (rafB) window.cancelAnimationFrame(rafB);
        if (cleanupTimer) window.clearTimeout(cleanupTimer);
      };
    }

    // Keep previous cover visible underneath while the new cover preloads & decodes.
    const preloader = new Image();
    preloader.referrerPolicy = 'no-referrer';
    preloader.decoding = 'async';
    let handled = false;

    const handleReady = () => {
      if (handled || cancelled) return;
      handled = true;
      preloader.onload = null;
      preloader.onerror = null;
      if (typeof preloader.decode === 'function') {
        void preloader
          .decode()
          .catch(() => undefined)
          .then(() => {
            if (!cancelled) commitDecodedCover(targetUrl);
          });
      } else {
        commitDecodedCover(targetUrl);
      }
    };

    preloader.onload = handleReady;
    preloader.onerror = () => {
      if (handled || cancelled) return;
      handled = true;
      preloader.onload = null;
      preloader.onerror = null;
      triggerFadeToEmpty();
    };
    preloader.src = targetUrl;

    if (preloader.complete && preloader.naturalWidth > 0) {
      handleReady();
    }

    return () => {
      cancelled = true;
      preloader.onload = null;
      preloader.onerror = null;
      if (rafA) window.cancelAnimationFrame(rafA);
      if (rafB) window.cancelAnimationFrame(rafB);
      if (cleanupTimer) window.clearTimeout(cleanupTimer);
    };
  }, [coverUrl, showPhotoWash]);

  const rootStyle = {
    '--monet-accent': palette?.accent ?? (daylight ? 'rgb(112 126 146)' : 'rgb(156 168 186)'),
    '--monet-secondary': palette?.secondary ?? (daylight ? 'rgb(156 134 120)' : 'rgb(118 104 134)'),
    '--monet-ambient': palette?.ambient ?? (daylight ? 'rgb(228 224 218)' : 'rgb(22 24 30)'),
  } as CSSProperties;

  return (
    <div
      className={daylight ? 'monet-bg is-daylight' : 'monet-bg'}
      data-backdrop-mode={mode}
      style={rootStyle}
      aria-hidden="true"
    >
      <div className="monet-bg-ground" />

      {showPhotoWash && (crossfade.previousUrl || crossfade.activeUrl) ? (
        <div className="monet-bg-photo-shell">
          <div className="monet-bg-drift" ref={driftRef}>
            {crossfade.previousUrl ? (
              <img
                key={`prev:${crossfade.previousUrl}`}
                className={
                  crossfade.previousFadingOut
                    ? 'monet-bg-img monet-bg-img--prev monet-bg-img--hidden'
                    : 'monet-bg-img monet-bg-img--prev'
                }
                src={crossfade.previousUrl}
                alt=""
                referrerPolicy="no-referrer"
                decoding="async"
                draggable={false}
              />
            ) : null}

            {crossfade.activeUrl ? (
              <img
                key={`active:${crossfade.activeUrl}`}
                className={
                  crossfade.activeEntering
                    ? 'monet-bg-img monet-bg-img--active monet-bg-img--hidden'
                    : 'monet-bg-img monet-bg-img--active'
                }
                src={crossfade.activeUrl}
                alt=""
                referrerPolicy="no-referrer"
                decoding="async"
                draggable={false}
              />
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="monet-bg-bloom" />
      <div className="monet-bg-veil" />

      <svg className="monet-bg-grain" aria-hidden="true" focusable="false">
        <filter id={grainFilterId}>
          <feTurbulence
            type="fractalNoise"
            baseFrequency="0.74"
            numOctaves="3"
            stitchTiles="stitch"
          />
          <feColorMatrix type="saturate" values="0" />
        </filter>
        <rect width="100%" height="100%" filter={`url(#${grainFilterId})`} />
      </svg>
    </div>
  );
}
