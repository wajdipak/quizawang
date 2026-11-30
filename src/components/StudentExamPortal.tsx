import React, { useState, useEffect, useRef } from 'react';
import { MatchingAnswerBoard } from './MatchingAnswerBoard.js';
import confetti from 'canvas-confetti';
import {
  Clock,
  CheckCircle2,
  XCircle,
  HelpCircle,
  RotateCcw,
  Award,
  ArrowRight,
  ArrowLeft,
  Volume2,
  VolumeX,
  Sparkles,
  Send,
  BookOpen,
  Tag,
  Flag,
  User,
  GraduationCap,
  AlertTriangle,
  FileCheck,
  Check,
  ChevronRight,
  Share2,
  Copy,
  ExternalLink,
  X,
  ZoomIn,
  ZoomOut
} from 'lucide-react';
import {
  Quiz,
  Question,
  QuizSession,
  StudentSubmission,
  QuizResultCalculation,
  StudentAnswerValue,
  QuestionType
} from '../types/quiz.js';
import { formatStudentAnswer, formatTimeRemaining, resolveQuestionAssets } from '../utils/quizLogic.js';
import { QuestionAssets } from './QuestionAssets.js';
import { checkStudentAnswer, submitStudentExam, type ExamAnswerCheck } from '../services/examApi.js';
import { playSelectSound, playSuccessSound, playTickSound } from '../utils/audio.js';
import { saveQuizSessionToFirebase } from '../services/firebaseSync.js';

interface Props {
  quiz: Quiz;
  session?: QuizSession | null;
  availableQuizzes?: Quiz[];
  onSubmissionComplete: (submission: StudentSubmission) => void;
  onBackToHome?: () => void;
  isStandaloneExam?: boolean; // When opened via direct student link
}

export const StudentExamPortal: React.FC<Props> = ({
  quiz,
  session,
  availableQuizzes = [],
  onSubmissionComplete,
  onBackToHome,
  isStandaloneExam = false
}) => {
  // Session Step: 1 = Student Information, 'material' = Reading Material, 2 = Question Answering, 3 = Instant Results
  const [currentSession, setCurrentSession] = useState<1 | 'material' | 2 | 3>(1);

  // Sesi 1: Student Information State
  const [studentName, setStudentName] = useState('');
  const [studentNis, setStudentNis] = useState('');
  const [studentClass, setStudentClass] = useState('');
  const [studentNote, setStudentNote] = useState('');
  const [infoError, setInfoError] = useState<string | null>(null);

  // Sesi 2: Question Examination State (1 question per page)
  const [currentIndex, setCurrentIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<string, StudentAnswerValue>>({});
  const [flaggedQuestions, setFlaggedQuestions] = useState<Record<string, boolean>>({});
  const [secondsRemaining, setSecondsRemaining] = useState<number>(
    quiz.durationMinutes > 0 ? quiz.durationMinutes * 60 : 0
  );
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [showSubmitModal, setShowSubmitModal] = useState(false);
  const [isGrading, setIsGrading] = useState(false);
  const [timeSpentSeconds, setTimeSpentSeconds] = useState(0);

  // Gambar materi: penampil dengan tombol perbesar / perkecil
  const [imageViewer, setImageViewer] = useState<{ src: string; title: string; scale: number } | null>(null);

  // Sesi 3: Result State
  const [result, setResult] = useState<QuizResultCalculation | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Umpan balik satu butir soal dari server (tanpa membocorkan kunci).
  const [checkedAnswer, setCheckedAnswer] = useState<ExamAnswerCheck | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [isCheckingAnswer, setIsCheckingAnswer] = useState(false);

  const timerRef = useRef<number | null>(null);
  const startTimeRef = useRef<number>(Date.now());
  const submittedRef = useRef(false);

  // Countdown timer: only track the time, submit on a separate effect.
  useEffect(() => {
    if (currentSession !== 2 || result !== null) return;

    if (quiz.durationMinutes > 0) {
      timerRef.current = window.setInterval(() => {
        setSecondsRemaining((prev) => (prev <= 1 ? 0 : prev - 1));
      }, 1000);
    }

    return () => {
      if (timerRef.current !== null) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [currentSession, quiz.durationMinutes, result]);

  // Submit once when time expires.
  useEffect(() => {
    if (currentSession !== 2 || result !== null || submittedRef.current) return;
    if (quiz.durationMinutes > 0 && secondsRemaining <= 0) {
      // handleSubmitQuiz sendiri yang mengunci submittedRef; menguncinya di sini
      // membuat fungsi itu langsung berhenti dan ujian tidak pernah terkirim.
      void handleSubmitQuiz();
    }
  }, [secondsRemaining, currentSession, result]);

  // Handle keyboard shortcuts (A, B, C, D) for multiple choice questions
  useEffect(() => {
    if (currentSession !== 2 || result !== null) return;
    const currentQ = quiz.questions[currentIndex];
    if (!currentQ || currentQ.type !== 'multiple_choice') return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        document.activeElement?.tagName === 'INPUT' ||
        document.activeElement?.tagName === 'TEXTAREA'
      ) {
        return;
      }

      const key = e.key.toUpperCase();
      if (['A', 'B', 'C', 'D'].includes(key)) {
        const index = key.charCodeAt(0) - 65;
        if (currentQ.options && index < currentQ.options.length) {
          handleSelectMultipleChoice(currentQ.id, index);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [currentSession, currentIndex, result]);

  // Sesi 1 Validation & Proceed to Sesi 2
  const handleProceedToSession2 = (e: React.FormEvent) => {
    e.preventDefault();
    setInfoError(null);

    if (!studentName.trim()) {
      setInfoError('Silakan masukkan Nama Lengkap siswa.');
      return;
    }

    if (!studentClass.trim()) {
      setInfoError('Silakan isi Kelas / Rombel siswa.');
      return;
    }

    if (!quiz.questions || quiz.questions.length === 0) {
      setInfoError('Kuis ini belum memiliki butir soal.');
      return;
    }

    // Proceed to Reading Material session first
    setCurrentSession('material');

    // Track student in session
    if (session) {
      const updatedSession = {
        ...session,
        connectedStudents: [
          ...(session.connectedStudents || []),
          { name: studentName.trim(), class: studentClass.trim(), nis: studentNis.trim() }
        ]
      };
      saveQuizSessionToFirebase(updatedSession);
    }
    
    if (soundEnabled) {
      playSuccessSound();
    }
  };

  const handleStartExamFromMaterial = () => {
    const initialSeconds = quiz.durationMinutes > 0 ? quiz.durationMinutes * 60 : 0;
    setSecondsRemaining(initialSeconds);
    startTimeRef.current = Date.now();
    setCurrentIndex(0);
    setCurrentSession(2);

    if (soundEnabled) {
      playSuccessSound();
    }
  };

  // Multiple Choice Answer
  const handleSelectMultipleChoice = (questionId: string, optionIndex: number) => {
    setAnswers((prev) => ({
      ...prev,
      [questionId]: optionIndex
    }));
    if (soundEnabled) playSelectSound();
  };

  // Short Answer Text
  const handleShortAnswerChange = (questionId: string, text: string) => {
    setAnswers((prev) => ({
      ...prev,
      [questionId]: text
    }));
  };

  // Toggle Flag / Ragu-ragu
  const toggleFlagQuestion = (questionId: string) => {
    setFlaggedQuestions((prev) => ({
      ...prev,
      [questionId]: !prev[questionId]
    }));
  };

  // Submit and Grade Quiz: server menilai, menyimpan, dan mengembalikan rincian
  // (termasuk kunci jawaban) hanya untuk layar hasil. Browser siswa tidak pernah
  // menerima kunci sebelum pengumpulan.
  const handleSubmitQuiz = async () => {
    if (submittedRef.current) return;
    submittedRef.current = true;

    setShowSubmitModal(false);
    setSubmitError(null);
    setIsGrading(true);

    const duration = Math.max(0, Math.round((Date.now() - startTimeRef.current) / 1000));

    try {
      const serverResult = await submitStudentExam(quiz.code, {
        student: {
          name: studentName.trim(),
          nis: studentNis.trim(),
          class: studentClass.trim() || 'Kelas Reguler',
          note: studentNote.trim()
        },
        answers,
        gameMode: session?.gameMode,
        timeSpentSeconds: Math.max(duration, 10)
      });

      const calculation: QuizResultCalculation = {
        score: serverResult.score,
        earnedPoints: serverResult.earnedPoints,
        totalPoints: serverResult.totalPoints,
        correctCount: serverResult.correctCount,
        totalQuestions: serverResult.totalQuestions,
        isPassed: serverResult.isPassed,
        breakdown: serverResult.breakdown,
        categoryBreakdown: serverResult.categoryBreakdown
      };

      setTimeSpentSeconds(duration);
      setResult(calculation);
      setCurrentSession(3);

      const newSubmission: StudentSubmission = {
        id: serverResult.submissionId,
        quizId: serverResult.quizId,
        quizCode: serverResult.quizCode,
        studentName: studentName.trim(),
        studentNis: studentNis.trim(),
        studentClass: studentClass.trim() || 'Kelas Reguler',
        studentNote: studentNote.trim(),
        answers,
        score: serverResult.score,
        earnedPoints: serverResult.earnedPoints,
        totalPoints: serverResult.totalPoints,
        correctCount: serverResult.correctCount,
        totalQuestions: serverResult.totalQuestions,
        isPassed: serverResult.isPassed,
        timeSpentSeconds: Math.max(duration, 10),
        submittedAt: new Date().toISOString(),
        categoryScores: serverResult.categoryScores,
        gradedBy: 'server'
      };

      onSubmissionComplete(newSubmission);

      // Audio & Confetti on completion
      if (soundEnabled) playSuccessSound();

      if (calculation.isPassed) {
        confetti({
          particleCount: 100,
          spread: 70,
          origin: { y: 0.6 }
        });
      }
    } catch (err) {
      submittedRef.current = false;
      setSubmitError(
        err instanceof Error ? err.message : 'Jawaban gagal dinilai server. Periksa koneksi lalu coba lagi.'
      );
      setShowSubmitModal(true);
    } finally {
      setIsGrading(false);
    }
  };

  // Periksa satu jawaban lewat server; kunci jawaban tetap tidak dikirim ke browser.
  const handleCheckAnswer = async () => {
    const question = quiz.questions[currentIndex];
    if (!question) return;
    const answer = answers[question.id];
    if (answer === undefined) return;

    setIsCheckingAnswer(true);
    setCheckError(null);
    setCheckedAnswer(null);
    try {
      setCheckedAnswer(await checkStudentAnswer(quiz.code, { questionId: question.id, answer }));
    } catch (err) {
      setCheckError(err instanceof Error ? err.message : 'Gagal memeriksa jawaban. Coba lagi.');
    } finally {
      setIsCheckingAnswer(false);
    }
  };

  useEffect(() => {
    setCheckedAnswer(null);
    setCheckError(null);
  }, [currentIndex]);

  // Count answered questions
  const totalQuestions = quiz.questions.length;
  const answeredQuestionIds = Object.keys(answers).filter((k) => {
    const a = answers[k];
    if (a === undefined || a === null) return false;
    if (typeof a === 'string') return a.trim().length > 0;
    if (typeof a === 'object') return Object.keys(a).length > 0;
    return true;
  });
  const answeredCount = answeredQuestionIds.length;
  const unansweredCount = totalQuestions - answeredCount;

  // Find first unanswered index for quick jump
  const getFirstUnansweredIndex = (): number => {
    for (let i = 0; i < totalQuestions; i++) {
      const q = quiz.questions[i];
      const ans = answers[q.id];
      const isAns =
        ans !== undefined &&
        ans !== null &&
        (typeof ans === 'string' ? ans.trim().length > 0 : typeof ans === 'object' ? Object.keys(ans).length > 0 : true);
      if (!isAns) return i;
    }
    return 0;
  };

  // ==========================================
  // SESI 1: KETERANGAN DIRI SISWA
  // ==========================================
  if (currentSession === 1) {
    return (
      <div className="max-w-3xl mx-auto space-y-6 animate-in fade-in duration-300">
        
        {/* Top Header Card */}
 <div className="bg-white  rounded-2xl sm:rounded-3xl p-4 sm:p-6 lg:p-8 border border-slate-200/90  shadow-sm space-y-4 sm:space-y-6 transition-colors">
          
          <div className="flex flex-col sm:flex-row items-center sm:items-start gap-3.5 sm:gap-4 text-center sm:text-left">
            <div className="space-y-1 sm:space-y-1.5 flex-1">
              <div className="flex flex-wrap items-center justify-center sm:justify-start gap-1.5 sm:gap-2">
 <span className="px-2.5 py-0.5 rounded-full bg-teal-100  text-teal-800  font-bold text-[11px] sm:text-xs border border-teal-200 ">
                  Sesi 1: Keterangan Diri Siswa
                </span>
 <span className="px-2 py-0.5 rounded-full bg-slate-100  text-slate-700  font-mono font-bold text-[11px] sm:text-xs border border-slate-200 ">
                  PIN: {quiz.code}
                </span>
              </div>
 <h1 className="text-xl sm:text-2xl font-black text-slate-800  leading-tight">
                {quiz.title}
              </h1>
 <p className="text-xs text-slate-500  max-w-xl">
                {quiz.description || 'Silakan lengkapi data diri Anda sebelum masuk ke Sesi 2 untuk pengerjaan soal ujian kuis.'}
              </p>
            </div>
          </div>

          {/* Quiz Metadata Highlights */}
 <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-3 p-3 sm:p-4 rounded-xl sm:rounded-2xl bg-teal-50/50  border border-teal-100  text-center">
            <div className="space-y-0.5">
 <span className="text-[10px] font-bold uppercase tracking-wider text-teal-700  block">Jumlah Soal</span>
 <span className="text-base sm:text-lg font-black text-teal-900 ">{quiz.questions.length} Soal</span>
            </div>
            <div className="space-y-0.5">
 <span className="text-[10px] font-bold uppercase tracking-wider text-teal-700  block">Mata Pelajaran</span>
 <span className="text-xs sm:text-sm font-bold text-teal-900  truncate block">{quiz.subject}</span>
            </div>
            <div className="space-y-0.5">
 <span className="text-[10px] font-bold uppercase tracking-wider text-teal-700  block">Durasi Waktu</span>
 <span className="text-xs sm:text-sm font-bold text-teal-900 ">
                {quiz.durationMinutes > 0 ? `${quiz.durationMinutes} Menit` : 'Tanpa Batas'}
              </span>
            </div>
            <div className="space-y-0.5">
 <span className="text-[10px] font-bold uppercase tracking-wider text-teal-700  block">KKM Kelulusan</span>
 <span className="text-base sm:text-lg font-black text-emerald-700 ">{quiz.passingGrade}</span>
            </div>
          </div>

          {infoError && (
 <div className="p-3.5 rounded-2xl bg-rose-50  border border-rose-200  text-rose-700  text-xs font-semibold flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{infoError}</span>
            </div>
          )}

          {/* Sesi 1 Form Input */}
          <form onSubmit={handleProceedToSession2} className="space-y-4">
 <div className="border-t border-slate-100  pt-4">
 <h2 className="text-xs font-bold text-slate-600  uppercase tracking-wider mb-3">
                Identitas Siswa Pengerja:
              </h2>

              <div className="space-y-3.5">
                {/* Nama Lengkap */}
                <div className="space-y-1">
 <label className="text-xs font-bold text-slate-700  flex items-center gap-1.5">
 <User className="w-3.5 h-3.5 text-teal-600 " />
                    <span>Nama Lengkap Siswa: <span className="text-rose-500">*</span></span>
                  </label>
                  <input
                    type="text"
                    required
                    value={studentName}
                    onChange={(e) => setStudentName(e.target.value)}
                    placeholder="Contoh: Muhammad Rizky Pratama"
                    className="w-full text-xs p-3 rounded-xl border border-slate-300  bg-white  text-slate-800  focus:outline-none focus:ring-2 focus:ring-teal-400/50 transition-colors"
                  />
                </div>

                <div className="space-y-3.5">
                  {/* Kelas */}
                  <div className="space-y-1">
 <label className="text-xs font-bold text-slate-700  flex items-center gap-1.5">
 <GraduationCap className="w-3.5 h-3.5 text-teal-600 " />
                      <span>Kelas / Rombel: <span className="text-rose-500">*</span></span>
                    </label>
                    <input
                      type="text"
                      required
                      value={studentClass}
                      onChange={(e) => setStudentClass(e.target.value)}
                      placeholder="Contoh: 8-A / IX-IPA 2"
                      className="w-full text-xs p-3 rounded-xl border border-slate-300  bg-white  text-slate-800  focus:outline-none focus:ring-2 focus:ring-teal-400/50 transition-colors"
                    />
                  </div>
                </div>

                {/* Catatan / Sekolah (Opsional) */}
                <div className="space-y-1">
 <label className="text-xs font-semibold text-slate-600  block">
                    Asal Sekolah / Catatan Tambahan (Opsional):
                  </label>
                  <input
                    type="text"
                    value={studentNote}
                    onChange={(e) => setStudentNote(e.target.value)}
                    placeholder="Contoh: SD Negeri 008 Samarinda Kota / Siap mengerjakan"
                    className="w-full text-xs p-2.5 rounded-xl border border-slate-200  bg-white  text-slate-800  focus:outline-none focus:ring-2 focus:ring-teal-400/50 transition-colors"
                  />
                </div>
              </div>
            </div>

            {/* Petunjuk Pengerjaan */}
 <div className="p-4 rounded-2xl bg-slate-50  border border-slate-200/80  text-xs text-slate-600  space-y-1.5 transition-colors">
 <div className="font-bold text-slate-700  flex items-center gap-1.5">
 <span>ℹ Petunjuk Pengerjaan di Sesi 2:</span>
              </div>
 <ul className="list-disc list-inside space-y-1 pl-1 text-[11px] text-slate-500 ">
                <li>Sesi 2 menampilkan <strong>1 soal per halaman</strong> agar siswa dapat fokus penuh.</li>
                <li>Gunakan <strong>nomor soal di bagian atas</strong> untuk langsung berpindah ke nomor mana pun.</li>
                <li>Nomor berwarna <strong>hijau</strong> menandakan soal sudah dijawab.</li>
                <li>Tekan tombol <strong>"Selesai & Kumpulkan"</strong> saat Anda merasa sudah yakin dengan semua jawaban.</li>
              </ul>
            </div>

            {/* Action Button to Session 2 */}
            <button
              type="submit"
              className="w-full py-4 rounded-2xl bg-gradient-to-r from-teal-500 via-cyan-500 to-sky-500 hover:from-teal-600 hover:to-sky-600 text-white font-bold text-sm shadow-md hover:shadow-lg transition-all flex items-center justify-center gap-2 cursor-pointer"
            >
              <span>Lanjut ke Bahan Bacaan & Materi Pembelajaran</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>

        </div>

      </div>
    );
  }

  // ==========================================
  // SESI 1.5: BAHAN BACAAN & MATERI PEMBELAJARAN
  // ==========================================
  if (currentSession === 'material') {
    const getYouTubeEmbedUrl = (url?: string) => {
      if (!url) return null;
      const regExp = /^.*(youtu.be\/|v\/|u\/\w\/|embed\/|watch\?v=|&v=)([^#&?]*).*/;
      const match = url.match(regExp);
      return match && match[2].length === 11 ? `https://www.youtube.com/embed/${match[2]}` : null;
    };

    const getGoogleSlidesEmbedUrl = (url?: string) => {
      if (!url) return null;
      const match = url.match(/\/presentation\/d\/(?:e\/)?([a-zA-Z0-9_-]+)/);
      return match ? `https://docs.google.com/presentation/d/${match[1]}/embed?start=false&loop=false` : null;
    };

    const materialsList = quiz.materials && quiz.materials.length > 0
      ? quiz.materials
      : [
          {
            id: 'legacy-mat',
            type: quiz.materialType || 'text',
            title: 'Materi Utama & Bahan Bacaan',
            content: quiz.materialContent && quiz.materialContent.trim().length > 0
              ? quiz.materialContent
              : `Ringkasan Materi: ${quiz.title}\n\n${quiz.description || 'Pelajari materi dan konsep dasar dari topik ini dengan seksama sebelum mulai mengerjakan butir-butir soal evaluasi kuis.'}\n\nMata Pelajaran: ${quiz.subject} (${quiz.gradeLevel})`,
            fileUrl: quiz.materialFileUrl || '',
            fileName: quiz.materialFileName || '',
            youtubeUrl: quiz.materialYoutubeUrl || ''
          }
        ];

    return (
      <div className="max-w-3xl mx-auto space-y-6 animate-in fade-in duration-300">
 <div className="bg-white  rounded-3xl p-6 sm:p-8 border border-slate-200  shadow-sm space-y-6 transition-colors">
          
 <div className="flex items-center gap-3 border-b border-slate-100  pb-4">
            <div>
 <span className="px-2.5 py-0.5 rounded-full bg-teal-50  text-teal-800  font-bold text-xs border border-teal-200 ">
                Bahan Bacaan & Materi Pembelajaran ({materialsList.length} Materi)
              </span>
 <h1 className="text-xl sm:text-2xl font-black text-slate-800  mt-1">
                {quiz.title}
              </h1>
            </div>
          </div>

          <div className="space-y-6">
            {materialsList.map((mat, idx) => {
              const ytEmbed = mat.type === 'youtube' ? getYouTubeEmbedUrl(mat.youtubeUrl) : null;
              const slidesEmbed = mat.type === 'gslides' ? getGoogleSlidesEmbedUrl(mat.slidesUrl) : null;
              return (
 <div key={mat.id || idx} className="p-5 sm:p-6 rounded-2xl bg-slate-50  border border-slate-200  space-y-4">
 <div className="flex items-center justify-between gap-2 border-b border-slate-200/60  pb-3">
                    <div className="flex items-center gap-2">
                      <span className="w-7 h-7 rounded-xl bg-teal-600 text-white font-bold text-xs flex items-center justify-center shrink-0">
                        {idx + 1}
                      </span>
 <h3 className="font-bold text-sm sm:text-base text-slate-800 ">
                        {mat.title || `Materi ${idx + 1}`}
                      </h3>
                    </div>
 <span className="text-[10px] font-bold uppercase px-2.5 py-1 rounded-lg bg-teal-100  text-teal-800  border border-teal-200 ">
                      {mat.type === 'text' ? 'Teks Ringkasan' : mat.type === 'pdf' ? 'Dokumen PDF' : mat.type === 'ppt' ? 'Presentasi PPT' : mat.type === 'gslides' ? 'Google Slides' : mat.type === 'image' ? 'Gambar' : '▶ Video YouTube'}
                    </span>
                  </div>

                  {mat.type === 'text' && (
 <div className="prose  max-w-none text-slate-700  text-sm sm:text-base leading-relaxed whitespace-pre-wrap font-sans">
                      {mat.content}
                    </div>
                  )}

                  {mat.type === 'youtube' && ytEmbed && (
                    <div className="space-y-2">
 <div className="aspect-video w-full rounded-2xl overflow-hidden shadow-lg border border-slate-200  bg-black">
                        <iframe
                          src={ytEmbed}
                          title={mat.title}
                          className="w-full h-full"
                          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                          allowFullScreen
                        />
                      </div>
                    </div>
                  )}

                  {mat.type === 'image' && mat.imageUrl && (
                    <div className="space-y-3">
                      <button
                        type="button"
                        onClick={() =>
                          setImageViewer({
                            src: mat.imageUrl as string,
                            title: mat.title || 'Gambar Materi',
                            scale: 1
                          })
                        }
                        className="block w-full rounded-2xl overflow-hidden border border-slate-200  bg-white shadow-sm cursor-zoom-in"
                        title="Klik untuk memperbesar gambar"
                      >
                        <img
                          src={mat.imageUrl}
                          alt={mat.title || 'Gambar materi pembelajaran'}
                          className="w-full max-h-96 object-contain"
                        />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setImageViewer({
                            src: mat.imageUrl as string,
                            title: mat.title || 'Gambar Materi',
                            scale: 1
                          })
                        }
                        className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-bold text-xs shadow-xs transition-colors flex items-center gap-1.5 cursor-pointer"
                      >
                        <ZoomIn className="w-4 h-4" />
                        <span>Perbesar / Perkecil Gambar</span>
                      </button>
                    </div>
                  )}

                  {mat.type === 'gslides' && (
                    <div className="space-y-2">
                      {slidesEmbed ? (
                        <div className="aspect-video w-full rounded-2xl overflow-hidden shadow-lg border border-slate-200  bg-black">
                          <iframe
                            src={slidesEmbed}
                            title={mat.title || 'Presentasi Google Slides'}
                            className="w-full h-full"
                            allow="fullscreen"
                            allowFullScreen
                          />
                        </div>
                      ) : (
                        <a
                          href={mat.slidesUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-bold text-xs shadow-xs transition-colors"
                        >
                          Buka Presentasi Google Slides
                        </a>
                      )}
                    </div>
                  )}

                  {(mat.type === 'pdf' || mat.type === 'ppt') && mat.fileUrl && (
                    <div className="space-y-3">
 <div className="p-4 rounded-2xl bg-teal-50/70  border border-teal-200  flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
 <span className="text-3xl shrink-0"></span>
                          <div className="min-w-0">
 <span className="font-bold text-xs sm:text-sm text-teal-900  block truncate">
                              {mat.fileName || mat.title || 'Dokumen Materi Pembelajaran'}
                            </span>
 <span className="text-[10px] text-teal-700  font-semibold uppercase">
                              {mat.type === 'pdf' ? 'Format Dokumen PDF' : 'Format Presentasi PowerPoint'}
                            </span>
                          </div>
                        </div>
                        <a
                          href={mat.fileUrl}
                          download={mat.fileName || 'materi'}
                          className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-bold text-xs shadow-xs transition-colors shrink-0 flex items-center gap-1.5"
                        >
                          <span>Unduh File</span>
                        </a>
                      </div>

                      {mat.type === 'pdf' && (
 <div className="w-full h-96 rounded-2xl overflow-hidden border border-slate-200  shadow-sm bg-slate-100 ">
                          <iframe
                            src={mat.fileUrl}
                            title="PDF Viewer"
                            className="w-full h-full"
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

 <div className="p-4 rounded-2xl bg-teal-50/60  border border-teal-200  text-xs text-teal-900  flex items-center gap-3">
 <span className="text-xl"></span>
            <div>
              <span className="font-bold block">Tips Belajar:</span>
              <span>Pastikan Anda membaca dan menyimak seluruh bahan bacaan di atas dengan baik. Setelah siap, klik tombol di bawah untuk mulai mengerjakan butir soal ujian.</span>
            </div>
          </div>

 <div className="flex items-center justify-between pt-4 border-t border-slate-100 ">
            <button
              type="button"
              onClick={() => setCurrentSession(1)}
              className="px-4 py-2.5 rounded-xl border border-slate-300  hover:bg-slate-50  text-slate-700  font-bold text-xs flex items-center gap-2 transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Kembali ke Identitas</span>
            </button>

            <button
              type="button"
              onClick={handleStartExamFromMaterial}
              className="px-6 py-3 rounded-2xl bg-gradient-to-r from-teal-500 via-cyan-500 to-emerald-500 hover:from-teal-600 hover:to-emerald-600 text-white font-bold text-sm shadow-md hover:shadow-lg transition-all flex items-center gap-2 cursor-pointer"
            >
              <span>Mulai Mengerjakan Soal</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>

        </div>

        {imageViewer && (
          <div
            className="fixed inset-0 z-50 bg-slate-900/85 backdrop-blur-sm flex flex-col p-3 sm:p-6"
            onClick={() => setImageViewer(null)}
          >
            <div
              className="flex items-center justify-between gap-2 pb-3 text-white"
              onClick={(e) => e.stopPropagation()}
            >
              <span className="font-bold text-sm truncate">{imageViewer.title}</span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    setImageViewer((v) =>
                      v ? { ...v, scale: Math.max(0.5, Math.round((v.scale - 0.25) * 100) / 100) } : v
                    )
                  }
                  className="p-2 rounded-xl bg-white/15 hover:bg-white/25 transition-colors cursor-pointer"
                  title="Perkecil"
                >
                  <ZoomOut className="w-4 h-4" />
                </button>
                <span className="text-xs font-bold w-12 text-center tabular-nums">
                  {Math.round(imageViewer.scale * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setImageViewer((v) =>
                      v ? { ...v, scale: Math.min(4, Math.round((v.scale + 0.25) * 100) / 100) } : v
                    )
                  }
                  className="p-2 rounded-xl bg-white/15 hover:bg-white/25 transition-colors cursor-pointer"
                  title="Perbesar"
                >
                  <ZoomIn className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setImageViewer((v) => (v ? { ...v, scale: 1 } : v))}
                  className="px-3 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-xs font-bold transition-colors cursor-pointer"
                  title="Kembalikan ke ukuran normal"
                >
                  100%
                </button>
                <button
                  type="button"
                  onClick={() => setImageViewer(null)}
                  className="p-2 rounded-xl bg-white/15 hover:bg-white/25 transition-colors cursor-pointer"
                  title="Tutup"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div
              className="flex-1 overflow-auto"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Kotak dalam ikut membesar agar seluruh bagian gambar bisa digeser, bukan hanya sisi kanannya. */}
              <div
                className="flex"
                style={{
                  width: `${imageViewer.scale * 100}%`,
                  height: `${imageViewer.scale * 100}%`,
                  minWidth: '100%',
                  minHeight: '100%'
                }}
              >
                <img
                  src={imageViewer.src}
                  alt={imageViewer.title}
                  className="m-auto max-w-full max-h-full object-contain"
                />
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ==========================================
  // SESI 2: PENGERJAAN SOAL (1 SOAL PER HALAMAN)
  // ==========================================
  if (currentSession === 2) {
    const currentQ = quiz.questions[currentIndex];
    const isLastQuestion = currentIndex === totalQuestions - 1;
    const progressPercent = Math.round(((currentIndex + 1) / totalQuestions) * 100);

    // Matching helper data
    const matchingPairs = currentQ?.matchingPairs || [];
    const studentMatchingMap = ((answers[currentQ?.id] as Record<string, string>) || {}) as Record<string, string>;

    const currentAnswer = answers[currentQ?.id];
    const isCurrentAnswered =
      currentAnswer !== undefined &&
      currentAnswer !== null &&
      (typeof currentAnswer === 'string' ? currentAnswer.trim().length > 0 : typeof currentAnswer === 'object' ? Object.keys(currentAnswer).length > 0 : true);

    const isCurrentFlagged = Boolean(flaggedQuestions[currentQ?.id]);

    return (
      <div className="max-w-3xl mx-auto space-y-4 animate-in fade-in duration-300">
        
        {/* Top Header: Student Info, Title, Timer */}
 <div className="bg-white  rounded-2xl sm:rounded-3xl p-3.5 sm:p-5 border border-slate-200  shadow-sm space-y-2.5 sm:space-y-3 transition-colors">
          <div className="flex flex-wrap items-center justify-between gap-2.5 sm:gap-3">
            
            {/* Student & Quiz info pill */}
            <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
 <span className="font-bold text-slate-800  text-xs sm:text-sm truncate">
                    {studentName}
                  </span>
 <span                       className="text-[10px] sm:text-xs px-1.5 py-0.5 rounded-full bg-slate-100  text-slate-600  font-semibold shrink-0">
                    {studentClass}
                  </span>
                </div>
 <p className="text-[10px] sm:text-[11px] text-teal-700  font-medium truncate max-w-xs">
                  {quiz.title}
                </p>
              </div>
            </div>

            {/* Timer and Controls */}
            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setSoundEnabled(!soundEnabled)}
                className="p-1.5 sm:p-2 rounded-xl text-slate-400  hover:text-slate-700  hover:bg-slate-100  transition-colors"
                title={soundEnabled ? 'Matikan Efek Suara' : 'Nyalakan Efek Suara'}
              >
                {soundEnabled ? <Volume2 className="w-4 h-4 text-teal-600 " /> : <VolumeX className="w-4 h-4" />}
              </button>

              {quiz.durationMinutes > 0 && (
                <div
                  className={`flex items-center gap-1 px-2.5 py-1 sm:px-3 sm:py-1.5 rounded-xl text-[11px] sm:text-xs font-mono font-bold ${
                    secondsRemaining < 120
                      ? 'bg-rose-100  text-rose-700  border border-rose-200  animate-pulse'
                      : 'bg-teal-50  text-teal-800  border border-teal-200 '
                  }`}
                >
                  <Clock className="w-3.5 h-3.5" />
                  <span>{formatTimeRemaining(secondsRemaining)}</span>
                </div>
              )}

              {/* Direct Submit Button in Top Header */}
              <button
                type="button"
                onClick={() => setShowSubmitModal(true)}
                className="px-2.5 sm:px-3.5 py-1 sm:py-1.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-600 hover:to-teal-700 text-white font-bold text-[11px] sm:text-xs shadow-xs flex items-center gap-1 sm:gap-1.5 transition-all cursor-pointer"
                title="Kumpulkan Jawaban"
              >
                <Send className="w-3 h-3" />
                <span>Kumpulkan</span>
              </button>
            </div>
          </div>

          {/* Progress Bar */}
          <div className="space-y-1">
 <div className="w-full h-1.5 rounded-full bg-slate-100  overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-teal-400 via-cyan-400 to-emerald-400 transition-all duration-300"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
          </div>
        </div>

        {/* CLICKABLE QUESTION NUMBER NAVIGATOR (SESI 2) */}
 <div className="bg-white  rounded-2xl sm:rounded-3xl p-3.5 sm:p-5 border border-slate-200  shadow-sm space-y-2.5 sm:space-y-3 transition-colors">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex items-center gap-1.5 sm:gap-2">
 <span className="font-bold text-xs text-slate-800  uppercase tracking-wider">
                Nomor Soal:
              </span>
 <span className="text-[10px] sm:text-[11px] text-slate-500 ">
                (Klik untuk berpindah)
              </span>
            </div>

            {/* Answer count indicator */}
            <div className="flex items-center gap-1.5 text-[10px] sm:text-[11px] font-semibold">
 <span className="text-emerald-700  bg-emerald-50  px-2 py-0.5 rounded-md border border-emerald-200 ">
                Terjawab: {answeredCount}/{totalQuestions}
              </span>
              {unansweredCount > 0 && (
 <span className="text-slate-500  bg-slate-100  px-2 py-0.5 rounded-md">
                  Belum: {unansweredCount}
                </span>
              )}
            </div>
          </div>

          {/* Question Grid Buttons */}
          <div className="flex flex-wrap gap-1 sm:gap-1.5 pt-1">
            {quiz.questions.map((q, idx) => {
              const ans = answers[q.id];
              const isAns =
                ans !== undefined &&
                ans !== null &&
                (typeof ans === 'string' ? ans.trim().length > 0 : typeof ans === 'object' ? Object.keys(ans).length > 0 : true);
              const isCurrent = idx === currentIndex;
              const isFlagged = Boolean(flaggedQuestions[q.id]);

              return (
                <button
                  key={q.id || idx}
                  type="button"
                  onClick={() => setCurrentIndex(idx)}
                  className={`relative min-w-8 h-8 sm:min-w-9 sm:h-9 md:min-w-10 md:h-10 px-1 rounded-xl sm:rounded-2xl font-black text-sm sm:text-base transition-all flex items-center justify-center gap-0.5 cursor-pointer ${
                    isCurrent
                      ? 'ring-2 ring-teal-400 bg-teal-600 text-white shadow-md scale-105 z-10'
                      : isFlagged
                      ? 'bg-amber-100  text-amber-900  border border-amber-400  shadow-xs'
                      : isAns
                      ? 'bg-emerald-100  text-emerald-900  border border-emerald-300 '
                      : 'bg-slate-100  hover:bg-slate-200  text-slate-700  border border-slate-200 '
                  }`}
                  title={`Soal No. ${idx + 1}${isAns ? ' (Sudah Dijawab)' : ' (Belum Dijawab)'}${isFlagged ? ' (Ragu-ragu)' : ''}`}
                >
                  <span>{idx + 1}</span>

                  {/* Status indicators */}
                  {isFlagged ? (
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                  ) : isAns && !isCurrent ? (
 <Check className="w-2.5 h-2.5 text-emerald-700 " />
                  ) : null}
                </button>
              );
            })}
          </div>

          {/* Legend */}
 <div className="flex flex-wrap items-center gap-2 sm:gap-3 pt-2 border-t border-slate-100  text-[10px] sm:text-xs text-slate-500 ">
            <div className="flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-full bg-teal-600 ring-1 ring-teal-300" />
              <span>Dibuka</span>
            </div>
            <div className="flex items-center gap-1">
 <span className="w-2.5 h-2.5 rounded-full bg-emerald-200  border border-emerald-400 " />
              <span>Sudah</span>
            </div>
            <div className="flex items-center gap-1">
 <span className="w-2.5 h-2.5 rounded-full bg-slate-200  border border-slate-300 " />
              <span>Belum</span>
            </div>
            <div className="flex items-center gap-1">
 <span className="w-2.5 h-2.5 rounded-full bg-amber-300  border border-amber-500 " />
              <span>Ragu</span>
            </div>
          </div>
        </div>

        {/* SINGLE QUESTION CARD (1 SOAL PER HALAMAN) */}
        {currentQ && (
 <div className="bg-white  rounded-2xl sm:rounded-3xl p-4 sm:p-6 lg:p-8 border border-slate-200  shadow-sm space-y-4 sm:space-y-6 animate-in fade-in duration-200 transition-colors">
            
            {/* Top Badges for Current Question */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
 <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-teal-50  text-teal-800  font-black text-sm sm:text-base border border-teal-200 ">
                  <span>Nomor {currentIndex + 1} dari {totalQuestions}</span>
                </span>

                <span
                  className={`text-[10px] font-bold px-2.5 py-1 rounded-xl border ${
                    currentQ.type === 'multiple_choice'
                      ? 'bg-emerald-50  text-emerald-800  border-emerald-200 '
                      : currentQ.type === 'short_answer'
                      ? 'bg-cyan-50  text-cyan-800  border-cyan-200 '
                      : 'bg-indigo-50  text-indigo-800  border-indigo-200 '
                  }`}
                >
                  {currentQ.type === 'multiple_choice'
                    ? 'Pilihan Ganda'
                    : currentQ.type === 'short_answer'
                    ? 'Isian Singkat'
                    : 'Menjodohkan'}
                </span>
              </div>

              <div className="flex items-center gap-2">
 <span className="text-[11px] font-medium text-slate-500  bg-slate-50  px-2.5 py-1 rounded-xl border border-slate-200 ">
                   {currentQ.category || 'Materi Umum'} • {currentQ.points || 10} Poin
                </span>

                <button
                  type="button"
                  onClick={() => toggleFlagQuestion(currentQ.id)}
                  className={`px-3 py-1 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer ${
                    isCurrentFlagged
                      ? 'bg-amber-100  text-amber-800  border border-amber-300 '
                      : 'bg-slate-100  text-slate-600  hover:bg-slate-200 '
                  }`}
                  title="Tandai soal jika ragu-ragu"
                >
 <Flag className={`w-3.5 h-3.5 ${isCurrentFlagged ? 'fill-amber-500 text-amber-600 ' : ''}`} />
                  <span className="hidden sm:inline">{isCurrentFlagged ? 'Ragu-ragu' : 'Tandai'}</span>
                </button>
              </div>
            </div>

            {/* Question Text */}
            <div className="space-y-2">
 <h2 className="text-base sm:text-lg font-bold text-slate-800  leading-relaxed">
                {currentQ.text}
              </h2>
              <QuestionAssets assets={resolveQuestionAssets(quiz, currentQ)} />
            </div>

            {/* ANSWER INPUT: PILIHAN GANDA */}
            {currentQ.type === 'multiple_choice' && (
              <div className="space-y-2.5 sm:space-y-3 pt-1 sm:pt-2">
                {(currentQ.options || []).map((opt, optIdx) => {
                  const isSelected = answers[currentQ.id] === optIdx;
                  const letter = String.fromCharCode(65 + optIdx);

                  return (
                    <button
                      key={optIdx}
                      type="button"
                      onClick={() => handleSelectMultipleChoice(currentQ.id, optIdx)}
                      className={`w-full text-left p-3 sm:p-4 rounded-xl sm:rounded-2xl border-2 transition-all flex items-center gap-2.5 sm:gap-3.5 cursor-pointer shadow-xs ${
                        isSelected
                          ? 'border-teal-500 bg-teal-50/70  text-teal-950  font-semibold ring-2 ring-teal-200/60 '
                          : 'border-slate-200  bg-white  hover:bg-slate-50/80  text-slate-700 '
                      }`}
                    >
                      <span
                        className={`w-7 h-7 sm:w-8 sm:h-8 rounded-lg sm:rounded-xl flex items-center justify-center font-bold text-xs shrink-0 transition-colors ${
                          isSelected
                            ? 'bg-teal-600 text-white shadow-xs'
                            : 'bg-slate-100  text-slate-600 '
                        }`}
                      >
                        {letter}
                      </span>
                      <span className="text-xs sm:text-sm flex-1 leading-snug">{opt}</span>
                    </button>
                  );
                })}
              </div>
            )}

            {/* ANSWER INPUT: ISIAN SINGKAT */}
            {currentQ.type === 'short_answer' && (
              <div className="space-y-2.5 sm:space-y-3 pt-1 sm:pt-2">
 <div className="p-3.5 sm:p-4 rounded-xl sm:rounded-2xl bg-slate-50  border border-slate-200  space-y-2">
 <label className="text-xs font-bold text-slate-700  block">
                    Ketikkan Jawaban Singkat Anda di bawah ini:
                  </label>
                  <input
                    type="text"
                    value={(answers[currentQ.id] as string) || ''}
                    onChange={(e) => handleShortAnswerChange(currentQ.id, e.target.value)}
                    placeholder="Ketik kata kunci jawaban yang tepat..."
                    className="w-full text-xs sm:text-sm p-3 rounded-xl border border-slate-300  bg-white  focus:outline-none focus:ring-2 focus:ring-teal-400 font-medium text-slate-800  placeholder:text-slate-400 "
                  />
 <div className="flex flex-wrap items-center justify-between gap-1 text-xs sm:text-sm text-slate-500  pt-1">
                             <span> Tips: Jawaban dinilai AI berdasarkan makna, jadi tidak harus sama persis dengan kunci.</span>
                    {(answers[currentQ.id] as string)?.trim() && (
 <span className="text-emerald-700  font-bold flex items-center gap-1">
                        <Check className="w-3.5 h-3.5" /> Jawaban Tersimpan
                      </span>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* ANSWER INPUT: MENJODOHKAN */}
            {currentQ.type === 'matching' && (
              <div className="space-y-2.5 sm:space-y-3 pt-1 sm:pt-2">
                <div className="p-3 sm:p-3.5 rounded-xl sm:rounded-2xl bg-indigo-50/60 border border-indigo-200 text-xs text-indigo-900">
                  <span className="font-bold">Instruksi Menjodohkan:</span> Hubungkan setiap pernyataan di kolom kiri dengan jawaban yang tepat di kolom kanan dengan menarik garis dari titik ke titik.
                </div>

                <MatchingAnswerBoard
                  resetKey={currentQ.id}
                  pairs={matchingPairs}
                  value={studentMatchingMap}
                  onChange={(next) => {
                    setAnswers((prev) => ({ ...prev, [currentQ.id]: next }));
                    if (soundEnabled) playSelectSound();
                  }}
                />
              </div>
            )}

            {/* INSTANT CHECK: dinilai server tanpa membocorkan kunci */}
            <div className="space-y-2 pt-1">
              <button
                type="button"
                onClick={handleCheckAnswer}
                disabled={!isCurrentAnswered || isCheckingAnswer}
                className="px-4 py-2 rounded-xl border border-teal-300 bg-teal-50 text-teal-800 font-bold text-xs hover:bg-teal-100 disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                {isCheckingAnswer ? 'Memeriksa…' : 'Periksa Jawaban Ini'}
              </button>

              {checkedAnswer && (
                <div
                  className={`p-3 rounded-xl border text-xs ${
                    checkedAnswer.isPartial
                      ? 'bg-amber-50 border-amber-200 text-amber-900'
                      : checkedAnswer.isCorrect
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : 'bg-rose-50 border-rose-200 text-rose-900'
                  }`}
                >
                  <span className="font-bold block">
                    {checkedAnswer.isPartial
                      ? 'Sebagian benar'
                      : checkedAnswer.isCorrect
                      ? 'Jawaban benar'
                      : 'Jawaban belum tepat'}
                  </span>
                  {checkedAnswer.explanation && (
                    <span className="block pt-1">Pembahasan: {checkedAnswer.explanation}</span>
                  )}
                  <span className="block pt-1 text-[10px] opacity-70">
                    Kunci jawaban baru ditampilkan pada lembar hasil setelah dikumpulkan.
                  </span>
                </div>
              )}

              {checkError && (
                <p className="text-[11px] font-semibold text-rose-600">{checkError}</p>
              )}
            </div>

            {/* BOTTOM NAVIGATION & SUBMIT BUTTON */}
 <div className="pt-3.5 sm:pt-4 border-t border-slate-100  flex flex-col sm:flex-row items-center justify-between gap-2.5 sm:gap-3">
              
              {/* Previous Button */}
              <button
                type="button"
                disabled={currentIndex === 0}
                onClick={() => setCurrentIndex((prev) => Math.max(0, prev - 1))}
                className="w-full sm:w-auto px-4 sm:px-5 py-2.5 sm:py-3 rounded-xl sm:rounded-2xl border border-slate-200  text-slate-700  font-bold text-xs hover:bg-slate-50  disabled:opacity-30 disabled:cursor-not-allowed flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Soal Sebelumnya</span>
              </button>

              <div className="flex items-center gap-2 w-full sm:w-auto">
                {/* Next Button (if not last) */}
                {!isLastQuestion && (
                  <button
                    type="button"
                    onClick={() => setCurrentIndex((prev) => Math.min(totalQuestions - 1, prev + 1))}
                    className="flex-1 sm:flex-none px-4 sm:px-6 py-2.5 sm:py-3 rounded-xl sm:rounded-2xl bg-teal-600 hover:bg-teal-700 text-white font-bold text-xs shadow-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <span>Soal Berikutnya</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                )}

                {/* Submit Button */}
                <button
                  type="button"
                  onClick={() => setShowSubmitModal(true)}
                  className={`flex-1 sm:flex-none px-4 sm:px-6 py-2.5 sm:py-3 rounded-xl sm:rounded-2xl text-white font-bold text-xs shadow-md flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                    isLastQuestion
                      ? 'bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-600 hover:to-teal-700'
                      : 'bg-emerald-600 hover:bg-emerald-700'
                  }`}
                >
                  <Send className="w-4 h-4" />
                  <span>Selesai & Kumpulkan</span>
                </button>
              </div>

            </div>

          </div>
        )}

        {/* AI GRADING OVERLAY */}
        {isGrading && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
            <div className="bg-white  rounded-3xl max-w-sm w-full p-6 shadow-2xl border border-slate-200  text-center space-y-3 animate-in fade-in zoom-in-95 transition-colors">
              <Sparkles className="w-8 h-8 text-teal-600  mx-auto animate-pulse" />
              <h3 className="font-extrabold text-slate-800  text-base">
                Sistem sedang menilai jawaban Anda...
              </h3>
              <p className="text-xs text-slate-500 ">
                Server menilai seluruh jawaban, termasuk isian singkat berdasarkan makna. Kunci jawaban hanya muncul di lembar hasil.
              </p>
            </div>
          </div>
        )}

        {/* SUBMIT CONFIRMATION MODAL */}
        {showSubmitModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
 <div className="bg-white  rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-200  space-y-5 animate-in fade-in zoom-in-95 transition-colors">
              

              <div className="text-center space-y-2">
 <h3 className="font-extrabold text-slate-800  text-lg">
                  Kumpulkan Tugas Kuis Sekarang?
                </h3>
 <p className="text-xs text-slate-500 ">
                  Pastikan Anda telah memeriksa kembali seluruh jawaban sebelum mengumpulkan ke guru.
                </p>
              </div>

              {/* Status summary */}
 <div className="p-4 rounded-2xl bg-slate-50  border border-slate-200/80  space-y-2 text-xs">
                <div className="flex items-center justify-between">
 <span className="text-slate-600 ">Total Soal Kuis:</span>
 <span className="font-bold text-slate-800 ">{totalQuestions} Butir</span>
                </div>
                <div className="flex items-center justify-between">
 <span className="text-emerald-700  font-semibold">Sudah Terjawab:</span>
 <span className="font-bold text-emerald-800  bg-emerald-100  border border-emerald-300  px-2 py-0.5 rounded-md">
                    {answeredCount} Soal
                  </span>
                </div>
                {unansweredCount > 0 && (
                  <div className="flex items-center justify-between">
 <span className="text-rose-700  font-semibold">Belum Terjawab:</span>
 <span className="font-bold text-rose-800  bg-rose-100  border border-rose-300  px-2 py-0.5 rounded-md">
                      {unansweredCount} Soal
                    </span>
                  </div>
                )}
              </div>

              {/* Warning if there are unanswered questions */}
              {unansweredCount > 0 && (
 <div className="p-3.5 rounded-2xl bg-amber-50  border border-amber-200  text-amber-800  text-xs space-y-1.5">
                  <div className="font-bold flex items-center gap-1.5">
 <AlertTriangle className="w-4 h-4 text-amber-600 " />
                    <span>Perhatian: Masih ada {unansweredCount} soal belum terjawab!</span>
                  </div>
 <p className="text-[11px] text-amber-700 ">
                    Anda disarankan untuk menjawab semua soal agar mendapatkan nilai maksimal.
                  </p>
                </div>
              )}

              {submitError && (
                <div className="p-3.5 rounded-2xl bg-rose-50  border border-rose-200  text-rose-700  text-xs font-semibold">
                  {submitError}
                </div>
              )}

              {/* Modal Actions */}
              <div className="flex flex-col sm:flex-row items-center gap-2 pt-2">
                {unansweredCount > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setShowSubmitModal(false);
                      const targetIdx = getFirstUnansweredIndex();
                      setCurrentIndex(targetIdx);
                    }}
                    className="w-full sm:flex-1 py-3 rounded-2xl bg-amber-100  hover:bg-amber-200  border border-amber-300  text-amber-900  hover:text-[var(--on-accent)] font-bold text-xs transition-colors cursor-pointer"
                  >
                    Periksa Soal Kosong
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowSubmitModal(false)}
                    className="w-full sm:flex-1 py-3 rounded-2xl border border-slate-200  text-slate-700  font-semibold text-xs hover:bg-slate-50  cursor-pointer transition-colors"
                  >
                    Periksa Kembali
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleSubmitQuiz}
                  className="w-full sm:flex-1 py-3 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-600 hover:to-teal-700 text-white font-bold text-xs shadow-md transition-all cursor-pointer"
                >
                  Ya, Kumpulkan Jawaban!
                </button>
              </div>

            </div>
          </div>
        )}

      </div>
    );
  }

  // ==========================================
  // SESI 3: HASIL & PENILAIAN OTOMATIS
  // ==========================================
  if (currentSession === 3 && result) {
    return (
      <div className="max-w-3xl mx-auto space-y-4 sm:space-y-6 animate-in fade-in duration-300">
        
        {/* Score & Congratulation Card */}
 <div className="bg-white  rounded-2xl sm:rounded-3xl p-4 sm:p-6 lg:p-8 border border-slate-200  shadow-sm text-center space-y-4 sm:space-y-6 relative overflow-hidden transition-colors">
          
          <div className="space-y-1.5 sm:space-y-2">
 <span className="text-[11px] sm:text-xs font-bold uppercase tracking-wider text-teal-700  bg-teal-50  px-2.5 sm:px-3 py-1 rounded-full border border-teal-200 ">
              Penilaian Otomatis Selesai
            </span>
 <h1 className="text-xl sm:text-2xl font-black text-slate-800  leading-tight">
              {result.isPassed ? 'Selamat! Anda Lulus Kuis' : 'Tetap Semangat, Tingkatkan Belajar!'}
            </h1>
 <p className="text-xs text-slate-500  max-w-md mx-auto">
              Jawaban tugas kuis Anda telah dinilai secara otomatis oleh sistem Awang Long Quiz dan tersimpan langsung ke rekap guru.
            </p>
          </div>

          {/* Big Score Gauge */}
 <div className="inline-flex flex-col items-center justify-center w-32 h-32 sm:w-36 sm:h-36 rounded-full border-6 sm:border-8 border-teal-100  bg-[var(--paper-2)]   shadow-inner">
 <span className="text-3xl sm:text-4xl font-black text-teal-800 ">{result.score}</span>
 <span className="text-[10px] sm:text-[11px] font-bold text-slate-400  uppercase tracking-widest mt-0.5 sm:mt-1">
              Dari 100
            </span>
          </div>

          {/* Student Info Pill */}
 <div className="p-2.5 sm:p-3.5 rounded-xl sm:rounded-2xl bg-slate-50  border border-slate-200/80  inline-flex flex-wrap items-center justify-center gap-2 sm:gap-3 text-xs text-slate-600 ">
 <span> <strong>{studentName}</strong></span>
            <span>•</span>
 <span> {studentClass}</span>
          </div>

          {/* Quick Metrics */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-3 text-left">
 <div className="p-3 sm:p-3.5 rounded-xl sm:rounded-2xl bg-slate-50  border border-slate-200/70 ">
 <span className="text-[10px] font-bold text-slate-400  block uppercase">Soal Benar</span>
 <span className="text-sm sm:text-base font-extrabold text-emerald-700 ">
                {result.correctCount} / {result.totalQuestions}
              </span>
            </div>

 <div className="p-3.5 rounded-2xl bg-slate-50  border border-slate-200/70 ">
 <span className="text-[10px] font-bold text-slate-400  block uppercase">Poin Diperoleh</span>
 <span className="text-base font-extrabold text-teal-700 ">
                {result.earnedPoints} / {result.totalPoints}
              </span>
            </div>

 <div className="p-3.5 rounded-2xl bg-slate-50  border border-slate-200/70 ">
 <span className="text-[10px] font-bold text-slate-400  block uppercase">KKM Kelulusan</span>
 <span className="text-base font-extrabold text-slate-700 ">{quiz.passingGrade}</span>
            </div>

 <div className="p-3.5 rounded-2xl bg-slate-50  border border-slate-200/70 ">
 <span className="text-[10px] font-bold text-slate-400  block uppercase">Waktu Selesai</span>
 <span className="text-base font-extrabold text-cyan-700 ">
                {Math.floor(timeSpentSeconds / 60)}m {timeSpentSeconds % 60}s
              </span>
            </div>
          </div>

          {/* Category Breakdown */}
          {Object.keys(result.categoryBreakdown).length > 0 && (
 <div className="border-t border-slate-100  pt-5 text-left space-y-3">
 <h3 className="text-xs font-bold text-slate-700  uppercase tracking-wider flex items-center gap-1.5">
 <Tag className="w-3.5 h-3.5 text-teal-600 " />
                <span>Rincian Penguasaan Materi per Kategori:</span>
              </h3>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {Object.entries(result.categoryBreakdown).map(([category, val]) => (
 <div key={category} className="p-3 rounded-2xl bg-teal-50/50  border border-teal-100  text-xs space-y-1">
                    <div className="flex items-center justify-between">
 <span className="font-bold text-slate-800 ">{category}</span>
 <span className="font-extrabold text-teal-800 ">{val.percentage}%</span>
                    </div>
 <div className="w-full h-1.5 rounded-full bg-teal-200/60  overflow-hidden">
                      <div
                        className="h-full bg-teal-600  rounded-full"
                        style={{ width: `${val.percentage}%` }}
                      />
                    </div>
 <div className="text-xs sm:text-sm text-slate-500 ">
                      Poin: {val.earned} / {val.total} ({val.questionCount} Soal)
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Action buttons */}
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
            <button
              type="button"
              onClick={() => {
                setAnswers({});
                setFlaggedQuestions({});
                setResult(null);
                setCurrentSession(1);
              }}
              className="w-full sm:w-auto px-6 py-3 rounded-2xl border border-slate-300  hover:bg-slate-50  text-slate-700  font-bold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
              <span>Kerjakan Ulang Kuis</span>
            </button>

            {onBackToHome && (
              <button
                type="button"
                onClick={onBackToHome}
                className="w-full sm:w-auto px-6 py-3 rounded-2xl bg-gradient-to-r from-teal-500 to-emerald-500 hover:from-teal-600 hover:to-emerald-600 text-white font-bold text-xs shadow-xs transition-all flex items-center justify-center gap-2 cursor-pointer"
              >
                <span>Selesai & Ke Beranda</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            )}
          </div>

        </div>

        {/* Detailed Question Review Sheet */}
 <div className="bg-white  rounded-3xl p-6 sm:p-8 border border-slate-200  shadow-sm space-y-5 transition-colors">
 <div className="flex items-center justify-between border-b border-slate-100  pb-4">
            <div className="flex items-center gap-2">
 <span className="p-2 rounded-xl bg-teal-100  text-teal-800  font-bold text-sm">

              </span>
              <div>
 <h2 className="font-bold text-base text-slate-800 ">
                  Lembar Pembahasan Jawaban
                </h2>
 <p className="text-xs text-slate-500 ">
                  Tinjau jawaban Anda dan pelajari pembahasan materi dari guru
                </p>
              </div>
            </div>
          </div>

          <div className="space-y-4">
            {result.breakdown.map((b, idx) => (
              <div
                key={b.questionId || idx}
                className={`p-4 sm:p-5 rounded-2xl border text-xs space-y-3 ${
                  b.isCorrect
                    ? 'bg-emerald-50/40  border-emerald-200 '
                    : b.isPartial
                    ? 'bg-amber-50/40  border-amber-200 '
                    : 'bg-rose-50/40  border-rose-200 '
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <span
                      className={`w-6 h-6 shrink-0 rounded-lg font-bold text-xs flex items-center justify-center text-white ${
                        b.isCorrect
                          ? 'bg-emerald-600'
                          : b.isPartial
                          ? 'bg-amber-500'
                          : 'bg-rose-500'
                      }`}
                    >
                      {idx + 1}
                    </span>
 <span className="font-bold text-slate-800  text-xs sm:text-sm">
                      {b.questionText}
                    </span>
                  </div>

                  <span
                    className={`font-bold px-2.5 py-1 rounded-xl text-xs shrink-0 ${
                      b.isCorrect
                        ? 'bg-emerald-100  text-emerald-900  border border-emerald-300 '
                        : b.isPartial
                        ? 'bg-amber-100  text-amber-900  border border-amber-300 '
                        : 'bg-rose-100  text-rose-900  border border-rose-300 '
                    }`}
                  >
                    +{b.earnedPoints} / {b.points} Poin
                  </span>
                </div>

                <QuestionAssets
                  assets={resolveQuestionAssets(
                    quiz,
                    quiz.questions.find((qq) => qq.id === b.questionId)
                  )}
                  imageClassName="w-full max-h-56 object-contain rounded-xl border border-slate-200  bg-white"
                />

                {/* Answer Summary */}
                <div className="pl-8 space-y-1.5 text-xs">
                  {/* Soal menjodohkan menampilkan jawaban siswa per pasangan, bukan sebagai baris ringkasan. */}
                  {!b.matchingDetails && (
                    <div>
 <span className="font-semibold text-slate-600 ">Jawaban Anda: </span>
 <span className={b.isCorrect ? 'font-bold text-emerald-800' : 'font-bold text-rose-700'}>
                        {formatStudentAnswer(
                          quiz.questions.find((qq) => qq.id === b.questionId),
                          b.studentAnswer
                        )}
                      </span>
                    </div>
                  )}

                  <div>
 <span className="font-semibold text-slate-600 ">Kunci Jawaban: </span>
 <span className="font-bold text-emerald-800 ">{b.correctAnswerSummary}</span>
                  </div>

                  {b.matchingDetails && (
                    <div className="space-y-1 pt-1">
 <span className="font-semibold text-slate-600 ">Jawaban Anda: </span>
                      {b.matchingDetails.map((md, mIdx) => (
                        <div
                          key={mIdx}
                          className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 border-b border-slate-200/60 pb-1 last:border-0 last:pb-0"
                        >
 <span className="font-semibold text-slate-800 ">{md.left}</span>
 <span className="text-slate-400 ">→</span>
 <span className="text-slate-700  break-words">{md.studentRight || '(Kosong)'}</span>
                          {!md.isMatched && (
 <span className="w-full text-emerald-700  italic font-medium sm:w-auto">
                              (Seharusnya: {md.correctRight})
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {b.aiReason && (
                    <div className="pt-1 text-xs text-teal-800  bg-teal-50  p-2.5 rounded-xl border border-teal-200  leading-relaxed">
                      <strong>Pertimbangan AI:</strong> {b.aiReason}
                    </div>
                  )}

                  {b.explanation && (
 <div className="pt-2 text-xs sm:text-sm text-slate-600  bg-white/70  p-2.5 rounded-xl border border-slate-200/60  leading-relaxed">
 <strong>Pembahasan:</strong> {b.explanation}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>

        </div>

      </div>
    );
  }

  return null;
};
