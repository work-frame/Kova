import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import Lenis from 'lenis';
import { Navbar } from './Navbar';
import { Footer } from './Footer';
import { CartDrawer } from './CartDrawer';
import { Preloader } from '@/components/editorial';

export interface MainLayoutOutletContext {
  introReady: boolean;
  scrollToElement: (target: string | HTMLElement) => void;
}

export function MainLayout() {
  const { pathname } = useLocation();
  const lenisRef = useRef<Lenis | null>(null);
  const [introReady, setIntroReady] = useState(() => {
    if (typeof window === 'undefined') return true;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return true;
    return Boolean(sessionStorage.getItem('kova_preloader_shown'));
  });

  useEffect(() => {
    const lenis = new Lenis({
      smoothWheel: true,
      lerp: 0.1,
    });
    lenisRef.current = lenis;

    let rafId = 0;
    const raf = (time: number) => {
      lenis.raf(time);
      rafId = requestAnimationFrame(raf);
    };
    rafId = requestAnimationFrame(raf);

    return () => {
      cancelAnimationFrame(rafId);
      lenis.destroy();
      lenisRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (lenisRef.current) {
      lenisRef.current.scrollTo(0, { immediate: true });
    } else {
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    }
  }, [pathname]);

  const pauseScroll = useCallback(() => {
    lenisRef.current?.stop();
  }, []);

  const resumeScroll = useCallback(() => {
    lenisRef.current?.start();
  }, []);

  const handlePreloaderComplete = useCallback(() => {
    setIntroReady(true);
  }, []);

  const scrollToElement = useCallback((target: string | HTMLElement) => {
    if (lenisRef.current) {
      lenisRef.current.scrollTo(target, { duration: 1.1 });
    } else if (typeof target === 'string') {
      document.querySelector(target)?.scrollIntoView({ behavior: 'smooth' });
    } else {
      target.scrollIntoView({ behavior: 'smooth' });
    }
  }, []);

  return (
    <div className="flex min-h-screen flex-col bg-[#08080a] text-[#f3f1ea]">
      <Preloader
        onPauseScroll={pauseScroll}
        onResumeScroll={resumeScroll}
        onComplete={handlePreloaderComplete}
      />
      <Navbar />
      {/* Navbar is fixed and h-20; only the full-bleed home hero sits under it */}
      <main
        className={`relative flex-1 w-full overflow-x-hidden ${pathname === '/' ? '' : 'pt-20'}`}
      >
        {/* Pages load on demand; keep navbar and footer in place meanwhile */}
        <Suspense fallback={<div className="min-h-[60vh]" aria-busy="true" />}>
          <Outlet context={{ introReady, scrollToElement } satisfies MainLayoutOutletContext} />
        </Suspense>
      </main>
      <Footer />
      <CartDrawer />
    </div>
  );
}
