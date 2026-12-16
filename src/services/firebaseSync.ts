import {
  collection,
  doc,
  setDoc,
  deleteDoc,
  onSnapshot,
  getDoc,
  getDocs,
  query,
  where,
  limit,
  writeBatch
} from 'firebase/firestore';
import { db, auth, handleFirestoreError, OperationType } from '../firebase.js';
import { Quiz, StudentSubmission, QuizSession } from '../types/quiz.js';
import { stripQuestionTags } from '../utils/quizLogic.js';
import {
  loadStoredQuizzes,
  saveStoredQuizzes,
  loadStoredSubmissions,
  saveStoredSubmissions,
  INITIAL_QUIZZES,
  INITIAL_SUBMISSIONS
} from '../utils/storage.js';

// Helper to remove undefined keys so Firestore doesn't reject writes
function sanitizeForFirestore<T>(obj: T): T {
  return JSON.parse(JSON.stringify(obj));
}

// Hanya akun guru yang boleh menghapus tag soal di Firestore (lihat firestore.rules).
const TEACHER_UID = 'yQNuogQOmVOrLv6YPkUwaAWIfAn1';
const attemptedTagCleanupIds = new Set<string>();

// Hapus field difficultyTag dari kuis lama di Firestore, sekali per kuis per sesi.
function cleanupLegacyQuestionTags(items: { id: string; questions: Quiz['questions'] }[]): void {
  if (auth.currentUser?.uid !== TEACHER_UID) return;
  items.forEach(({ id, questions }) => {
    if (!id || attemptedTagCleanupIds.has(id)) return;
    attemptedTagCleanupIds.add(id);
    setDoc(doc(db, 'quizzes', id), { questions }, { merge: true }).catch((err) => {
      console.warn('[Firebase] Failed to remove legacy question tags:', err);
    });
  });
}

/**
 * Catat sekali waktu tunggu sampai snapshot pertama tiba. Ini mengukur bagian
 * jaringan, yang tidak bisa diukur dari benchmark lokal: kalau angkanya besar,
 * kelambatan ada di unduhan dokumen (payload kuis berisi aset base64), bukan di
 * pemrosesan CPU.
 */
function createFirstSnapshotLogger(label: string) {
  const subscribedAt = performance.now();
  let logged = false;
  return (size: number) => {
    if (logged) return;
    logged = true;
    console.info(
      `[Firebase] ${label}: snapshot pertama ${Math.round(performance.now() - subscribedAt)} ms, ${size} dokumen`
    );
  };
}

/** Pesan yang bisa dibaca siswa/guru saat Firestore menolak pembacaan. */
export function describeFirestoreReadError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (/quota|429|resource-exhausted/i.test(message)) {
    return 'kuota baca server kuis habis. Hubungi guru/admin untuk mengaktifkan kuota, lalu coba lagi nanti.';
  }
  if (/permission-denied|insufficient permissions/i.test(message)) {
    return 'akun/perangkat ini tidak punya izin membaca data kuis di server.';
  }
  if (/offline|unavailable|network|failed to get documents/i.test(message)) {
    return 'koneksi ke server kuis terputus. Periksa jaringan lalu coba lagi.';
  }
  return 'server kuis tidak bisa dihubungi saat ini. Coba lagi beberapa saat lagi.';
}

export interface FirebaseSyncState {
  isConnected: boolean;
  isSyncing: boolean;
  lastSyncedAt: Date | null;
  error: string | null;
}

type SyncStateListener = (state: FirebaseSyncState) => void;
const syncListeners: Set<SyncStateListener> = new Set();

let currentSyncState: FirebaseSyncState = {
  isConnected: true,
  isSyncing: false,
  lastSyncedAt: null,
  error: null
};

function updateSyncState(patch: Partial<FirebaseSyncState>) {
  currentSyncState = { ...currentSyncState, ...patch };
  syncListeners.forEach((listener) => listener(currentSyncState));
}

export function subscribeToSyncState(listener: SyncStateListener): () => void {
  syncListeners.add(listener);
  listener(currentSyncState);
  return () => syncListeners.delete(listener);
}

/**
 * Real-time listener for Quizzes.
 * Syncs automatically with Firestore and updates localStorage as offline cache.
 */
export function subscribeQuizzesRealtime(
  onUpdate: (quizzes: Quiz[]) => void,
  onError?: (err: unknown) => void
): () => void {
  const collectionPath = 'quizzes';
  const colRef = collection(db, collectionPath);

  updateSyncState({ isSyncing: true });
  const logFirstSnapshot = createFirstSnapshotLogger('quizzes');

  const unsubscribe = onSnapshot(
    colRef,
    async (snapshot) => {
      try {
        logFirstSnapshot(snapshot.size);
        if (snapshot.empty) {
          // If Firestore is empty, seed from localStorage or initial quizzes
          const local = loadStoredQuizzes();
          const toSeed = (local.length > 0 ? local : INITIAL_QUIZZES).map(
            (quiz) => stripQuestionTags(quiz).quiz
          );
          console.log('[Firebase] Seeding initial quizzes to Firestore...', toSeed.length);
          
          const batch = writeBatch(db);
          toSeed.forEach((q) => {
            const docRef = doc(db, collectionPath, q.id);
            batch.set(docRef, sanitizeForFirestore(q));
          });
          await batch.commit();

          saveStoredQuizzes(toSeed);
          backfillQuizCodeMappings(toSeed);
          onUpdate(toSeed);
          updateSyncState({ isConnected: true, isSyncing: false, lastSyncedAt: new Date(), error: null });
          return;
        }

        const items: Quiz[] = [];
        snapshot.forEach((docSnap) => {
          // Dokumen pengaturan kategori ikut tersimpan di koleksi ini (lihat
          // saveQuizCategorySettings), tapi bukan kuis: jangan tampilkan ke UI.
          if (docSnap.id === QUIZ_CATEGORY_SETTINGS_ID) return;
          items.push(docSnap.data() as Quiz);
        });

        // Buang tag soal lama dari data yang tampil dan dari Firestore.
        const tagCleanup: { id: string; questions: Quiz['questions'] }[] = [];
        for (let i = 0; i < items.length; i += 1) {
          const cleaned = stripQuestionTags(items[i]);
          if (!cleaned.changed) continue;
          items[i] = cleaned.quiz;
          tagCleanup.push({ id: cleaned.quiz.id, questions: cleaned.quiz.questions });
        }

        // Sort by updatedAt or createdAt desc
        items.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());

        // Update local cache
        saveStoredQuizzes(items);
        backfillQuizCodeMappings(items);
        cleanupLegacyQuestionTags(tagCleanup);
        onUpdate(items);
        updateSyncState({ isConnected: true, isSyncing: false, lastSyncedAt: new Date(), error: null });
      } catch (err) {
        console.error('[Firebase] Error processing quizzes snapshot:', err);
        onError?.(err);
      }
    },
    (err) => {
      console.error('[Firebase] Quizzes onSnapshot error:', err);
      updateSyncState({ isConnected: false, isSyncing: false, error: err.message });
      onError?.(err);
    }
  );

  return unsubscribe;
}

/**
 * Real-time listener for Student Submissions.
 * Automatically synchronizes student exam results live to teacher dashboard.
 */
export function subscribeSubmissionsRealtime(
  onUpdate: (submissions: StudentSubmission[]) => void,
  onError?: (err: unknown) => void
): () => void {
  const collectionPath = 'submissions';
  const colRef = collection(db, collectionPath);

  updateSyncState({ isSyncing: true });
  const logFirstSnapshot = createFirstSnapshotLogger('submissions');

  const unsubscribe = onSnapshot(
    colRef,
    async (snapshot) => {
      try {
        logFirstSnapshot(snapshot.size);
        if (snapshot.empty) {
          // If Firestore is empty, seed from local submissions
          const local = loadStoredSubmissions();
          const toSeed = local.length > 0 ? local : INITIAL_SUBMISSIONS;
          console.log('[Firebase] Seeding initial submissions to Firestore...', toSeed.length);

          const batch = writeBatch(db);
          toSeed.forEach((sub) => {
            const docRef = doc(db, collectionPath, sub.id);
            batch.set(docRef, sanitizeForFirestore(sub));
          });
          await batch.commit();

          saveStoredSubmissions(toSeed);
          onUpdate(toSeed);
          updateSyncState({ isConnected: true, isSyncing: false, lastSyncedAt: new Date(), error: null });
          return;
        }

        const items: StudentSubmission[] = [];
        snapshot.forEach((docSnap) => {
          items.push(docSnap.data() as StudentSubmission);
        });

        // Sort by submittedAt desc
        items.sort((a, b) => new Date(b.submittedAt || 0).getTime() - new Date(a.submittedAt || 0).getTime());

        // Update local cache
        saveStoredSubmissions(items);
        onUpdate(items);
        updateSyncState({ isConnected: true, isSyncing: false, lastSyncedAt: new Date(), error: null });
      } catch (err) {
        console.error('[Firebase] Error processing submissions snapshot:', err);
        onError?.(err);
      }
    },
    (err) => {
      console.error('[Firebase] Submissions onSnapshot error:', err);
      updateSyncState({ isConnected: false, isSyncing: false, error: err.message });
      onError?.(err);
    }
  );

  return unsubscribe;
}

/**
 * Save or update a single Quiz to Firestore in real-time.
 */
export async function saveQuizToFirebase(quiz: Quiz): Promise<void> {
  const collectionPath = 'quizzes';
  try {
    updateSyncState({ isSyncing: true });
    const cleanQuiz = stripQuestionTags(quiz).quiz;
    const docRef = doc(db, collectionPath, cleanQuiz.id);
    await setDoc(docRef, sanitizeForFirestore(cleanQuiz), { merge: true });

    // Peta kode -> id kuis untuk pencarian siswa tanpa membuka daftar kuis.
    try {
      await setDoc(doc(db, 'quiz_codes', cleanQuiz.code.trim().toUpperCase()), { quizId: cleanQuiz.id });
    } catch (mapErr) {
      console.warn('[Firebase] Failed to save quiz code lookup:', mapErr);
    }

    // Update local cache as well
    const current = loadStoredQuizzes();
    const idx = current.findIndex((q) => q.id === cleanQuiz.id);
    const updated = idx >= 0
      ? current.map((q) => (q.id === cleanQuiz.id ? cleanQuiz : q))
      : [cleanQuiz, ...current];
    saveStoredQuizzes(updated);

    updateSyncState({ isSyncing: false, lastSyncedAt: new Date(), error: null });
  } catch (err) {
    updateSyncState({ isSyncing: false, error: err instanceof Error ? err.message : String(err) });
    handleFirestoreError(err, OperationType.WRITE, `${collectionPath}/${quiz.id}`);
  }
}

/**
 * Update hanya beberapa field kuis di Firestore. Dipakai untuk perubahan ringan
 * (kategori tampilan, arsip) supaya dokumen kuis penuh berisi aset base64 tidak
 * dikirim ulang setiap kali.
 */
export async function updateQuizFieldsInFirebase(quizId: string, fields: Partial<Quiz>): Promise<void> {
  const collectionPath = 'quizzes';
  try {
    updateSyncState({ isSyncing: true });
    const docRef = doc(db, collectionPath, quizId);
    await setDoc(docRef, sanitizeForFirestore(fields), { merge: true });
    updateSyncState({ isSyncing: false, lastSyncedAt: new Date(), error: null });
  } catch (err) {
    updateSyncState({ isSyncing: false, error: err instanceof Error ? err.message : String(err) });
    throw err instanceof Error ? err : new Error(String(err));
  }
}

/**
 * Delete a Quiz from Firestore in real-time.
 */
export async function deleteQuizFromFirebase(quizId: string): Promise<void> {
  const collectionPath = 'quizzes';
  try {
    updateSyncState({ isSyncing: true });
    const docRef = doc(db, collectionPath, quizId);
    await deleteDoc(docRef);

    // Update local cache
    const current = loadStoredQuizzes();
    saveStoredQuizzes(current.filter((q) => q.id !== quizId));

    updateSyncState({ isSyncing: false, lastSyncedAt: new Date(), error: null });
  } catch (err) {
    updateSyncState({ isSyncing: false, error: err instanceof Error ? err.message : String(err) });
    handleFirestoreError(err, OperationType.DELETE, `${collectionPath}/${quizId}`);
  }
}

/** Daftar kategori kuis guru dan warna aksennya, tersimpan satu dokumen di Firestore. */
export interface QuizCategorySettings {
  categories: string[];
  colors: Record<string, string>;
}

// Pengaturan kategori disimpan sebagai satu dokumen di koleksi `quizzes`.
// Koleksi ini sudah boleh ditulis aplikasi tanpa aturan Firestore baru, jadi
// guru tidak perlu mengubah apa pun di Firebase Console.
const CATEGORY_SETTINGS_COLLECTION = 'quizzes';
export const QUIZ_CATEGORY_SETTINGS_ID = '__quiz_category_settings__';
const CATEGORY_SETTINGS_DOC_ID = QUIZ_CATEGORY_SETTINGS_ID;

// Kode kuis yang sudah pernah dicoba dipetakan di sesi ini, agar tidak menulis berulang.
const attemptedQuizCodeMappings = new Set<string>();

// Lengkapi peta kode -> id kuis untuk kuis lama yang belum punya dokumen quiz_codes.
function backfillQuizCodeMappings(quizzes: Quiz[]): void {
  quizzes.forEach((quiz) => {
    const code = (quiz.code || '').trim().toUpperCase();
    if (!code || !quiz.id || attemptedQuizCodeMappings.has(code)) return;
    attemptedQuizCodeMappings.add(code);
    setDoc(doc(db, 'quiz_codes', code), { quizId: quiz.id }).catch((err) => {
      console.warn('[Firebase] Failed to backfill quiz code lookup:', err);
    });
  });
}

/** Ikuti perubahan daftar kategori & warna dari server, supaya sama di semua perangkat. */
export function subscribeQuizCategorySettings(
  onUpdate: (settings: QuizCategorySettings) => void,
  onError?: (err: unknown) => void
): () => void {
  const docRef = doc(db, CATEGORY_SETTINGS_COLLECTION, CATEGORY_SETTINGS_DOC_ID);

  const unsubscribe = onSnapshot(
    docRef,
    (snapshot) => {
      if (!snapshot.exists()) return;
      const data = snapshot.data();
      onUpdate({
        categories: Array.isArray(data.categories) ? (data.categories as string[]) : [],
        colors:
          data.colors && typeof data.colors === 'object' && !Array.isArray(data.colors)
            ? (data.colors as Record<string, string>)
            : {}
      });
    },
    (err) => {
      console.error('[Firebase] Quiz category settings onSnapshot error:', err);
      onError?.(err);
    }
  );

  return unsubscribe;
}

/** Simpan daftar kategori & warna ke Firestore; error dilempar ke pemanggil. */
export async function saveQuizCategorySettings(settings: QuizCategorySettings): Promise<void> {
  const docRef = doc(db, CATEGORY_SETTINGS_COLLECTION, CATEGORY_SETTINGS_DOC_ID);
  try {
    await setDoc(
      docRef,
      sanitizeForFirestore({
        // Field wajib dokumen kuis ikut diisi supaya aturan Firestore yang sudah
        // ada tetap menerima tulisan ini.
        id: QUIZ_CATEGORY_SETTINGS_ID,
        code: '__CATEGORY_SETTINGS__',
        title: 'Pengaturan Kategori Kuis',
        subject: 'Sistem',
        questions: [],
        isActive: false,
        categories: settings.categories,
        colors: settings.colors,
        updatedAt: new Date().toISOString()
      }),
      { merge: true }
    );
  } catch (err) {
    console.error('[Firebase] Error saving quiz category settings:', err);
    throw err instanceof Error ? err : new Error(String(err));
  }
}

/**
 * Save a Student Submission to Firestore in real-time.
 */
export async function saveSubmissionToFirebase(submission: StudentSubmission): Promise<void> {
  const collectionPath = 'submissions';
  try {
    updateSyncState({ isSyncing: true });
    const docRef = doc(db, collectionPath, submission.id);
    await setDoc(docRef, sanitizeForFirestore(submission));

    // Update local cache
    const current = loadStoredSubmissions();
    const idx = current.findIndex((s) => s.id === submission.id);
    const updated = idx >= 0
      ? current.map((s) => (s.id === submission.id ? submission : s))
      : [submission, ...current];
    saveStoredSubmissions(updated);

    updateSyncState({ isSyncing: false, lastSyncedAt: new Date(), error: null });
  } catch (err) {
    updateSyncState({ isSyncing: false, error: err instanceof Error ? err.message : String(err) });
    handleFirestoreError(err, OperationType.CREATE, `${collectionPath}/${submission.id}`);
  }
}

/**
 * Delete a Student Submission from Firestore.
 */
export async function deleteSubmissionFromFirebase(submissionId: string): Promise<void> {
  const collectionPath = 'submissions';
  try {
    updateSyncState({ isSyncing: true });
    const docRef = doc(db, collectionPath, submissionId);
    await deleteDoc(docRef);

    // Update local cache
    const current = loadStoredSubmissions();
    saveStoredSubmissions(current.filter((s) => s.id !== submissionId));

    updateSyncState({ isSyncing: false, lastSyncedAt: new Date(), error: null });
  } catch (err) {
    updateSyncState({ isSyncing: false, error: err instanceof Error ? err.message : String(err) });
    handleFirestoreError(err, OperationType.DELETE, `${collectionPath}/${submissionId}`);
  }
}

/**
 * Real-time listener for active Quiz Sessions (teacher start controls & fresh PINs).
 */
export function subscribeQuizSessionsRealtime(
  onUpdate: (sessions: QuizSession[]) => void,
  onError?: (err: unknown) => void
): () => void {
  const collectionPath = 'quiz_sessions';
  const colRef = collection(db, collectionPath);
  const logFirstSnapshot = createFirstSnapshotLogger('quiz_sessions');

  const unsubscribe = onSnapshot(
    colRef,
    (snapshot) => {
      try {
        logFirstSnapshot(snapshot.size);
        const items: QuizSession[] = [];
        snapshot.forEach((docSnap) => {
          items.push(docSnap.data() as QuizSession);
        });
        items.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
        onUpdate(items);
      } catch (err) {
        console.error('[Firebase] Error processing quiz_sessions snapshot:', err);
        onError?.(err);
      }
    },
    (err) => {
      console.error('[Firebase] Quiz_sessions onSnapshot error:', err);
      updateSyncState({ isConnected: false, isSyncing: false, error: err.message });
      onError?.(err);
    }
  );

  return unsubscribe;
}

/**
 * Ambil satu dokumen kuis lengkap. Portal siswa memakai ini supaya cukup membaca
 * dokumen yang dikerjakan, bukan mengunduh seluruh koleksi quizzes (berisi soal &
 * aset base64). Setiap dokumen terhitung 1 read, jadi 1 read vs N read.
 */
export async function loadQuizById(quizId: string): Promise<Quiz | null> {
  try {
    const snapshot = await getDoc(doc(db, 'quizzes', quizId));
    return snapshot.exists() ? stripQuestionTags(snapshot.data() as Quiz).quiz : null;
  } catch (err) {
    console.error('[Firebase] Error loading quiz by id:', err);
    throw err instanceof Error ? err : new Error(String(err));
  }
}

/** Cari kuis lewat kode PIN-nya (fallback bila PIN bukan kode sesi guru). */
export async function findQuizByCode(code: string): Promise<Quiz | null> {
  try {
    const mapping = await getDoc(doc(db, 'quiz_codes', code.trim().toUpperCase()));
    if (!mapping.exists()) return null;
    const quizId = (mapping.data() as { quizId?: string }).quizId;
    if (!quizId) return null;
    return await loadQuizById(quizId);
  } catch (err) {
    console.error('[Firebase] Error looking up quiz by code:', err);
    throw err instanceof Error ? err : new Error(String(err));
  }
}

/**
 * Cari sesi kuis berdasarkan PIN tanpa mengunduh seluruh koleksi.
 * Dipakai portal siswa supaya memasukkan PIN tidak butuh listener global.
 */
export async function findQuizSessionByCode(code: string): Promise<QuizSession | null> {
  const collectionPath = 'quiz_sessions';
  try {
    const snapshot = await getDocs(
      query(collection(db, collectionPath), where('code', '==', code), limit(1))
    );
    if (snapshot.empty) return null;
    return snapshot.docs[0].data() as QuizSession;
  } catch (err) {
    console.error('[Firebase] Error looking up quiz session by code:', err);
    throw err instanceof Error ? err : new Error(String(err));
  }
}

/**
 * Simpan sesi kuis. Error sengaja dilempar ke pemanggil: PIN hanya boleh
 * ditampilkan ke guru kalau sesinya benar-benar tersimpan di server.
 */
export async function saveQuizSessionToFirebase(session: QuizSession): Promise<void> {
  const collectionPath = 'quiz_sessions';
  try {
    const docRef = doc(db, collectionPath, session.id);
    await setDoc(docRef, sanitizeForFirestore(session), { merge: true });
  } catch (err) {
    console.error('[Firebase] Error saving quiz session:', err);
    throw err instanceof Error ? err : new Error(String(err));
  }
}

export async function deleteQuizSessionFromFirebase(sessionId: string): Promise<void> {
  const collectionPath = 'quiz_sessions';
  try {
    const docRef = doc(db, collectionPath, sessionId);
    await deleteDoc(docRef);
  } catch (err) {
    console.error('[Firebase] Error deleting quiz session:', err);
  }
}


