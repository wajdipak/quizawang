import React, { useState, useEffect, useRef } from 'react';
import { onAuthStateChanged, User } from 'firebase/auth';
import { auth } from './firebase.js';
import { LoginPage } from './components/LoginPage.js';
import { Navbar, NavTab } from './components/Navbar.js';
import { AiQuizWorkspace } from './components/AiQuizWorkspace.js';
import { TeacherQuizManager } from './components/TeacherQuizManager.js';
import { CategoryQuestionBank } from './components/CategoryQuestionBank.js';
import { QuizEditorModal } from './components/QuizEditorModal.js';
import { ShareQuizModal } from './components/ShareQuizModal.js';
import { FileUploadExtractorModal } from './components/FileUploadExtractorModal.js';
import { StudentQuizRoom } from './components/StudentQuizRoom.js';
import { SubmissionsAnalytics } from './components/SubmissionsAnalytics.js';
import { AccessibilityFloatingWidget } from './components/AccessibilityFloatingWidget.js';
import { QuizModeSelectModal } from './components/QuizModeSelectModal.js';
import { InteractiveQuizEngine } from './components/InteractiveQuizEngine.js';
import { Quiz, StudentSubmission, QuizSessionSettings, QuizGameMode } from './types/quiz.js';
import {
  loadStoredQuizzes,
  saveStoredQuizzes,
  loadStoredSubmissions,
  saveStoredSubmissions,
  loadStoredCategories,
  saveStoredCategories,
  loadStoredCategoryColors,
  saveStoredCategoryColors
} from './utils/storage.js';
import { isArchiveExpired } from './utils/quizArchive.js';
import { readInitialExamParams } from './utils/examParams.js';
import {
  saveQuizToFirebase,
  deleteQuizFromFirebase,
  deleteSubmissionFromFirebase,
  subscribeQuizzesRealtime,
  subscribeSubmissionsRealtime,
  subscribeQuizSessionsRealtime,
  saveQuizSessionToFirebase,
  deleteQuizSessionFromFirebase,
  subscribeQuizCategorySettings,
  saveQuizCategorySettings,
  updateQuizFieldsInFirebase,
  describeFirestoreReadError
} from './services/firebaseSync.js';
import { fetchExamByCode } from './services/examApi.js';
import { TeacherLiveSessionModal } from './components/TeacherLiveSessionModal.js';
import { QuizSession } from './types/quiz.js';
import { ArrowLeft, X } from 'lucide-react';

/** Pesan yang bisa dibaca guru saat kuis gagal dikirim ke Firestore. */
function describeQuizSaveError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (/exceeds the maximum|exceeds the limit|invalid-argument|too large/i.test(message)) {
    return 'Kuis gagal disimpan ke server: dokumennya melebihi batas 1 MB Firestore. Kurangi jumlah atau ukuran aset (gambar/audio), lalu simpan lagi. Kuis masih tersimpan di perangkat ini.';
  }
  if (/permission-denied|insufficient permissions/i.test(message)) {
    return 'Kuis gagal disimpan ke server: akun ini tidak punya izin mengubah kuis. Masuk dengan akun guru lalu simpan lagi. Kuis masih tersimpan di perangkat ini.';
  }
  if (/offline|unavailable|network/i.test(message)) {
    return 'Kuis gagal disimpan ke server karena koneksi bermasalah. Kuis masih tersimpan di perangkat ini; coba simpan lagi saat jaringan pulih.';
  }
  return 'Kuis gagal disimpan ke server. Kuis masih tersimpan di perangkat ini; coba simpan lagi.';
}

/** Pesan yang bisa dibaca guru saat sesi/PIN gagal dibuat di Firestore. */
function describeSessionSaveError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (/permission-denied|insufficient permissions/i.test(message)) {
    return 'PIN kuis gagal dibuat: akun ini tidak punya izin menulis sesi. Masuk dengan akun guru lalu coba lagi.';
  }
  if (/quota|429|resource-exhausted/i.test(message)) {
    return 'PIN kuis gagal dibuat: kuota server Firestore habis. PIN tidak ditampilkan karena sesinya tidak tersimpan; coba lagi setelah kuota dipulihkan.';
  }
  if (/offline|unavailable|network/i.test(message)) {
    return 'PIN kuis gagal dibuat karena koneksi bermasalah. PIN tidak ditampilkan karena sesinya tidak tersimpan; coba lagi saat jaringan pulih.';
  }
  return 'PIN kuis gagal dibuat karena sesinya tidak tersimpan di server. Coba buat sesi lagi.';
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [loadingAuth, setLoadingAuth] = useState(true);

  // Student link detection is centralized in a small helper.
  const examLink =
    typeof window === 'undefined'
      ? { isStudentLinkMode: false, quizCode: null, autostart: false }
      : readInitialExamParams({ toString: () => window.location.search });
  const urlCode = examLink.quizCode;
  const autostart = examLink.autostart;
  const isStudentMode =
    examLink.isStudentLinkMode ||
    (typeof window !== 'undefined' && window.location.pathname === '/siswa');

  const [quizzes, setQuizzes] = useState<Quiz[]>([]);
  const [submissions, setSubmissions] = useState<StudentSubmission[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [categoryColors, setCategoryColors] = useState<Record<string, string>>(() => loadStoredCategoryColors());
  // Id kuis arsip yang sudah dicoba dihapus otomatis di sesi ini, agar tidak berulang-ulang.
  const purgedArchiveIds = useRef<Set<string>>(new Set());
  const [activeTab, setActiveTab] = useState<NavTab>('beranda');

  // Modals & Active selections
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingQuiz, setEditingQuiz] = useState<Quiz | null>(null);
  // Pesan kegagalan simpan ke Firestore (dokumen terlalu besar, izin, atau koneksi).
  const [saveError, setSaveError] = useState<string | null>(null);
  // Pesan kegagalan baca Firestore (kuota, izin, atau koneksi) yang harus
  // diketahui siswa/guru, bukan cuma dicatat di console.
  const [syncError, setSyncError] = useState<string | null>(null);

  const [shareOpen, setShareOpen] = useState(false);
  const [sharingQuiz, setSharingQuiz] = useState<Quiz | null>(null);

  const [fileUploadOpen, setFileUploadOpen] = useState(false);

  const [studentActiveQuiz, setStudentActiveQuiz] = useState<Quiz | null>(null);
  const [studentExamSession, setStudentExamSession] = useState<QuizSession | null>(null);
  const [studentNotice, setStudentNotice] = useState<string | null>(null);
  const [interactiveSessionQuiz, setInteractiveSessionQuiz] = useState<{
    quiz: Quiz;
    settings: QuizSessionSettings;
  } | null>(null);
  const [selectedQuizForModeSelect, setSelectedQuizForModeSelect] = useState<Quiz | null>(null);
  const [analyticsSelectedQuizId, setAnalyticsSelectedQuizId] = useState<string | null>(null);
  const [isStudentLinkMode, setIsStudentLinkMode] = useState(false);
  const [quizSessions, setQuizSessions] = useState<QuizSession[]>([]);
  const [activeLiveSession, setActiveLiveSession] = useState<{
    quiz: Quiz;
    session: QuizSession;
  } | null>(null);

  // Read student exam link on the initial client render only.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const examParam = params.get('exam');
    const urlCode = examParam || params.get('code');
    const autostart = params.get('autostart');

    if (urlCode) {
      setIsStudentLinkMode(true);
      setActiveTab('ruang-siswa');
      // Kuis dari tautan tidak diambil dari cache localStorage: portal siswa
      // selalu membaca dokumen terbaru dari server (lihat efek resolve di bawah).
    } else if (autostart) {
      setActiveTab('beranda');
    }
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setLoadingAuth(false);
    });
    return unsubscribe;
  }, []);

  // Portal siswa: resolve kuis dari tautan ?exam=/?code= lewat endpoint server
  // (/api/exam/quiz). Kunci jawaban tidak pernah dikirim ke browser siswa.
  useEffect(() => {
    if (!isStudentMode || !urlCode || studentActiveQuiz) return;
    let cancelled = false;

    (async () => {
      try {
        const result = await fetchExamByCode(urlCode.toUpperCase());
        if (cancelled) return;
        const quiz = result.quiz;
        // Tautan lama ke kuis arsip harus ditolak, bukan dibuka.
        if (quiz?.isArchived) {
          setStudentNotice(
            'Kuis ini sudah diarsipkan oleh guru, jadi tidak bisa dikerjakan lagi. Minta kode PIN kuis lain kepada guru Anda.'
          );
          setStudentActiveQuiz(null);
          setStudentExamSession(null);
          return;
        }
        setStudentNotice(null);
        setSyncError(null);
        setStudentExamSession(result.session);
        if (quiz) setStudentActiveQuiz(quiz);
      } catch (err) {
        console.error('[Exam API] Failed to resolve student exam link:', err);
        if (!cancelled) {
          setSyncError(err instanceof Error ? err.message : String(err));
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isStudentMode, urlCode, studentActiveQuiz]);

  // Load persistent storage & subscribe to live Firebase real-time updates
  useEffect(() => {
    const loadedQuizzes = loadStoredQuizzes();
    const loadedSubs = loadStoredSubmissions();
    const loadedCats = loadStoredCategories();

    setQuizzes(loadedQuizzes);
    setSubmissions(loadedSubs);
    setCategories(loadedCats);

    // 2. Real-time Firebase Firestore synchronizer for Quizzes.
    // Portal siswa tidak berlangganan seluruh koleksi quizzes: satu dokumen kuis
    // bisa berisi semua soal + aset base64, dan setiap dokumen terhitung satu read
    // di setiap perangkat setiap kali halaman dibuka. Siswa cukup membaca kuis
    // yang benar-benar dikerjakan (lihat loadQuizById/findQuizByCode).
    const unsubQuizzes = isStudentMode
      ? () => {}
      : subscribeQuizzesRealtime((syncedQuizzes) => {
      setSyncError(null);
      setQuizzes(syncedQuizzes);

      // Keep the student link mode in sync when Firebase data arrives.
      if (typeof window === 'undefined') return;
        const params = new URLSearchParams(window.location.search);
        const examParam = params.get('exam');
        const urlCode = examParam || params.get('code');

      if (urlCode && !studentActiveQuiz) {
          setIsStudentLinkMode(true);
          setActiveTab('ruang-siswa');
        const found = syncedQuizzes.find(
          (q) => q.code.toUpperCase() === urlCode.toUpperCase() && !q.isArchived
        );
        if (found) setStudentActiveQuiz(found);
      }
    }, (err) => {
      setSyncError(describeFirestoreReadError(err));
    });

    // 2b. Daftar kategori kuis + warna aksen dari Firestore: sama di semua perangkat.
    // Cache localStorage hanya dipakai untuk tampilan awal sebelum server menjawab.
    const unsubCategorySettings = isStudentMode
      ? () => {}
      : subscribeQuizCategorySettings(
          (settings) => {
            setCategories(settings.categories);
            saveStoredCategories(settings.categories);
            setCategoryColors(settings.colors);
            saveStoredCategoryColors(settings.colors);
          },
          (err) => console.error('[Firebase] Quiz category settings error:', err)
        );

    // 3. Real-time Firebase Firestore synchronizer for Student Submissions.
    // Aturan Firestore hanya mengizinkan akun guru membaca hasil siswa, jadi
    // portal siswa tidak berlangganan koleksi ini.
    const unsubSubmissions = isStudentMode
      ? () => {}
      : subscribeSubmissionsRealtime((syncedSubs) => {
          setSubmissions(syncedSubs);
        });

    // 4. Real-time Firebase Firestore synchronizer for Quiz Sessions.
    // Koleksi quiz_sessions hanya bisa dibaca akun guru; siswa membaca sesi lewat
    // endpoint /api/exam/* (polling di ruang tunggu).
    const unsubSessions = isStudentMode
      ? () => {}
      : subscribeQuizSessionsRealtime(
          (syncedSessions) => {
            setQuizSessions(syncedSessions);
          },
          (err) => {
            setSyncError(describeFirestoreReadError(err));
          }
        );

    return () => {
      unsubQuizzes();
      unsubCategorySettings();
      unsubSubmissions();
      unsubSessions();
    };
  }, [user, isStudentMode]);

  // Save quizzes helper with real-time Firebase upload
  const handleSaveQuiz = async (quiz: Quiz) => {
    setQuizzes((prev) => {
      const existsIndex = prev.findIndex((q) => q.id === quiz.id);
      let updated: Quiz[];
      if (existsIndex >= 0) {
        updated = [...prev];
        updated[existsIndex] = quiz;
      } else {
        updated = [quiz, ...prev];
      }
      saveStoredQuizzes(updated);
      return updated;
    });

    // Also update categories if quiz has new ones
    if (quiz.categories?.length) {
      const mergedCategories = Array.from(new Set([...categories, ...quiz.categories]));
      if (mergedCategories.length !== categories.length) {
        applyCategorySettings(mergedCategories, categoryColors);
      }
    }

    // Live push to Firebase Firestore in real-time. Modal ditutup hanya kalau server
    // benar-benar menerima kuis, supaya guru bisa memperbaiki aset yang terlalu besar.
    try {
      await saveQuizToFirebase(quiz);
      setSaveError(null);
      setEditorOpen(false);
      setEditingQuiz(null);
    } catch (err) {
      console.error('[Firebase] Failed to save quiz:', err);
      setSaveError(describeQuizSaveError(err));
    }
  };

  // Tulis daftar kategori + warna ke Firestore supaya semua perangkat memakai data yang sama.
  const persistCategorySettings = async (nextCategories: string[], nextColors: Record<string, string>) => {
    try {
      await saveQuizCategorySettings({ categories: nextCategories, colors: nextColors });
    } catch (err) {
      console.error('[Firebase] Failed to save quiz category settings:', err);
      setSaveError(
        'Daftar kategori gagal disimpan ke server. Perubahan masih tersimpan di perangkat ini; coba lagi saat jaringan atau izin server pulih.'
      );
    }
  };

  const applyCategorySettings = (nextCategories: string[], nextColors: Record<string, string>) => {
    setCategories(nextCategories);
    saveStoredCategories(nextCategories);
    setCategoryColors(nextColors);
    saveStoredCategoryColors(nextColors);
    void persistCategorySettings(nextCategories, nextColors);
  };

  const handleAddNewCategory = (newCat: string, color?: string) => {
    const nextCategories = categories.includes(newCat) ? categories : [...categories, newCat];
    const nextColors = color ? { ...categoryColors, [newCat]: color } : categoryColors;
    applyCategorySettings(nextCategories, nextColors);
  };

  const handleSetCategoryColor = (category: string, color: string) => {
    applyCategorySettings(categories, { ...categoryColors, [category]: color });
  };

  const handleRemoveCategory = (category: string) => {
    const nextCategories = categories.filter((c) => c !== category);
    const nextColors = { ...categoryColors };
    delete nextColors[category];
    applyCategorySettings(nextCategories, nextColors);
  };

  // Perubahan ringan kuis hanya menulis field terkait, bukan seluruh dokumen kuis
  // (soal + aset base64 bisa besar, jadi jangan dikirim ulang).
  const handleUpdateQuizFields = async (quiz: Quiz, fields: Partial<Quiz>) => {
    const updated = { ...quiz, ...fields };
    setQuizzes((prev) => {
      const exists = prev.some((q) => q.id === quiz.id);
      const next = exists ? prev.map((q) => (q.id === quiz.id ? updated : q)) : [updated, ...prev];
      saveStoredQuizzes(next);
      return next;
    });

    try {
      await updateQuizFieldsInFirebase(quiz.id, fields);
      setSaveError(null);
    } catch (err) {
      console.error('[Firebase] Failed to update quiz fields:', err);
      setSaveError(describeQuizSaveError(err));
    }
  };

  const handleSetQuizCategory = (quiz: Quiz, category: string | null) => {
    void handleUpdateQuizFields(quiz, {
      quizCategory: category || '',
      updatedAt: new Date().toISOString()
    });
  };

  const handleArchiveQuiz = (quiz: Quiz) => {
    void handleUpdateQuizFields(quiz, {
      isArchived: true,
      archivedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });
  };

  const handleRestoreQuiz = (quiz: Quiz) => {
    void handleUpdateQuizFields(quiz, {
      isArchived: false,
      archivedAt: '',
      updatedAt: new Date().toISOString()
    });
  };

  const handleDeleteQuiz = async (quizId: string) => {
    setQuizzes((prev) => {
      const updated = prev.filter((q) => q.id !== quizId);
      saveStoredQuizzes(updated);
      return updated;
    });

    // Sesi kuis yang menempel pada kuis ini ikut dihapus supaya tidak tertinggal
    // sebagai entri yatim di "Kuis Sedang Berjalan" yang tidak bisa dikelola lagi.
    const orphanSessions = quizSessions.filter((s) => s.quizId === quizId);
    if (orphanSessions.length > 0) {
      setQuizSessions((prev) => prev.filter((s) => s.quizId !== quizId));
      setActiveLiveSession((prev) => (prev && prev.session.quizId === quizId ? null : prev));
      await Promise.all(
        orphanSessions.map(async (s) => {
          try {
            await deleteQuizSessionFromFirebase(s.id);
          } catch (err) {
            console.error('[Firebase] Failed to delete quiz session:', err);
          }
        })
      );
    }

    // Live delete from Firebase Firestore in real-time
    try {
      await deleteQuizFromFirebase(quizId);
    } catch (err) {
      console.error('[Firebase] Failed to delete quiz:', err);
    }
  };

  // Arsip: kuis yang sudah 6 bulan di arsip dihapus permanen dari Firestore.
  // Pembersihan berjalan saat guru membuka aplikasi (tidak ada server terjadwal).
  useEffect(() => {
    if (isStudentMode) return;
    const expired = quizzes.filter((q) => isArchiveExpired(q) && !purgedArchiveIds.current.has(q.id));
    if (expired.length === 0) return;
    expired.forEach((q) => {
      purgedArchiveIds.current.add(q.id);
      console.info('[Arsip] Menghapus kuis arsip yang sudah lewat 6 bulan:', q.id, q.title);
      void handleDeleteQuiz(q.id);
    });
  }, [quizzes, isStudentMode]);

  const handleDeleteSession = async (sessionId: string) => {
    setQuizSessions((prev) => prev.filter((s) => s.id !== sessionId));
    setActiveLiveSession((prev) => (prev && prev.session.id === sessionId ? null : prev));

    try {
      await deleteQuizSessionFromFirebase(sessionId);
    } catch (err) {
      console.error('[Firebase] Failed to delete quiz session:', err);
    }
  };

  const handleOpenCreateNew = () => {
    setEditingQuiz(null);
    setEditorOpen(true);
  };

  const handleOpenEditQuiz = (quiz: Quiz) => {
    setEditingQuiz(quiz);
    setEditorOpen(true);
  };

  const handleOpenShareQuiz = (quiz: Quiz) => {
    setSharingQuiz(quiz);
    setShareOpen(true);
  };

  const handlePlayQuiz = async (quiz: Quiz, settings?: QuizSessionSettings) => {
    if (settings) {
      const generateFreshPin = (mode: QuizGameMode): string => {
        const prefix = mode === 'CLASSIC' ? 'CLS' : mode === 'MASTERY' ? 'MST' : mode === 'PLAYGROUND' ? 'ARC' : mode === 'TEST' ? 'TST' : 'TEM';
        const rand = Math.floor(100 + Math.random() * 900);
        return `${prefix}${rand}`;
      };
      const freshCode = generateFreshPin(settings.gameMode);
      const newSession: QuizSession = {
        id: `sess-${Date.now()}`,
        quizId: quiz.id,
        quizTitle: quiz.title,
        code: freshCode,
        gameMode: settings.gameMode,
        isExamStarted: false,
        scheduledStartTime: null,
        createdAt: new Date().toISOString(),
        settings
      };
      try {
        await saveQuizSessionToFirebase(newSession);
      } catch (err) {
        console.error('[Firebase] Failed to create quiz session:', err);
        setSaveError(describeSessionSaveError(err));
        return;
      }
      setActiveLiveSession({ quiz, session: newSession });
    } else {
      setSelectedQuizForModeSelect(quiz);
    }
  };

  const handleSubmissionComplete = (submission: StudentSubmission) => {
    // Hasil sudah disimpan ke Firestore oleh server (/api/exam/submit). Di sini
    // cukup perbarui state dan cache perangkat agar tampilan ikut sinkron.
    setSubmissions((prev) => {
      const updated = [submission, ...prev];
      saveStoredSubmissions(updated);
      return updated;
    });
  };

  const handleDeleteSubmission = async (submissionId: string) => {
    setSubmissions((prev) => {
      const updated = prev.filter((s) => {
        const sId = s.id || `${s.quizId}-${s.studentName}-${s.submittedAt}`;
        return sId !== submissionId && s.id !== submissionId;
      });
      saveStoredSubmissions(updated);
      return updated;
    });

    try {
      await deleteSubmissionFromFirebase(submissionId);
    } catch (err) {
      console.error('[Firebase] Failed to delete submission:', err);
    }
  };

  const handleViewAnalyticsForQuiz = (quizId: string) => {
    setAnalyticsSelectedQuizId(quizId);
    setActiveTab('rekap-nilai');
  };

  const handleManageSession = (session: QuizSession) => {
    const quiz = quizzes.find((q) => q.id === session.quizId);
    if (quiz) {
      setActiveLiveSession({ quiz, session });
      return;
    }

    // Sesi yatim (kuisnya sudah dihapus) tidak bisa dibuka; bersihkan saja.
    if (window.confirm(`Kuis "${session.quizTitle}" sudah dihapus. Hapus sesi ini dari daftar Kuis Sedang Berjalan?`)) {
      void handleDeleteSession(session.id);
    }
  };

  const existingCodes = quizzes.map((q) => q.code);

  if (loadingAuth)
    return (
      <div className="min-h-dvh flex flex-col items-center justify-center gap-3 bg-[var(--canvas)]">
        <span className="w-3 h-3 bg-[var(--signal)] border-2 border-[var(--line)]" aria-hidden="true" />
        <span className="poster-label text-[var(--ink-soft)]">Memuat ruang guru…</span>
      </div>
    );

  // If accessed via student exam link (e.g. ?exam=CODE or ?code=CODE), render standalone student portal without teacher login
  if (examLink.isStudentLinkMode || (typeof window !== 'undefined' && window.location.pathname === '/siswa')) {
    return (
      <div className="min-h-dvh bg-[var(--canvas)] text-[var(--ink)] flex flex-col font-sans antialiased">
        
        {/* Dedicated Student Header */}
        <header className="sticky top-3.5 z-40 bg-[var(--paper)] border-b-2 border-[var(--line)] pt-[env(safe-area-inset-top)]">
          <div className="flex items-stretch">
            <div className="flex items-center gap-3 px-4 py-3 border-r-2 border-[var(--line)]">
              <img
                src="/logo-awang-quiz.png"
                alt=""
                className="w-8 h-8 object-contain"
              />
            <div>
                <span className="poster-display text-xl sm:text-2xl leading-none block">Awang Long</span>
                <span className="poster-label text-[var(--ink-soft)]">Portal ujian siswa</span>
            </div>
          </div>
            <div className="flex items-center gap-2 px-3 ml-auto">
              <span className="w-2.5 h-2.5 bg-[var(--danger)]" aria-hidden="true" />
              <span className="poster-label">Mode ujian terkunci</span>
          </div>
          </div>
        </header>

        {/* Standalone Student Main Content */}
        <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-9 pb-16">
          <StudentQuizRoom
            initialQuiz={studentActiveQuiz}
            availableQuizzes={[]}
            sessions={studentExamSession ? [studentExamSession] : []}
            readError={syncError}
            notice={studentNotice}
            onSubmissionComplete={handleSubmissionComplete}
            isStandaloneExam={true}
            onBackToHome={() => {}}
          />
        </main>

        {/* Floating Accessibility Widget (Dark Mode & Font Scaler) */}
        <AccessibilityFloatingWidget />

        {/* Dedicated Student Footer */}
        <footer className="border-t-2 border-[var(--line)] bg-[var(--paper)] pb-[env(safe-area-inset-bottom)]">
          <div className="mx-auto max-w-4xl px-4 py-5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <span className="poster-label">Awang Long Quiz Siswa &middot; Evaluasi &amp; tugas online</span>
            <span className="text-[0.8125rem] leading-relaxed text-[var(--ink-soft)]">
              Isi keterangan diri di Sesi 1 dan selesaikan semua soal sebelum mengirim jawaban.
            </span>
          </div>
        </footer>

      </div>
    );
  }

  // Guru wajib masuk dengan akun admin sebelum membuka portal guru.
  const TEACHER_LOGIN_ENABLED = true;

  if (TEACHER_LOGIN_ENABLED && !user) {
    return <LoginPage />;
  }

  const ADMIN_UID = 'yQNuogQOmVOrLv6YPkUwaAWIfAn1';
  if (TEACHER_LOGIN_ENABLED && user && user.uid !== ADMIN_UID) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--paper)] p-4">
        <div className="max-w-lg w-full border-2 border-[var(--line)] bg-[var(--paper)]">
          <div className="border-b-2 border-[var(--line)] bg-[var(--danger)] px-5 py-3">
            <h1 className="poster-display text-3xl leading-none text-[#0a0a0a]">Akses ditolak</h1>
          </div>
          <div className="p-5 sm:p-6">
            <p className="text-sm font-medium leading-snug mb-4">
              Akun ini bukan admin pengajar, jadi portal guru tidak terbuka. UID akun Anda:
          </p>
            <div className="border-2 border-[var(--line)] bg-[var(--paper-2)] p-2 font-mono text-xs mb-5 break-all">
            {user.uid}
          </div>
          <button
            onClick={() => auth.signOut()}
              className="btn-ink w-full py-2.5 text-xs"
          >
              Keluar
          </button>
        </div>
      </div>
      </div>
    );
  }

  if (examLink.isStudentLinkMode) {
    return (
      <div className="min-h-dvh bg-[var(--canvas)] text-[var(--ink)] flex flex-col font-sans antialiased">
        
        {/* Dedicated Student Header */}
        <header className="sticky top-3.5 z-40 bg-[var(--paper)] border-b-2 border-[var(--line)] pt-[env(safe-area-inset-top)]">
          <div className="flex items-stretch">
            <div className="flex items-center gap-3 px-4 py-3 border-r-2 border-[var(--line)]">
              <img
                src="/logo-awang-quiz.png"
                alt=""
                className="w-8 h-8 object-contain"
              />
            <div>
                <span className="poster-display text-xl sm:text-2xl leading-none block">Awang Long</span>
                <span className="poster-label text-[var(--ink-soft)]">Portal ujian siswa</span>
            </div>
          </div>
            <div className="flex items-center gap-2 px-3 ml-auto">
              <span className="w-2.5 h-2.5 bg-[var(--danger)]" aria-hidden="true" />
              <span className="poster-label">Mode ujian terkunci</span>
          </div>
          </div>
        </header>

        {/* Standalone Student Main Content */}
        <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-9 pb-16">
          <StudentQuizRoom
            initialQuiz={studentActiveQuiz}
            availableQuizzes={[]}
            sessions={studentExamSession ? [studentExamSession] : []}
            readError={syncError}
            notice={studentNotice}
            onSubmissionComplete={handleSubmissionComplete}
            isStandaloneExam={true}
            onBackToHome={() => {}}
          />
        </main>

        {/* Floating Accessibility Widget (Dark Mode & Font Scaler) */}
        <AccessibilityFloatingWidget />

        {/* Dedicated Student Footer */}
        <footer className="border-t-2 border-[var(--line)] bg-[var(--paper)] pb-[env(safe-area-inset-bottom)]">
          <div className="mx-auto max-w-4xl px-4 py-5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <span className="poster-label">Awang Long Quiz Siswa &middot; Evaluasi &amp; tugas online</span>
            <span className="text-[0.8125rem] leading-relaxed text-[var(--ink-soft)]">
              Isi keterangan diri di Sesi 1 dan selesaikan semua soal sebelum mengirim jawaban.
            </span>
          </div>
        </footer>

      </div>
    );
  }

  return (
    <div className="min-h-dvh bg-[var(--canvas)] text-[var(--ink)] flex flex-col font-sans antialiased selection:bg-teal-200 transition-colors duration-200 pb-[env(safe-area-inset-bottom)]">
      
      {/* Top Navigation Bar with Teacher Portal Focus */}
      <Navbar
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        savedQuizCount={quizzes.length}
      />

      {/* Kuis tetap ada di perangkat ini, tetapi server belum menerimanya. */}
      {saveError && (
        <div
          role="alert"
          className="border-b-2 border-[var(--line)] bg-[var(--danger)] text-[#0a0a0a] px-4 py-2.5 flex items-start justify-between gap-3"
        >
          <p className="text-xs font-semibold leading-snug">{saveError}</p>
          <button
            type="button"
            onClick={() => setSaveError(null)}
            aria-label="Tutup pesan"
            className="shrink-0 p-1 border-2 border-[#0a0a0a] hover:bg-[#0a0a0a] hover:text-[var(--danger)] transition-colors cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Teacher Quiz Preview Notice when simulating a quiz */}
      {activeTab === 'ruang-siswa' && (
        <div className="bg-[var(--signal)] text-[#0a0a0a] border-b-2 border-[var(--line)] px-4 py-2.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <span className="poster-label">Mode simulasi</span>
            <span className="hidden sm:inline text-xs font-medium truncate">
              Anda mengerjakan soal ini sebagai guru, bukan sebagai siswa.
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              setStudentActiveQuiz(null);
              setActiveTab('kuis-guru');
            }}
            className="flex items-center gap-1.5 px-3 py-1.5 border-2 border-[#0a0a0a] bg-transparent hover:bg-[#0a0a0a] hover:text-[var(--signal)] font-bold uppercase tracking-[0.08em] text-[10px] transition-colors cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Kembali</span>
          </button>
        </div>
      )}

      {/* Main Content Area */}
      <main className="flex-1 max-w-[1400px] w-full mx-auto px-4 sm:px-6 lg:px-10 py-5 sm:py-8 pb-28 md:pb-12">
        {interactiveSessionQuiz ? (
          <InteractiveQuizEngine
            quiz={interactiveSessionQuiz.quiz}
            settings={interactiveSessionQuiz.settings}
            onExit={() => {
              setInteractiveSessionQuiz(null);
              setActiveTab('kuis-guru');
            }}
            onSubmissionSaved={handleSubmissionComplete}
          />
        ) : (
          <>
            {activeTab === 'beranda' && (
              <AiQuizWorkspace
                onSaveQuiz={handleSaveQuiz}
                onPlayQuiz={handlePlayQuiz}
                onShareQuiz={handleOpenShareQuiz}
                onOpenFileUpload={() => setFileUploadOpen(true)}
                existingCodes={existingCodes}
              />
            )}

            {activeTab === 'kuis-guru' && (
              <TeacherQuizManager
                quizzes={quizzes}
                submissions={submissions}
                quizSessions={quizSessions}
                categories={categories}
                categoryColors={categoryColors}
                onCreateNew={handleOpenCreateNew}
                onOpenFileUpload={() => setFileUploadOpen(true)}
                onEditQuiz={handleOpenEditQuiz}
                onDeleteQuiz={handleDeleteQuiz}
                onShareQuiz={handleOpenShareQuiz}
                onPlayQuiz={handlePlayQuiz}
                onViewSubmissions={handleViewAnalyticsForQuiz}
                onManageSession={handleManageSession}
                onDeleteSession={handleDeleteSession}
                onAddCategory={handleAddNewCategory}
                onSetCategoryColor={handleSetCategoryColor}
                onRemoveCategory={handleRemoveCategory}
                onSetQuizCategory={handleSetQuizCategory}
                onArchiveQuiz={handleArchiveQuiz}
                onRestoreQuiz={handleRestoreQuiz}
              />
            )}

            {activeTab === 'bank-kategori' && (
              <CategoryQuestionBank
                quizzes={quizzes}
                categories={categories}
                onAddCategory={handleAddNewCategory}
                onEditQuiz={handleOpenEditQuiz}
              />
            )}

            {activeTab === 'ruang-siswa' && (
              <StudentQuizRoom
                initialQuiz={studentActiveQuiz}
                availableQuizzes={quizzes.filter((q) => q.isActive && !q.isArchived)}
                sessions={quizSessions}
                readError={syncError}
                notice={studentNotice}
                onSubmissionComplete={handleSubmissionComplete}
                isStandaloneExam={false}
                onBackToHome={() => {
                  setStudentActiveQuiz(null);
                  setActiveTab('kuis-guru');
                }}
              />
            )}

            {activeTab === 'rekap-nilai' && (
              <SubmissionsAnalytics
                quizzes={quizzes}
                submissions={submissions}
                selectedQuizId={analyticsSelectedQuizId}
                onDeleteSubmission={handleDeleteSubmission}
              />
            )}
          </>
        )}
      </main>

      {/* Global Modals */}
      {selectedQuizForModeSelect && (
        <QuizModeSelectModal
          quiz={selectedQuizForModeSelect}
          isOpen={Boolean(selectedQuizForModeSelect)}
          onClose={() => setSelectedQuizForModeSelect(null)}
          onLaunchMode={async (quizToRun, settings) => {
            setSelectedQuizForModeSelect(null);
            const generateFreshPin = (mode: QuizGameMode): string => {
              const prefix = mode === 'CLASSIC' ? 'CLS' : mode === 'MASTERY' ? 'MST' : mode === 'PLAYGROUND' ? 'ARC' : mode === 'TEST' ? 'TST' : 'TEM';
              const rand = Math.floor(100 + Math.random() * 900);
              return `${prefix}${rand}`;
            };
            const freshCode = generateFreshPin(settings.gameMode);
            const newSession: QuizSession = {
              id: `sess-${Date.now()}`,
              quizId: quizToRun.id,
              quizTitle: quizToRun.title,
              code: freshCode,
              gameMode: settings.gameMode,
              isExamStarted: false,
              scheduledStartTime: null,
              createdAt: new Date().toISOString(),
              settings
            };
            try {
              await saveQuizSessionToFirebase(newSession);
            } catch (err) {
              console.error('[Firebase] Failed to create quiz session:', err);
              setSaveError(describeSessionSaveError(err));
              return;
            }
            setActiveLiveSession({ quiz: quizToRun, session: newSession });
          }}
        />
      )}

      {activeLiveSession && (
        <TeacherLiveSessionModal
          quiz={activeLiveSession.quiz}
          session={activeLiveSession.session}
          submissions={submissions}
          isOpen={Boolean(activeLiveSession)}
          onClose={() => setActiveLiveSession(null)}
          onStartTeacherEngine={(quizToRun, settings) => {
            setActiveLiveSession(null);
            setInteractiveSessionQuiz({ quiz: quizToRun, settings });
          }}
        />
      )}

      {editorOpen && (
        <QuizEditorModal
          initialQuiz={editingQuiz}
          existingCodes={existingCodes}
          globalCategories={categories}
          onAddNewCategory={handleAddNewCategory}
          onSave={handleSaveQuiz}
          onClose={() => {
            setEditorOpen(false);
            setEditingQuiz(null);
          }}
        />
      )}

      {shareOpen && sharingQuiz && (
        <ShareQuizModal
          quiz={sharingQuiz}
          onClose={() => {
            setShareOpen(false);
            setSharingQuiz(null);
          }}
          onPlay={handlePlayQuiz}
        />
      )}

      {fileUploadOpen && (
        <FileUploadExtractorModal
          isOpen={fileUploadOpen}
          onClose={() => setFileUploadOpen(false)}
          onQuizExtracted={handleSaveQuiz}
          existingCodes={existingCodes}
        />
      )}

      {/* Floating Accessibility Controls: Dark Mode, Font Scaler Slider */}
      <AccessibilityFloatingWidget />

      {/* Footer */}
      <footer className="mt-6 border-t-2 border-[var(--line)] bg-[var(--paper)] pb-[calc(4.5rem+env(safe-area-inset-bottom))] md:pb-0 transition-colors">
        <div className="max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-10 py-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="poster-display text-lg leading-none">Awang Long Quiz</span>
            <span className="poster-label text-[var(--ink-soft)]">Portal kuis &amp; evaluasi belajar guru</span>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.75rem] text-[var(--ink-soft)]">
            <span>Ditenagai Google AI Studio (Gemini API)</span>
            <span aria-hidden="true">/</span>
            <span>Mode akun guru eksklusif</span>
          </div>
        </div>
      </footer>

    </div>
  );
}

