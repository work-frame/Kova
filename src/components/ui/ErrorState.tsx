import { AlertCircle, RefreshCw } from 'lucide-react';
import { Button } from './Button';
import { cn } from '@/utils/cn';

export interface ErrorStateProps {
  title?: string;
  message?: string;
  onRetry?: () => void;
  className?: string;
}

export function ErrorState({
  title = 'Something went wrong',
  message = 'We were unable to load this section. Please try again.',
  onRetry,
  className,
}: ErrorStateProps) {
  return (
    <div
      role="alert"
      className={cn(
        'flex flex-col items-center justify-center rounded-2xl border border-[#ff3b1d]/30 bg-[#111114] px-6 py-12 text-center',
        className
      )}
    >
      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[#ff3b1d]/15 text-[#ff3b1d] mb-3.5">
        <AlertCircle className="h-5 w-5" />
      </div>
      <h3 className="font-display text-xl uppercase tracking-[-0.01em] text-[#f3f1ea]">
        {title}
      </h3>
      <p className="mt-1.5 max-w-md text-sm text-[#807f78]">{message}</p>
      {onRetry && (
        <Button
          onClick={onRetry}
          variant="outline"
          size="sm"
          className="mt-5"
          leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
        >
          Try Again
        </Button>
      )}
    </div>
  );
}
