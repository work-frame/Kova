import React from 'react';
import { cn } from '@/utils/cn';

export interface BadgeProps {
  children: React.ReactNode;
  variant?: 'neutral' | 'dark' | 'accent' | 'success' | 'warning' | 'danger' | 'moss';
  size?: 'sm' | 'md';
  className?: string;
}

export function Badge({
  children,
  variant = 'neutral',
  size = 'sm',
  className,
}: BadgeProps) {
  const variants: Record<NonNullable<BadgeProps['variant']>, string> = {
    neutral:
      'bg-[#17171b]/90 text-[#f3f1ea] border-[rgba(243,241,234,0.16)] backdrop-blur-md',
    dark: 'bg-[#08080a]/90 text-[#f3f1ea] border-[rgba(243,241,234,0.22)] backdrop-blur-md',
    accent:
      'bg-[#ff3b1d]/18 text-[#ff6a3d] border-[#ff3b1d]/40 backdrop-blur-md',
    moss: 'bg-[#3e5641]/25 text-[#a7d4ad] border-[#3e5641]/50',
    success: 'bg-emerald-950/70 text-emerald-300 border-emerald-700/40',
    warning: 'bg-amber-950/70 text-amber-300 border-amber-700/40',
    danger: 'bg-red-950/70 text-red-300 border-red-700/40',
  };

  const sizes: Record<NonNullable<BadgeProps['size']>, string> = {
    sm: 'px-2.5 py-0.5 text-[10px] uppercase tracking-[0.14em]',
    md: 'px-3.5 py-1 text-[11px] uppercase tracking-[0.16em]',
  };

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border font-medium whitespace-nowrap',
        variants[variant],
        sizes[size],
        className
      )}
    >
      {children}
    </span>
  );
}
