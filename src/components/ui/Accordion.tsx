import React, { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/utils/cn';

export interface AccordionItem {
  id: string;
  title: string;
  content: React.ReactNode;
}

export interface AccordionProps {
  items: AccordionItem[];
  defaultOpenId?: string;
  className?: string;
}

export function Accordion({ items, defaultOpenId, className }: AccordionProps) {
  const [openId, setOpenId] = useState<string | null>(defaultOpenId ?? null);

  return (
    <div
      className={cn(
        'divide-y divide-[rgba(243,241,234,0.1)] border-y border-[rgba(243,241,234,0.1)]',
        className
      )}
    >
      {items.map((item) => {
        const isOpen = openId === item.id;
        return (
          <div key={item.id}>
            <button
              type="button"
              onClick={() => setOpenId(isOpen ? null : item.id)}
              aria-expanded={isOpen}
              className="flex w-full items-center justify-between py-4 text-left text-sm font-medium text-[#f3f1ea] hover:text-[#ff3b1d] transition-colors cursor-pointer"
            >
              <span>{item.title}</span>
              <ChevronDown
                className={cn(
                  'h-4 w-4 text-[#807f78] transition-transform duration-200',
                  isOpen && 'rotate-180 text-[#ff3b1d]'
                )}
                aria-hidden="true"
              />
            </button>
            {isOpen && (
              <div className="pb-5 text-sm text-[#b5b2a8] leading-relaxed animate-kova-in">
                {item.content}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
