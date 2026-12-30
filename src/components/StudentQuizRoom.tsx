import React, { useState, useEffect } from 'react';
import {
  Sparkles,
  ArrowRight,
  BookOpen,
  GraduationCap,
  KeyRound,
  AlertCircle,
  HelpCircle
} from 'lucide-react';
import { Quiz, QuizSession, StudentSubmission } from '../types/quiz.js';
import { StudentExamPortal } from './StudentExamPortal.js';
import { StudentWaitingRoom } from './StudentWaitingRoom.js';
import {
  findQuizSessionByCode,
  findQuizByCode,
  loadQuizById,
  describeFirestoreReadError
} from '../services/firebaseSync.js';
import { loadStoredQuizzes } from '../utils/storage.js';
import { fetchExamByCode, fetchExamByQuizId } from '../services/examApi.js';

interface Props {
  initialQuiz?: Quiz | null;
  availableQuizzes: Quiz[];
  onSubmissionComplete: (submission: StudentSubmission) => void;
  onBackToHome: () => void;
  isStandaloneExam?: boolean;
  /** Sesi kuis dari satu listener di level App (tidak ada listener tambahan di sini). */
  sessions?: QuizSession[];
  /** Pesan koneksi/kuota yang sebenarnya dari Firestore, bila ada. */
  readError?: string | null;
  /** Pesan dari App, mis. kuis dari tautan sudah diarsipkan. */
  notice?: string | null;
}

const ARCHIVED_QUIZ_MESSAGE =
  'Kuis ini sudah diarsipkan oleh guru, jadi tidak bisa dikerjakan lagi. Minta kode PIN kuis lain kepada guru Anda.';

export const StudentQuizRoom: React.FC<Props> = ({
  initialQuiz,
  availableQuizzes,
  onSubmissionComplete,
  onBackToHome,
  isStandaloneExam = false,
  sessions = [],
  readError = null,
  notice = null
}) => {
  const [activeQuiz, setActiveQuiz] = useState<Quiz | null>(initialQuiz || null);
  const [activeSession, setActiveSession] = useState<QuizSession | null>(null);
  const [pinInput, setPinInput] = useState(initialQuiz?.code || '');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isCheckingPin, setIsCheckingPin] = useState(false);

  useEffect(() => {
    if (!initialQuiz) return;
    // Check if initialQuiz matches a session code
    const matched = sessions.find(
      (s) => s.quizId === initialQuiz.id || s.code.toUpperCase() === initialQuiz.code.toUpperCase()
    );
    if (matched) {
      setActiveSession(matched);
    }
  }, [sessions, initialQuiz]);

  useEffect(() => {
    if (notice) setErrorMessage(notice);
  }, [notice]);

  useEffect(() => {
    if (!initialQuiz) return;
    // Kuis arsip tidak boleh dibuka, walau tautan lama masih menyimpannya.
    if (initialQuiz.isArchived) {
      setActiveQuiz(null);
      setActiveSession(null);
      setErrorMessage(ARCHIVED_QUIZ_MESSAGE);
      return;
    }
    setActiveQuiz(initialQuiz);
    setPinInput(initialQuiz.code);
  }, [initialQuiz]);

  // Satu pintu pencarian kuis untuk PIN, kode kuis, dan daftar sesi.
  // Mode siswa (isStandaloneExam) selalu lewat endpoint /api/exam/* agar kuis
  // tersanitasi (tanpa kunci jawaban) dan sesi dibaca server. Simulasi guru memakai
  // cache localStorage lalu membaca dokumen dari Firestore.
  const resolveExam = async (
    lookup: { quizId: string } | { code: string }
  ): Promise<{ quiz: Quiz | null; session: QuizSession | null }> => {
    if (isStandaloneExam) {
      const result = 'quizId' in lookup
        ? await fetchExamByQuizId(lookup.quizId)
        : await fetchExamByCode(lookup.code);
      return { quiz: result.quiz, session: result.session };
    }

    const stored = loadStoredQuizzes();
    const cached = 'quizId' in lookup
      ? availableQuizzes.find((q) => q.id === lookup.quizId) ||
        stored.find((q) => q.id === lookup.quizId)
      : availableQuizzes.find((q) => q.code.toUpperCase() === lookup.code) ||
        stored.find((q) => q.code.toUpperCase() === lookup.code);
    if (cached) return { quiz: cached, session: null };

    const initialMatches = initialQuiz &&
      ('quizId' in lookup
        ? initialQuiz.id === lookup.quizId
        : initialQuiz.code.toUpperCase() === lookup.code);
    if (initialMatches) return { quiz: initialQuiz || null, session: null };

    const quiz = 'quizId' in lookup ? await loadQuizById(lookup.quizId) : await findQuizByCode(lookup.code);
    return { quiz, session: null };
  };

  // Tolak kuis arsip di semua pintu masuk siswa: PIN sesi, kode kuis, tautan, dan daftar sesi.
  const guardQuiz = (quiz: Quiz | null, notFoundMessage: string): Quiz | null => {
    if (!quiz) {
      setErrorMessage(notFoundMessage);
      return null;
    }
    if (quiz.isArchived) {
      setErrorMessage(ARCHIVED_QUIZ_MESSAGE);
      return null;
    }
    return quiz;
  };

  const handleSelectQuizByPin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    const cleanPin = pinInput.trim().toUpperCase();
    if (!cleanPin) {
      setErrorMessage('Silakan ketikkan Kode PIN Kuis dari Guru Anda.');
      return;
    }

    setIsCheckingPin(true);
    try {
      if (isStandaloneExam) {
        // Kode bisa berupa kode sesi guru atau kode kuis; server yang menentukan.
        const exam = await fetchExamByCode(cleanPin);
        const quiz = guardQuiz(
          exam.quiz,
          `Kode PIN "${cleanPin}" tidak ditemukan atau kuis belum diaktifkan guru.`
        );
        if (!quiz) return;
        if (!quiz.questions || quiz.questions.length === 0) {
          setErrorMessage('Kuis ini belum memiliki butir soal.');
          return;
        }
        setActiveSession(exam.session);
        setActiveQuiz(quiz);
        return;
      }

      // 1. PIN bisa berupa kode sesi guru (query 1 dokumen, bukan unduh koleksi).
      const session =
        sessions.find((s) => s.code.toUpperCase() === cleanPin) ||
        (await findQuizSessionByCode(cleanPin));

      if (session) {
        const { quiz: foundQuiz } = await resolveExam({ quizId: session.quizId });
        const quiz = guardQuiz(
          foundQuiz,
          'Kuis untuk sesi ini tidak ditemukan di server.'
        );
        if (!quiz) return;
        setActiveSession(session);
        setActiveQuiz(quiz);
        return;
      }

      // 2. Fallback: PIN adalah kode kuis itu sendiri.
      const { quiz: matchedQuiz } = await resolveExam({ code: cleanPin });
      const matched = guardQuiz(
        matchedQuiz,
        readError
          ? `Kode PIN "${cleanPin}" belum bisa diperiksa: ${readError}`
          : `Kode PIN "${cleanPin}" tidak ditemukan atau kuis belum diaktifkan guru.`
      );
      if (!matched) return;

      if (!matched.questions || matched.questions.length === 0) {
        setErrorMessage('Kuis ini belum memiliki butir soal.');
        return;
      }

      setActiveQuiz(matched);
    } catch (err) {
      console.error('[StudentQuizRoom] PIN lookup failed:', err);
      setErrorMessage(
        `Tidak bisa memeriksa kode PIN ke server: ${
          isStandaloneExam
            ? err instanceof Error
              ? err.message
              : String(err)
            : describeFirestoreReadError(err)
        }`
      );
    } finally {
      setIsCheckingPin(false);
    }
  };

  // Buka kuis dari daftar sesi yang sedang berjalan (1 read dokumen kuis).
  const handleOpenSession = async (session: QuizSession) => {
    setErrorMessage(null);
    setIsCheckingPin(true);
    try {
      if (isStandaloneExam) {
        const exam = await fetchExamByCode(session.code);
        const quiz = guardQuiz(exam.quiz, 'Kuis untuk sesi ini tidak ditemukan di server.');
        if (!quiz) return;
        setActiveSession(exam.session || session);
        setActiveQuiz(quiz);
        return;
      }
      const { quiz: foundQuiz } = await resolveExam({ quizId: session.quizId });
      const quiz = guardQuiz(foundQuiz, 'Kuis untuk sesi ini tidak ditemukan di server.');
      if (!quiz) return;
      setActiveSession(session);
      setActiveQuiz(quiz);
    } catch (err) {
      console.error('[StudentQuizRoom] Quiz load failed:', err);
      setErrorMessage(
        `Tidak bisa memuat kuis dari server: ${
          isStandaloneExam
            ? err instanceof Error
              ? err.message
              : String(err)
            : describeFirestoreReadError(err)
        }`
      );
    } finally {
      setIsCheckingPin(false);
    }
  };

  // If a session and quiz are selected, render StudentWaitingRoom (which gates on session.isExamStarted)
  if (activeQuiz && activeSession) {
    return (
      <div className="space-y-4">
        {!isStandaloneExam && (
          <div className="flex items-center justify-between px-2">
            <button
              type="button"
              onClick={() => {
                setActiveQuiz(null);
                setActiveSession(null);
                setPinInput('');
              }}
              className="text-xs font-semibold text-slate-500 hover:text-teal-700 transition-colors flex items-center gap-1 cursor-pointer"
            >
              <span>← Ganti Kuis / Masukkan PIN Lain</span>
            </button>
            <span className="text-[11px] text-slate-400">
              Awang Long Quiz Siswa
            </span>
          </div>
        )}

        <StudentWaitingRoom
          quiz={activeQuiz}
          session={activeSession}
          sessions={sessions}
          availableQuizzes={availableQuizzes}
          onSubmissionComplete={onSubmissionComplete}
          onBackToHome={() => {
            setActiveQuiz(null);
            setActiveSession(null);
          }}
          isStandaloneExam={isStandaloneExam}
        />
      </div>
    );
  }

  // If a quiz is selected without session (fallback direct link)
  if (activeQuiz) {
    return (
      <div className="space-y-4">
        {!isStandaloneExam && (
          <div className="flex items-center justify-between px-2">
            <button
              type="button"
              onClick={() => {
                setActiveQuiz(null);
                setPinInput('');
              }}
              className="text-xs font-semibold text-slate-500 hover:text-teal-700 transition-colors flex items-center gap-1 cursor-pointer"
            >
              <span>← Ganti Kuis / Masukkan PIN Lain</span>
            </button>
            <span className="text-[11px] text-slate-400">
              Awang Long Quiz Siswa
            </span>
          </div>
        )}

        <StudentExamPortal
          quiz={activeQuiz}
          session={activeSession}
          availableQuizzes={availableQuizzes}
          onSubmissionComplete={onSubmissionComplete}
          onBackToHome={onBackToHome}
          isStandaloneExam={isStandaloneExam}
        />
      </div>
    );
  }

  // If no quiz has been chosen yet, show PIN entry / Quiz Selector
  return (
    <div className="max-w-2xl mx-auto space-y-4 sm:space-y-6 animate-in fade-in duration-300">
 <div className="nb-card p-4 sm:p-6 lg:p-8 space-y-5 sm:space-y-7">
        
        {/* Welcome Header */}
        <div className="text-center space-y-1.5 sm:space-y-2">
  <h1 className="text-xl sm:text-2xl font-black text-slate-800 ">
            Portal Ujian Siswa
          </h1>
 <p className="text-xs text-slate-500  max-w-sm mx-auto">
            Masukkan Kode PIN Kuis yang diberikan oleh guru Anda untuk masuk ke ruang tunggu dan memulai ujian online.
          </p>
        </div>

        {readError && (
          <div className="p-3.5 bg-amber-50 border border-amber-300 text-amber-900 text-xs font-semibold flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>Data kuis dari server belum termuat: {readError}</span>
          </div>
        )}

        {errorMessage && (
 <div className="p-3.5 rounded-2xl bg-rose-50  border border-rose-200  text-rose-700  text-xs text-center font-semibold flex items-center justify-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* PIN Entry Form */}
        <form onSubmit={handleSelectQuizByPin} className="space-y-4">
          <div className="space-y-1.5">
 <label htmlFor="student-pin-input" className="text-xs font-bold text-slate-700  block text-center">
              Masukkan Kode PIN Kuis:
            </label>
            <div className="max-w-xs mx-auto">
              <input
                id="student-pin-input"
                type="text"
                required
                maxLength={12}
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value.toUpperCase())}
                placeholder="CLS482"
                className="w-full text-center font-mono font-black text-2xl sm:text-3xl tracking-[0.18em] py-3 px-4 rounded-xl border-2 border-[var(--line)] bg-[var(--paper)] text-[var(--ink)] shadow-[2px_2px_0_var(--line)] focus:outline-2 focus:outline-[var(--ink)] focus:outline-offset-2 uppercase placeholder:text-[var(--ink-soft)] placeholder:text-lg placeholder:tracking-[0.1em]"
              />
            </div>
 <p className="text-xs sm:text-sm text-center text-slate-400 ">
              Kode PIN baru dibuat otomatis oleh guru untuk setiap mode kuis.
            </p>
          </div>

          <div className="max-w-xs mx-auto pt-2">
            <button
              type="submit"
              disabled={isCheckingPin}
              className="btn-ink w-full py-3.5 text-sm disabled:opacity-60"
            >
              <span>{isCheckingPin ? 'Memeriksa PIN…' : 'Masuk Ruang Ujian'}</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </form>

        {/* Available Active Quizzes list for easy testing & classroom access */}
        {availableQuizzes.length > 0 && (
 <div className="pt-5 border-t-2 border-[var(--line)] space-y-3">
 <span className="text-xs font-bold text-slate-600  block uppercase tracking-wider text-center">
              Atau Pilih Kuis Aktif dari Guru:
            </span>

            <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
              {availableQuizzes.map((quiz) => (
                <div
                  key={quiz.id}
                  onClick={() => setActiveQuiz(quiz)}
                  className="p-3.5 rounded-xl border-2 border-[var(--line)] bg-[var(--paper)] shadow-[2px_2px_0_var(--line)] hover:bg-[var(--signal)] transition-colors cursor-pointer flex items-center justify-between gap-3 group"
                >
                  <div className="space-y-0.5">
 <span className="font-bold text-xs text-slate-800  group-hover:text-teal-700  transition-colors block">
                      {quiz.title}
                    </span>
 <span className="text-xs sm:text-sm text-slate-500 ">
                      {quiz.subject} • {quiz.questions.length} Butir Soal • KKM {quiz.passingGrade}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
 <span className="font-mono text-xs font-black px-2.5 py-1 rounded-xl bg-white  border border-slate-200  text-teal-800  shadow-xs">
                      {quiz.code}
                    </span>
 <span className="p-1.5 rounded-xl bg-teal-100  text-teal-700  group-hover:bg-teal-600 group-hover:text-white transition-colors">
                      <ArrowRight className="w-3.5 h-3.5" />
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Daftar sesi aktif: siswa hanya perlu 1 read dokumen kuis saat memilih. */}
        {availableQuizzes.length === 0 && sessions.length > 0 && (
          <div className="pt-5 border-t-2 border-[var(--line)] space-y-3">
            <span className="text-xs font-bold text-slate-600 block uppercase tracking-wider text-center">
              Atau Pilih Kuis yang Sedang Berjalan:
            </span>

            <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
              {sessions.map((session) => (
                <div
                  key={session.id}
                  onClick={() => {
                    if (!isCheckingPin) void handleOpenSession(session);
                  }}
                  className="p-3.5 rounded-xl border-2 border-[var(--line)] bg-[var(--paper)] shadow-[2px_2px_0_var(--line)] hover:bg-[var(--signal)] transition-colors cursor-pointer flex items-center justify-between gap-3 group"
                >
                  <div className="space-y-0.5">
                    <span className="font-bold text-xs text-[var(--ink)] group-hover:text-teal-700 transition-colors block">
                      {session.quizTitle}
                    </span>
                    <span className="text-xs sm:text-sm text-slate-500">
                      {session.gameMode} • {session.isExamStarted ? 'Sedang berjalan' : 'Ruang tunggu'}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <span className="font-mono text-xs font-black px-2.5 py-1 bg-white border border-slate-200 text-teal-800 shadow-xs">
                      {session.code}
                    </span>
                    <span className="p-1.5 bg-teal-100 text-teal-700 group-hover:bg-teal-600 group-hover:text-white transition-colors">
                      <ArrowRight className="w-3.5 h-3.5" />
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

      </div>
    </div>
  );
};
