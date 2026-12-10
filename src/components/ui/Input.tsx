import React, { useId } from 'react';
import { cn } from '@/utils/cn';

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string;
  hint?: string;
  leftAdornment?: React.ReactNode;
  rightAdornment?: React.ReactNode;
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  (
    {
      className,
      label,
      error,
      hint,
      leftAdornment,
      rightAdornment,
      id,
      required,
      disabled,
      ...props
    },
    ref
  ) => {
    const generatedId = useId();
    const inputId = id ?? generatedId;

    return (
      <div className="w-full space-y-1.5">
        {label && (
          <label
            htmlFor={inputId}
            className="block text-[11px] font-medium uppercase tracking-[0.14em] text-[#b5b2a8]"
          >
            {label}
            {required && <span className="ml-1 text-[#ff3b1d]">*</span>}
          </label>
        )}
        <div className="relative flex items-center">
          {leftAdornment && (
            <div className="pointer-events-none absolute left-3.5 text-[#807f78]">
              {leftAdornment}
            </div>
          )}
          <input
            ref={ref}
            id={inputId}
            required={required}
            disabled={disabled}
            aria-invalid={Boolean(error)}
            aria-describedby={
              error ? `${inputId}-error` : hint ? `${inputId}-hint` : undefined
            }
            className={cn(
              'h-11 w-full rounded-xl border bg-[#111114] px-3.5 text-sm text-[#f3f1ea] placeholder:text-[#807f78] transition-colors duration-150',
              'focus:outline-none focus:ring-2 focus:ring-[#ff3b1d]/25 focus:border-[#ff3b1d]',
              'disabled:cursor-not-allowed disabled:bg-[#17171b] disabled:text-[#807f78]',
              error
                ? 'border-red-500/70 focus:border-red-500 focus:ring-red-500/20'
                : 'border-[rgba(243,241,234,0.14)] hover:border-[rgba(243,241,234,0.28)]',
              Boolean(leftAdornment) && 'pl-10',
              Boolean(rightAdornment) && 'pr-10',
              className
            )}
            {...props}
          />
          {rightAdornment && (
            <div className="absolute right-3 flex items-center text-[#807f78]">
              {rightAdornment}
            </div>
          )}
        </div>
        {error && (
          <p id={`${inputId}-error`} className="text-xs text-red-400" role="alert">
            {error}
          </p>
        )}
        {!error && hint && (
          <p id={`${inputId}-hint`} className="text-xs text-[#807f78]">
            {hint}
          </p>
        )}
      </div>
    );
  }
);

Input.displayName = 'Input';
