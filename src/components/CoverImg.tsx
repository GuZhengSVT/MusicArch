import React, { useState } from 'react';
import { PLACEHOLDER_COVER_URL } from '../lib/dataLoader';

interface CoverImgProps {
  src?: string;
  alt: string;
  className?: string;
  eager?: boolean;
}

export const CoverImg: React.FC<CoverImgProps> = ({ src, alt, className, eager = false }) => {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const effectiveSrc = !src || failedSrc === src ? PLACEHOLDER_COVER_URL : src;

  return (
    <img
      src={effectiveSrc}
      alt={alt}
      className={className}
      referrerPolicy="no-referrer"
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
      draggable={false}
      onError={() => {
        if (src && failedSrc !== src) {
          setFailedSrc(src);
        }
      }}
    />
  );
};
