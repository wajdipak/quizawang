import type { Quiz, QuizSession, Question } from '../../src/types/quiz.js';

/** Acak salinan array dengan deterministik dari seed (string). */
function seededShuffle<T>(items: T[], seed: string): T[] {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const rand = () => {
    h += 0x6d2b79f5;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * Buang semua kunci jawaban dari soal sebelum dikirim ke siswa:
 * - multiple_choice: hapus correctOption
 * - short_answer: hapus acceptedAnswers, caseSensitive
 * - matching: acak urutan pasangan, tetapi ikatan left-right tiap pasangan tetap utuh
 * - semua: hapus explanation
 */
export function sanitizeQuestionForStudent(q: Question, quizId: string, index: number): Question {
  const base: any = { ...q };
  delete base.explanation;

  if (base.type === 'multiple_choice') {
    delete base.correctOption;
  } else if (base.type === 'short_answer') {
    delete base.acceptedAnswers;
    delete base.caseSensitive;
  } else if (base.type === 'matching') {
    const pairs: any[] = Array.isArray(base.matchingPairs) ? base.matchingPairs : [];
    // Acak urutan tampil pasangan, bukan isi kanannya. Mengacak isi kanan akan
    // memutus pasangan left-right sehingga jawaban benar siswa dinilai salah.
    base.matchingPairs = seededShuffle(pairs, `${quizId}:${q.id}:${index}`).map((p) => ({
      id: p.id,
      left: p.left,
      right: p.right
    }));
  }

  return base as Question;
}

export function sanitizeQuizForStudent(quiz: Quiz): Quiz {
  const questions = (Array.isArray(quiz.questions) ? quiz.questions : []).map((q, idx) =>
    sanitizeQuestionForStudent(q, quiz.id, idx)
  );
  const sanitized: any = { ...quiz, questions };
  // Kunci jawaban kadang tersimpan di field lain; buang untuk berjaga-jaga.
  delete sanitized.answerKey;
  delete sanitized.questionsWithAnswers;
  return sanitized as Quiz;
}

/** Siswa hanya perlu data sesi yang tidak sensitif (tanpa daftar siswa lain). */
export function sanitizeSessionForStudent(session: QuizSession | null): QuizSession | null {
  if (!session) return null;
  const sanitized: any = { ...session };
  delete sanitized.connectedStudents;
  return sanitized as QuizSession;
}
