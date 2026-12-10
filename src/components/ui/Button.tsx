import React from 'react';
import { Loader2 } from 'lucide-react';
import { cn } from '@/utils/cn';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger' | 'accent';
  size?: 'sm' | 'md' | 'lg' | 'icon';
  isLoading?: boolean;
  leftIcon?: React.ReactNode;
  rightIcon?: React.ReactNode;
  fullWidth?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      variant = 'primary',
      size = 'md',
      isLoading = false,
      leftIcon,
      rightIcon,
      fullWidth = false,
      disabled,
      children,
      type = 'button',
      ...props
    },
    ref
  ) => {
    const baseStyles =
      'inline-flex items-center justify-center gap-2 font-medium transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ff3b1d] focus-visible:ring-offset-2 focus-visible:ring-offset-[#08080a] disabled:opacity-40 disabled:pointer-events-none select-none cursor-pointer active:scale-[0.985]';

    const variants: Record<NonNullable<ButtonProps['variant']>, string> = {
      primary:
        'bg-[#f3f1ea] text-[#08080a] hover:bg-[#ff3b1d] hover:text-[#08080a] border border-transparent',
      secondary:
        'bg-[#17171b] text-[#f3f1ea] hover:bg-[#232329] border border-[rgba(243,241,234,0.12)]',
      outline:
        'bg-transparent text-[#f3f1ea] border border-[rgba(243,241,234,0.22)] hover:border-[#ff3b1d] hover:text-[#ff3b1d]',
      ghost:
        'bg-transparent text-[#f3f1ea] hover:bg-[#17171b] border border-transparent',
      danger:
        'bg-[#dc2626] text-white hover:bg-[#b91c1c] border border-[#dc2626]',
      accent:
        'bg-[#ff3b1d] text-[#08080a] hover:bg-[#ff6a3d] border border-[#ff3b1d] font-semibold',
    };

    const sizes: Record<NonNullable<ButtonProps['size']>, string> = {
      sm: 'h-9 px-4 text-xs tracking-wide',
      md: 'h-11 px-6 text-sm',
      lg: 'h-12 px-7 text-[15px]',
      icon: 'h-11 w-11 p-0',
    };

    return (
      <button
        ref={ref}
        type={type}
        disabled={disabled || isLoading}
        className={cn(
          baseStyles,
          variants[variant],
          sizes[size],
          fullWidth && 'w-full',
          className
        )}
        {...props}
      >
        {isLoading ? (
          <Loader2 className="h-4 w-4 animate-spin shrink-0" aria-hidden="true" />
        ) : (
          leftIcon && <span className="shrink-0">{leftIcon}</span>
        )}
        {children && <span>{children}</span>}
        {!isLoading && rightIcon && <span className="shrink-0">{rightIcon}</span>}
      </button>
    );
  }
);

Button.displayName = 'Button';
