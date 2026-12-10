import { cn } from '@/utils/cn';
import {
  KOVA_MARK_PATH,
  KOVA_MARK_VIEWBOX,
  KOVA_WORDMARK_PATH,
  KOVA_WORDMARK_VIEWBOX,
} from './logoPaths';

interface LogoPartProps {
  className?: string;
  /** Set when the logo is the only label of a link/button */
  title?: string;
}

/** The K monogram. Colour follows `currentColor`; size with height classes. */
export function KovaMark({ className, title }: LogoPartProps) {
  return (
    <svg
      viewBox={KOVA_MARK_VIEWBOX}
      className={cn('block h-7 w-auto shrink-0', className)}
      role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
      focusable="false"
    >
      <path fill="currentColor" fillRule="evenodd" d={KOVA_MARK_PATH} />
    </svg>
  );
}

/** The KOVA wordmark (Outfit Medium outlines, tight tracking). */
export function KovaWordmark({ className, title }: LogoPartProps) {
  return (
    <svg
      viewBox={KOVA_WORDMARK_VIEWBOX}
      className={cn('block h-4 w-auto shrink-0', className)}
      role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
      focusable="false"
    >
      <path fill="currentColor" d={KOVA_WORDMARK_PATH} />
    </svg>
  );
}

interface KovaLockupProps {
  className?: string;
  markClassName?: string;
  wordmarkClassName?: string;
  /** Hide the wordmark below the `sm` breakpoint */
  compact?: boolean;
}

/**
 * Mark + wordmark. Proportions from the brand lockup:
 * mark height = 1.44x cap height, gap = 0.36x cap height.
 */
export function KovaLockup({
  className,
  markClassName,
  wordmarkClassName,
  compact = false,
}: KovaLockupProps) {
  return (
    <span className={cn('inline-flex items-center gap-[0.36em]', className)}>
      <KovaMark className={cn('h-[1.44em]', markClassName)} />
      <KovaWordmark
        className={cn('h-[1.03em]', compact && 'hidden sm:block', wordmarkClassName)}
      />
    </span>
  );
}
