import type { Quiz, StudentAnswerValue } from '../types/quiz.js';
import { teacherApiFetch } from '../services/apiClient.js';

export interface ShortAnswerVerdict {
  isCorrect: boolean;
  reason?: string;
}

/** Batas waktu bawaan agar mode game tidak macet menunggu AI. */
export const DEFAULT_GRADING_TIMEOUT_MS = 12000;

/**
 * Meminta server menilai jawaban isian singkat dengan AI berdasarkan makna.
 * Server mengambil kunci jawaban dari dokumen kuis, jadi klien hanya mengirim
 * id kuis dan jawaban siswa. Lempar error bila AI tidak tersedia atau melewati
 * batas waktu, agar pemanggil bisa memakai pencocokan teks biasa.
 */
export async function gradeShortAnswersWithAI(
  quiz: Quiz,
  answers: Record<string, StudentAnswerValue>,
  options: { timeoutMs?: number } = {}
): Promise<Record<string, ShortAnswerVerdict>> {
  const hasShortAnswer = quiz.questions.some((q) => {
    if (q.type !== 'short_answer') return false;
    const raw = answers[q.id];
    return typeof raw === 'string' && raw.trim().length > 0;
  });

  if (!hasShortAnswer) return {};

  const timeoutMs = options.timeoutMs ?? DEFAULT_GRADING_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let res: Response;
  try {
    res = await teacherApiFetch('/api/grade-short-answers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({ quizId: quiz.id, answers })
    });
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error(`Penilaian AI melebihi batas waktu ${timeoutMs} ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    throw new Error(`Penilaian AI gagal [${res.status}]`);
  }

  const data = await res.json();
  const verdicts: Record<string, ShortAnswerVerdict> = {};

  for (const raw of Array.isArray(data?.verdicts) ? data.verdicts : []) {
    const questionId = typeof raw?.questionId === 'string' ? raw.questionId : '';
    if (!questionId) continue;
    verdicts[questionId] = {
      isCorrect: Boolean(raw.isCorrect),
      reason: typeof raw.reason === 'string' && raw.reason.trim() ? raw.reason.trim() : undefined
    };
  }

  return verdicts;
}
