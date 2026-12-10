import React, { useEffect } from 'react';
import { X } from 'lucide-react';
import { cn } from '@/utils/cn';

export interface DrawerProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  subtitle?: string;
  position?: 'left' | 'right';
  size?: 'sm' | 'md' | 'lg';
  footer?: React.ReactNode;
  children: React.ReactNode;
}

export function Drawer({
  isOpen,
  onClose,
  title,
  subtitle,
  position = 'right',
  size = 'md',
  footer,
  children,
}: DrawerProps) {
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const widths: Record<NonNullable<DrawerProps['size']>, string> = {
    sm: 'max-w-sm',
    md: 'max-w-md',
    lg: 'max-w-lg',
  };

  return (
    <div
      className="fixed inset-0 z-50 flex"
      role="dialog"
      aria-modal="true"
      aria-label={title ?? 'Drawer'}
    >
      <div
        className="fixed inset-0 bg-black/70 backdrop-blur-sm transition-opacity"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        className={cn(
          'relative z-10 flex h-full w-full flex-col bg-[#08080a] text-[#f3f1ea] shadow-2xl transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]',
          widths[size],
          position === 'right'
            ? 'ml-auto border-l border-[rgba(243,241,234,0.12)]'
            : 'mr-auto border-r border-[rgba(243,241,234,0.12)]'
        )}
      >
        <div className="flex items-center justify-between border-b border-[rgba(243,241,234,0.1)] bg-[#111114] px-6 py-4">
          <div>
            {title && (
              <h2 className="font-display text-xl uppercase tracking-[-0.01em] text-[#f3f1ea]">
                {title}
              </h2>
            )}
            {subtitle && (
              <p className="text-xs text-[#807f78] mt-0.5">{subtitle}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close drawer"
            className="flex h-10 w-10 items-center justify-center rounded-full text-[#807f78] hover:bg-[#17171b] hover:text-[#f3f1ea] transition-colors cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>

        {footer && (
          <div className="border-t border-[rgba(243,241,234,0.1)] bg-[#111114] px-6 py-4">
            {footer}
          </div>
        )}
      </aside>
    </div>
  );
}
