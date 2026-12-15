import { useEffect } from 'react';
import Lenis from 'lenis';

/**
 * Lenis dengan redaman ringan supaya gulir terasa responsif dan berhenti
 * cepat, bukan melayang lama. Nonaktif saat pengguna minta gerak dikurangi.
 */
export const LENIS_LERP = 0.2;

export function useSmoothScroll() {
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    let lenis: Lenis | null = null;

    const start = () => {
      if (media.matches || lenis) return;
      lenis = new Lenis({
        lerp: LENIS_LERP,
        wheelMultiplier: 1.05,
        touchMultiplier: 1.5,
        smoothWheel: true,
        autoRaf: true,
        // Modal dan area gulir sendiri memakai gulir bawaan browser.
        prevent: (node) => Boolean(node.closest('[role="dialog"], [data-lenis-prevent]'))
      });
    };

    const stop = () => {
      lenis?.destroy();
      lenis = null;
    };

    start();

    const handleChange = () => {
      if (media.matches) stop();
      else start();
    };

    media.addEventListener('change', handleChange);
    return () => {
      media.removeEventListener('change', handleChange);
      stop();
    };
  }, []);
}
