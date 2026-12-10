import { useState } from 'react';
import { CheckCircle2, ThumbsUp } from 'lucide-react';
import { Review } from '@/types';
import { Rating } from '@/components/ui';
import { formatDate } from '@/utils/format';

export interface ReviewListProps {
  reviews: Review[];
  averageRating: number;
  totalReviews: number;
}

export function ReviewList({
  reviews,
  averageRating,
  totalReviews,
}: ReviewListProps) {
  const [helpfulClicked, setHelpfulClicked] = useState<Record<string, boolean>>({});

  const toggleHelpful = (id: string) => {
    setHelpfulClicked((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const breakdown = [
    { stars: 5, pct: 84 },
    { stars: 4, pct: 12 },
    { stars: 3, pct: 3 },
    { stars: 2, pct: 1 },
    { stars: 1, pct: 0 },
  ];

  return (
    <div className="grid grid-cols-1 gap-10 lg:grid-cols-12">
      {/* Summary */}
      <div className="lg:col-span-4">
        <div className="rounded-2xl border border-[rgba(243,241,234,0.12)] bg-[#111114] p-6">
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#807f78]">
            Verified Field Feedback
          </p>
          <div className="mt-3 flex items-baseline gap-3">
            <span className="font-display text-5xl text-[#f3f1ea] tabular-nums">
              {averageRating.toFixed(1)}
            </span>
            <div>
              <Rating value={averageRating} showNumeric={false} size="md" />
              <p className="mt-1 text-xs text-[#807f78]">
                Based on {totalReviews} verified reviews
              </p>
            </div>
          </div>

          <div className="mt-6 space-y-2.5">
            {breakdown.map((row) => (
              <div key={row.stars} className="flex items-center gap-3 text-xs">
                <span className="w-7 font-mono text-[#807f78]">{row.stars}★</span>
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#1d1d22]">
                  <div
                    className="h-full rounded-full bg-[#ff3b1d]"
                    style={{ width: `${row.pct}%` }}
                  />
                </div>
                <span className="w-8 text-right font-mono text-[#807f78]">
                  {row.pct}%
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Review Cards */}
      <div className="lg:col-span-8 divide-y divide-[rgba(243,241,234,0.1)] rounded-2xl border border-[rgba(243,241,234,0.12)] bg-[#111114] px-6">
        {reviews.map((review) => {
          const voted = Boolean(helpfulClicked[review.id]);
          const count = review.helpfulCount + (voted ? 1 : 0);

          return (
            <article key={review.id} className="py-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <Rating value={review.rating} showNumeric={false} />
                  <span className="text-sm font-semibold text-[#f3f1ea]">
                    {review.title}
                  </span>
                </div>
                <span className="text-xs text-[#807f78]">
                  {formatDate(review.createdAt)}
                </span>
              </div>

              <p className="mt-3 text-sm text-[#b5b2a8] leading-relaxed">
                {review.body}
              </p>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-[#807f78]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-[#f3f1ea]">
                    {review.author}
                  </span>
                  <span>· {review.location}</span>
                  {review.verifiedPurchase && (
                    <span className="inline-flex items-center gap-1 text-[#ff3b1d] font-medium">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Verified Owner
                    </span>
                  )}
                  <span className="text-[rgba(243,241,234,0.22)]">|</span>
                  <span>{review.variantPurchased}</span>
                </div>

                <button
                  type="button"
                  onClick={() => toggleHelpful(review.id)}
                  aria-pressed={voted}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[rgba(243,241,234,0.16)] px-3 py-1 text-xs text-[#807f78] hover:border-[#ff3b1d] hover:text-[#f3f1ea] transition-colors cursor-pointer"
                >
                  <ThumbsUp className="h-3 w-3" />
                  <span>Helpful ({count})</span>
                </button>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
