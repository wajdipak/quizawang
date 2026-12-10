export type QuestionType = 'multiple_choice' | 'short_answer' | 'matching';

export interface MatchingPair {
  id: string;
  left: string;
  right: string;
}

export interface QuizImage {
  id: string;
  imageUrl: string; // data URL gambar soal
  title?: string; // label singkat untuk pemilih gambar di editor
}

export type QuizAssetType = 'audio' | 'image' | 'text' | 'youtube';

/**
 * Aset dari bilah aset editor. Disimpan sekali di Quiz.assets dan dirujuk soal lewat
 * Question.assetIds, sehingga aset yang sama dipakai beberapa soal tanpa duplikasi data.
 */
export interface QuizAsset {
  id: string;
  type: QuizAssetType;
  title: string;
  dataUrl?: string; // gambar atau audio (data URL)
  content?: string; // kotak teks
  url?: string; // link YouTube
  fileName?: string;
}

export interface Question {
  id: string;
  type: QuestionType;
  text: string;
  imageUrl?: string; // data URL gambar khusus soal ini
  imageId?: string; // rujukan ke Quiz.images: gambar yang sama dipakai beberapa soal
  assetIds?: string[]; // rujukan ke Quiz.assets: aset bilah aset yang tampil di soal ini
  needsImage?: boolean; // true bila soal merujuk gambar pada dokumen asli yang belum ditambahkan
  category: string;
  points: number; // default e.g. 10
  explanation?: string;
  difficultyTag?: string; // e.g. 'Mudah', 'Sedang', 'Sulit (HOTS)'

  // For multiple_choice
  options?: string[];
  correctOption?: number; // 0-indexed

  // For short_answer
  acceptedAnswers?: string[]; // array of acceptable variations e.g. ["Awang Long", "Pangeran Awang Long"]
  caseSensitive?: boolean;

  // For matching
  matchingPairs?: MatchingPair[]; // left items matched to right items
}

export interface QuizMaterial {
  id: string;
  type: 'text' | 'pdf' | 'ppt' | 'youtube' | 'gslides' | 'image';
  title: string;
  content?: string; // for text
  fileUrl?: string; // for pdf/ppt data url
  fileName?: string; // for pdf/ppt filename
  youtubeUrl?: string; // for youtube video url
  slidesUrl?: string; // for google slides share url
  imageUrl?: string; // for image data url
}

export interface Quiz {
  id: string;
  code: string; // 6-digit PIN code (e.g. "AWG101")
  title: string;
  description: string;
  subject: string;
  gradeLevel: string;
  durationMinutes: number; // 0 for unlimited
  passingGrade: number; // e.g. 70
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  isActive: boolean;
  categories: string[];
  quizCategory?: string; // kategori tampilan di Manajemen Kuis Guru (satu kategori per kuis)
  isArchived?: boolean; // true bila kuis ada di arsip
  archivedAt?: string; // ISO date saat diarsipkan; kuis dihapus otomatis 6 bulan setelahnya
  materials?: QuizMaterial[]; // Multiple learning materials (text, pdfs, videos)
  materialContent?: string; // Legacy fallback
  materialType?: 'text' | 'pdf' | 'ppt' | 'youtube' | 'gslides' | 'image';
  materialFileUrl?: string;
  materialFileName?: string;
  materialYoutubeUrl?: string;
  images?: QuizImage[]; // gambar soal yang dipakai bersama (dirujuk lewat Question.imageId)
  assets?: QuizAsset[]; // aset bilah aset (gambar, audio, teks, YouTube) yang dipakai bersama
  questions: Question[];
}

export type StudentAnswerValue = number | string | Record<string, string>;

export interface StudentSubmission {
  id: string;
  quizId: string;
  quizCode: string;
  studentName: string;
  studentClass: string;
  studentNis?: string;
  studentNote?: string;
  answers: Record<string, StudentAnswerValue>; // questionId -> answer
  score: number; // 0 - 100
  earnedPoints: number;
  totalPoints: number;
  correctCount: number;
  totalQuestions: number;
  isPassed: boolean;
  timeSpentSeconds: number;
  submittedAt: string;
  gameMode?: QuizGameMode;
  violationsCount?: number;
  isDisqualified?: boolean;
  categoryScores?: Record<string, { earned: number; total: number; percentage: number }>;
}

export type QuizGameMode = 'CLASSIC' | 'MASTERY' | 'PLAYGROUND' | 'TEST' | 'TEAM';

export type PowerUpType = 'DOUBLE_POINTS' | 'FIFTY_FIFTY' | 'ERASER' | 'IMMUNITY';

export interface QuizSessionSettings {
  gameMode: QuizGameMode;
  enablePowerUps?: boolean;
  streakBonusEnabled?: boolean;
  masteryThreshold?: number; // 1 or 2 correct needed
  maxTabViolations?: number; // default 3
  teamName?: string; // 'Tim Garuda' | 'Tim Rajawali'
  arcadeDurationSeconds?: number;
  isTeacherTesting?: boolean;
}

export interface QuestionBreakdown {
  questionId: string;
  type: QuestionType;
  questionText: string;
  category: string;
  points: number;
  earnedPoints: number;
  isCorrect: boolean;
  isPartial: boolean;
  studentAnswer: StudentAnswerValue | null;
  correctAnswerSummary: string;
  explanation?: string;
  aiReason?: string; // pertimbangan AI saat menilai jawaban isian singkat
  matchingDetails?: Array<{
    left: string;
    studentRight: string | null;
    correctRight: string;
    isMatched: boolean;
  }>;
}

export interface QuizResultCalculation {
  score: number; // 0 - 100
  earnedPoints: number;
  totalPoints: number;
  correctCount: number;
  totalQuestions: number;
  isPassed: boolean;
  breakdown: QuestionBreakdown[];
  categoryBreakdown: Record<string, { earned: number; total: number; percentage: number; questionCount: number }>;
}

export interface QuizSession {
  id: string;
  quizId: string;
  quizTitle: string;
  code: string; // fresh PIN generated for this mode session
  gameMode: QuizGameMode;
  isExamStarted: boolean; // teacher control state
  scheduledStartTime?: string | null; // ISO string if scheduled
  createdAt: string;
  settings: QuizSessionSettings;
  connectedStudents?: { name: string; class: string; nis: string }[];
}

