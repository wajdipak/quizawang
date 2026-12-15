import React from 'react';
import { motion, useReducedMotion, useScroll, useSpring } from 'framer-motion';

/**
 * Bar kemajuan gulir di puncak halaman: lima segmen berbingkai tinta,
 * terisi mulus oleh satu bilah coral yang mengikuti posisi gulir.
 */
export const ScrollProgressBar: React.FC = () => {
  const { scrollYProgress } = useScroll();
  const smoothProgress = useSpring(scrollYProgress, {
    stiffness: 420,
    damping: 40,
    mass: 0.35,
    restDelta: 0.001
  });
  const reduceMotion = useReducedMotion();
  const fill = reduceMotion ? scrollYProgress : smoothProgress;

  return (
    <div
      aria-hidden="true"
      className="sticky top-0 z-[45] h-3.5 w-full shrink-0 overflow-hidden border-b-2 border-[var(--line)] bg-[var(--paper)]"
    >
      <motion.div
        className="absolute inset-y-0 left-0 w-full origin-left bg-[var(--danger)]"
        style={{ scaleX: fill }}
      />
      <div className="pointer-events-none absolute inset-0 grid grid-cols-5">
        {[0, 1, 2, 3, 4].map((segment) => (
          <span key={segment} className="border-r-2 border-[var(--line)] last:border-r-0" />
        ))}
      </div>
    </div>
  );
};
