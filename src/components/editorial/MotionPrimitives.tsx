import React, { useEffect, useRef, useState } from 'react';
import { cn } from '@/utils/cn';

function useInViewOnce(ref: React.RefObject<HTMLElement | null>) {
  const [inView, setInView] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    if (
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      setInView(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setInView(true);
            observer.unobserve(el);
            break;
          }
        }
      },
      { threshold: 0 }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);

  return inView;
}

export function Eyebrow({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex items-center gap-3 text-[13px] font-medium uppercase tracking-[0.22em] leading-[1.2] text-[#807f78]',
        className
      )}
    >
      <span
        className="h-2 w-2 shrink-0 rounded-full bg-[#ff3b1d]"
        aria-hidden="true"
      />
      <span>{children}</span>
    </div>
  );
}

export function SplitChars({
  text,
  delayMs = 0,
  charStaggerMs = 52,
  durationMs = 900,
  immediate = true,
  className,
}: {
  text: string;
  delayMs?: number;
  charStaggerMs?: number;
  durationMs?: number;
  immediate?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const inView = useInViewOnce(ref);
  const [mountedReady, setMountedReady] = useState(false);

  useEffect(() => {
    if (!immediate) return;
    const id = requestAnimationFrame(() => setMountedReady(true));
    return () => cancelAnimationFrame(id);
  }, [immediate]);

  const active = immediate ? mountedReady : inView;

  return (
    <span ref={ref} className={cn('inline-block overflow-hidden align-top', className)}>
      {Array.from(text).map((char, idx) => (
        <span
          key={`${char}-${idx}`}
          className={cn('kova-split-unit', active && 'is-revealed')}
          style={{
            transitionDuration: `${durationMs}ms`,
            transitionDelay: `${delayMs + idx * charStaggerMs}ms`,
          }}
        >
          {char === ' ' ? '\u00A0' : char}
        </span>
      ))}
    </span>
  );
}

export function SplitLines({
  lines,
  delayMs = 0,
  lineStaggerMs = 90,
  durationMs = 850,
  immediate = false,
  className,
  lineClassName,
}: {
  lines: string[];
  delayMs?: number;
  lineStaggerMs?: number;
  durationMs?: number;
  immediate?: boolean;
  className?: string;
  lineClassName?: string;
}) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const inView = useInViewOnce(ref);
  const [mountedReady, setMountedReady] = useState(false);

  useEffect(() => {
    if (!immediate) return;
    const id = requestAnimationFrame(() => setMountedReady(true));
    return () => cancelAnimationFrame(id);
  }, [immediate]);

  const active = immediate ? mountedReady : inView;

  return (
    <span ref={ref} className={cn('block', className)}>
      {lines.map((line, idx) => (
        <span
          key={`${line}-${idx}`}
          className={cn('block overflow-hidden', lineClassName)}
        >
          <span
            className={cn('kova-split-unit block', active && 'is-revealed')}
            style={{
              transitionDuration: `${durationMs}ms`,
              transitionDelay: `${delayMs + idx * lineStaggerMs}ms`,
            }}
          >
            {line}
          </span>
        </span>
      ))}
    </span>
  );
}

export function SplitWords({
  text,
  retriggerKey,
  wordStaggerMs = 22,
  className,
}: {
  text: string;
  retriggerKey?: string | number;
  wordStaggerMs?: number;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const inView = useInViewOnce(ref);
  const [revealed, setRevealed] = useState(false);

  useEffect(() => {
    if (!inView) return;
    setRevealed(false);
    const id = requestAnimationFrame(() => {
      requestAnimationFrame(() => setRevealed(true));
    });
    return () => cancelAnimationFrame(id);
  }, [inView, retriggerKey]);

  const words = text.split(' ');

  return (
    <span ref={ref} className={cn('inline', className)}>
      {words.map((word, idx) => (
        <React.Fragment key={`${retriggerKey ?? 'w'}-${idx}`}>
          <span className="inline-block overflow-hidden align-top">
            <span
              className={cn('kova-word-unit', revealed && 'is-revealed')}
              style={{ transitionDelay: `${idx * wordStaggerMs}ms` }}
            >
              {word}
            </span>
          </span>
          {idx < words.length - 1 ? ' ' : ''}
        </React.Fragment>
      ))}
    </span>
  );
}

export function RevealBlock({
  children,
  delayMs = 0,
  immediate = false,
  className,
}: {
  children: React.ReactNode;
  delayMs?: number;
  immediate?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const inView = useInViewOnce(ref);
  const [mountedReady, setMountedReady] = useState(false);

  useEffect(() => {
    if (!immediate) return;
    const id = requestAnimationFrame(() => setMountedReady(true));
    return () => cancelAnimationFrame(id);
  }, [immediate]);

  const active = immediate ? mountedReady : inView;

  return (
    <div
      ref={ref}
      className={cn('kova-reveal-block', active && 'is-revealed', className)}
      style={{ transitionDelay: `${delayMs}ms` }}
    >
      {children}
    </div>
  );
}
