import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Expand } from 'lucide-react';
import { Modal } from '@/components/ui';
import { cn } from '@/utils/cn';

export interface ProductGalleryProps {
  images: string[];
  productName: string;
  activeImageOverride?: string;
}

export function ProductGallery({
  images,
  productName,
  activeImageOverride,
}: ProductGalleryProps) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [isLightboxOpen, setIsLightboxOpen] = useState(false);

  useEffect(() => {
    if (!activeImageOverride) return;
    const matchIdx = images.indexOf(activeImageOverride);
    if (matchIdx >= 0) {
      setSelectedIndex(matchIdx);
    }
  }, [activeImageOverride, images]);

  const currentImage = images[selectedIndex] ?? images[0];

  const handlePrev = () => {
    setSelectedIndex((prev) => (prev - 1 + images.length) % images.length);
  };
  const handleNext = () => {
    setSelectedIndex((prev) => (prev + 1) % images.length);
  };

  return (
    <div className="flex flex-col-reverse gap-3.5 md:flex-row md:gap-4">
      {/* Thumbnail Rail */}
      {images.length > 1 && (
        <div className="flex gap-2.5 overflow-x-auto pb-1 md:w-20 md:flex-col md:overflow-visible md:pb-0">
          {images.map((img, idx) => {
            const active = idx === selectedIndex;
            return (
              <button
                key={`${img}-${idx}`}
                type="button"
                onClick={() => setSelectedIndex(idx)}
                aria-label={`View image ${idx + 1} of ${images.length}`}
                aria-current={active}
                className={cn(
                  'relative aspect-square w-16 md:w-20 shrink-0 overflow-hidden rounded-lg border bg-[#111114] transition-all cursor-pointer',
                  active
                    ? 'border-[#ff3b1d] ring-1 ring-[#ff3b1d]'
                    : 'border-[rgba(243,241,234,0.12)] opacity-65 hover:opacity-100'
                )}
              >
                <img
                  src={img}
                  alt={`${productName} thumbnail ${idx + 1}`}
                  className="h-full w-full object-cover"
                />
              </button>
            );
          })}
        </div>
      )}

      {/* Primary Frame */}
      <div className="relative flex-1 overflow-hidden rounded-xl border border-[rgba(243,241,234,0.12)] bg-[#111114] aspect-[4/4] sm:aspect-[4/4.3]">
        <img
          src={currentImage}
          alt={`${productName} view ${selectedIndex + 1}`}
          className="h-full w-full object-cover transition-opacity duration-300"
        />

        <button
          type="button"
          onClick={() => setIsLightboxOpen(true)}
          aria-label="Zoom product image"
          className="absolute right-4 top-4 flex h-10 w-10 items-center justify-center rounded-full border border-[rgba(243,241,234,0.2)] bg-[#08080a]/80 text-[#f3f1ea] backdrop-blur-md hover:border-[#ff3b1d] hover:text-[#ff3b1d] transition-colors cursor-pointer"
        >
          <Expand className="h-4 w-4" />
        </button>

        {images.length > 1 && (
          <>
            <button
              type="button"
              onClick={handlePrev}
              aria-label="Previous image"
              className="absolute left-3 top-1/2 -translate-y-1/2 flex h-10 w-10 items-center justify-center rounded-full border border-[rgba(243,241,234,0.2)] bg-[#08080a]/80 text-[#f3f1ea] backdrop-blur-md hover:border-[#ff3b1d] hover:text-[#ff3b1d] transition-colors cursor-pointer"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={handleNext}
              aria-label="Next image"
              className="absolute right-3 top-1/2 -translate-y-1/2 flex h-10 w-10 items-center justify-center rounded-full border border-[rgba(243,241,234,0.2)] bg-[#08080a]/80 text-[#f3f1ea] backdrop-blur-md hover:border-[#ff3b1d] hover:text-[#ff3b1d] transition-colors cursor-pointer"
            >
              <ChevronRight className="h-4 w-4" />
            </button>

            <div className="absolute bottom-4 left-1/2 -translate-x-1/2 flex items-center gap-1.5 rounded-full bg-[#08080a]/80 px-3 py-1.5 backdrop-blur-md md:hidden">
              {images.map((_, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => setSelectedIndex(idx)}
                  aria-label={`Go to image ${idx + 1}`}
                  className={cn(
                    'h-1.5 rounded-full transition-all',
                    idx === selectedIndex ? 'w-4 bg-[#ff3b1d]' : 'w-1.5 bg-[#111114]/40'
                  )}
                />
              ))}
            </div>
          </>
        )}
      </div>

      {/* Lightbox Modal */}
      <Modal
        isOpen={isLightboxOpen}
        onClose={() => setIsLightboxOpen(false)}
        size="xl"
      >
        <div className="flex flex-col items-center">
          <div className="w-full overflow-hidden rounded-xl bg-[#08080a] max-h-[72vh]">
            <img
              src={currentImage}
              alt={`${productName} enlarged`}
              className="mx-auto max-h-[72vh] w-auto object-contain"
            />
          </div>
          {images.length > 1 && (
            <div className="mt-4 flex items-center gap-2">
              {images.map((img, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => setSelectedIndex(idx)}
                  className={cn(
                    'h-14 w-14 overflow-hidden rounded-lg border cursor-pointer',
                    idx === selectedIndex
                      ? 'border-[#ff3b1d] ring-1 ring-[#ff3b1d]'
                      : 'border-[rgba(243,241,234,0.14)] opacity-60 hover:opacity-100'
                  )}
                >
                  <img src={img} alt="" className="h-full w-full object-cover" />
                </button>
              ))}
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
}
