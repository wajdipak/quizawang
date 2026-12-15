import React, { useState } from 'react';
import {
  Plus,
  Search,
  Share2,
  Play,
  Edit2,
  Trash2,
  Award,
  Users,
  Copy,
  Check,
  AlertTriangle,
  Clock,
  Zap,
  Link,
  Radio,
  Archive,
  ArchiveRestore,
  Tag,
  Palette,
  X
} from 'lucide-react';
import { Quiz, StudentSubmission, QuizSessionSettings, QuizSession } from '../types/quiz.js';
import { GeminiUsageWidget } from './GeminiUsageWidget.js';
import { PWAInstallButton } from './PWAInstallButton.js';
import { QuizModeSelectModal } from './QuizModeSelectModal.js';
import { CATEGORY_COLOR_PALETTE, getCategoryColor } from '../utils/storage.js';
import { daysUntilQuizPurge } from '../utils/quizArchive.js';

interface Props {
  quizzes: Quiz[];
  submissions: StudentSubmission[];
  quizSessions: QuizSession[];
  categories: string[];
  categoryColors: Record<string, string>;
  onCreateNew: () => void;
  onOpenFileUpload: () => void;
  onEditQuiz: (quiz: Quiz) => void;
  onDeleteQuiz: (quizId: string) => void;
  onShareQuiz: (quiz: Quiz) => void;
  onPlayQuiz: (quiz: Quiz, settings?: QuizSessionSettings) => void;
  onViewSubmissions: (quizId: string) => void;
  onManageSession: (session: QuizSession) => void;
  onDeleteSession: (sessionId: string) => void;
  onAddCategory: (name: string, color: string) => void;
  onSetCategoryColor: (name: string, color: string) => void;
  onRemoveCategory: (name: string) => void;
  onSetQuizCategory: (quiz: Quiz, category: string | null) => void;
  onArchiveQuiz: (quiz: Quiz) => void;
  onRestoreQuiz: (quiz: Quiz) => void;
}

export const TeacherQuizManager: React.FC<Props> = ({
  quizzes,
  submissions,
  quizSessions,
  categories,
  categoryColors,
  onCreateNew,
  onOpenFileUpload,
  onEditQuiz,
  onDeleteQuiz,
  onShareQuiz,
  onPlayQuiz,
  onViewSubmissions,
  onManageSession,
  onDeleteSession,
  onAddCategory,
  onSetCategoryColor,
  onRemoveCategory,
  onSetQuizCategory,
  onArchiveQuiz,
  onRestoreQuiz
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [copiedCodeId, setCopiedCodeId] = useState<string | null>(null);
  const [copiedLinkId, setCopiedLinkId] = useState<string | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [showQuotaMonitor, setShowQuotaMonitor] = useState(false);
  const [selectedQuizForMode, setSelectedQuizForMode] = useState<Quiz | null>(null);
  const [view, setView] = useState<'aktif' | 'arsip'>('aktif');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [showCategoryManager, setShowCategoryManager] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [newCategoryColor, setNewCategoryColor] = useState<string>(CATEGORY_COLOR_PALETTE[0]);

  const activeSessions = quizSessions.filter((s) => s.isExamStarted);
  const scheduledSessions = quizSessions.filter((s) => !s.isExamStarted && s.scheduledStartTime != null);
  const quizIds = new Set(quizzes.map((q) => q.id));

  const activeQuizzes = quizzes.filter((q) => !q.isArchived);
  const archivedQuizzes = quizzes.filter((q) => q.isArchived);

  const handleDeleteSession = (session: QuizSession, e: React.MouseEvent) => {
    e.stopPropagation();
    if (window.confirm(`Hapus sesi "${session.quizTitle}" (${session.code}) dari daftar? Siswa tidak bisa lagi memakai PIN ini.`)) {
      onDeleteSession(session.id);
    }
  };

  const matchesSearch = (q: Quiz) => {
    const qLower = searchQuery.toLowerCase();
    return (
      q.title.toLowerCase().includes(qLower) ||
      q.code.toLowerCase().includes(qLower) ||
      q.subject.toLowerCase().includes(qLower) ||
      (q.quizCategory || '').toLowerCase().includes(qLower)
    );
  };

  // Kategori kuis harus ada di daftar kategori; nama yang sudah dihapus dianggap tanpa kategori.
  const categoryOf = (quiz: Quiz): string | null =>
    quiz.quizCategory && categories.includes(quiz.quizCategory) ? quiz.quizCategory : null;

  const filteredQuizzes = activeQuizzes.filter((q) => {
    if (!matchesSearch(q)) return false;
    if (selectedCategory === 'ALL') return true;
    if (selectedCategory === 'NONE') return categoryOf(q) === null;
    return categoryOf(q) === selectedCategory;
  });

  const filteredArchived = archivedQuizzes.filter(matchesSearch);

  const categoryGroups =
    selectedCategory === 'ALL'
      ? [
          ...categories.map((cat) => ({
            name: cat,
            color: getCategoryColor(cat, categoryColors),
            quizzes: filteredQuizzes.filter((q) => categoryOf(q) === cat)
          })),
          {
            name: 'Tanpa Kategori',
            color: 'var(--ink)',
            quizzes: filteredQuizzes.filter((q) => categoryOf(q) === null)
          }
        ].filter((g) => g.quizzes.length > 0)
      : [
          {
            name: selectedCategory === 'NONE' ? 'Tanpa Kategori' : selectedCategory,
            color:
              selectedCategory === 'NONE'
                ? 'var(--ink)'
                : getCategoryColor(selectedCategory, categoryColors),
            quizzes: filteredQuizzes
          }
        ];

  const handleCreateCategory = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newCategoryName.trim();
    if (!trimmed) return;
    if (categories.includes(trimmed)) {
      onSetCategoryColor(trimmed, newCategoryColor);
    } else {
      onAddCategory(trimmed, newCategoryColor);
    }
    setNewCategoryName('');
    setSelectedCategory(trimmed);
  };

  const handleRemoveCategory = (category: string) => {
    if (
      window.confirm(
        `Hapus kategori "${category}" dari daftar? Kuis di kategori ini menjadi tanpa kategori. Kuisnya tidak terhapus.`
      )
    ) {
      onRemoveCategory(category);
      if (selectedCategory === category) setSelectedCategory('ALL');
    }
  };

  const handleCopyCode = (quiz: Quiz, e: React.MouseEvent) => {
    e.stopPropagation();
    navigator.clipboard.writeText(quiz.code);
    setCopiedCodeId(quiz.id);
    setTimeout(() => setCopiedCodeId(null), 2000);
  };

  const handleCopyExamLink = (quiz: Quiz, e: React.MouseEvent) => {
    e.stopPropagation();
    const examUrl = typeof window !== 'undefined'
      ? `${window.location.origin}${window.location.pathname}?exam=${quiz.code}`
      : `https://awanglongquiz.app?exam=${quiz.code}`;

    navigator.clipboard.writeText(examUrl);
    setCopiedLinkId(quiz.id);
    setTimeout(() => setCopiedLinkId(null), 2000);
  };

  const handleCopyExamLinkKey = (quiz: Quiz) => {
    handleCopyExamLink(quiz, { stopPropagation: () => {} } as React.MouseEvent);
  };

  const handleCopyCodeKey = (quiz: Quiz) => {
    handleCopyCode(quiz, { stopPropagation: () => {} } as React.MouseEvent);
  };

  const renderQuizCard = (quiz: Quiz) => {
    const quizSubs = submissions.filter((s) => s.quizId === quiz.id);
    const avgScore =
      quizSubs.length > 0
        ? Math.round(quizSubs.reduce((acc, curr) => acc + curr.score, 0) / quizSubs.length)
        : 0;
    const quizCategory = categoryOf(quiz);
    const accent = quizCategory ? getCategoryColor(quizCategory, categoryColors) : 'var(--line)';

    return (
      <div
        key={quiz.id}
        className="bg-[var(--paper)] border-2 border-[var(--line)] hover:bg-[var(--paper-2)] transition-colors flex flex-col justify-between overflow-hidden group"
      >
        {/* Card Top Stripe: warna aksen kategori */}
        <div className="h-1.5" style={{ backgroundColor: accent }} aria-hidden="true" />

        <div className="p-5 pb-3 space-y-3">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2">
            {/* Category pill */}
            <span
              className="text-xs font-bold uppercase tracking-wider px-2.5 py-0.5 border-2 flex items-center gap-1 shrink-0"
              style={{
                borderColor: quizCategory ? accent : 'var(--line)',
                backgroundColor: quizCategory ? `${accent}1a` : 'var(--paper)',
                color: 'var(--ink)'
              }}
            >
              <Tag className="w-3 h-3 shrink-0" aria-hidden="true" />
              {quizCategory || 'Tanpa Kategori'}
            </span>

            {/* PIN & Link row */}
            <div className="flex flex-wrap items-center gap-1.5 w-full md:w-auto">
              <button
                type="button"
                onClick={(e) => handleCopyExamLink(quiz, e)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleCopyExamLinkKey(quiz);
                  }
                }}
                role="button"
                tabIndex={0}
                className="flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 border-2 border-[var(--line)] bg-[var(--paper)] text-[var(--ink)] hover:bg-[var(--signal)] hover:text-[#0a0a0a] transition-colors cursor-pointer shrink-0 min-w-[120px]"
                title="Salin Link Langsung Siswa"
              >
                <Link className="w-3 h-3 shrink-0" />
                <span className="truncate min-w-0">{copiedLinkId === quiz.id ? 'Link Disalin!' : 'Link Siswa'}</span>
              </button>

              <button
                type="button"
                onClick={(e) => handleCopyCode(quiz, e)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleCopyCodeKey(quiz);
                  }
                }}
                role="button"
                tabIndex={0}
                className="flex items-center gap-1 text-xs font-mono font-bold px-2.5 py-0.5 border-2 border-[var(--line)] bg-[var(--paper)] text-[var(--ink)] hover:bg-[var(--paper-2)] transition-colors cursor-pointer shrink-0"
                title="Klik untuk salin Kode PIN Kuis"
              >
                <span>PIN: {quiz.code}</span>
                {copiedCodeId === quiz.id ? (
                  <Check className="w-3 h-3 text-[var(--ink)]" />
                ) : (
                  <Copy className="w-3 h-3 text-[var(--ink-soft)]" />
                )}
              </button>
            </div>
          </div>

          <div>
            <h3 className="text-[1.125rem] line-clamp-2 leading-snug">{quiz.title}</h3>
            <p className="text-[0.8125rem] leading-relaxed text-[var(--ink-soft)] line-clamp-2 mt-1.5">
              {quiz.description || 'Tidak ada deskripsi.'}
            </p>
          </div>

          {/* Pilih kategori kuis */}
          <label className="flex items-center justify-between gap-2 border-2 border-[var(--line)] bg-[var(--paper)] px-2.5 py-1">
            <span className="poster-label text-[9px] text-[var(--ink-soft)]">Kategori Kuis</span>
            <select
              value={quizCategory || ''}
              onChange={(e) => onSetQuizCategory(quiz, e.target.value || null)}
              className="bg-[var(--paper)] text-[11px] font-bold text-[var(--ink)] focus:outline-none cursor-pointer max-w-[9rem]"
              title="Pindahkan kuis ke kategori lain"
            >
              <option value="">Tanpa kategori</option>
              {categories.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </label>

          {/* Metadata Chips */}
          <div className="flex flex-wrap items-center gap-1.5 pt-1 text-sm text-[var(--ink-soft)] tabular-nums">
            <span className="flex items-center gap-1 border-2 border-[var(--line)] bg-[var(--paper)] px-2.5 py-0.5">
              {quiz.questions.length} Soal
            </span>
            <span className="flex items-center gap-1 border-2 border-[var(--line)] bg-[var(--paper)] px-2.5 py-0.5">
              {quiz.durationMinutes > 0 ? `${quiz.durationMinutes}m` : 'Bebas'}
            </span>
            <span className="flex items-center gap-1 border-2 border-[var(--line)] bg-[var(--paper)] px-2.5 py-0.5">
              KKM: {quiz.passingGrade}
            </span>
          </div>
        </div>

        {/* Submissions summary stats */}
        <div className="px-5 py-3 bg-[var(--paper-2)] border-y-2 border-[var(--line)] flex items-center justify-between gap-2 text-[0.8125rem]">
          <div className="flex items-center gap-1.5 text-[var(--ink)]">
            <Users className="w-3.5 h-3.5 text-[var(--ink-soft)]" />
            <span>{quizSubs.length} Siswa Mengerjakan</span>
          </div>
          {quizSubs.length > 0 && (
            <span className="font-semibold border-2 border-[var(--line)] bg-[var(--paper)] px-2.5 py-0.5 text-[var(--ink)] text-[11px]">
              Rata-rata: {avgScore}
            </span>
          )}
        </div>

        {/* Card Actions Bottom */}
        <div className="p-4 border-t-2 border-[var(--line)] flex flex-col gap-2">
          <div className="flex flex-col sm:flex-row items-start sm:justify-between gap-2 sm:gap-1.5">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => onEditQuiz(quiz)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onEditQuiz(quiz);
                  }
                }}
                role="button"
                tabIndex={0}
                className="p-3 border-2 border-[var(--line)] bg-[var(--paper)] text-[var(--ink)] hover:bg-[var(--signal)] hover:text-[#0a0a0a] focus-visible:outline-2 focus-visible:outline-[var(--ink)] focus-visible:outline-offset-2 transition-colors cursor-pointer"
                title="Edit / Tambah Soal Kuis"
              >
                <Edit2 className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => onViewSubmissions(quiz.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onViewSubmissions(quiz.id);
                  }
                }}
                role="button"
                tabIndex={0}
                className="p-3 border-2 border-[var(--line)] bg-[var(--paper)] text-[var(--ink)] hover:bg-[var(--signal)] hover:text-[#0a0a0a] focus-visible:outline-2 focus-visible:outline-[var(--ink)] focus-visible:outline-offset-2 transition-colors cursor-pointer"
                title="Lihat Rekap Nilai Siswa"
              >
                <Award className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => onArchiveQuiz(quiz)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onArchiveQuiz(quiz);
                  }
                }}
                role="button"
                tabIndex={0}
                className="p-3 border-2 border-[var(--line)] bg-[var(--paper)] text-[var(--ink)] hover:bg-[var(--paper-2)] focus-visible:outline-2 focus-visible:outline-[var(--ink)] focus-visible:outline-offset-2 transition-colors cursor-pointer"
                title="Arsipkan Kuis (dihapus otomatis setelah 6 bulan)"
                aria-label={`Arsipkan kuis ${quiz.title}`}
              >
                <Archive className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setDeleteConfirmId(quiz.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setDeleteConfirmId(quiz.id);
                  }
                }}
                role="button"
                tabIndex={0}
                className="p-3 border-2 border-[var(--line)] bg-[var(--paper)] text-[var(--danger-ink)] hover:bg-[var(--danger-pale)] focus-visible:outline-2 focus-visible:outline-[var(--ink)] focus-visible:outline-offset-2 transition-colors cursor-pointer"
                title="Hapus Kuis"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>

            <div className="flex flex-col gap-1.5 w-full sm:w-auto">
              <button
                type="button"
                onClick={() => onShareQuiz(quiz)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onShareQuiz(quiz);
                  }
                }}
                role="button"
                tabIndex={0}
                className="w-full sm:w-auto p-2.5 border-2 border-[var(--line)] bg-[var(--paper)] text-[var(--ink)] font-bold text-sm flex items-center justify-center gap-1.5 hover:bg-[var(--paper-2)] focus-visible:outline-2 focus-visible:outline-[var(--ink)] focus-visible:outline-offset-2 transition-colors cursor-pointer"
                title="Mulai & Bagikan Link Siswa"
              >
                <Share2 className="w-3.5 h-3.5 shrink-0 text-[var(--ink)]" aria-hidden="true" />
                <span className="min-w-0">Bagikan Link</span>
              </button>

              <button
                type="button"
                onClick={() => setSelectedQuizForMode(quiz)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setSelectedQuizForMode(quiz);
                  }
                }}
                role="button"
                tabIndex={0}
                className="w-full sm:w-auto btn-signal text-sm gap-1.5 focus-visible:outline-2 focus-visible:outline-[var(--ink)] focus-visible:outline-offset-2"
                title="Pilih Format Mode & Uji Coba Kuis"
              >
                <Play className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="min-w-0">Uji Soal</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-6">
      {/* Header bar */}
      <div className="flex flex-col lg:flex-row items-start lg:items-end justify-between gap-5 bg-[var(--paper)] p-5 sm:p-7 border-2 border-[var(--line)]">
        <div className="space-y-2">
          <span className="poster-label text-[var(--ink-soft)]">02 / Kuis Guru</span>
          <h1 className="poster-display text-[clamp(1.9rem,4vw,2.9rem)]">
            Manajemen Kuis Guru
          </h1>
          <p className="lede">
            Buat kuis tugas baru, bagikan tautan pengerjaan otomatis ke siswa, dan pantau hasil penilaian seketika.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto">
          <PWAInstallButton />

          <button
            type="button"
            onClick={() => setShowQuotaMonitor(!showQuotaMonitor)}
            className={`px-3 py-2.5 border-2 text-[0.75rem] font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
              showQuotaMonitor
                ? 'bg-[var(--signal)] text-[#0a0a0a] border-[var(--line)]'
                : 'bg-[var(--paper)] text-[var(--ink)] border-[var(--line)] hover:bg-[var(--paper-2)]'
            }`}
            title="Lihat status penggunaan limit kuota API Gemini saat ini"
          >
            <Zap className="w-3.5 h-3.5 text-amber-700" />
            <span>Kuota AI Gemini</span>
          </button>

          <button
            type="button"
            onClick={onOpenFileUpload}
            className="flex-1 sm:flex-none px-3.5 sm:px-4 py-2.5 border-2 border-[var(--line)] bg-[var(--paper)] hover:bg-[var(--paper-2)] font-bold text-[0.75rem] flex items-center justify-center gap-1.5 sm:gap-2 cursor-pointer transition-colors"
          >
            <span>Upload Dokumen (AI)</span>
          </button>

          <button
            type="button"
            onClick={onCreateNew}
            className="btn-ink flex-1 sm:flex-none px-4 sm:px-5 py-2.5 text-[0.75rem] gap-1.5 sm:gap-2"
          >
            <Plus className="w-4 h-4" />
            <span>Buat Kuis Baru</span>
          </button>
        </div>
      </div>

      {/* Conditionally Expanded Gemini API Quota Monitor */}
      {showQuotaMonitor && (
        <div className="animate-in fade-in slide-in-from-top-2">
          <GeminiUsageWidget variant="card" />
        </div>
      )}

      {/* Sessions Overview */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {/* Active Sessions */}
        <div className="border-2 border-[var(--line)] border-t-4 border-t-[var(--signal)] bg-[var(--paper)] p-5">
          <div className="flex items-center gap-2.5 mb-4">
            <Radio className="w-5 h-5 animate-pulse" />
            <h2 className="poster-display text-xl leading-none">Kuis Sedang Berjalan <span className="tnum">({activeSessions.length})</span></h2>
          </div>
          {activeSessions.length === 0 ? (
            <p className="text-[0.8125rem] text-[var(--ink-soft)]">Tidak ada kuis aktif saat ini.</p>
          ) : (
            <div className="space-y-2">
              {activeSessions.map(s => (
                <div key={s.id} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onManageSession(s); } }} className="flex justify-between items-center gap-3 text-[0.8125rem] px-3 py-2.5 border-2 border-[var(--line)] bg-[var(--paper-2)] cursor-pointer hover:bg-[var(--paper-3)] transition-colors" onClick={() => onManageSession(s)}>
                  <span className="font-semibold truncate min-w-0">
                    {s.quizTitle}
                    {!quizIds.has(s.quizId) && (
                      <span className="ml-1.5 text-[10px] font-bold uppercase tracking-wider text-[var(--danger-ink)]">
                        (kuis dihapus)
                      </span>
                    )}
                  </span>
                  <span className="flex items-center gap-1.5 shrink-0">
                    <span className="tnum font-mono bg-[var(--paper)] px-2 py-0.5 border-2 border-[var(--line)]">{s.code}</span>
                    <button
                      type="button"
                      onClick={(e) => handleDeleteSession(s, e)}
                      className="p-1.5 border-2 border-[var(--line)] bg-[var(--paper)] text-[var(--danger-ink)] hover:bg-[var(--danger-pale)] cursor-pointer transition-colors"
                      title="Hapus sesi kuis ini"
                      aria-label={`Hapus sesi ${s.quizTitle}`}
                    >
                      <Trash2 className="w-3 h-3" aria-hidden="true" />
                    </button>
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Scheduled Sessions */}
        <div className="border-2 border-[var(--line)] border-t-4 border-t-[var(--danger)] bg-[var(--paper)] p-5">
          <div className="flex items-center gap-2.5 mb-4">
            <Clock className="w-5 h-5" />
            <h2 className="poster-display text-xl leading-none">Kuis Terjadwal <span className="tnum">({scheduledSessions.length})</span></h2>
          </div>
          {scheduledSessions.length === 0 ? (
            <p className="text-[0.8125rem] text-[var(--ink-soft)]">Tidak ada kuis terjadwal.</p>
          ) : (
            <div className="space-y-2">
              {scheduledSessions.map(s => (
                <div key={s.id} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onManageSession(s); } }} className="flex justify-between items-center gap-3 text-[0.8125rem] px-3 py-2.5 border-2 border-[var(--line)] bg-[var(--paper-2)] cursor-pointer hover:bg-[var(--paper-3)] transition-colors" onClick={() => onManageSession(s)}>
                  <span className="font-semibold truncate min-w-0">
                    {s.quizTitle}
                    {!quizIds.has(s.quizId) && (
                      <span className="ml-1.5 text-[10px] font-bold uppercase tracking-wider text-[var(--danger-ink)]">
                        (kuis dihapus)
                      </span>
                    )}
                  </span>
                  <span className="flex items-center gap-1.5 shrink-0">
                    <span className="tnum">
                      {s.scheduledStartTime ? new Date(s.scheduledStartTime).toLocaleTimeString() : 'N/A'}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => handleDeleteSession(s, e)}
                      className="p-1.5 border-2 border-[var(--line)] bg-[var(--paper)] text-[var(--danger-ink)] hover:bg-[var(--danger-pale)] cursor-pointer transition-colors"
                      title="Hapus sesi kuis ini"
                      aria-label={`Hapus sesi ${s.quizTitle}`}
                    >
                      <Trash2 className="w-3 h-3" aria-hidden="true" />
                    </button>
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Student Link Workflow Info Banner */}
      <div className="p-4 sm:p-5 border-2 border-[var(--line)] bg-[var(--paper-2)] flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 sm:gap-3">
          <div className="space-y-1">
            <span className="poster-label block">
              Alur Halaman Siswa Otomatis (Sesi 1 &amp; Sesi 2)
            </span>
            <p className="lede text-[0.8125rem]">
              Setiap kuis otomatis memiliki link pengerjaan siswa. Siswa akan melalui <strong>Sesi 1 (Input Keterangan Diri)</strong> lalu lanjut ke <strong>Sesi 2 (Pengerjaan 1 Soal per Halaman dengan Navigasi Nomor Soal & Submit)</strong>.
            </p>
          </div>
        </div>
      </div>

      {/* View tabs: Aktif / Arsip */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setView('aktif')}
            className={`tnum px-4 py-2.5 border-2 border-[var(--line)] text-[0.8125rem] font-bold flex items-center gap-2 cursor-pointer transition-colors ${
              view === 'aktif'
                ? 'bg-[var(--ink)] text-[var(--paper)]'
                : 'bg-[var(--paper)] text-[var(--ink)] hover:bg-[var(--paper-2)]'
            }`}
          >
            <span>Kuis Aktif</span>
            <span className={`text-[11px] px-1.5 py-0.5 border ${view === 'aktif' ? 'border-[var(--paper)]' : 'border-[var(--line)]'}`}>
              {activeQuizzes.length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setView('arsip')}
            className={`tnum px-4 py-2.5 border-2 border-[var(--line)] text-[0.8125rem] font-bold flex items-center gap-2 cursor-pointer transition-colors ${
              view === 'arsip'
                ? 'bg-[var(--ink)] text-[var(--paper)]'
                : 'bg-[var(--paper)] text-[var(--ink)] hover:bg-[var(--paper-2)]'
            }`}
          >
            <Archive className="w-4 h-4" />
            <span>Arsip</span>
            <span className={`text-[11px] px-1.5 py-0.5 border ${view === 'arsip' ? 'border-[var(--paper)]' : 'border-[var(--line)]'}`}>
              {archivedQuizzes.length}
            </span>
          </button>
        </div>

        <button
          type="button"
          onClick={() => setShowCategoryManager(!showCategoryManager)}
          className={`px-4 py-2.5 border-2 border-[var(--line)] text-[0.75rem] font-bold flex items-center justify-center gap-2 cursor-pointer transition-colors ${
            showCategoryManager
              ? 'bg-[var(--signal)] text-[#0a0a0a]'
              : 'bg-[var(--paper)] text-[var(--ink)] hover:bg-[var(--paper-2)]'
          }`}
        >
          <Palette className="w-4 h-4" />
          <span>Kelola Kategori &amp; Warna</span>
        </button>
      </div>

      {/* Category manager panel */}
      {showCategoryManager && (
        <div className="border-2 border-[var(--line)] bg-[var(--paper)] p-5 space-y-5">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <h2 className="poster-display text-xl leading-none">Kategori Kuis</h2>
              <p className="text-[0.8125rem] text-[var(--ink-soft)]">
                Beri aksen warna tiap kategori. Warna tampil di kartu kuis dan pemisah kategori.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowCategoryManager(false)}
              className="p-2 border-2 border-[var(--line)] bg-[var(--paper)] hover:bg-[var(--paper-2)] cursor-pointer"
              title="Tutup panel kategori"
              aria-label="Tutup panel kategori"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <form onSubmit={handleCreateCategory} className="flex flex-col sm:flex-row sm:items-end gap-3 border-2 border-[var(--line)] bg-[var(--paper-2)] p-4">
            <div className="space-y-1.5 flex-1 w-full">
              <label className="poster-label block" htmlFor="new-quiz-category">Nama Kategori Baru</label>
              <input
                id="new-quiz-category"
                type="text"
                value={newCategoryName}
                onChange={(e) => setNewCategoryName(e.target.value)}
                placeholder="Contoh: Ulangan Harian, Remedial, Kuis Sejarah..."
                className="w-full text-sm p-2.5 border-2 border-[var(--line)] bg-[var(--paper)] text-[var(--ink)] focus:outline-none focus:border-[var(--ink)]"
              />
            </div>
            <div className="space-y-1.5">
              <span className="poster-label block">Warna Aksen</span>
              <div className="flex flex-wrap items-center gap-1.5">
                {CATEGORY_COLOR_PALETTE.map((color) => (
                  <button
                    key={color}
                    type="button"
                    onClick={() => setNewCategoryColor(color)}
                    className={`w-7 h-7 border-2 cursor-pointer transition-transform ${
                      newCategoryColor === color
                        ? 'border-[var(--ink)] scale-110'
                        : 'border-[var(--line)] hover:scale-105'
                    }`}
                    style={{ backgroundColor: color }}
                    title={`Pilih warna ${color}`}
                    aria-label={`Pilih warna ${color}`}
                    aria-pressed={newCategoryColor === color}
                  />
                ))}
              </div>
            </div>
            <button type="submit" className="btn-ink px-5 py-2.5 text-[0.75rem] gap-1.5 shrink-0">
              <Plus className="w-3.5 h-3.5" />
              <span>Simpan Kategori</span>
            </button>
          </form>

          <div className="space-y-2">
            {categories.length === 0 ? (
              <p className="text-[0.8125rem] text-[var(--ink-soft)]">Belum ada kategori. Buat kategori pertama di atas.</p>
            ) : (
              categories.map((cat) => {
                const color = getCategoryColor(cat, categoryColors);
                const count = activeQuizzes.filter((q) => categoryOf(q) === cat).length;
                return (
                  <div key={cat} className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-2 border-[var(--line)] bg-[var(--paper-2)] px-3 py-2.5">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="w-4 h-4 border-2 border-[var(--line)] shrink-0" style={{ backgroundColor: color }} aria-hidden="true" />
                      <span className="font-bold text-[0.8125rem] truncate">{cat}</span>
                      <span className="tnum text-[11px] text-[var(--ink-soft)] shrink-0">{count} kuis</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {CATEGORY_COLOR_PALETTE.map((paletteColor) => (
                        <button
                          key={paletteColor}
                          type="button"
                          onClick={() => onSetCategoryColor(cat, paletteColor)}
                          className={`w-6 h-6 border-2 cursor-pointer transition-transform ${
                            color === paletteColor
                              ? 'border-[var(--ink)] scale-110'
                              : 'border-[var(--line)] hover:scale-105'
                          }`}
                          style={{ backgroundColor: paletteColor }}
                          title={`Ubah warna ${cat}`}
                          aria-label={`Ubah warna kategori ${cat}`}
                          aria-pressed={color === paletteColor}
                        />
                      ))}
                      <button
                        type="button"
                        onClick={() => handleRemoveCategory(cat)}
                        className="ml-1 p-1.5 border-2 border-[var(--line)] bg-[var(--paper)] text-[var(--danger-ink)] hover:bg-[var(--danger-pale)] cursor-pointer"
                        title={`Hapus kategori ${cat}`}
                        aria-label={`Hapus kategori ${cat}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Filter and Search */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-3">
        <div className="relative w-full sm:w-80">
          <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 " />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Cari judul kuis, mata pelajaran, kategori, atau kode PIN..."
            className="w-full pl-10 pr-4 py-2.5 text-sm border-2 border-[var(--line)] bg-[var(--paper)] text-[var(--ink)] focus:outline-none focus:border-[var(--ink)] transition-colors"
          />
        </div>

        <div className="tnum text-[0.8125rem] font-medium text-[var(--ink-soft)]">
          {view === 'aktif'
            ? `Menampilkan ${filteredQuizzes.length} dari ${activeQuizzes.length} kuis`
            : `Menampilkan ${filteredArchived.length} dari ${archivedQuizzes.length} kuis arsip`}
        </div>
      </div>

      {/* Category filter chips */}
      {view === 'aktif' && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setSelectedCategory('ALL')}
            className={`tnum px-3 py-2 text-[0.8125rem] font-bold transition-colors flex items-center gap-2 cursor-pointer border-2 border-[var(--line)] ${
              selectedCategory === 'ALL'
                ? 'bg-[var(--ink)] text-[var(--paper)]'
                : 'bg-[var(--paper)] text-[var(--ink)] hover:bg-[var(--paper-2)]'
            }`}
          >
            <span>Semua Kategori</span>
            <span className={`text-[0.6875rem] px-1.5 py-0.5 border ${selectedCategory === 'ALL' ? 'border-[var(--paper)]' : 'border-[var(--line)]'}`}>
              {filteredQuizzes.length}
            </span>
          </button>

          {categories.map((cat) => {
            const isSelected = selectedCategory === cat;
            const color = getCategoryColor(cat, categoryColors);
            const count = activeQuizzes.filter((q) => categoryOf(q) === cat).length;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setSelectedCategory(cat)}
                className={`tnum px-3 py-2 text-[0.8125rem] font-semibold transition-colors flex items-center gap-2 cursor-pointer border-2 border-[var(--line)] ${
                  isSelected
                    ? 'bg-[var(--ink)] text-[var(--paper)] font-bold'
                    : 'bg-[var(--paper)] text-[var(--ink)] hover:bg-[var(--paper-2)]'
                }`}
                style={{ borderLeftColor: color, borderLeftWidth: 6 }}
              >
                <span className="w-2.5 h-2.5 shrink-0" style={{ backgroundColor: color }} aria-hidden="true" />
                <span>{cat}</span>
                <span className={`text-[0.6875rem] px-1.5 py-0.5 border ${isSelected ? 'border-[var(--paper)]' : 'border-[var(--line)]'}`}>
                  {count}
                </span>
              </button>
            );
          })}

          <button
            type="button"
            onClick={() => setSelectedCategory('NONE')}
            className={`tnum px-3 py-2 text-[0.8125rem] font-semibold transition-colors flex items-center gap-2 cursor-pointer border-2 border-[var(--line)] ${
              selectedCategory === 'NONE'
                ? 'bg-[var(--ink)] text-[var(--paper)]'
                : 'bg-[var(--paper)] text-[var(--ink)] hover:bg-[var(--paper-2)]'
            }`}
          >
            <span>Tanpa Kategori</span>
            <span className={`text-[0.6875rem] px-1.5 py-0.5 border ${selectedCategory === 'NONE' ? 'border-[var(--paper)]' : 'border-[var(--line)]'}`}>
              {activeQuizzes.filter((q) => categoryOf(q) === null).length}
            </span>
          </button>
        </div>
      )}

      {/* Archive info banner */}
      {view === 'arsip' && (
        <div className="p-4 border-2 border-[var(--line)] bg-[var(--paper-2)] text-[0.8125rem] leading-relaxed text-[var(--ink-soft)]">
          Kuis di arsip tidak tampil untuk siswa dan tidak muncul di daftar kuis aktif. Kuis dihapus permanen otomatis 6 bulan setelah tanggal arsip.
        </div>
      )}

      {/* Active quiz list, grouped by category */}
      {view === 'aktif' && (
        filteredQuizzes.length === 0 ? (
          <div className="p-12 text-center bg-[var(--paper)] border-2 border-[var(--line)] space-y-4">
            <div className="space-y-1.5">
              <h3 className="text-[1rem] text-[var(--ink)]">Tidak ada kuis yang ditemukan</h3>
              <p className="text-[0.8125rem] leading-relaxed text-[var(--ink-soft)]">
                Coba cari dengan kata kunci lain atau buat kuis baru melalui generator AI.
              </p>
            </div>
            <button
              type="button"
              onClick={onCreateNew}
              className="btn-ink px-4 py-2.5 text-[0.75rem]"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Buat Kuis Baru Sekarang</span>
            </button>
          </div>
        ) : (
          <div className="space-y-8">
            {categoryGroups.map((group) => (
              <section key={group.name} className="space-y-3">
                <div className="flex items-center gap-3">
                  <span className="w-3 h-6 border-2 border-[var(--line)] shrink-0" style={{ backgroundColor: group.color }} aria-hidden="true" />
                  <h2 className="poster-display text-lg leading-none truncate">{group.name}</h2>
                  <span className="tnum text-[0.75rem] font-bold text-[var(--ink-soft)] shrink-0">
                    {group.quizzes.length} kuis
                  </span>
                  <span className="flex-1 h-0.5 bg-[var(--line)]" aria-hidden="true" />
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                  {group.quizzes.map((quiz) => renderQuizCard(quiz))}
                </div>
              </section>
            ))}
          </div>
        )
      )}

      {/* Archived quiz list */}
      {view === 'arsip' && (
        filteredArchived.length === 0 ? (
          <div className="p-12 text-center bg-[var(--paper)] border-2 border-[var(--line)] space-y-1.5">
            <h3 className="text-[1rem] text-[var(--ink)]">Arsip kosong</h3>
            <p className="text-[0.8125rem] leading-relaxed text-[var(--ink-soft)]">
              Tekan tombol arsip pada kartu kuis untuk memindahkannya ke sini.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {filteredArchived.map((quiz) => {
              const quizCategory = categoryOf(quiz);
              const accent = quizCategory ? getCategoryColor(quizCategory, categoryColors) : 'var(--line)';
              const daysLeft = daysUntilQuizPurge(quiz);
              return (
                <div key={quiz.id} className="bg-[var(--paper)] border-2 border-[var(--line)] flex flex-col justify-between overflow-hidden">
                  <div className="h-1.5" style={{ backgroundColor: accent }} aria-hidden="true" />
                  <div className="p-5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="text-xs font-bold uppercase tracking-wider px-2.5 py-0.5 border-2 flex items-center gap-1 truncate"
                        style={{ borderColor: quizCategory ? accent : 'var(--line)' }}
                      >
                        <Tag className="w-3 h-3 shrink-0" aria-hidden="true" />
                        <span className="truncate">{quizCategory || 'Tanpa Kategori'}</span>
                      </span>
                      <span className="text-[11px] font-mono font-bold border-2 border-[var(--line)] px-2 py-0.5 shrink-0">
                        {quiz.code}
                      </span>
                    </div>
                    <h3 className="text-[1.0625rem] line-clamp-2 leading-snug">{quiz.title}</h3>
                    <div className="space-y-1 text-[0.75rem] text-[var(--ink-soft)]">
                      <p>
                        Diarsipkan:{' '}
                        {quiz.archivedAt ? new Date(quiz.archivedAt).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' }) : '-'}
                      </p>
                      <p className="font-bold text-[var(--danger-ink)]">
                        {daysLeft === null
                          ? 'Tanggal arsip tidak valid; tidak dihapus otomatis.'
                          : daysLeft === 0
                          ? 'Akan dihapus otomatis hari ini.'
                          : `Dihapus otomatis dalam ${daysLeft} hari.`}
                      </p>
                    </div>
                  </div>
                  <div className="p-4 border-t-2 border-[var(--line)] flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onRestoreQuiz(quiz)}
                      className="btn-ink flex-1 px-3 py-2.5 text-[0.75rem] gap-1.5"
                      title="Kembalikan kuis ke daftar aktif"
                    >
                      <ArchiveRestore className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Pulihkan</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteConfirmId(quiz.id)}
                      className="p-2.5 border-2 border-[var(--line)] bg-[var(--paper)] text-[var(--danger-ink)] hover:bg-[var(--danger-pale)] cursor-pointer"
                      title="Hapus permanen"
                      aria-label={`Hapus permanen kuis ${quiz.title}`}
                    >
                      <Trash2 className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )
      )}

      {/* Delete Confirmation Modal */}
      {deleteConfirmId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4">
          <div className="bg-[var(--paper)] max-w-sm w-full p-6 space-y-4 border-2 border-[var(--line)]">
            <div className="w-12 h-12 bg-[var(--danger-pale)] text-[var(--danger-ink)] flex items-center justify-center mx-auto border-2 border-[var(--line)]">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <div className="text-center space-y-1.5">
              <h3 className="text-[1.0625rem] text-[var(--ink)]">Hapus Kuis Ini?</h3>
              <p className="text-[0.8125rem] leading-relaxed text-[var(--ink-soft)]">
                Kuis dan riwayat pengerjaan terkait akan dihapus secara permanen. Tindakan ini tidak dapat dibatalkan.
              </p>
            </div>
            <div className="flex items-center gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeleteConfirmId(null)}
                className="flex-1 px-4 py-2.5 border-2 border-[var(--line)] bg-[var(--paper)] font-semibold text-[0.75rem] hover:bg-[var(--paper-2)] transition-colors"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={() => {
                  onDeleteQuiz(deleteConfirmId);
                  setDeleteConfirmId(null);
                }}
                className="btn-ink flex-1 px-4 py-2.5 text-[0.75rem]"
              >
                Ya, Hapus
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Interactive Quiz Engine Mode Selection Modal */}
      {selectedQuizForMode && (
        <QuizModeSelectModal
          quiz={selectedQuizForMode}
          isOpen={Boolean(selectedQuizForMode)}
          onClose={() => setSelectedQuizForMode(null)}
          onLaunchMode={(quizToRun, settings) => {
            setSelectedQuizForMode(null);
            onPlayQuiz(quizToRun, settings);
          }}
        />
      )}

    </div>
  );
};
