import React, { useState, useRef } from 'react';
import {
  Upload,
  FileText,
  FileCheck,
  X,
  Sparkles,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  HelpCircle,
  FileType,
  ArrowRight,
  Sliders,
  Check
} from 'lucide-react';
import { Quiz, Question, QuestionType } from '../types/quiz.js';
import { generateQuizCode } from '../utils/quizLogic.js';
import { questionRefersToImage } from '../utils/questionImageDetection.js';
import { GeminiUsageWidget } from './GeminiUsageWidget.js';
import { teacherApiFetch } from '../services/apiClient.js';

type QuestionTypeValue = 'multiple_choice' | 'short_answer' | 'matching';

const QUESTION_TYPE_OPTIONS: { value: QuestionTypeValue; label: string; hint: string }[] = [
  { value: 'multiple_choice', label: 'Pilihan Ganda', hint: '4 opsi jawaban' },
  { value: 'short_answer', label: 'Isian Singkat', hint: 'jawaban kata kunci' },
  { value: 'matching', label: 'Menjodohkan', hint: 'pasangan kiri-kanan' }
];

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onQuizExtracted: (quiz: Quiz) => void;
  existingCodes: string[];
}

// Batas aman body request (serverless ±4,5 MB) agar unggahan tidak ditolak 413.
const MAX_REQUEST_DATA_URL_LENGTH = 3.5 * 1024 * 1024;
const IMAGE_COMPRESS_THRESHOLD_BYTES = 1024 * 1024;
const IMAGE_COMPRESSION_ATTEMPTS = [
  { maxDimension: 2000, quality: 0.85 },
  { maxDimension: 1600, quality: 0.75 },
  { maxDimension: 1200, quality: 0.65 },
  { maxDimension: 1000, quality: 0.55 }
];

const readFileAsText = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string) || '');
    reader.onerror = () => reject(reader.error || new Error('Berkas gagal dibaca.'));
    reader.readAsText(file);
  });

const readFileAsDataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string) || '');
    reader.onerror = () => reject(reader.error || new Error('Berkas gagal dibaca.'));
    reader.readAsDataURL(file);
  });

const isDocxFile = (file: File) => /\.docx$/i.test(file.name) || file.type.includes('wordprocessingml');

const inflateRaw = async (data: Uint8Array) => {
  const bytes = data.slice();
  const stream = new Blob([bytes.buffer as ArrayBuffer]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
};

// Membaca teks .docx di klien: docx adalah arsip ZIP, cukup ambil word/document.xml.
// Dengan begitu berkas Word 3 MB tidak perlu dikirim sebagai base64 (penyebab galat 413).
const extractDocxText = async (file: File) => {
  const buffer = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(buffer.buffer);

  let endOfCentralDirectory = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 66000); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      endOfCentralDirectory = i;
      break;
    }
  }
  if (endOfCentralDirectory < 0) throw new Error('Berkas .docx tidak valid.');

  const entryCount = view.getUint16(endOfCentralDirectory + 10, true);
  let pointer = view.getUint32(endOfCentralDirectory + 16, true);
  let documentXml: Uint8Array | null = null;

  for (let i = 0; i < entryCount; i++) {
    if (pointer + 46 > buffer.length || view.getUint32(pointer, true) !== 0x02014b50) break;
    const method = view.getUint16(pointer + 10, true);
    const compressedSize = view.getUint32(pointer + 20, true);
    const nameLength = view.getUint16(pointer + 28, true);
    const extraLength = view.getUint16(pointer + 30, true);
    const commentLength = view.getUint16(pointer + 32, true);
    const localOffset = view.getUint32(pointer + 42, true);
    const name = new TextDecoder().decode(buffer.subarray(pointer + 46, pointer + 46 + nameLength));

    if (name === 'word/document.xml') {
      const localNameLength = view.getUint16(localOffset + 26, true);
      const localExtraLength = view.getUint16(localOffset + 28, true);
      const dataStart = localOffset + 30 + localNameLength + localExtraLength;
      const raw = buffer.subarray(dataStart, dataStart + compressedSize);
      documentXml = method === 0 ? raw : await inflateRaw(raw);
      break;
    }

    pointer += 46 + nameLength + extraLength + commentLength;
  }

  if (!documentXml) throw new Error('Isi teks dokumen .docx tidak ditemukan.');

  const parsed = new DOMParser().parseFromString(new TextDecoder().decode(documentXml), 'application/xml');
  const lines = Array.from(parsed.getElementsByTagName('w:p')).map((paragraph) =>
    Array.from(paragraph.getElementsByTagName('w:t'))
      .map((node) => node.textContent || '')
      .join('')
      .trimEnd()
  );

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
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
      reject(new Error('Gambar gagal dibaca.'));
    };
    img.src = objectUrl;
  });

// Foto lembar soal dari ponsel sering >3 MB. Perkecil dulu agar tetap bisa dibaca AI.
const prepareImageDataUrl = async (file: File) => {
  if (file.size <= IMAGE_COMPRESS_THRESHOLD_BYTES) return readFileAsDataUrl(file);

  const img = await loadImageElement(file);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return readFileAsDataUrl(file);

  let lastDataUrl = '';
  for (const attempt of IMAGE_COMPRESSION_ATTEMPTS) {
    const scale = Math.min(1, attempt.maxDimension / Math.max(img.width, img.height));
    const width = Math.max(1, Math.round(img.width * scale));
    const height = Math.max(1, Math.round(img.height * scale));

    canvas.width = width;
    canvas.height = height;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    lastDataUrl = canvas.toDataURL('image/jpeg', attempt.quality);
    if (lastDataUrl.length <= MAX_REQUEST_DATA_URL_LENGTH) return lastDataUrl;
  }
  return lastDataUrl;
};

function adjustPointsTo100(questions: Question[]): Question[] {
  if (!questions || questions.length === 0) return [];
  const n = questions.length;
  const currentTotal = questions.reduce((sum, q) => sum + (Number(q.points) || 0), 0);

  if (currentTotal === 100) return questions;

  if (currentTotal > 0) {
    let allocated = 0;
    const result = questions.map((q) => {
      const orig = Number(q.points) || 1;
      const pts = Math.max(1, Math.round((orig / currentTotal) * 100));
      allocated += pts;
      return { ...q, points: pts };
    });

    const diff = 100 - allocated;
    if (diff !== 0 && result.length > 0) {
      result[result.length - 1].points = Math.max(1, result[result.length - 1].points + diff);
    }
    return result;
  }

  const basePoint = Math.floor(100 / n);
  const remainder = 100 - basePoint * n;
  return questions.map((q, idx) => ({
    ...q,
    points: basePoint + (idx < remainder ? 1 : 0)
  }));
}

export const FileUploadExtractorModal: React.FC<Props> = ({
  isOpen,
  onClose,
  onQuizExtracted,
  existingCodes
}) => {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fileBase64, setFileBase64] = useState<string>('');
  const [textContent, setTextContent] = useState<string>('');
  const [extractionMode, setExtractionMode] = useState<'unlimited' | 'custom'>('unlimited');
  const [targetCount, setTargetCount] = useState(10);
  const [targetCountInput, setTargetCountInput] = useState('10');

  const handleTargetCountChange = (val: string) => {
    setTargetCountInput(val);
    const num = parseInt(val, 10);
    if (!isNaN(num) && num > 0) {
      setTargetCount(num);
    }
  };

  const handleTargetPreset = (preset: number) => {
    setTargetCount(preset);
    setTargetCountInput(preset.toString());
  };

  const handleTargetStep = (delta: number) => {
    const next = Math.max((targetCount || 1) + delta, 1);
    setTargetCount(next);
    setTargetCountInput(next.toString());
  };
  const [typeSelection, setTypeSelection] = useState<Record<QuestionTypeValue, boolean>>({
    multiple_choice: true,
    short_answer: true,
    matching: true
  });
  const [typeCounts, setTypeCounts] = useState<Record<QuestionTypeValue, string>>({
    multiple_choice: '',
    short_answer: '',
    matching: ''
  });
  const [gradeLevel, setGradeLevel] = useState('SD');
  const [additionalNote, setAdditionalNote] = useState('');

  const [isLoading, setIsLoading] = useState(false);
  const [isPreparingFile, setIsPreparingFile] = useState(false);
  const [statusStep, setStatusStep] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [extractedQuiz, setExtractedQuiz] = useState<Quiz | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  if (!isOpen) return null;

  const questionsNeedingImage = extractedQuiz
    ? extractedQuiz.questions.filter((q) => q.needsImage).length
    : 0;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    void processFile(file);
  };

  const processFile = async (file: File) => {
    setSelectedFile(file);
    setErrorMessage(null);
    setExtractedQuiz(null);
    setFileBase64('');
    setTextContent('');
    setIsPreparingFile(true);

    try {
      if (isDocxFile(file)) {
        const docxText = await extractDocxText(file);
        if (!docxText) {
          setErrorMessage(
            'Dokumen .docx ini tidak berisi teks soal yang bisa dibaca. Bila soal tertulis di dalam gambar, unggah halaman tersebut sebagai foto (PNG/JPG).'
          );
          return;
        }
        setTextContent(docxText);
        return;
      }

      if (/\.doc$/i.test(file.name)) {
        setErrorMessage('Format .doc lama belum didukung. Simpan dokumen sebagai .docx atau PDF lalu unggah kembali.');
        return;
      }

      if (file.type === 'text/plain') {
        setTextContent(await readFileAsText(file));
        return;
      }

      const dataUrl = file.type.startsWith('image/')
        ? await prepareImageDataUrl(file)
        : await readFileAsDataUrl(file);

      if (dataUrl.length > MAX_REQUEST_DATA_URL_LENGTH) {
        setErrorMessage(
          `Berkas ${(file.size / 1024 / 1024).toFixed(1)} MB terlalu besar untuk dikirim ke server. ` +
            'Kompres, potong, atau pecah berkas menjadi beberapa bagian lalu unggah kembali.'
        );
        return;
      }

      setFileBase64(dataUrl);
    } catch {
      setErrorMessage('Berkas gagal dibaca. Pastikan file tidak rusak lalu coba lagi.');
    } finally {
      setIsPreparingFile(false);
    }
  };

  // Provide a realistic sample file for quick demonstration
  const handleLoadSampleDocument = () => {
    const sampleText = `MODUL AJAR SEJARAH & BIOLOGI KUTAI KARTANEGARA
Mata Pelajaran: Ilmu Pengetahuan Sosial & Sains
Tingkat: SMP Kelas VIII

BAB I: PERJUANGAN PANGLIMA AWANG LONG (1844)
Awang Long adalah seorang panglima perang yang gagah berani bergelar Senapati Sakti dari Kesultanan Kutai Kartanegara ing Martadipura.
Pada pertengahan abad ke-19, armada kompeni Belanda yang dipimpin oleh Kapten T.C. Bruijn berusaha menduduki wilayah Tenggarong melalui perairan Sungai Mahakam.
Panglima Awang Long bersama ribuan laskar rakyat Kutai membangun benteng pertahanan kuat di tepi Sungai Mahakam dan bertempur habis-habisan demi mempertahankan kehormatan tanah air.
Beliau gugur sebagai pahlawan bangsa dalam peristiwa bersejarah tahun 1844.

BAB II: STRATEGI PERTAHANAN & KEARIFAN LOKAL
Masyarakat Kutai memanfaatkan perahu dayung lincah dan benteng rakit bambu berduri untuk menghalau kapal-kapal meriam kompeni di perairan dangkal Sungai Mahakam.
Semangat pantang menyerah rakyat Kutai menjadi bukti nyata bahwa persatuan dan cinta tanah air mampu menghadang persenjataan modern penjajah.

LATIHAN SOAL EVALUASI:
1. Siapakah pemimpin pasukan rakyat Kutai dalam pertempuran di Sungai Mahakam tahun 1844? (Panglima Awang Long)
2. Apa gelar kehormatan sakti yang disandang oleh Awang Long atas ketangkasannya? (Senapati Sakti)
3. Kapal kompeni Belanda yang memimpin agresi di perairan Tenggarong dipimpin oleh perwira bernama? (Kapten T.C. Bruijn)
4. Nama kerajaan Kesultanan bersejarah tempat Panglima Awang Long berjuang mengabdi adalah? (Kesultanan Kutai Kartanegara ing Martadipura)
5. Strategi apa yang digunakan laskar rakyat untuk menghalau kapal meriam di muara sungai? (Rakit bambu berduri dan perangkap perairan dangkal)
6. Nilai luhur apa yang dapat diteladani generasi penerus dari perjuangan Panglima Awang Long? (Patriotisme, ketabahan, dan cinta tanah air)
7. Di kota manakah pusat Kesultanan Kutai Kartanegara berada pada masa perlawanan Awang Long? (Tenggarong)
8. Mengapa semangat persatuan menjadi kunci utama pertahanan rakyat Nusantara? (Karena persatuan melipatgandakan kekuatan melawan penjajah)`;

    const blob = new Blob([sampleText], { type: 'text/plain' });
    const sampleFile = new File([blob], 'Modul_Ajar_Sejarah_Pahlawan_Awang_Long.txt', { type: 'text/plain' });
    void processFile(sampleFile);
  };

  const typePreferences = QUESTION_TYPE_OPTIONS.filter((opt) => typeSelection[opt.value]).map((opt) => {
    const raw = typeCounts[opt.value].trim();
    const parsed = Number(raw);
    return { type: opt.value, count: raw !== '' && !isNaN(parsed) && parsed > 0 ? Math.max(1, Math.floor(parsed)) : null };
  });

  const toggleQuestionType = (type: QuestionTypeValue) => {
    setTypeSelection((prev) => ({ ...prev, [type]: !prev[type] }));
  };

  const handleExtract = async () => {
    if (!selectedFile) {
      setErrorMessage('Silakan pilih atau unggah file dokumen/gambar terlebih dahulu.');
      return;
    }

    if (!fileBase64 && !textContent.trim()) {
      setErrorMessage('Berkas belum selesai dibaca. Tunggu sebentar lalu klik Ekstrak Soal dengan AI.');
      return;
    }

    setIsLoading(true);
    setErrorMessage(null);
    setStatusStep(
      extractionMode === 'unlimited'
        ? 'Mengekstrak seluruh soal dalam file tanpa batasan dengan Gemini 3.8 Flash...'
        : `Mengekstrak ${targetCount} butir soal dari dokumen dengan Gemini 3.8 Flash...`
    );

    try {
      const response = await teacherApiFetch('/api/extract-quiz-from-file', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          base64Data: fileBase64,
          textContent,
          mimeType: selectedFile.type || 'text/plain',
          fileName: selectedFile.name,
          targetCount: extractionMode === 'unlimited' ? 0 : targetCount,
          isUnlimited: extractionMode === 'unlimited',
          preferredType: typePreferences.length === 1 ? typePreferences[0].type : 'campuran',
          typePreferences,
          gradeLevel,
          additionalNote
        })
      });

      if (!response.ok) {
        let errMessage = '';
        try {
          const errData = await response.json();
          errMessage = errData?.error || errData?.message || '';
        } catch {
          // ignore json parse error
        }
        setErrorMessage(
          response.status === 413
            ? 'Berkas terlalu besar untuk dikirim ke server (413). Kompres, potong, atau pecah berkas menjadi beberapa bagian lalu coba lagi.'
            : errMessage || `Server menolak permintaan (status ${response.status}). Coba lagi beberapa saat atau gunakan berkas lain.`
        );
        return;
      }

      setStatusStep('Menyusun format kuis multi-tipe dan kategori...');
      const data = await response.json();

      const newCode = generateQuizCode(existingCodes);
      const quiz: Quiz = {
        id: `quiz-extracted-${Date.now()}`,
        code: newCode,
        title: data.title || `Kuis dari File ${selectedFile.name.replace(/\.[^/.]+$/, '')}`,
        description: data.description || `Kuis hasil ekstraksi cerdas AI dari file ${selectedFile.name}.`,
        subject: data.subject || 'Materi Dokumen',
        gradeLevel,
        durationMinutes: 10,
        passingGrade: 75,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        createdBy: 'Guru (AI Document Extractor)',
        isActive: true,
        categories: data.categories && data.categories.length > 0 ? data.categories : ['Hasil Ekstraksi'],
        materialContent: data.materialContent || textContent || `Bahan bacaan dan materi ringkasan dari dokumen ${selectedFile.name}.`,
        questions: adjustPointsTo100(
          (data.questions || []).map((q: any, idx: number) => {
            const questionText = String(q.text || '');
            return {
              id: q.id || `q-ext-${idx + 1}`,
              type: q.type || (idx % 3 === 0 ? 'multiple_choice' : idx % 3 === 1 ? 'short_answer' : 'matching'),
              category: q.category || 'Materi Dokumen',
              points: q.points || 20,
              text: questionText,
              // Teks tetap diambil apa adanya; soal yang merujuk gambar ditandai
              // agar guru mengunggah gambarnya manual di editor.
              needsImage: questionRefersToImage(questionText) ? true : undefined,
              options: q.options || (q.type === 'multiple_choice' ? ['A', 'B', 'C', 'D'] : undefined),
              correctOption: typeof q.correctOption === 'number' ? q.correctOption : 0,
              acceptedAnswers: q.acceptedAnswers,
              matchingPairs: q.matchingPairs,
              explanation: q.explanation || 'Pembahasan materi dari dokumen.'
            };
          })
        )
      };

      setExtractedQuiz(quiz);
      setStatusStep('Ekstraksi berhasil!');
    } catch (err: any) {
      console.error('Extraction error:', err);
      setErrorMessage(
        err?.message?.includes('503') || err?.message?.includes('high demand')
          ? 'Server model AI sedang mengalami lonjakan trafik (503). Sistem telah mencoba kembali, silakan coba klik Ekstrak sekali lagi.'
          : 'Terjadi kendala saat mengekstrak soal dari file. Periksa koneksi internet Anda, lalu coba klik Ekstrak sekali lagi.'
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleApplyQuiz = () => {
    if (!extractedQuiz) return;
    onQuizExtracted(extractedQuiz);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-2 sm:p-4 md:p-6 overflow-y-auto">
 <div role="dialog" aria-modal="true" aria-label="Ekstrak soal dari file" className="bg-white  rounded-2xl sm:rounded-3xl max-w-2xl w-full max-h-[94vh] flex flex-col shadow-2xl border border-slate-200  animate-in fade-in zoom-in-95 my-auto transition-colors">
        
        {/* Header */}
 <div className="p-4 sm:p-6 border-b border-slate-100  flex items-center justify-between">
          <div className="flex items-center gap-2.5 sm:gap-3">
            <div>
 <h2 className="font-bold text-base sm:text-lg text-slate-800  flex items-center gap-1.5 leading-snug">
                <span>Ekstrak Soal dari File (AI Gemini)</span>
 <span className="text-[9px] sm:text-[10px] px-1.5 sm:px-2 py-0.5 rounded-full bg-teal-100  text-teal-800  font-bold shrink-0">
                  Dokumen  Kuis
                </span>
              </h2>
 <p className="text-[11px] sm:text-xs text-slate-500 ">
                Unggah file dokumen soal, modul ajar, atau foto lembar ujian (PDF, TXT, Gambar).
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup dialog ekstrak soal"
            className="p-1.5 sm:p-2 rounded-xl text-slate-400 hover:text-slate-700  hover:bg-slate-100  transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="overflow-y-auto p-3.5 sm:p-6 space-y-4 sm:space-y-6 flex-1">
          {/* Live Gemini API Quota & Usage Monitor */}
          <GeminiUsageWidget variant="banner" />

          {errorMessage && (
            <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          {!extractedQuiz ? (
            <>
              {/* File Upload Zone */}
              <div className="space-y-3">
                <input
                  type="file"
                  ref={fileInputRef}
                  onChange={handleFileChange}
                  accept=".pdf,.txt,.png,.jpg,.jpeg,.webp,.docx"
                  className="hidden"
                />

                {!selectedFile ? (
                  <div
                    onClick={() => fileInputRef.current?.click()}
                    className="border-2 border-dashed border-teal-300  hover:border-teal-500  bg-teal-50/30  hover:bg-teal-50/60  rounded-3xl p-8 text-center cursor-pointer transition-all space-y-3"
                  >
 <div className="w-14 h-14 rounded-2xl bg-white  shadow-xs text-teal-600  flex items-center justify-center mx-auto text-2xl border border-teal-100 ">
                      <Upload className="w-7 h-7" />
                    </div>
                    <div>
 <p className="font-bold text-sm text-slate-800 ">
                        Klik untuk Memilih File atau Tarik File ke Sini
                      </p>
                       <p className="text-xs text-slate-500  mt-1">
                        Mendukung dokumen <strong>PDF</strong>, Word <strong>.docx</strong>, teks <strong>TXT</strong>, serta foto lembar soal <strong>PNG/JPG</strong>
                      </p>
                    </div>
 <span className="inline-block text-[11px] text-teal-700  font-semibold px-3 py-1 rounded-full bg-white  border border-teal-200  shadow-xs">
                      Maksimal ±3,5 MB per berkas
                    </span>
                  </div>
                ) : (
 <div className="p-4 rounded-2xl bg-teal-50  border border-teal-200  flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
 <div className="w-10 h-10 rounded-xl bg-white  text-teal-700  flex items-center justify-center border border-teal-200  font-bold">
 <FileCheck className="w-5 h-5 text-emerald-600 " />
                      </div>
                      <div className="space-y-0.5">
 <span className="font-bold text-xs text-slate-800  block truncate max-w-xs sm:max-w-md">
                          {selectedFile.name}
                        </span>
 <span className="text-[11px] text-slate-500  block">
                          {(selectedFile.size / 1024).toFixed(1)} KB • {selectedFile.type || 'Dokumen'}
                        </span>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setSelectedFile(null);
                        setFileBase64('');
                        setTextContent('');
                      }}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600  hover:bg-white  transition-colors"
                      title="Ganti file"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                )}

                {/* Quick Sample File Button */}
                <div className="flex items-center justify-between text-xs pt-1">
 <span className="text-slate-400 ">Belum punya file contoh?</span>
                  <button
                    type="button"
                    onClick={handleLoadSampleDocument}
                    className="text-teal-700  hover:text-teal-900  font-bold flex items-center gap-1 hover:underline cursor-pointer"
                  >
 <span> Gunakan Contoh Modul Awang Long (.txt)</span>
                  </button>
                </div>
              </div>

              {/* Extraction Parameters */}
 <div className="bg-slate-50  p-4 sm:p-5 rounded-2xl border border-slate-200/80  space-y-4 transition-colors">
                <div className="flex items-center justify-between">
 <span className="text-xs font-bold uppercase tracking-wider text-slate-700  block">
                    Mode & Pengaturan Ekstraksi AI:
                  </span>
 <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-teal-100  text-teal-800  border border-teal-200 ">
                    {extractionMode === 'unlimited' ? 'Mode Tanpa Batasan Aktif' : ` Target: ${targetCount} Soal`}
                  </span>
                </div>

                {/* Mode Selector: Unlimited vs Custom */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setExtractionMode('unlimited')}
                    className={`p-3 rounded-2xl border text-left transition-all cursor-pointer flex items-start gap-3 ${
                      extractionMode === 'unlimited'
                        ? 'bg-white  border-teal-500  ring-2 ring-teal-400/30 text-teal-950  shadow-xs'
                        : 'bg-white/60  border-slate-200  hover:border-slate-300  text-slate-700 '
                    }`}
                  >
                    <div className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 font-bold text-base ${
                      extractionMode === 'unlimited' ? 'bg-teal-600 text-white shadow-xs' : 'bg-slate-100  text-slate-500 '
                    }`}>
                      ∞
                    </div>
                    <div>
                      <div className="flex items-center gap-1.5">
 <span className="font-bold text-xs text-slate-900 ">Semua Soal dalam File</span>
 <span className="text-[9px] font-bold px-1.5 py-0.2 rounded-md bg-emerald-100  text-emerald-800  border border-emerald-200 ">
                          Bebas Limit
                        </span>
                      </div>
 <p className="text-[11px] text-slate-500  leading-snug mt-0.5">
                        Ekstrak 100% seluruh butir soal yang ada di lembar/dokumen secara lengkap tanpa batasan.
                      </p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setExtractionMode('custom')}
                    className={`p-3 rounded-2xl border text-left transition-all cursor-pointer flex items-start gap-3 ${
                      extractionMode === 'custom'
                        ? 'bg-white  border-teal-500  ring-2 ring-teal-400/30 text-teal-950  shadow-xs'
                        : 'bg-white/60  border-slate-200  hover:border-slate-300  text-slate-700 '
                    }`}
                  >
                    <div className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 font-bold text-base ${
                      extractionMode === 'custom' ? 'bg-teal-600 text-white shadow-xs' : 'bg-slate-100  text-slate-500 '
                    }`}>
                      #
                    </div>
                    <div>
                      <div className="flex items-center gap-1.5">
 <span className="font-bold text-xs text-slate-900 ">Tentukan Jumlah Bebas</span>
 <span className="text-[9px] font-bold px-1.5 py-0.2 rounded-md bg-teal-100  text-teal-800  border border-teal-200 ">
                          Ketik Angka
                        </span>
                      </div>
 <p className="text-[11px] text-slate-500  leading-snug mt-0.5">
                        Tentukan target jumlah (bisa 10, 25, 50, 100+ butir soal) sesuai kebutuhan materi.
                      </p>
                    </div>
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs pt-1">
                  {/* Question count input if custom mode */}
                  {extractionMode === 'custom' ? (
                    <div className="space-y-1.5 sm:col-span-2">
                      <div className="flex items-center justify-between">
 <label htmlFor="file-target-count-input" className="font-semibold text-slate-700 ">
                          Target Soal:
                        </label>
 <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-teal-100  text-teal-800  border border-teal-200 ">
                          {targetCount} Soal
                        </span>
                      </div>

                      {/* Stepper + Direct Typing Input (No 50 cap) */}
 <div className="flex items-center border border-teal-300  focus-within:border-teal-500 focus-within:ring-2 focus-within:ring-teal-200 rounded-xl bg-white  overflow-hidden shadow-xs">
                        <button
                          type="button"
                          onClick={() => handleTargetStep(-1)}
                          disabled={targetCount <= 1}
                          className="px-2.5 py-1.5 text-slate-500  hover:text-teal-700  hover:bg-teal-50  disabled:opacity-40 font-bold border-r border-slate-200  cursor-pointer"
                          title="Kurangi 1"
                        >
                          -
                        </button>
                        <input
                          id="file-target-count-input"
                          type="number"
                          min={1}
                          value={targetCountInput}
                          onChange={(e) => handleTargetCountChange(e.target.value)}
                          onBlur={() => {
                            if (!targetCountInput || isNaN(Number(targetCountInput)) || Number(targetCountInput) < 1) {
                              setTargetCountInput('10');
                              setTargetCount(10);
                            } else {
                              const val = Math.max(Number(targetCountInput), 1);
                              setTargetCountInput(val.toString());
                              setTargetCount(val);
                            }
                          }}
                          placeholder="Ketik angka..."
                          className="w-full text-center py-1.5 px-1 font-bold text-slate-800  bg-transparent outline-none text-xs"
                        />
                        <button
                          type="button"
                          onClick={() => handleTargetStep(1)}
                          className="px-2.5 py-1.5 text-slate-500  hover:text-teal-700  hover:bg-teal-50  font-bold border-l border-slate-200  cursor-pointer"
                          title="Tambah 1"
                        >
                          +
                        </button>
                      </div>

                      {/* Quick Presets */}
                      <div className="flex items-center flex-wrap gap-1 pt-0.5">
                        {[5, 10, 15, 20, 30, 50, 100].map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => handleTargetPreset(preset)}
                            className={`text-[10px] px-1.5 py-0.5 rounded-md border font-semibold cursor-pointer transition-all ${
                              targetCount === preset
                                ? 'bg-teal-600 text-white border-teal-600 shadow-xs'
                                : 'bg-white  text-slate-600  border-slate-200  hover:border-teal-300'
                            }`}
                          >
                            {preset}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
 <div className="sm:col-span-2 p-3 rounded-xl bg-teal-50/80  border border-teal-200  text-teal-900  flex flex-col justify-center gap-1">
                      <span className="font-bold text-[11px] flex items-center gap-1">
 <span> Mode Otomatis</span>
                      </span>
 <p className="text-[10px] text-teal-800  leading-snug">
                        AI akan memindai dan mengekstrak semua soal yang ditemukan dalam dokumen tanpa batasan maksimal.
                      </p>
                    </div>
                  )}

                  <div>
 <label className="font-semibold text-slate-600  block mb-1">
                      Target Jenjang:
                    </label>
                    <select
                      value={gradeLevel}
                      onChange={(e) => setGradeLevel(e.target.value)}
                      className="w-full p-2 rounded-xl border border-slate-300  bg-white  text-slate-800  focus:outline-none"
                    >
                      <option value="SD">SD / MI</option>
                      <option value="SMP">SMP / MTs</option>
                      <option value="SMA">SMA / SMK</option>
                      <option value="Umum">Umum</option>
                    </select>
                  </div>

                  <div className="sm:col-span-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-1">
 <label className="font-semibold text-slate-600  block">
                        Preferensi Tipe Soal:
                      </label>
 <span className="text-[10px] text-slate-500 ">
                        Kosongkan jumlah → AI deteksi otomatis dari file
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      {QUESTION_TYPE_OPTIONS.map((opt) => {
                        const active = typeSelection[opt.value];
                        return (
                          <div
                            key={opt.value}
                            className={`rounded-xl border p-2.5 space-y-1.5 transition-colors ${
                              active
                                ? 'border-teal-400 bg-teal-50/70  '
                                : 'border-slate-200  bg-white  '
                            }`}
                          >
                            <label className="flex items-center gap-2 cursor-pointer select-none">
                              <input
                                type="checkbox"
                                checked={active}
                                onChange={() => toggleQuestionType(opt.value)}
                                className="w-3.5 h-3.5 accent-teal-600 cursor-pointer"
                              />
                              <span className={`text-[11px] font-bold ${active ? 'text-teal-900 ' : 'text-slate-500 '}`}>
                                {opt.label}
                              </span>
                            </label>
                            <input
                              type="number"
                              min={1}
                              inputMode="numeric"
                              disabled={!active}
                              value={typeCounts[opt.value]}
                              onChange={(e) => setTypeCounts((prev) => ({ ...prev, [opt.value]: e.target.value }))}
                              placeholder={active ? `Jumlah (otomatis)` : 'Tidak dipakai'}
                              title={opt.hint}
                              className="w-full p-1.5 rounded-lg border border-slate-300  bg-white  text-slate-800  text-xs font-semibold focus:outline-none focus:border-teal-500 disabled:opacity-50 disabled:cursor-not-allowed"
                            />
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>

              {/* Loading State during AI processing */}
              {isLoading && (
 <div className="p-6 rounded-2xl bg-teal-50  border border-teal-200  text-center space-y-3">
                  <div className="relative flex items-center justify-center w-20 h-20 mx-auto">
 <div className="absolute inset-0 rounded-2xl bg-teal-500/20  animate-ping" />
                    <div className="relative w-16 h-16 rounded-2xl bg-gradient-to-tr from-teal-600 via-cyan-500 to-indigo-600 p-[2px] shadow-lg">
 <div className="w-full h-full rounded-[14px] bg-white  flex items-center justify-center text-teal-600 ">
                        <Sparkles className="w-8 h-8 animate-spin-slow text-teal-500" />
                      </div>
                    </div>
                  </div>
                  <div className="space-y-1">
 <span className="font-bold text-sm text-teal-900  block">
                      AI Sedang Memproses Dokumen Anda...
                    </span>
 <p className="text-xs text-teal-700 ">{statusStep}</p>
                  </div>
                </div>
              )}
            </>
          ) : (
            /* Result Preview of Extracted Quiz */
            <div className="space-y-4">
 <div className="p-4 rounded-2xl bg-[var(--paper-2)]   border border-teal-200  space-y-2">
                <div className="flex items-center justify-between">
 <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-[var(--signal)] text-[var(--on-accent)] ">
                    Ekstraksi Berhasil
                  </span>
 <span className="font-mono text-xs font-bold text-slate-700  bg-white  px-2 py-0.5 rounded-md border border-teal-200 ">
                    PIN: {extractedQuiz.code}
                  </span>
                </div>

 <h3 className="font-bold text-base text-slate-900 break-words">{extractedQuiz.title}</h3>
 <p className="text-xs text-slate-600 break-words">{extractedQuiz.description}</p>

 <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-slate-500 ">
 <span className="bg-white  px-2 py-0.5 rounded-md border border-teal-200  font-semibold text-teal-800 ">
                     {extractedQuiz.questions.length} Soal
                  </span>
                  {extractedQuiz.categories?.map((cat) => (
 <span key={cat} className="bg-white  px-2 py-0.5 rounded-md border border-slate-200  text-slate-700 ">
                       {cat}
                    </span>
                  ))}
                </div>
              </div>

              {questionsNeedingImage > 0 && (
                <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-300 text-amber-800 text-xs flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    <strong>{questionsNeedingImage} soal</strong> merujuk gambar/diagram pada dokumen asli. Teks
                    soalnya tetap diambil tanpa gambar, jadi tambahkan gambarnya secara manual lewat tombol
                    “Unggah Gambar Soal” di editor kuis. Soal tersebut ditandai <strong>Butuh gambar</strong> di
                    daftar berikut.
                  </span>
                </div>
              )}

              {/* List of extracted questions */}
              <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
 <span className="text-xs font-bold text-slate-500  uppercase tracking-wider block">
                  Daftar Soal yang Terdeteksi:
                </span>

                {extractedQuiz.questions.map((q, qIdx) => (
 <div key={q.id || qIdx} className="p-3.5 rounded-xl bg-slate-50  border border-slate-200  text-xs space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2">
 <span className="w-5 h-5 rounded-md bg-teal-100  text-teal-800  font-bold text-[10px] flex items-center justify-center shrink-0">
                          {qIdx + 1}
                        </span>
 <span className="font-bold text-slate-800  leading-snug">{q.text}</span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {q.needsImage && (
 <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 border border-amber-300 text-amber-800">
                            Butuh gambar
                          </span>
                        )}
 <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-white  border border-slate-200  text-slate-600 ">
                          {q.type === 'multiple_choice' ? 'Pilihan Ganda' : q.type === 'short_answer' ? 'Isian Singkat' : 'Menjodohkan'}
                        </span>
                      </div>
                    </div>

                    {q.type === 'multiple_choice' && (
                      <div className="grid grid-cols-2 gap-1 pl-7 text-[11px]">
                        {(q.options || []).map((opt, oIdx) => (
                          <div
                            key={oIdx}
                            className={`p-1.5 rounded-lg truncate ${
                              oIdx === q.correctOption ? 'bg-emerald-100  text-emerald-900  font-bold border border-emerald-200 ' : 'bg-white  text-slate-600  border border-slate-200 '
                            }`}
                          >
                            {String.fromCharCode(65 + oIdx)}. {opt}
                          </div>
                        ))}
                      </div>
                    )}

                    {q.type === 'short_answer' && (
 <div className="pl-7 text-[11px] text-slate-600 ">
                        Kunci: <strong className="text-emerald-800 ">{(q.acceptedAnswers || []).join(' / ')}</strong>
                      </div>
                    )}

                    {q.type === 'matching' && (
                      <div className="pl-7 space-y-0.5 text-[11px]">
                        {(q.matchingPairs || []).map((p, pIdx) => (
 <div key={pIdx} className="flex items-center gap-1.5 text-slate-700 ">
                            <span>{p.left}</span>
 <span className="text-slate-400"></span>
 <strong className="text-indigo-800 ">{p.right}</strong>
                          </div>
                        ))}
                      </div>
                    )}

                    {q.explanation && (
 <p className="pl-7 text-[11px] text-slate-500  italic">
                         {q.explanation}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
 <div className="p-4 sm:p-6 border-t border-slate-100  flex items-center justify-end gap-3 transition-colors">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2.5 rounded-xl border border-slate-200  text-slate-600  font-semibold text-xs hover:bg-slate-50  transition-colors cursor-pointer"
          >
            Batal
          </button>

          {!extractedQuiz ? (
            <button
              type="button"
              onClick={handleExtract}
              disabled={isLoading || isPreparingFile || !selectedFile}
              className="px-6 py-2.5 rounded-xl bg-gradient-to-r from-teal-500 to-emerald-500 hover:from-teal-600 hover:to-emerald-600 text-white font-bold text-xs shadow-md transition-all flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isLoading ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>Mengekstrak Soal...</span>
                </>
              ) : isPreparingFile ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>Membaca Berkas...</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" />
                  <span>Ekstrak Soal dengan AI</span>
                </>
              )}
            </button>
          ) : (
            <button
              type="button"
              onClick={handleApplyQuiz}
              className="px-6 py-2.5 rounded-xl bg-gradient-to-r from-teal-500 to-emerald-500 hover:from-teal-600 hover:to-emerald-600 text-white font-bold text-xs shadow-md transition-all flex items-center gap-2"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>Simpan ke Kuis Saya</span>
            </button>
          )}
        </div>

      </div>
    </div>
  );
};
