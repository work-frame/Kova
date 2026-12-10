import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui';

export function NotFoundPage() {
  return (
    <div className="mx-auto flex max-w-xl flex-col items-center justify-center px-4 py-24 text-center">
      <p className="font-mono text-xs uppercase tracking-[0.16em] text-[#8A867E]">
        404 · Not Found
      </p>
      <h1 className="mt-3 font-display text-4xl font-semibold tracking-tight text-[#141413]">
        Page not found
      </h1>
      <p className="mt-3 text-sm text-[#57554F] leading-relaxed">
        The object or route you’re looking for may have moved or been archived.
      </p>
      <div className="mt-8 flex flex-wrap justify-center gap-3">
        <Link to="/">
          <Button leftIcon={<ArrowLeft className="h-4 w-4" />}>
            Back to Home
          </Button>
        </Link>
        <Link to="/shop">
          <Button variant="outline">Explore Catalog</Button>
        </Link>
      </div>
    </div>
  );
}
