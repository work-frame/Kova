import React, { useId } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/utils/cn';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  label?: string;
  error?: string;
  options: SelectOption[];
}

export const Select = React.forwardRef<HTMLSelectElement, SelectProps>(
  ({ className, label, error, options, id, required, ...props }, ref) => {
    const generatedId = useId();
    const selectId = id ?? generatedId;

    return (
      <div className="w-full space-y-1.5">
        {label && (
          <label
            htmlFor={selectId}
            className="block text-[11px] font-medium uppercase tracking-[0.14em] text-[#b5b2a8]"
          >
            {label}
            {required && <span className="ml-1 text-[#ff3b1d]">*</span>}
          </label>
        )}
        <div className="relative">
          <select
            ref={ref}
            id={selectId}
            required={required}
            aria-invalid={Boolean(error)}
            className={cn(
              'h-11 w-full appearance-none rounded-xl border bg-[#111114] pl-3.5 pr-10 text-sm text-[#f3f1ea] transition-colors duration-150 cursor-pointer',
              'focus:outline-none focus:ring-2 focus:ring-[#ff3b1d]/25 focus:border-[#ff3b1d]',
              'disabled:cursor-not-allowed disabled:bg-[#17171b] disabled:text-[#807f78]',
              error
                ? 'border-red-500/70'
                : 'border-[rgba(243,241,234,0.14)] hover:border-[rgba(243,241,234,0.28)]',
              className
            )}
            {...props}
          >
            {options.map((option) => (
              <option
                key={option.value}
                value={option.value}
                disabled={option.disabled}
                className="bg-[#111114] text-[#f3f1ea]"
              >
                {option.label}
              </option>
            ))}
          </select>
          <ChevronDown
            className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#807f78]"
            aria-hidden="true"
          />
        </div>
        {error && (
          <p className="text-xs text-red-400" role="alert">
            {error}
          </p>
        )}
      </div>
    );
  }
);

Select.displayName = 'Select';
