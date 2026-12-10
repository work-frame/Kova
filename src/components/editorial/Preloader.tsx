import { useEffect, useState } from 'react';
import { cn } from '@/utils/cn';
import { KovaLockup } from '@/components/brand/Logo';

const PRELOADER_SESSION_KEY = 'kova_preloader_shown';

export function Preloader({
  onPauseScroll,
  onResumeScroll,
  onComplete,
}: {
  onPauseScroll?: () => void;
  onResumeScroll?: () => void;
  onComplete?: () => void;
}) {
  const [shouldRender, setShouldRender] = useState(() => {
    if (typeof window === 'undefined') return false;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
    return !sessionStorage.getItem(PRELOADER_SESSION_KEY);
  });

  const [count, setCount] = useState(0);
  const [fadingLabels, setFadingLabels] = useState(false);
  const [wiping, setWiping] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!shouldRender) {
      onResumeScroll?.();
      onComplete?.();
      return;
    }

    onPauseScroll?.();
    window.scrollTo(0, 0);

    const duration = 1750;
    const start = performance.now();
    let rafId = 0;
    let fadeTimer = 0;
    let wipeTimer = 0;
    let doneTimer = 0;

    const tick = (now: number) => {
      const elapsed = now - start;
      const progress = Math.min(1, elapsed / duration);
      // Slight gentle ease near the end while remaining linear-ish
      const eased = progress < 0.85 ? progress / 0.85 * 0.88 : 0.88 + ((progress - 0.85) / 0.15) * 0.12;
      setCount(Math.min(100, Math.round(eased * 100)));

      if (progress < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        setCount(100);
        setFadingLabels(true);
        fadeTimer = window.setTimeout(() => {
          setWiping(true);
          wipeTimer = window.setTimeout(() => {
            sessionStorage.setItem(PRELOADER_SESSION_KEY, '1');
            setDone(true);
            setShouldRender(false);
            onResumeScroll?.();
            onComplete?.();
          }, 680);
        }, 220);
      }
    };

    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      window.clearTimeout(fadeTimer);
      window.clearTimeout(wipeTimer);
      window.clearTimeout(doneTimer);
    };
  }, [shouldRender, onPauseScroll, onResumeScroll, onComplete]);

  if (!shouldRender || done) return null;

  return (
    <div
      aria-hidden={wiping}
      className={cn(
        'fixed inset-0 z-[100] flex flex-col items-start justify-end gap-3 p-[var(--gutter)] sm:flex-row sm:items-end sm:justify-between sm:gap-4',
        'transition-transform duration-[650ms] ease-[cubic-bezier(0.22,1,0.36,1)]',
        wiping ? '-translate-y-full pointer-events-none' : 'translate-y-0'
      )}
    >
      <div className="absolute inset-0 -z-10 bg-[#08080a]" />

      <div
        className={cn(
          'transition-opacity duration-300',
          fadingLabels ? 'opacity-0' : 'opacity-100'
        )}
      >
        <p className="text-[#f3f1ea]">
          <span className="sr-only">KOVA</span>
          <KovaLockup className="text-[28px] sm:text-[34px]" markClassName="text-[#ff3b1d]" />
        </p>
        <p className="mt-1.5 font-mono text-[11px] uppercase tracking-[0.22em] text-[#807f78]">
          Series 04 · Daily Motion
        </p>
      </div>

      <div
        className={cn(
          'font-display text-7xl sm:text-[7.5rem] leading-none tabular-nums text-[#f3f1ea] transition-opacity duration-300',
          fadingLabels ? 'opacity-0' : 'opacity-100'
        )}
      >
        <span>{count}</span>
        <span className="text-[#ff3b1d]">%</span>
      </div>
    </div>
  );
}
