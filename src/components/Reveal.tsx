import React from 'react';
import { motion, useReducedMotion } from 'framer-motion';

export const REVEAL_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];
export const REVEAL_VIEWPORT = { once: true, amount: 0.15 } as const;
export const REVEAL_DURATION = 0.45;

interface RevealProps {
  children: React.ReactNode;
  className?: string;
  delay?: number;
  y?: number;
}

/**
 * Kartu/panel masuk dengan geser vertikal pendek saat 15% terlihat.
 * Saat gerak dikurangi, konten langsung tampil tanpa transform.
 */
export const Reveal: React.FC<RevealProps> = ({ children, className, delay = 0, y = 20 }) => {
  const reduceMotion = useReducedMotion();

  if (reduceMotion) {
    return <div className={className}>{children}</div>;
  }

  return (
    <motion.div
      className={className}
      initial={{ opacity: 0, y }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={REVEAL_VIEWPORT}
      transition={{ duration: REVEAL_DURATION, delay, ease: REVEAL_EASE }}
    >
      {children}
    </motion.div>
  );
};
