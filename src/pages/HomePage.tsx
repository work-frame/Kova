import React, { useEffect, useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { ArrowRight, CheckCircle2 } from 'lucide-react';
import { Category, Product } from '@/types';
import { TestimonialItem } from '@/mocks/reviews';
import { productService } from '@/services/productService';
import { accountService } from '@/services/accountService';
import { Button, ErrorState } from '@/components/ui';
import { ProductGrid } from '@/components/product';
import {
  Eyebrow,
  LiquidImage,
  RevealBlock,
  SplitChars,
  SplitLines,
  SplitWords,
} from '@/components/editorial';
import { MainLayoutOutletContext } from '@/components/layout/MainLayout';
import { cn } from '@/utils/cn';

const MARQUEE_ITEMS = [
  'Ballistic Cordura',
  '6061-T6 Aluminum',
  'Japanese 3L Membrane',
  'Fidlock Hardware',
  '5-Year Guarantee',
];

const PRINCIPLES = [
  {
    num: '01',
    title: 'Folded shell architecture',
    body: 'Patterned around single-piece geometries that eliminate exposed seams along high-wear edges and keep silhouettes crisp empty or packed.',
  },
  {
    num: '02',
    title: 'Repairable hardware first',
    body: 'CNC-milled 6061-T6 aluminum buckles, magnetic Fidlock clasps, and replaceable YKK AquaGuard assemblies engineered for five years and beyond.',
  },
  {
    num: '03',
    title: 'Unlacquered materials',
    body: '1680D ballistic Cordura, vegetable-tanned hides, and brushed brass dimmers chosen to gather character rather than degrade.',
  },
  {
    num: '04',
    title: 'Zero decorative noise',
    body: 'Every pocket, gusset, and bevel earns its millimeter. Nothing screams for attention — everything works under pressure.',
  },
];

const STATS = [
  { value: '13', label: 'Serialized studio objects' },
  { value: '1680D', label: 'Recycled ballistic Cordura' },
  { value: '5 YR', label: 'Hardware repair guarantee' },
  { value: '40+', label: 'Cities shipped carbon-neutral' },
];

const VOICE_IMAGES: Record<string, string> = {
  'test-1': '/images/backpack-grid.jpg',
  'test-2': '/images/coat-editorial.jpg',
  'test-3': '/images/desk-setup.jpg',
};

export function HomePage() {
  const outlet = useOutletContext<MainLayoutOutletContext | undefined>();
  const introReady = outlet?.introReady ?? true;
  const scrollToElement = outlet?.scrollToElement;

  const [categories, setCategories] = useState<Category[]>([]);
  const [bestSellers, setBestSellers] = useState<Product[]>([]);
  const [testimonials, setTestimonials] = useState<TestimonialItem[]>([]);
  const [bestSellerTab, setBestSellerTab] = useState<string>('all');
  const [activeVoiceIndex, setActiveVoiceIndex] = useState(0);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [newsletterEmail, setNewsletterEmail] = useState('');
  const [newsletterStatus, setNewsletterStatus] = useState<
    'idle' | 'submitting' | 'success' | 'error'
  >('idle');
  const [newsletterMsg, setNewsletterMsg] = useState('');

  const loadHome = async () => {
    setLoading(true);
    setError(null);
    try {
      const [catRes, highRes] = await Promise.all([
        productService.getCategories(),
        productService.getHomeHighlights(),
      ]);
      setCategories(catRes.data);
      setBestSellers(highRes.data.bestSellers);
      setTestimonials(highRes.data.testimonials);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load storefront highlights.'
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadHome();
  }, []);

  const filteredBestSellers =
    bestSellerTab === 'all'
      ? bestSellers
      : bestSellers.filter((p) => p.category === bestSellerTab);

  const activeVoice = testimonials[activeVoiceIndex];

  const handleNewsletter = async (e: React.FormEvent) => {
    e.preventDefault();
    setNewsletterStatus('submitting');
    setNewsletterMsg('');
    try {
      await accountService.subscribeNewsletter(newsletterEmail);
      setNewsletterStatus('success');
      setNewsletterEmail('');
    } catch (err) {
      setNewsletterStatus('error');
      setNewsletterMsg(
        err instanceof Error ? err.message : 'Please enter a valid email.'
      );
    }
  };

  return (
    <div className="bg-[#08080a] text-[#f3f1ea]">
      {/* 1. CINEMATIC HERO */}
      <section
        id="top"
        className="relative flex min-h-[100svh] flex-col overflow-hidden pb-10 sm:pb-0"
      >
        {/* Top Row */}
        <div className="relative z-30 flex flex-col gap-8 px-[var(--gutter)] pt-24 sm:flex-row sm:items-start sm:justify-between sm:pt-32">
          <h2 className="font-display text-3xl sm:text-[3.25rem] uppercase leading-[1.05] tracking-[-0.01em] text-[#f3f1ea]">
            {introReady && (
              <SplitLines
                lines={['Carry', 'Apparel', 'Desk', 'Transit']}
                immediate
                delayMs={180}
                lineStaggerMs={80}
                durationMs={760}
              />
            )}
          </h2>

          <div
            className={cn(
              'max-w-[26rem] sm:text-right transition-all duration-[520ms] ease-[cubic-bezier(0.16,1,0.3,1)]',
              introReady ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-4'
            )}
            style={{ transitionDelay: '380ms' }}
          >
            <p className="text-base sm:text-[1.0625rem] leading-[1.6] text-[#807f78]">
              Precision objects for daily motion. Weather-sealed ballistic carry,
              3-layer outerwear, and CNC-machined workspace instruments built with
              zero decorative noise.
            </p>
            <div className="mt-6 flex flex-wrap items-center gap-3 sm:justify-end">
              <Link to="/shop">
                <Button
                  variant="accent"
                  size="md"
                  rightIcon={<ArrowRight className="h-4 w-4" />}
                >
                  Explore Collection
                </Button>
              </Link>
              <Link to="/product/monolith-commuter-pack">
                <Button variant="outline" size="md">
                  Monolith 26L
                </Button>
              </Link>
            </div>
          </div>
        </div>

        {/* Center Overlapping Visual: in flow on phones, composited behind copy from sm up */}
        <div className="relative z-20 mx-[var(--gutter)] mt-10 aspect-[4/5] sm:pointer-events-none sm:absolute sm:bottom-0 sm:left-1/2 sm:mx-0 sm:mt-0 sm:aspect-auto sm:h-[74vh] sm:w-[46vw] sm:-translate-x-1/2 lg:w-[34vw]">
          <Link
            to="/product/monolith-commuter-pack"
            aria-label="Monolith Commuter Pack"
            className="pointer-events-auto block h-full w-full"
          >
            <LiquidImage
              src="/images/backpack-obsidian.jpg"
              alt="KOVA Monolith Commuter Pack in Obsidian Matte"
              bare
              maxScale={30}
              loading="eager"
              className="h-full w-full"
              imgClassName="object-cover object-center"
            />
          </Link>
          {/* Phones: melt the photo into the canvas under the red name */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-b from-transparent via-[#08080a]/55 to-[#08080a] sm:hidden"
          />
        </div>

        {/* Bottom Melt Gradient */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 z-20 hidden h-[28vh] sm:block"
          style={{
            background: 'linear-gradient(to bottom, transparent, #08080a)',
          }}
        />

        {/* Giant Stacked Display Brand Behind Visual */}
        <h1
          aria-label="KOVA Studio"
          className="pointer-events-none relative z-30 -mt-[0.62em] flex flex-col items-center font-display text-[28vw] uppercase leading-[0.8] tracking-[-0.01em] text-[#ff3b1d] sm:absolute sm:inset-x-0 sm:bottom-0 sm:z-10 sm:mt-0 sm:translate-y-[5%] sm:text-[clamp(6.5rem,23vw,26rem)] sm:leading-[0.78]"
        >
          <span className="block whitespace-nowrap">
            {introReady && (
              <SplitChars text="KOVA" immediate delayMs={0} charStaggerMs={52} />
            )}
          </span>
          <span className="block whitespace-nowrap">
            {introReady && (
              <SplitChars text="STUDIO" immediate delayMs={240} charStaggerMs={52} />
            )}
          </span>
        </h1>

        {/* Scroll Cue */}
        <button
          type="button"
          onClick={() => scrollToElement?.('#ethos')}
          className={cn(
            'absolute bottom-8 left-[var(--gutter)] z-30 hidden sm:flex items-center gap-3 text-[13px] font-medium uppercase tracking-[0.22em] text-[#807f78] hover:text-[#f3f1ea] transition-all duration-500 cursor-pointer',
            introReady ? 'opacity-100' : 'opacity-0'
          )}
          style={{ transitionDelay: '750ms' }}
        >
          <span className="h-px w-10 bg-[#ff3b1d]" aria-hidden="true" />
          <span>Scroll to enter</span>
        </button>
      </section>

      {/* 2. INFINITE MARQUEE */}
      <section
        aria-label="Material specifications"
        className="overflow-hidden border-y border-[rgba(243,241,234,0.1)] py-8"
      >
        <div className="flex w-max flex-nowrap animate-kova-marquee">
          {[0, 1].map((dup) => (
            <div key={dup} className="flex items-center">
              {MARQUEE_ITEMS.map((item) => (
                <div key={`${dup}-${item}`} className="flex items-center">
                  <span className="font-display text-3xl sm:text-[3.25rem] uppercase leading-none tracking-[-0.01em] text-[#f3f1ea] whitespace-nowrap">
                    {item}
                  </span>
                  <span
                    className="mx-6 sm:mx-8 h-2.5 w-2.5 shrink-0 rounded-full bg-[#ff3b1d]"
                    aria-hidden="true"
                  />
                </div>
              ))}
            </div>
          ))}
        </div>
      </section>

      {/* 3. STUDIO ETHOS (STORY SPLIT) */}
      <section id="ethos" className="py-[var(--section)] px-[var(--gutter)]">
        <div className="grid grid-cols-1 gap-12 lg:grid-cols-12 lg:gap-[var(--gutter)]">
          <div className="lg:col-span-6">
            <Eyebrow>Studio Ethos</Eyebrow>
            <h2 className="mt-6 max-w-[15ch] font-display text-4xl sm:text-[5rem] uppercase leading-[0.95] tracking-[-0.01em] text-[#f3f1ea]">
              <SplitLines
                lines={['Engineered for ten', 'years, not one season.']}
                lineStaggerMs={90}
              />
            </h2>
            <RevealBlock delayMs={120}>
              <p className="mt-8 max-w-[46ch] text-lg sm:text-[1.375rem] leading-[1.45] text-[#807f78]">
                Every KOVA object is constructed in Copenhagen and San Francisco
                with repairable hardware, Japanese membrane laminates, and
                unlacquered metals that age with daily motion.
              </p>
            </RevealBlock>
            <RevealBlock delayMs={200} className="mt-8">
              <Link to="/shop/desk-instruments">
                <Button
                  variant="outline"
                  size="lg"
                  rightIcon={<ArrowRight className="h-4 w-4" />}
                >
                  Explore Studio Hardware
                </Button>
              </Link>
            </RevealBlock>
          </div>

          <div className="lg:col-span-6 lg:pt-2">
            <ul>
              {PRINCIPLES.map((item, idx) => (
                <li
                  key={item.num}
                  className={cn(
                    'border-t border-[rgba(243,241,234,0.1)] py-8',
                    idx === PRINCIPLES.length - 1 && 'border-b'
                  )}
                >
                  <RevealBlock
                    delayMs={idx * 90}
                    className="grid grid-cols-[auto_1fr] gap-x-6"
                  >
                    <span className="font-sans text-2xl sm:text-[1.75rem] font-semibold tabular-nums leading-[1.15] text-[#ff3b1d]">
                      {item.num}
                    </span>
                    <div>
                      <h3 className="font-sans text-2xl sm:text-[1.75rem] font-semibold leading-[1.15] tracking-[-0.01em] text-[#f3f1ea]">
                        {item.title}
                      </h3>
                      <p className="mt-3 max-w-[44ch] text-base sm:text-[1.0625rem] leading-[1.6] text-[#807f78]">
                        {item.body}
                      </p>
                    </div>
                  </RevealBlock>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* 4. DISCIPLINES / CATEGORIES (STAGGERED 2-COL EDITORIAL GRID) */}
      <section
        id="disciplines"
        className="border-t border-[rgba(243,241,234,0.1)] py-[var(--section)] px-[var(--gutter)]"
      >
        <div className="flex flex-col gap-6 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <Eyebrow>Curated Systems</Eyebrow>
            <h2 className="mt-6 max-w-[14ch] font-display text-4xl sm:text-[5rem] uppercase leading-[0.95] tracking-[-0.01em] text-[#f3f1ea]">
              <SplitLines lines={['Shop by', 'Discipline.']} lineStaggerMs={90} />
            </h2>
          </div>
          <Link
            to="/shop"
            className="inline-flex items-center gap-2 text-[13px] font-medium uppercase tracking-[0.22em] text-[#807f78] hover:text-[#ff3b1d] transition-colors"
          >
            <span>04 / All 13 Objects</span>
            <ArrowRight className="h-4 w-4" />
          </Link>
        </div>

        <ul className="mt-16 grid grid-cols-1 gap-x-[var(--gutter)] gap-y-16 md:grid-cols-2">
          {categories.map((cat, idx) => {
            const isOdd = idx % 2 === 1;
            return (
              <li
                key={cat.id}
                className={cn(isOdd && 'md:mt-24')}
              >
                <RevealBlock delayMs={isOdd ? 120 : 0}>
                  <article className="group">
                    <Link to={`/shop/${cat.slug}`} className="block">
                      <LiquidImage
                        src={cat.image}
                        alt={cat.name}
                        maxScale={28}
                        className="aspect-[16/11] w-full rounded-sm"
                        placeholderLabel={cat.name}
                      />

                      <div className="mt-6 flex items-start justify-between gap-6 border-t border-[rgba(243,241,234,0.1)] pt-5">
                        <div>
                          <h3 className="font-sans text-2xl sm:text-[1.75rem] font-semibold tracking-[-0.01em] text-[#f3f1ea] transition-colors duration-[340ms] ease-out group-hover:text-[#ff3b1d]">
                            {cat.name}
                          </h3>
                          <p className="mt-2 max-w-[42ch] text-base leading-[1.6] text-[#807f78]">
                            {cat.description}
                          </p>
                        </div>

                        <div className="shrink-0 text-right">
                          <p className="text-[13px] uppercase tracking-[0.18em] text-[#807f78]">
                            Series 04
                          </p>
                          <p className="mt-2 text-[13px] font-medium uppercase tracking-[0.18em] text-[#ff3b1d]">
                            {cat.productCount} Objects →
                          </p>
                        </div>
                      </div>

                      <p className="mt-3 text-[13px] uppercase tracking-[0.22em] text-[#807f78]">
                        {cat.eyebrow}
                      </p>
                    </Link>
                  </article>
                </RevealBlock>
              </li>
            );
          })}
        </ul>
      </section>

      {/* 5. STUDIO CORE OBJECTS (LIVE FILTERABLE PRODUCT GRID) */}
      <section
        id="collection"
        className="border-t border-[rgba(243,241,234,0.1)] bg-[#111114]/50 py-[var(--section)] px-[var(--gutter)]"
      >
        <div className="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <Eyebrow>Most Requested</Eyebrow>
            <h2 className="mt-6 font-display text-4xl sm:text-[5rem] uppercase leading-[0.95] tracking-[-0.01em] text-[#f3f1ea]">
              <SplitLines lines={['Studio Core Objects.']} />
            </h2>
          </div>

          <div
            className="flex flex-wrap gap-2"
            role="tablist"
            aria-label="Filter best sellers"
          >
            {[
              { id: 'all', label: 'All' },
              { id: 'modular-carry', label: 'Carry' },
              { id: 'technical-apparel', label: 'Apparel' },
              { id: 'desk-instruments', label: 'Desk' },
              { id: 'travel-systems', label: 'Travel' },
            ].map((tab) => {
              const active = bestSellerTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setBestSellerTab(tab.id)}
                  className={cn(
                    'rounded-full px-5 py-2.5 text-xs font-medium uppercase tracking-[0.16em] transition-all cursor-pointer',
                    active
                      ? 'bg-[#ff3b1d] text-[#08080a] font-semibold'
                      : 'border border-[rgba(243,241,234,0.16)] bg-[#08080a] text-[#807f78] hover:border-[#f3f1ea] hover:text-[#f3f1ea]'
                  )}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="mt-14">
          {error ? (
            <ErrorState message={error} onRetry={loadHome} />
          ) : (
            <ProductGrid
              products={filteredBestSellers.slice(0, 4)}
              isLoading={loading}
              skeletonCount={4}
              onResetFilters={() => setBestSellerTab('all')}
            />
          )}
        </div>
      </section>

      {/* 6. BY THE NUMBERS (IMPACT STAT GRID) */}
      <section
        id="impact"
        className="border-t border-[rgba(243,241,234,0.1)] py-[var(--section)] px-[var(--gutter)]"
      >
        <Eyebrow>By The Numbers</Eyebrow>
        <h2 className="mt-6 font-display text-4xl sm:text-[3.25rem] uppercase leading-none tracking-[-0.01em] text-[#f3f1ea]">
          <SplitLines lines={['Precision, measured.']} />
        </h2>

        <dl className="mt-16 grid grid-cols-1 border-t border-[rgba(243,241,234,0.1)] sm:grid-cols-2 lg:grid-cols-4">
          {STATS.map((stat, idx) => (
            <div
              key={stat.label}
              className={cn(
                'group flex flex-col gap-4 border-b border-[rgba(243,241,234,0.1)] py-10 lg:py-12',
                idx % 2 === 1 && 'sm:border-l sm:border-[rgba(243,241,234,0.1)] sm:pl-8',
                idx > 0 && 'lg:border-l lg:border-[rgba(243,241,234,0.1)] lg:pl-8'
              )}
            >
              <RevealBlock delayMs={idx * 110}>
                <dd className="font-display text-6xl sm:text-[6.5rem] lg:text-[7.5rem] leading-none tracking-[-0.01em] text-[#f3f1ea] transition-colors duration-[340ms] ease-out group-hover:text-[#ff3b1d]">
                  {stat.value}
                </dd>
                <dt className="mt-4 max-w-[20ch] text-base uppercase tracking-[0.14em] text-[#807f78]">
                  {stat.label}
                </dt>
              </RevealBlock>
            </div>
          ))}
        </dl>
      </section>

      {/* 7. FIELD REPORTS (INTERACTIVE VOICES) */}
      <section
        id="voices"
        className="border-t border-[rgba(243,241,234,0.1)] py-[var(--section)] px-[var(--gutter)]"
      >
        <Eyebrow>Field Reports</Eyebrow>
        <h2 className="mt-6 font-display text-4xl sm:text-[3.25rem] uppercase leading-none tracking-[-0.01em] text-[#f3f1ea]">
          <SplitLines lines={['Trusted in motion.']} />
        </h2>

        <div className="mt-16 grid grid-cols-1 gap-12 lg:grid-cols-12 lg:gap-[var(--gutter)]">
          {/* Selector List */}
          <div className="lg:col-span-5">
            <ul>
              {testimonials.map((t, idx) => {
                const active = idx === activeVoiceIndex;
                return (
                  <li key={t.id}>
                    <button
                      type="button"
                      onClick={() => setActiveVoiceIndex(idx)}
                      onMouseEnter={() => setActiveVoiceIndex(idx)}
                      onFocus={() => setActiveVoiceIndex(idx)}
                      className={cn(
                        'flex w-full items-baseline gap-5 border-t border-[rgba(243,241,234,0.1)] py-7 text-left transition-colors cursor-pointer',
                        idx === testimonials.length - 1 && 'border-b'
                      )}
                    >
                      <span
                        className={cn(
                          'text-[13px] tabular-nums tracking-[0.18em] transition-colors',
                          active ? 'text-[#ff3b1d]' : 'text-[#807f78]'
                        )}
                      >
                        0{idx + 1}
                      </span>

                      <div className="flex-1 min-w-0">
                        <p
                          className={cn(
                            'font-sans text-xl sm:text-[1.75rem] font-semibold tracking-[-0.01em] transition-colors',
                            active ? 'text-[#f3f1ea]' : 'text-[#807f78]'
                          )}
                        >
                          {t.author}
                        </p>
                        <p className="mt-1 text-[13px] uppercase tracking-[0.18em] text-[#807f78]">
                          {t.role} · {t.location}
                        </p>
                      </div>

                      <span
                        className={cn(
                          'h-px bg-[#ff3b1d] transition-all duration-300 self-center',
                          active ? 'w-10' : 'w-0'
                        )}
                        aria-hidden="true"
                      />
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>

          {/* Featured Quote + Liquid Portrait/Object */}
          {activeVoice && (
            <div className="lg:col-span-7 grid grid-cols-1 gap-8 sm:grid-cols-[1fr_auto] sm:items-start">
              <blockquote className="order-2 sm:order-1">
                <p className="max-w-[30ch] font-sans text-2xl sm:text-[1.75rem] font-medium leading-[1.3] tracking-[-0.01em] text-[#f3f1ea]">
                  “
                  <SplitWords
                    text={activeVoice.quote}
                    retriggerKey={activeVoice.id}
                    wordStaggerMs={22}
                  />
                  ”
                </p>
                <footer className="mt-8 flex flex-wrap items-center gap-4">
                  <span className="text-[13px] uppercase tracking-[0.18em] text-[#807f78]">
                    {activeVoice.author} — {activeVoice.role}
                  </span>
                  <Link
                    to={`/product/${activeVoice.productSlug}`}
                    className="rounded-full border border-[rgba(243,241,234,0.2)] px-3.5 py-1 text-[11px] font-medium uppercase tracking-[0.14em] text-[#f3f1ea] hover:border-[#ff3b1d] hover:text-[#ff3b1d] transition-colors"
                  >
                    {activeVoice.productName} →
                  </Link>
                </footer>
              </blockquote>

              <RevealBlock className="order-1 sm:order-2 sm:w-64">
                <LiquidImage
                  src={VOICE_IMAGES[activeVoice.id] ?? '/images/backpack-grid.jpg'}
                  alt={activeVoice.productName}
                  maxScale={22}
                  className="aspect-[4/5] w-full rounded-sm"
                  placeholderLabel={activeVoice.author}
                />
              </RevealBlock>
            </div>
          )}
        </div>
      </section>

      {/* 8. STUDIO DISPATCH (NEWSLETTER) */}
      <section className="px-[var(--gutter)] pb-[var(--section)]">
        <RevealBlock className="rounded-2xl border border-[rgba(243,241,234,0.12)] bg-[#111114] px-6 py-12 sm:px-12 lg:flex lg:items-center lg:justify-between lg:gap-12">
          <div className="max-w-lg">
            <Eyebrow>Studio Dispatch</Eyebrow>
            <h2 className="mt-4 font-display text-3xl sm:text-5xl uppercase leading-none tracking-[-0.01em] text-[#f3f1ea]">
              Early access to numbered drops.
            </h2>
            <p className="mt-3 text-sm sm:text-base text-[#807f78]">
              Quarterly notes on material research, Series 05 prototypes, and
              limited releases. Zero weekly noise.
            </p>
          </div>

          <div className="mt-6 w-full max-w-md lg:mt-0">
            {newsletterStatus === 'success' ? (
              <div className="flex items-center gap-3 rounded-2xl border border-[#ff3b1d]/40 bg-[#ff3b1d]/10 p-4 text-sm text-[#f3f1ea]">
                <CheckCircle2 className="h-5 w-5 text-[#ff3b1d] shrink-0" />
                <span>
                  You’re on the Studio Dispatch list. Watch your inbox for Series 05
                  previews.
                </span>
              </div>
            ) : (
              <form onSubmit={handleNewsletter} className="space-y-2">
                <div className="flex flex-col gap-2.5 sm:flex-row">
                  <input
                    type="email"
                    required
                    value={newsletterEmail}
                    onChange={(e) => setNewsletterEmail(e.target.value)}
                    placeholder="you@studio.com"
                    aria-label="Email address for newsletter"
                    className="h-12 flex-1 rounded-full border border-[rgba(243,241,234,0.18)] bg-[#08080a] px-5 text-sm text-[#f3f1ea] placeholder:text-[#807f78] focus:border-[#ff3b1d] focus:outline-none"
                  />
                  <Button
                    type="submit"
                    variant="accent"
                    size="lg"
                    isLoading={newsletterStatus === 'submitting'}
                  >
                    Subscribe
                  </Button>
                </div>
                {newsletterStatus === 'error' && (
                  <p className="pl-3 text-xs text-red-400" role="alert">
                    {newsletterMsg}
                  </p>
                )}
              </form>
            )}
          </div>
        </RevealBlock>
      </section>
    </div>
  );
}
