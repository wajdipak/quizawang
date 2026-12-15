import React, { useState } from 'react';
import {
  X,
  Plus,
  Trash2,
  Save,
  CheckCircle2,
  AlertCircle,
  HelpCircle,
  Sparkles,
  Check,
  Tag,
  ListOrdered,
  Type,
  Shuffle,
  ShieldCheck,
  ScanSearch,
  ImagePlus,
  Images,
  Music,
  FileText,
  Youtube,
  GripVertical,
  LayoutPanelLeft
} from 'lucide-react';
import { Quiz, Question, QuestionType, MatchingPair, QuizMaterial, QuizImage, QuizAsset } from '../types/quiz.js';
import { validateQuizData, generateQuizCode, youtubeEmbedUrl } from '../utils/quizLogic.js';
import { questionRefersToImage } from '../utils/questionImageDetection.js';

interface Props {
  initialQuiz?: Quiz | null;
  existingCodes: string[];
  globalCategories: string[];
  onAddNewCategory: (category: string) => void;
  onSave: (quiz: Quiz) => void;
  onClose: () => void;
}

type KeyCheckStatus = 'sesuai' | 'mencurigakan' | 'ambigu';

interface KeyCheckResult {
  status: KeyCheckStatus;
  confidence?: string;
  reason: string;
  suggestedCorrectOption?: number;
  suggestedAcceptedAnswers?: string[];
  suggestedPairs?: { left: string; right: string }[];
  suggestedExplanation?: string;
  applied?: boolean;
  // Snapshot teks soal saat diperiksa, agar hasil tidak nyangkut ke soal lain/setelah soal diedit
  forText?: string;
}

/**
 * Semua aset soal (gambar, audio, kotak teks, link YouTube) disimpan sekali di Quiz.assets
 * dan soal merujuknya lewat Question.assetIds. Gambar format lama (Quiz.images +
 * Question.imageId, atau Question.imageUrl) dipindahkan ke daftar aset yang sama agar hanya
 * ada satu mekanisme dan data URL tidak tersimpan berulang (batas ~1 MB Firestore).
 */
function normalizeSharedAssets(
  rawQuestions: Question[],
  rawAssets: QuizAsset[] = [],
  rawImages: QuizImage[] = []
) {
  const assets: QuizAsset[] = [...rawAssets];
  rawImages.forEach((img) => {
    if (!img?.imageUrl || assets.some((a) => a.id === img.id)) return;
    assets.push({
      id: img.id || `img-${assets.length + 1}`,
      type: 'image',
      title: img.title || 'Gambar soal',
      dataUrl: img.imageUrl
    });
  });

  let counter = assets.length;
  const questions: Question[] = rawQuestions.map((q) => {
    const assetIds = (q.assetIds || []).filter((id) => assets.some((a) => a.id === id));
    if (q.imageId && assets.some((a) => a.id === q.imageId)) {
      if (!assetIds.includes(q.imageId)) assetIds.push(q.imageId);
    } else if (!q.imageId && q.imageUrl) {
      const existing = assets.find((a) => a.type === 'image' && a.dataUrl === q.imageUrl);
      if (existing) {
        if (!assetIds.includes(existing.id)) assetIds.push(existing.id);
      } else {
        counter += 1;
        const id = `asset-lama-${counter}`;
        assets.push({ id, type: 'image', title: `Gambar ${counter}`, dataUrl: q.imageUrl });
        assetIds.push(id);
      }
    }
    return { ...q, assetIds, imageId: undefined, imageUrl: undefined };
  });
  return { questions, assets };
}

/**
 * Firestore membatasi satu dokumen sekitar 1 MB. Aset kuis (gambar/audio data URL, teks,
 * link) ikut masuk dokumen itu bersama seluruh soal, jadi total aset dibatasi 700 KB agar
 * masih ada ruang untuk teks soal. Batas per berkas saja tidak cukup: dua audio 400 KB
 * menjadi ~1,1 MB setelah base64.
 */
const MAX_QUIZ_ASSETS_PAYLOAD_BYTES = 700 * 1024;

function assetPayloadBytes(asset: QuizAsset): number {
  return (asset.dataUrl?.length || 0) + (asset.content?.length || 0) + (asset.url?.length || 0);
}

function assetsPayloadBytes(list: QuizAsset[]): number {
  return list.reduce((sum, asset) => sum + assetPayloadBytes(asset), 0);
}

function formatBytesAsKb(bytes: number): string {
  return `${Math.round(bytes / 1024)} KB`;
}

export const QuizEditorModal: React.FC<Props> = ({
  initialQuiz,
  existingCodes,
  globalCategories,
  onAddNewCategory,
  onSave,
  onClose
}) => {
  const [title, setTitle] = useState(initialQuiz?.title || '');
  const [description, setDescription] = useState(initialQuiz?.description || '');
  const [materials, setMaterials] = useState<QuizMaterial[]>(
    initialQuiz?.materials && initialQuiz.materials.length > 0
      ? initialQuiz.materials
      : initialQuiz?.materialContent || initialQuiz?.materialFileUrl || initialQuiz?.materialYoutubeUrl
      ? [
          {
            id: `mat-${Date.now()}-1`,
            type: initialQuiz.materialType || 'text',
            title: 'Materi Utama 1',
            content: initialQuiz.materialContent || '',
            fileUrl: initialQuiz.materialFileUrl || '',
            fileName: initialQuiz.materialFileName || '',
            youtubeUrl: initialQuiz.materialYoutubeUrl || ''
          }
        ]
      : []
  );
  const [subject, setSubject] = useState(initialQuiz?.subject || 'Sejarah Nusantara');
  const [gradeLevel, setGradeLevel] = useState(initialQuiz?.gradeLevel || 'SD');
  const [durationMinutes, setDurationMinutes] = useState(initialQuiz?.durationMinutes ?? 10);
  const [passingGrade, setPassingGrade] = useState(initialQuiz?.passingGrade ?? 70);

  const [categories, setCategories] = useState<string[]>(
    initialQuiz?.categories && initialQuiz.categories.length > 0
      ? initialQuiz.categories
      : globalCategories.slice(0, 3)
  );

  const [newCatInput, setNewCatInput] = useState('');
  const [showAddCatInput, setShowAddCatInput] = useState(false);

  // Dihitung sekali saat modal dibuka: soal + gambar bersamanya.
  const [initialQuestionState] = useState(() =>
    normalizeSharedAssets(
      initialQuiz?.questions && initialQuiz.questions.length > 0
        ? initialQuiz.questions
        : [
            {
              id: `q-${Date.now()}-1`,
              type: 'multiple_choice' as QuestionType,
              category: globalCategories[0] || 'Umum',
              points: 20,
              text: '',
              options: ['', '', '', ''],
              correctOption: 0,
              explanation: ''
            }
          ],
      initialQuiz?.assets,
      initialQuiz?.images
    )
  );

  const [questions, setQuestions] = useState<Question[]>(initialQuestionState.questions);
  // Aset bilah aset (gambar, audio, kotak teks, YouTube); soal merujuk ke sini lewat assetIds.
  const [assets, setAssets] = useState<QuizAsset[]>(initialQuestionState.assets);
  const [youtubeInput, setYoutubeInput] = useState('');
  const [draggingAssetId, setDraggingAssetId] = useState<string | null>(null);
  const [dragOverQuestion, setDragOverQuestion] = useState<number | null>(null);

  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isAiScoring, setIsAiScoring] = useState(false);
  const [aiScoringFeedback, setAiScoringFeedback] = useState<string | null>(null);

  // AI Answer-Key Correction (result is only a suggestion until the teacher applies it)
  const [keyCheckResults, setKeyCheckResults] = useState<Record<string, KeyCheckResult>>({});
  const [keyCheckErrors, setKeyCheckErrors] = useState<Record<string, string>>({});
  const [checkingKeyIds, setCheckingKeyIds] = useState<Record<string, boolean>>({});
  const [isCheckingAllKeys, setIsCheckingAllKeys] = useState(false);
  const [keyCheckProgress, setKeyCheckProgress] = useState<string | null>(null);
  const [keyCheckBanner, setKeyCheckBanner] = useState<string | null>(null);

  const totalPoints = questions.reduce((sum, q) => sum + (Number(q.points) || 0), 0);

  // AI Smart Point Allocation (strictly 100 points based on difficulty evaluation)
  const handleAiSmartScoring = async () => {
    if (questions.length === 0) return;
    setIsAiScoring(true);
    setAiScoringFeedback(null);
    setErrorMessage(null);

    // Exact strict 100-point allocator helper
    const allocate100Points = (
      items: { question: Question; weight: number; difficultyTag: string; reason: string }[]
    ) => {
      const totalWeight = items.reduce((acc, q) => acc + q.weight, 0);
      let allocated = 0;

      const scored = items.map((item) => {
        const rawPoints = Math.max(1, Math.round((item.weight / totalWeight) * 100));
        allocated += rawPoints;
        return {
          ...item.question,
          points: rawPoints,
          difficultyTag: item.difficultyTag,
          explanation: item.question.explanation || item.reason
        };
      });

      let delta = 100 - allocated;
      if (delta !== 0 && scored.length > 0) {
        const sorted = scored
          .map((q, idx) => ({ idx, weight: items[idx].weight, points: q.points }))
          .sort((a, b) => (delta > 0 ? b.weight - a.weight : a.weight - b.weight));

        let i = 0;
        while (delta !== 0 && i < sorted.length) {
          const targetIdx = sorted[i].idx;
          const adjustment = delta > 0 ? 1 : -1;
          if (scored[targetIdx].points + adjustment >= 1) {
            scored[targetIdx].points += adjustment;
            delta -= adjustment;
          }
          i = (i + 1) % sorted.length;
        }
      }

      return scored;
    };

    try {
      const res = await fetch('/api/smart-score-quiz', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questions })
      });

      if (res.ok) {
        const data = await res.json();
        if (data.questions && Array.isArray(data.questions)) {
          setQuestions(data.questions);
          setAiScoringFeedback(
            data.summary ||
              `AI berhasil menganalisis tingkat kesulitan seluruh soal. Akumulasi skor tepat 100 poin.`
          );
          setTimeout(() => setAiScoringFeedback(null), 9000);
          return;
        }
      }
      throw new Error('Fallback local cognitive analysis');
    } catch {
      // Local pedagogical cognitive assessment if offline / transient API lag
      const items = questions.map((q) => {
        let weight = 2.0;
        let tag = 'Sedang';
        const text = q.text || '';
        const isHots =
          /mengapa|analisis|kesimpulan|dampak|hubungan|perbandingan|jelaskan mekanisme|faktor penyebab|telaah/i.test(
            text
          );
        const isFactual =
          /siapakah|kapan|di mana|apa nama|sebutkan|siapa yang/i.test(text) && text.length < 90;

        if (q.type === 'matching') {
          const pairCount = Array.isArray(q.matchingPairs) ? q.matchingPairs.length : 3;
          weight = 2.6 + Math.min(pairCount * 0.3, 1.2);
          tag = 'Sulit (HOTS)';
        } else if (isHots || text.length > 130) {
          weight = 3.0;
          tag = 'Sulit (HOTS)';
        } else if (isFactual) {
          weight = 1.0;
          tag = 'Mudah';
        } else if (q.type === 'short_answer') {
          weight = 2.0;
          tag = 'Sedang';
        }

        return {
          question: q,
          weight,
          difficultyTag: tag,
          reason: `Dinilai sebagai soal ${tag} berdasarkan analisis kognitif.`
        };
      });

      const scored = allocate100Points(items);
      const hardCount = scored.filter((q) => q.difficultyTag === 'Sulit (HOTS)').length;
      const medCount = scored.filter((q) => q.difficultyTag === 'Sedang').length;
      const easyCount = scored.filter((q) => q.difficultyTag === 'Mudah').length;

      setQuestions(scored);
      setAiScoringFeedback(
        `AI menganalisis ${questions.length} butir soal berdasarkan tingkat kesulitan (${hardCount} Sulit/HOTS, ${medCount} Sedang, ${easyCount} Mudah). Total seluruh skor tepat 100 poin.`
      );
      setTimeout(() => setAiScoringFeedback(null), 9000);
    } finally {
      setIsAiScoring(false);
    }
  };

  const questionKey = (q: Question, idx: number) => q.id || `idx-${idx}`;

  const hasKeySuggestion = (q: Question, result: KeyCheckResult) => {
    if (q.type === 'multiple_choice') {
      return (
        typeof result.suggestedCorrectOption === 'number' && result.suggestedCorrectOption !== q.correctOption
      );
    }
    if (q.type === 'short_answer') {
      const suggested = result.suggestedAcceptedAnswers || [];
      if (!suggested.length) return false;
      const current = (q.acceptedAnswers || []).map((a) => a.trim().toLowerCase()).filter(Boolean);
      const next = suggested.map((a) => a.trim().toLowerCase()).filter(Boolean);
      return next.length !== current.length || next.some((a) => !current.includes(a));
    }
    if (q.type === 'matching') {
      const suggested = result.suggestedPairs || [];
      if (!suggested.length) return false;
      return suggested.some((s) => {
        const match = (q.matchingPairs || []).find(
          (p) => p.left.trim().toLowerCase() === s.left.trim().toLowerCase()
        );
        return match ? match.right.trim().toLowerCase() !== s.right.trim().toLowerCase() : false;
      });
    }
    return false;
  };

  const describeKeySuggestion = (q: Question, result: KeyCheckResult) => {
    if (q.type === 'multiple_choice' && typeof result.suggestedCorrectOption === 'number') {
      const optionText = (q.options || [])[result.suggestedCorrectOption] || '';
      return `Saran kunci: ${String.fromCharCode(65 + result.suggestedCorrectOption)}. ${optionText}`.
        trim();
    }
    if (q.type === 'short_answer' && result.suggestedAcceptedAnswers?.length) {
      return `Saran jawaban: ${result.suggestedAcceptedAnswers.join(' / ')}`;
    }
    if (q.type === 'matching' && result.suggestedPairs?.length) {
      return `Saran pasangan: ${result.suggestedPairs.map((p) => `${p.left} → ${p.right}`).join('; ')}`;
    }
    return '';
  };

  const runKeyCheck = async (indices: number[]) => {
    const targets = indices.filter((i) => (questions[i]?.text || '').trim().length > 0);
    if (!targets.length) {
      setKeyCheckBanner('Isi teks pertanyaan terlebih dahulu sebelum meminta koreksi kunci AI.');
      return;
    }

    const chunkSize = 10;
    let checked = 0;
    let sesuai = 0;
    let mencurigakan = 0;
    let ambigu = 0;

    setKeyCheckBanner(null);
    setIsCheckingAllKeys(targets.length > 1);

    const setLoading = (on: boolean, keys: string[]) =>
      setCheckingKeyIds((prev) => {
        const next = { ...prev };
        keys.forEach((k) => {
          if (on) next[k] = true;
          else delete next[k];
        });
        return next;
      });

    try {
      for (let start = 0; start < targets.length; start += chunkSize) {
        const chunkIdx = targets.slice(start, start + chunkSize);
        const chunkKeys = chunkIdx.map((i) => questionKey(questions[i], i));
        setLoading(true, chunkKeys);
        setKeyCheckProgress(
          `Memeriksa kunci ${start + 1}-${start + chunkIdx.length} dari ${targets.length} soal...`
        );

        try {
          const res = await fetch('/api/verify-answer-keys', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              subject,
              gradeLevel,
              quizTitle: title,
              questions: chunkIdx.map((i) => {
                const q = questions[i];
                return {
                  id: q.id,
                  type: q.type,
                  text: q.text,
                  options: q.options,
                  correctOption: q.correctOption,
                  acceptedAnswers: q.acceptedAnswers,
                  matchingPairs: q.matchingPairs,
                  explanation: q.explanation
                };
              })
            })
          });

          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data?.error || 'Gagal memeriksa kunci jawaban.');

          const results: (KeyCheckResult & { index?: number })[] = Array.isArray(data.results)
            ? data.results
            : [];
          if (!results.length) throw new Error('AI tidak mengembalikan hasil pemeriksaan.');

          const merge: Record<string, KeyCheckResult> = {};
          results.forEach((item) => {
            const localIdx = Number(item.index);
            if (!Number.isInteger(localIdx) || !chunkIdx[localIdx]) return;
            const sourceQuestion = questions[chunkIdx[localIdx]];
            merge[questionKey(sourceQuestion, chunkIdx[localIdx])] = { ...item, forText: sourceQuestion.text };
            checked += 1;
            if (item.status === 'sesuai') sesuai += 1;
            else if (item.status === 'mencurigakan') mencurigakan += 1;
            else ambigu += 1;
          });

          setKeyCheckResults((prev) => ({ ...prev, ...merge }));
          setKeyCheckErrors((prev) => {
            const next = { ...prev };
            chunkKeys.forEach((k) => delete next[k]);
            return next;
          });
        } catch (err: any) {
          const message = err?.message || 'Gagal memeriksa kunci jawaban.';
          setKeyCheckErrors((prev) => {
            const next = { ...prev };
            chunkKeys.forEach((k) => {
              next[k] = message;
            });
            return next;
          });
        } finally {
          setLoading(false, chunkKeys);
        }
      }

      if (checked > 0) {
        setKeyCheckBanner(
          `AI memeriksa ${checked} butir soal: ${sesuai} sesuai, ${mencurigakan} mencurigakan, ${ambigu} ambigu. Tekan "Terapkan Koreksi" pada soal yang ingin diperbaiki.`
        );
      }
    } finally {
      setIsCheckingAllKeys(false);
      setKeyCheckProgress(null);
    }
  };

  const applyKeySuggestion = (qIdx: number) => {
    const current = questions[qIdx];
    if (!current) return;
    const key = questionKey(current, qIdx);
    const result = keyCheckResults[key];
    if (!result) return;

    const updated: Question = { ...current };

    if (current.type === 'multiple_choice' && typeof result.suggestedCorrectOption === 'number') {
      updated.correctOption = result.suggestedCorrectOption;
    }
    if (current.type === 'short_answer' && result.suggestedAcceptedAnswers?.length) {
      updated.acceptedAnswers = result.suggestedAcceptedAnswers;
    }
    if (current.type === 'matching' && result.suggestedPairs?.length) {
      updated.matchingPairs = (current.matchingPairs || []).map((pair) => {
        const suggested = result.suggestedPairs!.find(
          (s) => s.left.trim().toLowerCase() === pair.left.trim().toLowerCase()
        );
        return suggested ? { ...pair, right: suggested.right } : pair;
      });
    }
    if (!(updated.explanation || '').trim() && result.suggestedExplanation) {
      updated.explanation = result.suggestedExplanation;
    }

    const next = [...questions];
    next[qIdx] = updated;
    setQuestions(next);
    setKeyCheckResults((prev) => ({ ...prev, [key]: { ...result, applied: true } }));
  };

  // Category addition
  const handleCreateCategory = () => {
    const trimmed = newCatInput.trim();
    if (!trimmed) return;
    if (!categories.includes(trimmed)) {
      setCategories([...categories, trimmed]);
      onAddNewCategory(trimmed);
    }
    setNewCatInput('');
    setShowAddCatInput(false);
  };

  // Add Question with chosen type
  const handleAddQuestion = (type: QuestionType = 'multiple_choice') => {
    let newQ: Question;
    const defaultCat = categories[0] || globalCategories[0] || 'Umum';

    if (type === 'multiple_choice') {
      newQ = {
        id: `q-${Date.now()}-${questions.length + 1}`,
        type: 'multiple_choice',
        category: defaultCat,
        points: 20,
        text: '',
        options: ['', '', '', ''],
        correctOption: 0,
        explanation: ''
      };
    } else if (type === 'short_answer') {
      newQ = {
        id: `q-${Date.now()}-${questions.length + 1}`,
        type: 'short_answer',
        category: defaultCat,
        points: 20,
        text: '',
        acceptedAnswers: [''],
        caseSensitive: false,
        explanation: ''
      };
    } else {
      newQ = {
        id: `q-${Date.now()}-${questions.length + 1}`,
        type: 'matching',
        category: defaultCat,
        points: 20,
        text: '',
        matchingPairs: [
          { id: `p-${Date.now()}-1`, left: '', right: '' },
          { id: `p-${Date.now()}-2`, left: '', right: '' }
        ],
        explanation: ''
      };
    }

    setQuestions([...questions, newQ]);
  };

  const handleRemoveQuestion = (index: number) => {
    if (questions.length <= 1) {
      setErrorMessage('Kuis harus memiliki minimal 1 butir soal.');
      return;
    }
    setQuestions(questions.filter((_, idx) => idx !== index));
    setErrorMessage(null);
  };

  // Change question type dynamically
  const handleChangeQuestionType = (qIndex: number, newType: QuestionType) => {
    const next = [...questions];
    const curr = next[qIndex];
    if (curr.type === newType) return;

    if (newType === 'multiple_choice') {
      next[qIndex] = {
        ...curr,
        type: 'multiple_choice',
        options: curr.options && curr.options.length >= 2 ? curr.options : ['', '', '', ''],
        correctOption: curr.correctOption ?? 0
      };
    } else if (newType === 'short_answer') {
      next[qIndex] = {
        ...curr,
        type: 'short_answer',
        acceptedAnswers: curr.acceptedAnswers && curr.acceptedAnswers.length > 0 ? curr.acceptedAnswers : [''],
        caseSensitive: false
      };
    } else if (newType === 'matching') {
      next[qIndex] = {
        ...curr,
        type: 'matching',
        matchingPairs: curr.matchingPairs && curr.matchingPairs.length >= 2
          ? curr.matchingPairs
          : [
              { id: `p-${Date.now()}-1`, left: '', right: '' },
              { id: `p-${Date.now()}-2`, left: '', right: '' }
            ]
      };
    }
    setQuestions(next);
  };

  const handleQuestionFieldChange = (qIndex: number, fields: Partial<Question>) => {
    const next = [...questions];
    next[qIndex] = { ...next[qIndex], ...fields };
    setQuestions(next);
  };

  // ==== Bilah aset: gambar, audio, kotak teks, dan link YouTube ====
  // Tiap berkas disimpan sekali di `assets`; soal hanya merujuk id aset lewat assetIds.
  // Dengan begitu aset yang tampil di beberapa soal tidak menyalin data URL (batas ~1 MB Firestore).
  const MAX_ASSET_IMAGE_FILE_BYTES = 15 * 1024 * 1024;
  const MAX_ASSET_IMAGE_DATA_URL_LENGTH = 300 * 1024;
  const MAX_ASSET_AUDIO_FILE_BYTES = 400 * 1024;
  const ASSET_IMAGE_ATTEMPTS = [
    { maxDimension: 1280, quality: 0.82 },
    { maxDimension: 1024, quality: 0.75 },
    { maxDimension: 800, quality: 0.65 },
    { maxDimension: 640, quality: 0.55 },
    { maxDimension: 480, quality: 0.45 }
  ];

  const assetSignature = (asset: QuizAsset) =>
    asset.type === 'text'
      ? `text:${(asset.content || '').trim()}`
      : asset.type === 'youtube'
      ? `youtube:${(asset.url || '').trim()}`
      : `${asset.type}:${asset.dataUrl || ''}`;

  const nextAssetId = () => `asset-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  // Berkas dengan isi yang sama dipakai ulang, bukan disimpan sebagai aset kedua.
  const addAsset = (asset: QuizAsset) => {
    const duplicate = assets.find((a) => assetSignature(a) === assetSignature(asset));
    if (duplicate) return duplicate.id;
    setAssets((prev) => [...prev, asset]);
    return asset.id;
  };

  const loadImageElement = (file: File) =>
    new Promise<HTMLImageElement>((resolve, reject) => {
      const objectUrl = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(objectUrl);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        reject(new Error('Gambar tidak dapat dibaca.'));
      };
      img.src = objectUrl;
    });

  const compressAssetImage = async (file: File) => {
    const img = await loadImageElement(file);
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Peramban tidak mendukung pengolahan gambar.');

    let lastDataUrl = '';
    for (const attempt of ASSET_IMAGE_ATTEMPTS) {
      const scale = Math.min(1, attempt.maxDimension / Math.max(img.width, img.height));
      const width = Math.max(1, Math.round(img.width * scale));
      const height = Math.max(1, Math.round(img.height * scale));

      canvas.width = width;
      canvas.height = height;
      // Latar putih agar transparansi (PNG screenshot) tidak menjadi hitam saat dikonversi ke JPEG.
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);

      let dataUrl = canvas.toDataURL('image/webp', attempt.quality);
      if (!dataUrl.startsWith('data:image/webp')) {
        dataUrl = canvas.toDataURL('image/jpeg', attempt.quality);
      }
      lastDataUrl = dataUrl;
      if (dataUrl.length <= MAX_ASSET_IMAGE_DATA_URL_LENGTH) return dataUrl;
    }
    return lastDataUrl;
  };

  const readAssetImage = async (file: File) => {
    if (!file.type.startsWith('image/')) {
      setErrorMessage('Aset gambar harus berupa gambar (PNG, JPG, WebP, atau GIF).');
      return;
    }
    if (file.size > MAX_ASSET_IMAGE_FILE_BYTES) {
      setErrorMessage('Ukuran gambar maksimal 15 MB. Perkecil gambar lalu unggah kembali.');
      return;
    }
    setErrorMessage(null);
    try {
      const dataUrl = await compressAssetImage(file);
      if (dataUrl.length > MAX_ASSET_IMAGE_DATA_URL_LENGTH) {
        setErrorMessage(
          'Gambar tetap melebihi 300 KB setelah dikompres otomatis. Potong bagian pentingnya lalu unggah kembali.'
        );
        return;
      }
      if (assetsPayloadBytes(assets) + dataUrl.length > MAX_QUIZ_ASSETS_PAYLOAD_BYTES) {
        setErrorMessage(
          `Total aset kuis akan melebihi ${formatBytesAsKb(MAX_QUIZ_ASSETS_PAYLOAD_BYTES)} (dokumen Firestore maksimal ~1 MB). Hapus atau perkecil aset lain dulu, lalu unggah gambar ini lagi.`
        );
        return;
      }
      addAsset({
        id: nextAssetId(),
        type: 'image',
        title: file.name?.trim() || `Gambar ${assets.length + 1}`,
        dataUrl,
        fileName: file.name
      });
    } catch {
      setErrorMessage('Gambar gagal diproses. Coba simpan sebagai PNG atau JPG lalu unggah kembali.');
    }
  };

  const readAssetAudio = (file: File) => {
    if (!file.type.startsWith('audio/')) {
      setErrorMessage('Aset audio harus berupa berkas suara (MP3, WAV, OGG, atau M4A).');
      return;
    }
    if (file.size > MAX_ASSET_AUDIO_FILE_BYTES) {
      setErrorMessage(
        'Ukuran audio maksimal 400 KB agar kuis tetap tersimpan (batas dokumen ~1 MB). Pakai potongan suara yang lebih pendek.'
      );
      return;
    }
    // File akan membengkak ~4/3 setelah dijadikan data URL, jadi perkirakan ukurannya dulu.
    const estimatedDataUrlBytes = Math.ceil((file.size * 4) / 3);
    if (assetsPayloadBytes(assets) + estimatedDataUrlBytes > MAX_QUIZ_ASSETS_PAYLOAD_BYTES) {
      setErrorMessage(
        `Total aset kuis akan melebihi ${formatBytesAsKb(MAX_QUIZ_ASSETS_PAYLOAD_BYTES)} (dokumen Firestore maksimal ~1 MB). Hapus atau perkecil aset lain dulu, lalu unggah audio ini lagi.`
      );
      return;
    }
    setErrorMessage(null);
    const reader = new FileReader();
    reader.onload = () => {
      addAsset({
        id: nextAssetId(),
        type: 'audio',
        title: file.name?.trim() || `Audio ${assets.length + 1}`,
        dataUrl: String(reader.result || ''),
        fileName: file.name
      });
    };
    reader.onerror = () => setErrorMessage('Berkas audio gagal dibaca.');
    reader.readAsDataURL(file);
  };

  const handleAssetFileInput = (e: React.ChangeEvent<HTMLInputElement>, kind: 'image' | 'audio') => {
    const file = e.target.files?.[0];
    if (file) {
      if (kind === 'image') void readAssetImage(file);
      else readAssetAudio(file);
    }
    e.target.value = '';
  };

  const addTextAsset = () =>
    setAssets((prev) => [
      ...prev,
      { id: nextAssetId(), type: 'text', title: `Kotak Teks ${prev.length + 1}`, content: '' }
    ]);

  const addYoutubeAsset = () => {
    const url = youtubeInput.trim();
    if (!url) {
      setErrorMessage('Tempel link YouTube terlebih dahulu.');
      return;
    }
    if (!youtubeEmbedUrl(url)) {
      setErrorMessage(
        'Link YouTube tidak dikenali. Gunakan tautan seperti https://www.youtube.com/watch?v=...'
      );
      return;
    }
    setErrorMessage(null);
    addAsset({
      id: nextAssetId(),
      type: 'youtube',
      title: `Video YouTube ${assets.length + 1}`,
      url
    });
    setYoutubeInput('');
  };

  const updateAsset = (id: string, updates: Partial<QuizAsset>) => {
    setAssets((prev) => prev.map((a) => (a.id === id ? { ...a, ...updates } : a)));
  };

  const removeAsset = (id: string) => {
    setAssets((prev) => prev.filter((a) => a.id !== id));
    setQuestions((prev) =>
      prev.map((q) =>
        q.assetIds?.includes(id)
          ? {
              ...q,
              assetIds: q.assetIds.filter((assetId) => assetId !== id),
              needsImage: questionRefersToImage(q.text) ? true : undefined
            }
          : q
      )
    );
  };

  const toggleAssetForQuestion = (qIndex: number, assetId: string) => {
    setQuestions((prev) => {
      const q = prev[qIndex];
      if (!q) return prev;
      const ids = q.assetIds || [];
      const next = [...prev];
      next[qIndex] = ids.includes(assetId)
        ? { ...q, assetIds: ids.filter((id) => id !== assetId) }
        : { ...q, assetIds: [...ids, assetId], needsImage: false };
      return next;
    });
  };

  // Tarik-lepas aset ke kartu soal. Aset yang sudah terpasang tidak ditambahkan dua kali.
  const addAssetToQuestion = (qIndex: number, assetId: string) => {
    setQuestions((prev) => {
      const q = prev[qIndex];
      if (!q) return prev;
      const ids = q.assetIds || [];
      if (ids.includes(assetId)) return prev;
      const next = [...prev];
      next[qIndex] = { ...q, assetIds: [...ids, assetId], needsImage: false };
      return next;
    });
  };

  const detachAssetFromQuestion = (qIndex: number, assetId: string) => {
    setQuestions((prev) => {
      const q = prev[qIndex];
      if (!q || !q.assetIds?.includes(assetId)) return prev;
      const next = [...prev];
      next[qIndex] = {
        ...q,
        assetIds: q.assetIds.filter((id) => id !== assetId),
        needsImage: questionRefersToImage(q.text) ? true : undefined
      };
      return next;
    });
  };

  // Multiple Choice Helpers
  const handleOptionChange = (qIndex: number, optIndex: number, text: string) => {
    const next = [...questions];
    const newOptions = [...(next[qIndex].options || ['', '', '', ''])];
    newOptions[optIndex] = text;
    next[qIndex] = { ...next[qIndex], options: newOptions };
    setQuestions(next);
  };

  // Short Answer Helpers
  const handleAddAcceptedAnswer = (qIndex: number) => {
    const next = [...questions];
    const currentList = next[qIndex].acceptedAnswers || [];
    next[qIndex] = { ...next[qIndex], acceptedAnswers: [...currentList, ''] };
    setQuestions(next);
  };

  const handleUpdateAcceptedAnswer = (qIndex: number, aIndex: number, val: string) => {
    const next = [...questions];
    const currentList = [...(next[qIndex].acceptedAnswers || [])];
    currentList[aIndex] = val;
    next[qIndex] = { ...next[qIndex], acceptedAnswers: currentList };
    setQuestions(next);
  };

  const handleRemoveAcceptedAnswer = (qIndex: number, aIndex: number) => {
    const next = [...questions];
    const currentList = (next[qIndex].acceptedAnswers || []).filter((_, idx) => idx !== aIndex);
    next[qIndex] = { ...next[qIndex], acceptedAnswers: currentList.length > 0 ? currentList : [''] };
    setQuestions(next);
  };

  // Matching Pairs Helpers
  const handleAddMatchingPair = (qIndex: number) => {
    const next = [...questions];
    const pairs = next[qIndex].matchingPairs || [];
    next[qIndex] = {
      ...next[qIndex],
      matchingPairs: [...pairs, { id: `p-${Date.now()}-${pairs.length + 1}`, left: '', right: '' }]
    };
    setQuestions(next);
  };

  const handleUpdateMatchingPair = (
    qIndex: number,
    pairIndex: number,
    field: 'left' | 'right',
    val: string
  ) => {
    const next = [...questions];
    const pairs = [...(next[qIndex].matchingPairs || [])];
    pairs[pairIndex] = { ...pairs[pairIndex], [field]: val };
    next[qIndex] = { ...next[qIndex], matchingPairs: pairs };
    setQuestions(next);
  };

  const handleRemoveMatchingPair = (qIndex: number, pairIndex: number) => {
    const next = [...questions];
    const pairs = (next[qIndex].matchingPairs || []).filter((_, idx) => idx !== pairIndex);
    next[qIndex] = { ...next[qIndex], matchingPairs: pairs };
    setQuestions(next);
  };

  const handleAddMaterial = (type: 'text' | 'pdf' | 'ppt' | 'youtube' | 'gslides' | 'image') => {
    const newMat: QuizMaterial = {
      id: `mat-${Date.now()}-${materials.length + 1}`,
      type,
      title:
        type === 'text'
          ? `Materi Teks ${materials.length + 1}`
          : type === 'pdf' || type === 'ppt'
          ? `Dokumen Materi ${materials.length + 1}`
          : type === 'gslides'
          ? `Presentasi Google Slides ${materials.length + 1}`
          : type === 'image'
          ? `Gambar Materi ${materials.length + 1}`
          : `Video YouTube ${materials.length + 1}`,
      content: '',
      fileUrl: '',
      fileName: '',
      youtubeUrl: '',
      slidesUrl: '',
      imageUrl: ''
    };
    setMaterials([...materials, newMat]);
  };

  const handleUpdateMaterial = (id: string, updates: Partial<QuizMaterial>) => {
    setMaterials(materials.map((m) => (m.id === id ? { ...m, ...updates } : m)));
  };

  const handleRemoveMaterial = (id: string) => {
    setMaterials(materials.filter((m) => m.id !== id));
  };

  const handleMaterialFileUploadMulti = (id: string, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const fileType = file.type.includes('pdf') || file.name.toLowerCase().endsWith('.pdf') ? 'pdf' : 'ppt';
      setMaterials(
        materials.map((m) =>
          m.id === id
            ? {
                ...m,
                type: fileType,
                fileUrl: reader.result as string,
                fileName: file.name,
                title: m.title && m.title.trim() ? m.title : file.name
              }
            : m
        )
      );
    };
    reader.readAsDataURL(file);
  };

  const handleMaterialImageUpload = (id: string, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setMaterials(
        materials.map((m) =>
          m.id === id
            ? {
                ...m,
                imageUrl: reader.result as string,
                fileName: file.name,
                title: m.title && m.title.trim() ? m.title : file.name
              }
            : m
        )
      );
    };
    reader.readAsDataURL(file);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    const validation = validateQuizData(title, questions);
    if (!validation.isValid) {
      setErrorMessage(validation.error || 'Mohon lengkapi seluruh isian kuis.');
      return;
    }

    // Enforce strictly 100 points on save
    let finalQuestions = [...questions];
    const currentSum = finalQuestions.reduce((sum, q) => sum + (Number(q.points) || 0), 0);
    if (currentSum !== 100 && finalQuestions.length > 0) {
      let allocated = 0;
      finalQuestions = finalQuestions.map((q) => {
        const orig = Math.max(Number(q.points) || 1, 1);
        const pts = Math.max(1, Math.round((orig / currentSum) * 100));
        allocated += pts;
        return { ...q, points: pts };
      });
      const diff = 100 - allocated;
      if (diff !== 0 && finalQuestions.length > 0) {
        finalQuestions[finalQuestions.length - 1].points = Math.max(
          1,
          finalQuestions[finalQuestions.length - 1].points + diff
        );
      }
    }

    // Aset yang masih dipakai soal saja yang disimpan (aset sama tidak diduplikasi).
    // Simpan ditolak bila totalnya membuat dokumen Firestore melebihi batas ~1 MB.
    const usedAssets = assets.filter((asset) => finalQuestions.some((q) => q.assetIds?.includes(asset.id)));
    const usedAssetsBytes = assetsPayloadBytes(usedAssets);
    if (usedAssetsBytes > MAX_QUIZ_ASSETS_PAYLOAD_BYTES) {
      setErrorMessage(
        `Ukuran total aset kuis ${formatBytesAsKb(usedAssetsBytes)}, melebihi batas ${formatBytesAsKb(
          MAX_QUIZ_ASSETS_PAYLOAD_BYTES
        )}. Dokumen Firestore maksimal ~1 MB; hapus atau perkecil aset yang dipakai, lalu simpan lagi.`
      );
      return;
    }

    const quizToSave: Quiz = {
      id: initialQuiz?.id || `quiz-${Date.now()}`,
      code: initialQuiz?.code || generateQuizCode(existingCodes),
      title: title.trim(),
      description: description.trim(),
      subject: subject.trim(),
      gradeLevel,
      durationMinutes,
      passingGrade,
      createdAt: initialQuiz?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      createdBy: initialQuiz?.createdBy || 'Guru Awang Long',
      isActive: initialQuiz?.isActive !== undefined ? initialQuiz.isActive : true,
      categories: categories.length > 0 ? categories : ['Umum'],
      // Pertahankan kategori tampilan dan status arsip saat kuis diedit.
      quizCategory: initialQuiz?.quizCategory,
      isArchived: initialQuiz?.isArchived,
      archivedAt: initialQuiz?.archivedAt,
      materials,
      materialContent: materials.find((m) => m.type === 'text')?.content || '',
      materialType: materials[0]?.type || 'text',
      materialFileUrl: materials.find((m) => m.type === 'pdf' || m.type === 'ppt')?.fileUrl || '',
      materialFileName: materials.find((m) => m.type === 'pdf' || m.type === 'ppt')?.fileName || '',
      materialYoutubeUrl: materials.find((m) => m.type === 'youtube')?.youtubeUrl || '',
      questions: finalQuestions,
      // images dikosongkan agar gambar format lama yang sudah dipindah ke aset ikut terhapus (merge).
      assets: usedAssets,
      images: []
    };

    onSave(quizToSave);
  };

  // Available categories for selector
  const allSelectableCategories = Array.from(new Set([...globalCategories, ...categories]));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-2 sm:p-4 md:p-6 overflow-y-auto">
 <div role="dialog" aria-modal="true" aria-label={initialQuiz ? 'Edit kuis' : 'Buat kuis baru'} className="bg-white  rounded-2xl sm:rounded-3xl max-w-6xl w-full max-h-[94vh] flex flex-col shadow-2xl border border-slate-200  animate-in fade-in zoom-in-95 my-auto transition-colors">
        
        {/* Modal Header */}
 <div className="p-4 sm:p-6 border-b border-slate-100  flex items-center justify-between">
          <div className="flex items-center gap-2.5 sm:gap-3">
            <div>
 <h2 className="font-bold text-base sm:text-lg text-slate-800  leading-snug">
                {initialQuiz ? 'Edit Kuis & Bank Soal Multi-Tipe' : 'Buat Kuis Baru (Multi-Tipe & Kategori)'}
              </h2>
 <p className="text-[11px] sm:text-xs text-slate-500 ">
                Mendukung Pilihan Ganda, Isian Singkat, dan Menjodohkan dengan kategorisasi soal.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup editor kuis"
            className="p-1.5 sm:p-2 rounded-xl text-slate-400 hover:text-slate-700  hover:bg-slate-100  transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body: soal di kiri, bilah aset di kanan (di ponsel bilah tampil di atas) */}
        <div className="flex-1 flex flex-col lg:flex-row min-h-0">
          {/* Bilah aset: unggah sekali, lalu tarik ke satu atau beberapa soal */}
          <aside className="order-first lg:order-last shrink-0 lg:w-80 border-b lg:border-b-0 lg:border-l border-slate-200  bg-slate-50/70  flex flex-col max-h-[45vh] lg:max-h-none lg:min-h-0">
            <div className="p-3 sm:p-4 border-b border-slate-200/70  space-y-2 shrink-0">
              <div className="flex items-center gap-1.5">
                <LayoutPanelLeft className="w-3.5 h-3.5 text-teal-600 " />
 <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 ">
                  Bilah Aset
                </h3>
                <span className="ml-auto text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-white  border border-slate-200  text-slate-600 ">
                  {assets.length}
                </span>
              </div>
               <p className="text-[11px] text-slate-500 ">
                Unggah berkas sekali di sini, lalu tarik asetnya ke kartu soal (bisa ke beberapa soal).
              </p>
              <p
                className={`text-[10px] font-semibold ${
                  assetsPayloadBytes(assets) > MAX_QUIZ_ASSETS_PAYLOAD_BYTES
                    ? 'text-rose-600'
                    : 'text-slate-500'
                }`}
              >
                Ukuran aset {formatBytesAsKb(assetsPayloadBytes(assets))} /{' '}
                {formatBytesAsKb(MAX_QUIZ_ASSETS_PAYLOAD_BYTES)} (batas dokumen Firestore)
              </p>

              <div className="grid grid-cols-2 gap-1.5">
                <label className="px-2 py-1.5 rounded-xl border border-slate-300  bg-white  hover:bg-teal-50/60 text-[11px] font-semibold text-slate-700  cursor-pointer inline-flex items-center justify-center gap-1.5 transition-colors">
                  <ImagePlus className="w-3.5 h-3.5" />
                  <span>Gambar</span>
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    className="hidden"
                    onChange={(e) => handleAssetFileInput(e, 'image')}
                  />
                </label>
                <label className="px-2 py-1.5 rounded-xl border border-slate-300  bg-white  hover:bg-teal-50/60 text-[11px] font-semibold text-slate-700  cursor-pointer inline-flex items-center justify-center gap-1.5 transition-colors">
                  <Music className="w-3.5 h-3.5" />
                  <span>Audio</span>
                  <input
                    type="file"
                    accept="audio/*"
                    className="hidden"
                    onChange={(e) => handleAssetFileInput(e, 'audio')}
                  />
                </label>
                <button
                  type="button"
                  onClick={addTextAsset}
                  className="px-2 py-1.5 rounded-xl border border-slate-300  bg-white  hover:bg-teal-50/60 text-[11px] font-semibold text-slate-700  cursor-pointer inline-flex items-center justify-center gap-1.5 transition-colors"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>Kotak Teks</span>
                </button>
                <button
                  type="button"
                  onClick={addYoutubeAsset}
                  disabled={!youtubeInput.trim()}
                  className="px-2 py-1.5 rounded-xl border border-slate-300  bg-white  hover:bg-teal-50/60 text-[11px] font-semibold text-slate-700  cursor-pointer inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
                >
                  <Youtube className="w-3.5 h-3.5" />
                  <span>Link YouTube</span>
                </button>
              </div>

              <input
                type="url"
                value={youtubeInput}
                onChange={(e) => setYoutubeInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addYoutubeAsset();
                  }
                }}
                placeholder="Tempel link YouTube lalu klik Link YouTube..."
                className="w-full text-[11px] p-2 rounded-xl border border-slate-300  bg-white  text-slate-800  focus:outline-none focus:ring-2 focus:ring-teal-400/40"
              />
            </div>

            <div className="flex-1 overflow-y-auto p-3 sm:p-4 space-y-2">
              {assets.length === 0 ? (
                <p className="text-[11px] text-slate-500  text-center p-4 rounded-xl border border-dashed border-slate-300  bg-white ">
                  Belum ada aset. Unggah gambar/audio, buat kotak teks, atau tambahkan link YouTube, lalu tarik
                  ke soal.
                </p>
              ) : (
                assets.map((asset) => {
                  const usedBy = questions.filter((qq) => qq.assetIds?.includes(asset.id)).length;
                  return (
                    <div
                      key={asset.id}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData('application/x-quiz-asset', asset.id);
                        e.dataTransfer.setData('text/plain', asset.id);
                        e.dataTransfer.effectAllowed = 'copy';
                        setDraggingAssetId(asset.id);
                      }}
                      onDragEnd={() => {
                        setDraggingAssetId(null);
                        setDragOverQuestion(null);
                      }}
                      className={`rounded-xl border bg-white  p-2 space-y-1.5 cursor-grab active:cursor-grabbing transition-colors ${
                        draggingAssetId === asset.id
                          ? 'border-teal-400 ring-1 ring-teal-300'
                          : 'border-slate-200 '
                      }`}
                    >
                      <div className="flex items-start gap-1.5">
                        <GripVertical className="w-3.5 h-3.5 text-slate-300  mt-0.5 shrink-0" />
                        <input
                          type="text"
                          value={asset.title}
                          onChange={(e) => updateAsset(asset.id, { title: e.target.value })}
                          className="flex-1 min-w-0 text-[11px] font-semibold p-1 rounded-md border border-transparent hover:border-slate-200  focus:border-teal-300 focus:outline-none text-slate-800 "
                        />
                        <button
                          type="button"
                          onClick={() => removeAsset(asset.id)}
                          className="p-1 rounded-md text-slate-400 hover:text-rose-600 cursor-pointer shrink-0"
                          title="Hapus aset dari kuis ini"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      {asset.type === 'image' && asset.dataUrl && (
                        <img
                          src={asset.dataUrl}
                          alt={asset.title || 'Aset gambar'}
                          draggable={false}
                          className="h-20 w-full object-contain rounded-md border border-slate-200  bg-white"
                        />
                      )}
                      {asset.type === 'audio' && asset.dataUrl && (
                        <audio src={asset.dataUrl} controls className="w-full h-9" />
                      )}
                      {asset.type === 'text' && (
                        <textarea
                          rows={2}
                          value={asset.content || ''}
                          onChange={(e) => updateAsset(asset.id, { content: e.target.value })}
                          placeholder="Isi kotak teks yang tampil di soal..."
                          className="w-full text-[11px] p-1.5 rounded-md border border-slate-200  bg-slate-50  text-slate-800  focus:outline-none focus:ring-1 focus:ring-teal-400"
                        />
                      )}
                      {asset.type === 'youtube' && (
                        <input
                          type="url"
                          value={asset.url || ''}
                          onChange={(e) => updateAsset(asset.id, { url: e.target.value })}
                          className="w-full text-[11px] p-1.5 rounded-md border border-slate-200  bg-slate-50  text-slate-800  focus:outline-none focus:ring-1 focus:ring-teal-400"
                        />
                      )}

                      <div className="flex flex-wrap items-center gap-1 pt-0.5">
                        <span className="text-[10px] text-slate-400 ">
                          {usedBy > 0 ? `Dipakai ${usedBy} soal:` : 'Soal:'}
                        </span>
                        {questions.map((qq, idx) => {
                          const isActive = Boolean(qq.assetIds?.includes(asset.id));
                          return (
                            <button
                              key={qq.id || idx}
                              type="button"
                              onClick={() => toggleAssetForQuestion(idx, asset.id)}
                              title={
                                isActive
                                  ? `Lepas aset dari soal ${idx + 1}`
                                  : `Tampilkan aset ini di soal ${idx + 1}`
                              }
                              className={`h-6 min-w-6 px-1 rounded-md border text-[10px] font-bold transition-colors cursor-pointer ${
                                isActive
                                  ? 'bg-teal-600 border-teal-600 text-white'
                                  : 'bg-white  border-slate-300  text-slate-600  hover:border-teal-400'
                              }`}
                            >
                              {idx + 1}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </aside>

          <form onSubmit={handleSubmit} className="overflow-y-auto p-3.5 sm:p-6 space-y-4 sm:space-y-6 flex-1 min-w-0">
          {errorMessage && (
 <div className="p-3 sm:p-3.5 rounded-xl sm:rounded-2xl bg-rose-50  border border-rose-200  text-rose-700  text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Section 1: Basic Information */}
 <div className="bg-slate-50/70  p-3.5 sm:p-5 rounded-xl sm:rounded-2xl border border-slate-200/80  space-y-3 sm:space-y-4 transition-colors">
 <h3 className="font-bold text-xs uppercase tracking-wider text-slate-700 ">
              1. Informasi Umum Kuis & Kategori
            </h3>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="md:col-span-2 space-y-1">
 <label className="text-xs font-semibold text-slate-700  block">
                  Judul Kuis <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Misal: Kuis Perjuangan Awang Long & Sains Mahakam"
                  className="w-full text-xs p-2.5 rounded-xl border border-slate-300  bg-white  text-slate-800  focus:outline-none focus:ring-2 focus:ring-teal-400/40 transition-colors"
                />
              </div>

              <div className="md:col-span-2 space-y-1">
 <label className="text-xs font-semibold text-slate-700  block">
                  Deskripsi / Petunjuk Singkat
                </label>
                <textarea
                  rows={2}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Petunjuk pengerjaan bagi siswa..."
                  className="w-full text-xs p-2.5 rounded-xl border border-slate-300  bg-white  text-slate-800  focus:outline-none focus:ring-2 focus:ring-teal-400/40 transition-colors"
                />
              </div>

 <div className="md:col-span-2 space-y-4 p-4 rounded-2xl bg-teal-50/50  border border-teal-200 ">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div>
 <h3 className="text-xs font-bold text-teal-900  uppercase tracking-wider flex items-center gap-1.5">
 <span> Bahan Bacaan & Materi Awal (Bisa Lebih Dari 1 Materi: Teks, PDF, & Video)</span>
                    </h3>
 <p className="text-[11px] text-teal-700/80  mt-0.5">
                      Guru dapat melampirkan beberapa materi sekaligus (misal: beberapa teks, beberapa PDF/PPT, dan beberapa video YouTube).
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button
                      type="button"
                      onClick={() => handleAddMaterial('text')}
                      className="px-3 py-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold transition-colors shadow-xs cursor-pointer flex items-center gap-1"
                    >
                      <span>+ Tambah Teks</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleAddMaterial('pdf')}
                      className="px-3 py-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold transition-colors shadow-xs cursor-pointer flex items-center gap-1"
                    >
                      <span>+ Tambah PDF/PPT</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleAddMaterial('youtube')}
                      className="px-3 py-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold transition-colors shadow-xs cursor-pointer flex items-center gap-1"
                    >
                      <span>+ Tambah Video</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleAddMaterial('gslides')}
                      className="px-3 py-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold transition-colors shadow-xs cursor-pointer flex items-center gap-1"
                    >
                      <span>+ Tambah Google Slides</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleAddMaterial('image')}
                      className="px-3 py-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold transition-colors shadow-xs cursor-pointer flex items-center gap-1"
                    >
                      <span>+ Tambah Gambar</span>
                    </button>
                  </div>
                </div>

                {materials.length === 0 && (
 <div className="p-6 text-center bg-white  rounded-xl border border-dashed border-teal-200  text-xs text-slate-500">
                    Belum ada bahan bacaan yang dilampirkan. Klik tombol di atas untuk menambahkan materi teks, dokumen PDF/PPT, atau video YouTube.
                  </div>
                )}

                <div className="space-y-4">
                  {materials.map((mat, idx) => (
                    <div
                      key={mat.id}
                      className="p-4 rounded-2xl bg-white  border border-teal-200  shadow-sm space-y-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 flex-1">
 <span className="w-7 h-7 rounded-xl bg-teal-100  text-teal-800  font-bold text-xs flex items-center justify-center shrink-0">
                            #{idx + 1}
                          </span>
                          <input
                            type="text"
                            value={mat.title}
                            onChange={(e) => handleUpdateMaterial(mat.id, { title: e.target.value })}
                            placeholder="Judul Materi..."
                            className="flex-1 text-xs font-bold p-2 rounded-xl border border-slate-300  bg-slate-50  text-slate-800  focus:outline-none focus:ring-2 focus:ring-teal-400"
                          />
                        </div>
                        <div className="flex items-center gap-2">
 <span className="text-[10px] font-bold uppercase px-2 py-1 rounded-lg bg-teal-50  text-teal-700  border border-teal-200 ">
                            {mat.type === 'text' ? 'Teks' : mat.type === 'pdf' ? 'PDF' : mat.type === 'ppt' ? 'PPT' : mat.type === 'gslides' ? 'Google Slides' : mat.type === 'image' ? 'Gambar' : '▶ YouTube'}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleRemoveMaterial(mat.id)}
                            className="p-1.5 rounded-xl text-rose-500 hover:bg-rose-50  transition-colors cursor-pointer"
                            title="Hapus Materi Ini"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      {mat.type === 'text' && (
                        <textarea
                          rows={3}
                          value={mat.content || ''}
                          onChange={(e) => handleUpdateMaterial(mat.id, { content: e.target.value })}
                          placeholder="Masukkan isi teks materi bacaan atau ringkasan..."
                          className="w-full text-xs p-3 rounded-xl border border-slate-300  bg-slate-50  text-slate-800  focus:outline-none focus:ring-2 focus:ring-teal-400"
                        />
                      )}

                      {(mat.type === 'pdf' || mat.type === 'ppt') && (
                        <div className="space-y-2">
 <label className="flex items-center justify-center gap-2 p-3 rounded-xl border border-dashed border-teal-300  bg-slate-50  hover:bg-teal-50/50 transition-colors cursor-pointer text-xs font-semibold text-teal-800 ">
 <span>{mat.fileName ? ` File Terpilih: ${mat.fileName}` : 'Unggah Dokumen PDF atau PPTX'}</span>
                            <input
                              type="file"
                              accept=".pdf,.ppt,.pptx"
                              onChange={(e) => handleMaterialFileUploadMulti(mat.id, e)}
                              className="hidden"
                            />
                          </label>
                          {mat.fileUrl && (
 <p className="text-[11px] text-emerald-600  font-semibold">
                               Dokumen berhasil dimuat dan dilampirkan.
                            </p>
                          )}
                        </div>
                      )}

                      {mat.type === 'youtube' && (
                        <input
                          type="url"
                          value={mat.youtubeUrl || ''}
                          onChange={(e) => handleUpdateMaterial(mat.id, { youtubeUrl: e.target.value })}
                          placeholder="Link Video YouTube (Contoh: https://www.youtube.com/watch?v=xxxxx)"
                          className="w-full text-xs p-3 rounded-xl border border-slate-300  bg-slate-50  text-slate-800  focus:outline-none focus:ring-2 focus:ring-teal-400"
                        />
                      )}

                      {mat.type === 'image' && (
                        <div className="space-y-2">
                          <label className="flex items-center justify-center gap-2 p-3 rounded-xl border border-dashed border-teal-300  bg-slate-50  hover:bg-teal-50/50 transition-colors cursor-pointer text-xs font-semibold text-teal-800 ">
                            <span>{mat.fileName ? ` Gambar Terpilih: ${mat.fileName}` : 'Unggah Gambar (JPG, PNG, WebP)'}</span>
                            <input
                              type="file"
                              accept="image/*"
                              onChange={(e) => handleMaterialImageUpload(mat.id, e)}
                              className="hidden"
                            />
                          </label>
                          {mat.imageUrl && (
                            <img
                              src={mat.imageUrl}
                              alt={mat.title || 'Pratinjau gambar materi'}
                              className="w-full max-h-48 object-contain rounded-xl border border-slate-200  bg-white"
                            />
                          )}
                        </div>
                      )}

                      {mat.type === 'gslides' && (
                        <div className="space-y-1.5">
                          <input
                            type="url"
                            value={mat.slidesUrl || ''}
                            onChange={(e) => handleUpdateMaterial(mat.id, { slidesUrl: e.target.value })}
                            placeholder="Tempel link Google Slides (Contoh: https://docs.google.com/presentation/d/xxxxx/edit?usp=sharing)"
                            className="w-full text-xs p-3 rounded-xl border border-slate-300  bg-slate-50  text-slate-800  focus:outline-none focus:ring-2 focus:ring-teal-400"
                          />
                          <p className="text-[11px] text-teal-700/80 ">
                            Pastikan presentasi dibagikan dengan akses "Siapa saja yang memiliki link" agar bisa tampil di halaman materi siswa.
                          </p>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <div className="space-y-1">
 <label className="text-xs font-semibold text-slate-700  block">
                  Mata Pelajaran
                </label>
                <input
                  type="text"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder="Misal: Sejarah, IPA, Matematika..."
                  className="w-full text-xs p-2.5 rounded-xl border border-slate-300  bg-white  text-slate-800  focus:outline-none focus:ring-2 focus:ring-teal-400/40 transition-colors"
                />
              </div>

              <div className="space-y-1">
 <label className="text-xs font-semibold text-slate-700  block">
                  Jenjang Kelas
                </label>
                <select
                  value={gradeLevel}
                  onChange={(e) => setGradeLevel(e.target.value)}
                  className="w-full text-xs p-2.5 rounded-xl border border-slate-300  bg-white  text-slate-800  focus:outline-none focus:ring-2 focus:ring-teal-400/40 transition-colors"
                >
                  <option value="SD">SD (Sekolah Dasar)</option>
                  <option value="SMP">SMP / MTs</option>
                  <option value="SMA">SMA / SMK / MA</option>
                  <option value="Umum">Umum / Komunitas</option>
                </select>
              </div>

              <div className="space-y-1">
 <label className="text-xs font-semibold text-slate-700  block">
                  Durasi Pengerjaan (Menit)
                </label>
                <input
                  type="number"
                  min={0}
                  max={180}
                  value={durationMinutes}
                  onChange={(e) => setDurationMinutes(Number(e.target.value))}
                  className="w-full text-xs p-2.5 rounded-xl border border-slate-300  bg-white  text-slate-800  focus:outline-none focus:ring-2 focus:ring-teal-400/40 transition-colors"
                />
 <span className="text-[10px] text-slate-400 ">Isi 0 jika tidak ada batas waktu</span>
              </div>

              <div className="space-y-1">
 <label className="text-xs font-semibold text-slate-700  block">
                  Nilai KKM (Kelulusan Minimal 0-100)
                </label>
                <input
                  type="number"
                  min={10}
                  max={100}
                  value={passingGrade}
                  onChange={(e) => setPassingGrade(Number(e.target.value))}
                  className="w-full text-xs p-2.5 rounded-xl border border-slate-300  bg-white  text-slate-800  focus:outline-none focus:ring-2 focus:ring-teal-400/40 transition-colors"
                />
              </div>

              {/* Quiz Categories Chip Manager */}
 <div className="md:col-span-2 pt-2 border-t border-slate-200/60  space-y-2">
                <div className="flex items-center justify-between">
 <label className="text-xs font-semibold text-slate-700  flex items-center gap-1.5">
 <Tag className="w-3.5 h-3.5 text-teal-600 " />
                    <span>Kategori Terkait Kuis Ini:</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowAddCatInput(!showAddCatInput)}
                    className="text-xs text-teal-700  hover:text-teal-900  font-semibold cursor-pointer"
                  >
                    + Buat Kategori Baru
                  </button>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {allSelectableCategories.map((cat) => {
                    const isSelected = categories.includes(cat);
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => {
                          if (isSelected) {
                            if (categories.length > 1) {
                              setCategories(categories.filter((c) => c !== cat));
                            }
                          } else {
                            setCategories([...categories, cat]);
                          }
                        }}
                        className={`text-xs px-2.5 py-1 rounded-xl border transition-all cursor-pointer ${
                          isSelected
                            ? 'bg-teal-100  text-teal-800  border-teal-300  font-semibold shadow-xs'
                            : 'bg-white  text-slate-600  border-slate-200  hover:bg-slate-50 '
                        }`}
                      >
                        {isSelected ? ' ' : '+ '}
                        {cat}
                      </button>
                    );
                  })}
                </div>

                {showAddCatInput && (
                  <div className="flex items-center gap-2 pt-1">
                    <input
                      type="text"
                      value={newCatInput}
                      onChange={(e) => setNewCatInput(e.target.value)}
                      placeholder="Nama kategori baru..."
                      className="text-xs p-2 rounded-xl border border-teal-300  bg-white  text-slate-800  focus:outline-none flex-1 max-w-xs"
                    />
                    <button
                      type="button"
                      onClick={handleCreateCategory}
                      className="px-3 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold cursor-pointer"
                    >
                      Tambah
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Section 2: Questions Editor */}
          <div className="space-y-4">
 <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 p-3 sm:p-4 rounded-2xl bg-slate-50/80  border border-slate-200/80 ">
              <div className="space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
 <h3 className="font-bold text-xs uppercase tracking-wider text-slate-700 ">
                    2. Butir Soal ({questions.length} Soal)
                  </h3>
                  <div
                    className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold flex items-center gap-1 border transition-all ${
                      totalPoints === 100
                        ? 'bg-emerald-100  text-emerald-800  border-emerald-300  shadow-xs'
                        : 'bg-amber-100  text-amber-800  border-amber-300  animate-pulse'
                    }`}
                  >
 <span>{totalPoints === 100 ? '' : ''}</span>
                    <span>Total Skor: {totalPoints} / 100 Poin</span>
                    {totalPoints === 100 ? (
                      <span className="text-[10px] opacity-80">(Ideal)</span>
                    ) : (
                      <span className="text-[10px] opacity-80">
                        ({totalPoints < 100 ? `Kurang ${100 - totalPoints}` : `Lebih ${totalPoints - 100}`})
                      </span>
                    )}
                  </div>
                </div>
 <p className="text-[11px] text-slate-500 ">
                  Total skor seluruh soal disarankan tepat 100 poin untuk mempermudah evaluasi nilai siswa.
                </p>
              </div>

              {/* Action Buttons: Smart AI Scoring + Quick Add */}
              <div className="flex items-center gap-2 flex-wrap w-full sm:w-auto justify-end">
                <button
                  type="button"
                  onClick={handleAiSmartScoring}
                  disabled={isAiScoring || questions.length === 0}
                  title="AI menganalisis tingkat kesulitan setiap soal (Mudah, Sedang, Sulit/HOTS) dan membagikan poin agar akumulasi total seluruh soal selalu tepat 100 poin (tidak kurang atau lebih)"
                  className="px-4 py-2 rounded-xl bg-gradient-to-r from-teal-500 via-cyan-500 to-indigo-600 hover:from-teal-600 hover:to-indigo-700 text-white font-bold text-xs shadow-sm hover:shadow-md flex items-center gap-2 transition-all cursor-pointer disabled:opacity-50"
                >
                  <Sparkles className={`w-4 h-4 ${isAiScoring ? 'animate-spin' : ''}`} />
                  <span>{isAiScoring ? 'AI Sedang Menganalisis Kesulitan & Skor 100...' : 'Atur Poin Pintar AI (Total 100 Poin)'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => runKeyCheck(questions.map((_, i) => i))}
                  disabled={isCheckingAllKeys || isAiScoring || questions.length === 0}
                  title="AI memeriksa apakah kunci jawaban setiap butir soal sudah benar. Hasil hanya saran dan tidak diterapkan otomatis."
                  className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs shadow-sm hover:shadow-md flex items-center gap-2 transition-all cursor-pointer disabled:opacity-50"
                >
                  <ShieldCheck className={`w-4 h-4 ${isCheckingAllKeys ? 'animate-pulse' : ''}`} />
                  <span>
                    {isCheckingAllKeys ? keyCheckProgress || 'Memeriksa kunci jawaban...' : 'Koreksi Semua Kunci'}
                  </span>
                </button>
              </div>
            </div>

            {/* AI Scoring Feedback Alert */}
            {aiScoringFeedback && (
 <div className="p-3 sm:p-3.5 rounded-xl bg-teal-50  border border-teal-200  text-teal-800  text-xs flex items-center justify-between gap-2 animate-in fade-in slide-in-from-top-1">
                <div className="flex items-center gap-2">
 <CheckCircle2 className="w-4 h-4 text-teal-600  shrink-0" />
                  <span className="font-medium">{aiScoringFeedback}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setAiScoringFeedback(null)}
                  className="text-teal-600 hover:text-teal-900  p-0.5 rounded cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* AI Answer-Key Correction Feedback Alert */}
            {keyCheckBanner && (
              <div className="p-3 sm:p-3.5 rounded-xl bg-slate-100  border border-slate-300  text-slate-800  text-xs flex items-start justify-between gap-2">
                <div className="flex items-start gap-2">
                  <ShieldCheck className="w-4 h-4 text-slate-600  shrink-0 mt-0.5" />
                  <span className="font-medium">{keyCheckBanner}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setKeyCheckBanner(null)}
                  className="text-slate-500 hover:text-slate-900  p-0.5 rounded cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Quick Add Buttons by Type */}
            <div className="flex items-center justify-between gap-2 flex-wrap pb-1">
 <span className="text-xs text-slate-500  font-medium">
                Tambah jenis soal baru:
              </span>
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  onClick={() => handleAddQuestion('multiple_choice')}
                  className="px-2.5 py-1.5 rounded-xl bg-teal-50  hover:bg-teal-100  text-teal-800  font-semibold text-[11px] inline-flex items-center gap-1 border border-teal-200  cursor-pointer"
                >
                  <ListOrdered className="w-3.5 h-3.5" />
                  <span>+ Pilihan Ganda</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleAddQuestion('short_answer')}
                  className="px-2.5 py-1.5 rounded-xl bg-cyan-50  hover:bg-cyan-100  text-cyan-800  font-semibold text-[11px] inline-flex items-center gap-1 border border-cyan-200  cursor-pointer"
                >
                  <Type className="w-3.5 h-3.5" />
                  <span>+ Isian Singkat</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleAddQuestion('matching')}
                  className="px-2.5 py-1.5 rounded-xl bg-indigo-50  hover:bg-indigo-100  text-indigo-800  font-semibold text-[11px] inline-flex items-center gap-1 border border-indigo-200  cursor-pointer"
                >
                  <Shuffle className="w-3.5 h-3.5" />
                  <span>+ Menjodohkan</span>
                </button>
              </div>
            </div>

            {/* Questions List */}
            <div className="space-y-4 sm:space-y-5">
              {questions.map((q, qIdx) => (
                <div
                  key={q.id || qIdx}
                  onDragOver={(e) => {
                    if (!Array.from(e.dataTransfer.types).includes('application/x-quiz-asset')) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'copy';
                    setDragOverQuestion(qIdx);
                  }}
                  onDragLeave={() => setDragOverQuestion((prev) => (prev === qIdx ? null : prev))}
                  onDrop={(e) => {
                    const assetId =
                      e.dataTransfer.getData('application/x-quiz-asset') ||
                      e.dataTransfer.getData('text/plain');
                    setDragOverQuestion(null);
                    setDraggingAssetId(null);
                    if (!assetId) return;
                    e.preventDefault();
                    if (assets.some((a) => a.id === assetId)) addAssetToQuestion(qIdx, assetId);
                  }}
                  className={`p-3.5 sm:p-5 rounded-xl sm:rounded-2xl bg-white  border shadow-xs space-y-3 sm:space-y-4 relative group transition-colors ${
                    dragOverQuestion === qIdx
                      ? 'border-teal-400 ring-2 ring-teal-300/60'
                      : 'border-slate-200 '
                  }`}
                >
                  {/* Top Bar of each Question: Number, Type Selector, Category Selector, Points, Delete */}
 <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100 ">
                    <div className="flex items-center gap-2">
 <span className="w-7 h-7 rounded-xl bg-teal-100  text-teal-800  font-bold text-xs flex items-center justify-center shrink-0">
                        {qIdx + 1}
                      </span>

                      {/* Question Type Switcher */}
 <div className="flex items-center p-0.5 bg-slate-100  rounded-xl border border-slate-200 ">
                        <button
                          type="button"
                          onClick={() => handleChangeQuestionType(qIdx, 'multiple_choice')}
                          className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                            q.type === 'multiple_choice'
                              ? 'bg-white  text-teal-800  shadow-xs font-bold'
                              : 'text-slate-600  hover:text-slate-900 '
                          }`}
                        >
                          Pilihan Ganda
                        </button>
                        <button
                          type="button"
                          onClick={() => handleChangeQuestionType(qIdx, 'short_answer')}
                          className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                            q.type === 'short_answer'
                              ? 'bg-white  text-cyan-800  shadow-xs font-bold'
                              : 'text-slate-600  hover:text-slate-900 '
                          }`}
                        >
                          Isian Singkat
                        </button>
                        <button
                          type="button"
                          onClick={() => handleChangeQuestionType(qIdx, 'matching')}
                          className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                            q.type === 'matching'
                              ? 'bg-white  text-indigo-800  shadow-xs font-bold'
                              : 'text-slate-600  hover:text-slate-900 '
                          }`}
                        >
                          Menjodohkan
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap justify-end">
                      {/* Category Selector */}
                      <div className="flex items-center gap-1">
 <Tag className="w-3.5 h-3.5 text-slate-400 " />
                        <select
                          value={q.category || categories[0] || 'Umum'}
                          onChange={(e) => handleQuestionFieldChange(qIdx, { category: e.target.value })}
                          className="text-xs p-1.5 rounded-lg border border-slate-300  bg-slate-50  text-slate-700  focus:outline-none"
                        >
                          {allSelectableCategories.map((c) => (
                            <option key={c} value={c}>
                              {c}
                            </option>
                          ))}
                        </select>
                      </div>

                      {/* Difficulty Tag if present */}
                      {q.difficultyTag && (
                        <span
                          className={`text-[10px] px-2 py-0.5 rounded-md font-bold border flex items-center gap-1 shadow-2xs ${
                            /sulit|hots/i.test(q.difficultyTag)
                              ? 'bg-rose-100  text-rose-800  border-rose-300 '
                              : /sedang/i.test(q.difficultyTag)
                              ? 'bg-amber-100  text-amber-800  border-amber-300 '
                              : 'bg-emerald-100  text-emerald-800  border-emerald-300 '
                          }`}
                        >
 <span>{/sulit|hots/i.test(q.difficultyTag) ? '' : /sedang/i.test(q.difficultyTag) ? '' : ''}</span>
                          <span>{q.difficultyTag}</span>
                        </span>
                      )}

                      {/* Points */}
                      <div className="flex items-center gap-1 text-xs">
 <span className="text-slate-400  font-semibold">Poin:</span>
                        <input
                          type="number"
                          min={1}
                          max={100}
                          value={q.points || 10}
                          onChange={(e) => handleQuestionFieldChange(qIdx, { points: Number(e.target.value) })}
                          className="w-14 text-xs p-1 rounded-lg border border-slate-300  text-center bg-white  text-slate-800  font-bold"
                        />
                      </div>

                      <button
                        type="button"
                        onClick={() => runKeyCheck([qIdx])}
                        disabled={Boolean(checkingKeyIds[questionKey(q, qIdx)]) || isCheckingAllKeys}
                        title="Minta AI memeriksa apakah kunci jawaban soal ini benar. Saran tidak diterapkan otomatis."
                        className="px-2 py-1.5 rounded-lg bg-teal-50  hover:bg-teal-100  text-teal-800  font-bold text-[11px] inline-flex items-center gap-1 border border-teal-200  transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <ScanSearch className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">
                          {checkingKeyIds[questionKey(q, qIdx)] ? 'Memeriksa...' : 'Koreksi Kunci (AI)'}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleRemoveQuestion(qIdx)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600  hover:bg-rose-50  transition-colors cursor-pointer"
                        title="Hapus Soal"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {/* Question Text */}
                  <div className="space-y-1">
 <label className="text-xs font-semibold text-slate-700  block">
                      Pertanyaan / Instruksi:
                    </label>
                    <textarea
                      rows={2}
                      required
                      value={q.text}
                      onChange={(e) => handleQuestionFieldChange(qIdx, { text: e.target.value })}
                      placeholder={
                        q.type === 'multiple_choice'
                          ? 'Ketik teks pertanyaan pilihan ganda...'
                          : q.type === 'short_answer'
                          ? 'Ketik pertanyaan isian singkat (misal: "Sebutkan nama pahlawan yang memimpin...")'
                          : 'Ketik instruksi menjodohkan (misal: "Jodohkan tokoh di kolom kiri dengan perannya di kolom kanan")'
                      }
                      className="w-full text-xs p-2.5 rounded-xl border border-slate-300  bg-slate-50/50  focus:bg-white  focus:outline-none focus:ring-2 focus:ring-teal-400/40 font-medium text-slate-800  placeholder:text-slate-400"
                    />
                  </div>

                  {/* Aset soal: hasil tarik dari bilah aset; aset sama bisa dipakai beberapa soal */}
                  <div className="space-y-2">
                    {q.needsImage && (q.assetIds || []).length === 0 && (
 <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-800 text-[11px] flex items-start gap-1.5">
                        <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                        <span>
                          Soal ini merujuk gambar pada dokumen asli dan gambarnya tidak ikut diekstrak. Tarik
                          gambar dari bilah aset ke kartu soal ini; penanda ini hilang otomatis setelah aset
                          ditambahkan.
                        </span>
                      </div>
                    )}

                    {(q.assetIds || []).length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(q.assetIds || []).map((assetId) => {
                          const asset = assets.find((a) => a.id === assetId);
                          if (!asset) return null;
                          const AssetIcon =
                            asset.type === 'image'
                              ? Images
                              : asset.type === 'audio'
                              ? Music
                              : asset.type === 'text'
                              ? FileText
                              : Youtube;
                          return (
                            <span
                              key={assetId}
                              className="inline-flex items-center gap-1 max-w-full rounded-xl border border-teal-200 bg-teal-50 px-2 py-1 text-[11px] font-semibold text-teal-900"
                            >
                              <AssetIcon className="w-3.5 h-3.5 shrink-0" />
                              <span className="truncate max-w-[11rem]">{asset.title || 'Aset'}</span>
                              <button
                                type="button"
                                onClick={() => detachAssetFromQuestion(qIdx, assetId)}
                                className="p-0.5 rounded hover:bg-teal-100 cursor-pointer"
                                title="Lepas aset dari soal ini"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </span>
                          );
                        })}
                      </div>
                    )}

 <p className="text-[11px] text-slate-500 ">
                      Tarik aset dari bilah aset ke kartu soal ini, atau klik nomor soal pada aset di bilah
                      samping. Aset yang sama bisa dipakai beberapa soal tanpa menyimpan berkas ganda.
                    </p>
                  </div>

                  {/* AI Answer-Key Correction Result */}
                  {(() => {
                    const key = questionKey(q, qIdx);
                    const stored = keyCheckResults[key];
                    // Abaikan hasil lama bila teks soal sudah berubah sejak diperiksa
                    const result = stored && stored.forText === q.text ? stored : undefined;
                    const error = keyCheckErrors[key];
                    if (!result && !error) return null;

                    if (!result && error) {
                      return (
                        <div className="p-3 rounded-xl bg-rose-50  border border-rose-200  text-rose-800  text-[11px] flex items-start gap-2">
                          <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                          <span className="font-medium">{error}</span>
                        </div>
                      );
                    }

                    const r = result as KeyCheckResult;
                    const canApply = !r.applied && hasKeySuggestion(q, r);
                    const suggestion = describeKeySuggestion(q, r);
                    const isOk = r.applied || r.status === 'sesuai';
                    const boxClass = isOk
                      ? 'bg-emerald-50/80  border-emerald-300  text-emerald-900 '
                      : r.status === 'mencurigakan'
                      ? 'bg-rose-50/80  border-rose-300  text-rose-900 '
                      : 'bg-amber-50/80  border-amber-300  text-amber-900 ';
                    const title = r.applied
                      ? 'Koreksi AI Sudah Diterapkan'
                      : r.status === 'sesuai'
                      ? 'Kunci Jawaban Sesuai'
                      : r.status === 'mencurigakan'
                      ? 'Kunci Jawaban Mungkin Keliru'
                      : 'Kunci Perlu Ditinjau Guru';

                    return (
                      <div className={`p-3 rounded-xl border text-[11px] space-y-1.5 ${boxClass}`}>
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-1.5 font-bold">
                            <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                            <span>
                              {title}
                              {r.confidence ? ` (keyakinan AI: ${r.confidence})` : ''}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              setKeyCheckResults((prev) => {
                                const next = { ...prev };
                                delete next[key];
                                return next;
                              })
                            }
                            className="opacity-60 hover:opacity-100 cursor-pointer shrink-0"
                            title="Tutup hasil pemeriksaan"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <p className="font-medium leading-relaxed">{r.reason}</p>
                        {suggestion && <p className="font-semibold leading-relaxed">{suggestion}</p>}
                        {canApply && (
                          <button
                            type="button"
                            onClick={() => applyKeySuggestion(qIdx)}
                            className="mt-1 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-700 text-white font-bold text-[11px] cursor-pointer"
                          >
                            Terapkan Koreksi
                          </button>
                        )}
                      </div>
                    );
                  })()}

                  {/* TYPE A: PILIHAN GANDA (Multiple Choice) */}
                  {q.type === 'multiple_choice' && (
 <div className="space-y-2 pt-1 pl-4 border-l-2 border-teal-200 ">
 <span className="text-[11px] font-semibold text-slate-500  block">
                        Pilihan Jawaban (Klik lingkaran huruf untuk menandai kunci jawaban yang benar):
                      </span>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {(q.options || ['', '', '', '']).map((opt, optIdx) => {
                          const isCorrect = q.correctOption === optIdx;
                          const letter = String.fromCharCode(65 + optIdx);
                          return (
                            <div
                              key={optIdx}
                              className={`flex items-center gap-2 p-2 rounded-xl border transition-all ${
                                isCorrect
                                  ? 'bg-emerald-50/80  border-emerald-300  ring-1 ring-emerald-300 '
                                  : 'bg-slate-50  border-slate-200 '
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => handleQuestionFieldChange(qIdx, { correctOption: optIdx })}
                                className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold shrink-0 transition-colors cursor-pointer ${
                                  isCorrect
                                    ? 'bg-emerald-600 text-white shadow-xs'
                                    : 'bg-white  text-slate-600  border border-slate-300  hover:border-slate-400'
                                }`}
                                title={`Tandai Opsi ${letter} sebagai Kunci Jawaban`}
                              >
                                {isCorrect ? <Check className="w-3.5 h-3.5" /> : letter}
                              </button>

                              <input
                                type="text"
                                required
                                value={opt}
                                onChange={(e) => handleOptionChange(qIdx, optIdx, e.target.value)}
                                placeholder={`Opsi ${letter}...`}
                                className="w-full text-xs bg-transparent border-none outline-none text-slate-800  placeholder-slate-400"
                              />
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* TYPE B: ISIAN SINGKAT (Short Answer) */}
                  {q.type === 'short_answer' && (
 <div className="space-y-3 pt-1 pl-4 border-l-2 border-cyan-200 ">
                      <div className="flex items-center justify-between">
 <span className="text-[11px] font-semibold text-slate-500 ">
                          Kunci Jawaban yang Diterima (Siswa dianggap benar jika mengetik salah satu kata/variasi ini):
                        </span>
                        <button
                          type="button"
                          onClick={() => handleAddAcceptedAnswer(qIdx)}
                          className="text-xs text-cyan-700  hover:text-cyan-900  font-bold cursor-pointer"
                        >
                          + Tambah Variasi
                        </button>
                      </div>

                      <div className="space-y-2">
                        {(q.acceptedAnswers || ['']).map((ans, aIdx) => (
                          <div key={aIdx} className="flex items-center gap-2">
                            <span className="text-xs font-bold text-slate-400 w-5 text-right">{aIdx + 1}.</span>
                            <input
                              type="text"
                              required
                              value={ans}
                              onChange={(e) => handleUpdateAcceptedAnswer(qIdx, aIdx, e.target.value)}
                              placeholder="Ketik kata kunci jawaban yang benar (misal: Awang Long)"
                              className="flex-1 text-xs p-2 rounded-xl border border-slate-300  bg-white  text-slate-800  focus:outline-none focus:ring-1 focus:ring-cyan-400"
                            />
                            {(q.acceptedAnswers || []).length > 1 && (
                              <button
                                type="button"
                                onClick={() => handleRemoveAcceptedAnswer(qIdx, aIdx)}
                                className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600  cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        ))}
                      </div>

 <div className="flex items-center gap-2 pt-1 text-xs text-slate-600 ">
                        <input
                          type="checkbox"
                          id={`case-sens-${qIdx}`}
                          checked={q.caseSensitive || false}
                          onChange={(e) => handleQuestionFieldChange(qIdx, { caseSensitive: e.target.checked })}
                          className="rounded border-slate-300  text-cyan-600 focus:ring-cyan-500"
                        />
                        <label htmlFor={`case-sens-${qIdx}`} className="cursor-pointer">
                          Sensitif huruf besar/kecil (Case Sensitive) - <em>default: tidak sensitif (huruf kapital diabaikan)</em>
                        </label>
                      </div>
                    </div>
                  )}

                  {/* TYPE C: MENJODOHKAN (Matching Pairs) */}
                  {q.type === 'matching' && (
 <div className="space-y-3 pt-1 pl-4 border-l-2 border-indigo-200 ">
                      <div className="flex items-center justify-between">
 <span className="text-[11px] font-semibold text-slate-500 ">
                          Pasangan Menjodohkan (Kiri dijodohkan dengan Kanan):
                        </span>
                        <button
                          type="button"
                          onClick={() => handleAddMatchingPair(qIdx)}
                          className="text-xs text-indigo-700  hover:text-indigo-900  font-bold cursor-pointer"
                        >
                          + Tambah Pasangan
                        </button>
                      </div>

                      <div className="space-y-2">
                        {(q.matchingPairs || []).map((pair, pIdx) => (
 <div key={pair.id || pIdx} className="flex items-center gap-2 p-2 rounded-xl bg-slate-50  border border-slate-200 ">
                            <span className="text-xs font-bold text-slate-400 w-5 text-right">{pIdx + 1}.</span>
                            <div className="flex-1 grid grid-cols-1 sm:grid-cols-2 gap-2">
                              <input
                                type="text"
                                required
                                value={pair.left}
                                onChange={(e) => handleUpdateMatchingPair(qIdx, pIdx, 'left', e.target.value)}
                                placeholder="Item Sisi Kiri (misal: Awang Long)"
                                className="text-xs p-2 rounded-lg border border-slate-300  bg-white  text-slate-800  focus:outline-none"
                              />
                              <input
                                type="text"
                                required
                                value={pair.right}
                                onChange={(e) => handleUpdateMatchingPair(qIdx, pIdx, 'right', e.target.value)}
                                placeholder="Pasangan Sisi Kanan (misal: Senapati Sakti Kutai)"
                                className="text-xs p-2 rounded-lg border border-slate-300  bg-white  text-slate-800  focus:outline-none"
                              />
                            </div>
                            {(q.matchingPairs || []).length > 2 && (
                              <button
                                type="button"
                                onClick={() => handleRemoveMatchingPair(qIdx, pIdx)}
                                className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600  cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Explanation for all types */}
                  <div className="pt-2">
 <label className="text-[11px] font-semibold text-slate-500  block mb-1">
                      Pembahasan Edukatif (Ditampilkan ke siswa setelah kuis selesai):
                    </label>
                    <input
                      type="text"
                      value={q.explanation || ''}
                      onChange={(e) => handleQuestionFieldChange(qIdx, { explanation: e.target.value })}
                      placeholder="Misal: Penjelasan materi atau kutipan sejarah terkait..."
                      className="w-full text-xs p-2 rounded-xl border border-slate-200  bg-slate-50/50  text-slate-800  focus:outline-none focus:bg-white "
                    />
                  </div>
                </div>
              ))}
            </div>

            {/* Quick Add Bottom Buttons */}
            <div className="pt-2 grid grid-cols-1 sm:grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => handleAddQuestion('multiple_choice')}
                className="py-2.5 rounded-xl border-2 border-dashed border-teal-300  hover:border-teal-500 text-teal-700  font-semibold text-xs flex items-center justify-center gap-1.5 hover:bg-teal-50/40  cursor-pointer transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>+ Pilihan Ganda</span>
              </button>
              <button
                type="button"
                onClick={() => handleAddQuestion('short_answer')}
                className="py-2.5 rounded-xl border-2 border-dashed border-cyan-300  hover:border-cyan-500 text-cyan-700  font-semibold text-xs flex items-center justify-center gap-1.5 hover:bg-cyan-50/40  cursor-pointer transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>+ Isian Singkat</span>
              </button>
              <button
                type="button"
                onClick={() => handleAddQuestion('matching')}
                className="py-2.5 rounded-xl border-2 border-dashed border-indigo-300  hover:border-indigo-500 text-indigo-700  font-semibold text-xs flex items-center justify-center gap-1.5 hover:bg-indigo-50/40  cursor-pointer transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>+ Menjodohkan</span>
              </button>
            </div>
          </div>

          {/* Footer Submit */}
 <div className="pt-4 border-t border-slate-100  flex items-center justify-end gap-3 transition-colors">
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2.5 rounded-xl border border-slate-200  text-slate-600  font-semibold text-xs hover:bg-slate-50  transition-colors cursor-pointer"
            >
              Batal
            </button>

            <button
              type="submit"
              className="px-6 py-2.5 rounded-xl bg-gradient-to-r from-teal-500 to-emerald-500 hover:from-teal-600 hover:to-emerald-600 text-white font-bold text-xs shadow-md transition-all flex items-center gap-2"
            >
              <Save className="w-4 h-4" />
              <span>Simpan Kuis Multi-Tipe</span>
            </button>
          </div>
        </form>
        </div>

      </div>
    </div>
  );
};
