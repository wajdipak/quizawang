import type {
  Quiz,
  QuizSession,
  StudentSubmission,
  QuizResultCalculation,
  StudentAnswerValue
} from '../types/quiz.js';

export interface ExamLookupResult {
  quiz: Quiz;
  session: QuizSession | null;
}

export interface ExamSubmitResult {
  submission: StudentSubmission;
  calculation: QuizResultCalculation;
}

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = typeof (data as any)?.error === 'string' ? (data as any).error : '';
    throw new Error(message || `Permintaan gagal [${res.status}]`);
  }
  return data as T;
}

/** Ambil kuis siswa (sudah disanitasi server) lewat kode PIN sesi/kuis. */
export async function fetchExamByCode(code: string): Promise<ExamLookupResult> {
  const res = await fetch(`/api/exam/quiz?code=${encodeURIComponent(code)}`);
  return parseJsonOrThrow<ExamLookupResult>(res);
}

/** Ambil kuis siswa (sudah disanitasi server) lewat id kuis. */
export async function fetchExamByQuizId(quizId: string): Promise<ExamLookupResult> {
  const res = await fetch(`/api/exam/quiz?quizId=${encodeURIComponent(quizId)}`);
  return parseJsonOrThrow<ExamLookupResult>(res);
}

/** Ambil status sesi ujian terbaru (untuk polling ruang tunggu siswa). */
export async function fetchExamSession(code: string): Promise<QuizSession | null> {
  const res = await fetch(`/api/exam/session?code=${encodeURIComponent(code)}`);
  const data = await parseJsonOrThrow<{ session: QuizSession | null }>(res);
  return data.session || null;
}

/** Daftarkan siswa ke sesi ujian lewat server. */
export async function joinExamSession(
  code: string,
  student: { name: string; class: string; nis?: string }
): Promise<QuizSession | null> {
  const res = await fetch('/api/exam/session/join', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, ...student })
  });
  const data = await parseJsonOrThrow<{ session: QuizSession | null }>(res);
  return data.session || null;
}

/** Kirim jawaban ujian. Server menilai dan menyimpan hasil lewat Firebase Admin. */
export async function submitExam(payload: {
  quizId: string;
  sessionCode?: string | null;
  answers: Record<string, StudentAnswerValue>;
  studentName: string;
  studentClass: string;
  studentNis?: string;
  studentNote?: string;
  timeSpentSeconds?: number;
  gameMode?: string;
  violationsCount?: number;
  isDisqualified?: boolean;
}): Promise<ExamSubmitResult> {
  const res = await fetch('/api/exam/submit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  return parseJsonOrThrow<ExamSubmitResult>(res);
}
