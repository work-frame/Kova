import { useEffect, useId, useRef, useState } from 'react';
import { cn } from '@/utils/cn';

export interface LiquidImageProps {
  src: string;
  alt: string;
  className?: string;
  imgClassName?: string;
  bare?: boolean;
  maxScale?: number;
  loading?: 'eager' | 'lazy';
  placeholderLabel?: string;
}

export function LiquidImage({
  src,
  alt,
  className,
  imgClassName,
  bare = false,
  maxScale = 26,
  loading = 'lazy',
  placeholderLabel,
}: LiquidImageProps) {
  const rawId = useId();
  const filterId = `kova-liquid-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const turbRef = useRef<SVGFETurbulenceElement | null>(null);
  const dispRef = useRef<SVGFEDisplacementMapElement | null>(null);

  const [hovered, setHovered] = useState(false);
  const [imgError, setImgError] = useState(false);

  const hoveredRef = useRef(false);
  hoveredRef.current = hovered;

  useEffect(() => {
    setImgError(false);
  }, [src]);

  // Spring physics for SVG turbulence + displacement (tension: 140, friction: 13)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const isReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const isMobile = window.innerWidth <= 768;
    if (isReduced || isMobile) return;

    let rafId = 0;
    let scale = 1;
    let velScale = 0;
    let freq = 0.009;
    let velFreq = 0;
    let lastTime = performance.now();

    const tension = 140;
    const friction = 13;

    const tick = (now: number) => {
      const dt = Math.min(0.032, Math.max(0.004, (now - lastTime) / 1000));
      lastTime = now;

      const targetScale = hoveredRef.current ? maxScale : 1;
      const targetFreq = hoveredRef.current ? 0.022 : 0.009;

      const forceScale = (targetScale - scale) * tension - velScale * friction;
      velScale += forceScale * dt;
      scale += velScale * dt;

      const forceFreq = (targetFreq - freq) * tension - velFreq * friction;
      velFreq += forceFreq * dt;
      freq += velFreq * dt;

      if (dispRef.current) {
        dispRef.current.setAttribute('scale', scale.toFixed(2));
      }
      if (turbRef.current) {
        turbRef.current.setAttribute(
          'baseFrequency',
          `${freq.toFixed(4)} ${(freq * 1.15).toFixed(4)}`
        );
      }

      const settled =
        Math.abs(targetScale - scale) < 0.05 &&
        Math.abs(velScale) < 0.05 &&
        Math.abs(targetFreq - freq) < 0.0002 &&
        Math.abs(velFreq) < 0.0002;

      if (!settled) {
        rafId = requestAnimationFrame(tick);
      } else {
        if (dispRef.current) dispRef.current.setAttribute('scale', String(targetScale));
        if (turbRef.current) {
          turbRef.current.setAttribute(
            'baseFrequency',
            `${targetFreq} ${(targetFreq * 1.15).toFixed(4)}`
          );
        }
        rafId = 0;
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [hovered, maxScale]);

  return (
    <figure
      role="img"
      aria-label={alt}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className={cn(
        'relative overflow-hidden select-none',
        !bare && 'bg-[#111114]',
        className
      )}
    >
      {/* Inline SVG Displacement Filter */}
      <svg
        width="0"
        height="0"
        className="pointer-events-none absolute"
        aria-hidden="true"
      >
        <defs>
          <filter id={filterId} x="-10%" y="-10%" width="120%" height="120%">
            <feTurbulence
              ref={turbRef}
              type="fractalNoise"
              baseFrequency="0.009 0.0104"
              numOctaves="2"
              seed="4"
              result="noise"
            />
            <feDisplacementMap
              ref={dispRef}
              in="SourceGraphic"
              in2="noise"
              scale="1"
              xChannelSelector="R"
              yChannelSelector="G"
            />
          </filter>
        </defs>
      </svg>

      {/* Branded Placeholder if missing */}
      {imgError ? (
        <div
          className="absolute inset-0 flex items-center justify-center p-6 text-center"
          style={{
            background:
              'radial-gradient(130% 130% at 30% 15%, var(--surface-2), var(--background))',
          }}
        >
          <span className="font-display text-2xl uppercase tracking-[-0.01em] text-[#807f78]">
            {placeholderLabel ?? alt}
          </span>
        </div>
      ) : (
        <img
          src={src}
          alt={alt}
          loading={loading}
          onError={() => setImgError(true)}
          style={{ filter: `url(#${filterId})` }}
          className={cn(
            'h-full w-full object-cover transition-transform duration-700 ease-[cubic-bezier(0.16,1,0.3,1)]',
            !bare && hovered && 'scale-[1.035]',
            imgClassName
          )}
        />
      )}

      {/* Non-bare editorial overlays */}
      {!bare && !imgError && (
        <>
          {/* Persistent radial vignette */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                'radial-gradient(120% 120% at 50% 120%, color-mix(in srgb, #08080a 72%, transparent), transparent 62%)',
            }}
          />

          {/* Grayscale -> color veil reveal (desktop hover) */}
          <div
            aria-hidden="true"
            className={cn(
              'pointer-events-none absolute inset-0 hidden md:block transition-opacity duration-[380ms] ease-out',
              hovered ? 'opacity-0' : 'opacity-[0.82]'
            )}
            style={{
              backgroundColor: '#08080a',
              mixBlendMode: 'color',
            }}
          />

          {/* Diagonal accent glow sweep */}
          <div
            aria-hidden="true"
            className={cn(
              'pointer-events-none absolute inset-0 hidden md:block transition-opacity duration-[340ms] ease-out',
              hovered ? 'opacity-100' : 'opacity-0'
            )}
            style={{
              background:
                'linear-gradient(120deg, transparent 30%, color-mix(in srgb, #ff3b1d 35%, transparent) 50%, transparent 70%)',
            }}
          />
        </>
      )}
    </figure>
  );
}
