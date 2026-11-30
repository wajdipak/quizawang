import type {
  Question,
  QuestionBreakdown,
  Quiz,
  QuizAsset,
  QuizGameMode,
  QuizImage,
  QuizMaterial,
  QuizSession,
  StudentAnswerValue,
  QuestionType
} from '../types/quiz.js';

/**
 * Soal versi publik dari server: tanpa kunci jawaban, tanpa pembahasan.
 * Pasangan menjodohkan dipisah menjadi leftItems dan rightOptions yang diacak.
 */
export interface PublicExamQuestion {
  id: string;
  type: QuestionType;
  text: string;
  points: number;
  category: string;
  difficultyTag?: string;
  options?: string[];
  assetIds?: string[];
  needsImage?: boolean;
  imageUrl?: string;
  imageId?: string;
  leftItems?: string[];
  rightOptions?: string[];
}

export interface StudentExamPayload {
  code: string;
  title: string;
  description: string;
  subject: string;
  gradeLevel: string;
  durationMinutes: number;
  passingGrade: number;
  categories: string[];
  materialContent: string;
  materials?: QuizMaterial[];
  images?: QuizImage[];
  assets?: QuizAsset[];
  session: {
    id: string;
    code: string;
    gameMode: QuizGameMode;
    isExamStarted: boolean;
    scheduledStartTime?: string | null;
  } | null;
  questions: PublicExamQuestion[];
}

export interface ExamAnswerCheck {
  questionId: string;
  powerUp?: string;
  eliminatedOptions?: number[];
  isCorrect?: boolean;
  earnedPoints?: number;
  maxPoints?: number;
  isPartial?: boolean;
  explanation?: string;
}

export interface ExamSubmissionResult {
  submissionId: string;
  quizId: string;
  quizCode: string;
  score: number;
  earnedPoints: number;
  totalPoints: number;
  correctCount: number;
  totalQuestions: number;
  isPassed: boolean;
  breakdown: QuestionBreakdown[];
  categoryScores: Record<string, { earned: number; total: number; percentage: number }>;
  categoryBreakdown: Record<
    string,
    { earned: number; total: number; percentage: number; questionCount: number }
  >;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers || {})
    }
  });

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const message =
      data && typeof data === 'object' && typeof (data as { error?: unknown }).error === 'string'
        ? String((data as { error: string }).error)
        : `Server ujian gagal dihubungi [${res.status}]. Coba lagi.`;
    throw new Error(message);
  }
  return data as T;
}

/** Ambil naskah soal publik (tanpa kunci) berdasarkan kode kuis atau PIN sesi. */
export function loadStudentExam(code: string): Promise<StudentExamPayload> {
  return requestJson<StudentExamPayload>(`/api/exam/${encodeURIComponent(code.trim().toUpperCase())}`);
}

/** Penilaian satu jawaban oleh server, tanpa membocorkan kunci. */
export function checkStudentAnswer(
  code: string,
  body: { questionId: string; answer: StudentAnswerValue; powerUp?: string }
): Promise<ExamAnswerCheck> {
  return requestJson<ExamAnswerCheck>(
    `/api/exam/${encodeURIComponent(code.trim().toUpperCase())}/answer`,
    { method: 'POST', body: JSON.stringify(body) }
  );
}

/** Kirim seluruh jawaban; server menilai, menyimpan, dan mengembalikan rincian. */
export function submitStudentExam(
  code: string,
  body: {
    student: { name: string; nis?: string; class: string; note?: string };
    answers: Record<string, StudentAnswerValue>;
    gameMode?: QuizGameMode;
    timeSpentSeconds?: number;
    violationsCount?: number;
    isDisqualified?: boolean;
  }
): Promise<ExamSubmissionResult> {
  return requestJson<ExamSubmissionResult>(
    `/api/exam/${encodeURIComponent(code.trim().toUpperCase())}/submit`,
    { method: 'POST', body: JSON.stringify(body) }
  );
}

function toStudentQuestion(question: PublicExamQuestion): Question {
  const base: Question = {
    id: question.id,
    type: question.type,
    text: question.text,
    category: question.category,
    points: question.points
  };

  if (question.difficultyTag) base.difficultyTag = question.difficultyTag;
  if (question.assetIds?.length) base.assetIds = question.assetIds;
  if (question.needsImage) base.needsImage = question.needsImage;
  if (question.imageUrl) base.imageUrl = question.imageUrl;
  if (question.imageId) base.imageId = question.imageId;

  if (question.type === 'multiple_choice') {
    base.options = question.options || [];
  } else if (question.type === 'matching') {
    // Server hanya mengirim item kiri dan daftar opsi kanan yang sudah diacak.
    // Pasangan di bawah hanya wadah tampilan; kunci sebenarnya tetap di server.
    const leftItems = question.leftItems || [];
    const rightOptions = question.rightOptions || [];
    base.matchingPairs = leftItems.map((left, index) => ({
      id: `${question.id}-pair-${index}`,
      left,
      right: rightOptions[index] ?? ''
    }));
  }

  return base;
}

/** Ubah payload publik server menjadi objek kuis untuk layar pengerjaan siswa. */
export function buildStudentQuiz(payload: StudentExamPayload): Quiz {
  return {
    id: payload.code,
    code: payload.code,
    title: payload.title,
    description: payload.description,
    subject: payload.subject,
    gradeLevel: payload.gradeLevel,
    durationMinutes: payload.durationMinutes,
    passingGrade: payload.passingGrade,
    createdAt: '',
    updatedAt: '',
    createdBy: '',
    isActive: true,
    categories: payload.categories || [],
    materials: payload.materials,
    materialContent: payload.materialContent,
    images: payload.images || [],
    assets: payload.assets || [],
    questions: payload.questions.map(toStudentQuestion)
  };
}

/** Sesi kuis (bila ada) untuk ruang tunggu siswa. */
export function buildSessionFromPayload(
  payload: StudentExamPayload,
  quiz: Quiz
): QuizSession | null {
  if (!payload.session) return null;
  return {
    id: payload.session.id,
    quizId: quiz.id,
    quizTitle: quiz.title,
    code: payload.session.code,
    gameMode: payload.session.gameMode,
    isExamStarted: payload.session.isExamStarted,
    scheduledStartTime: payload.session.scheduledStartTime ?? null,
    createdAt: '',
    settings: { gameMode: payload.session.gameMode }
  };
}
