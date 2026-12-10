import { Quiz } from '../types/quiz.js';

/** Kuis yang diarsipkan dihapus permanen setelah 6 bulan (6 x 30 hari). */
export const ARCHIVE_RETENTION_MS = 1000 * 60 * 60 * 24 * 30 * 6;

export function archivePurgeAt(quiz: Quiz): number | null {
  if (!quiz.archivedAt) return null;
  const archivedTime = new Date(quiz.archivedAt).getTime();
  if (Number.isNaN(archivedTime)) return null;
  return archivedTime + ARCHIVE_RETENTION_MS;
}

export function isArchiveExpired(quiz: Quiz): boolean {
  if (!quiz.isArchived) return false;
  const purgeAt = archivePurgeAt(quiz);
  return purgeAt !== null && Date.now() >= purgeAt;
}

/** Sisa hari sebelum kuis arsip terhapus otomatis; null bila tanggal tidak valid. */
export function daysUntilQuizPurge(quiz: Quiz): number | null {
  const purgeAt = archivePurgeAt(quiz);
  if (purgeAt === null) return null;
  return Math.max(0, Math.ceil((purgeAt - Date.now()) / (1000 * 60 * 60 * 24)));
}
