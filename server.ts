import express, { NextFunction, Request, Response } from 'express';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';
import { gradeShortAnswersWithAi } from './server/shortAnswerAi.js';
import { ExamApiError, checkExamAnswer, loadExamByCode, submitExamAnswers } from './server/examService.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const isProd = process.env.NODE_ENV === 'production';
const PORT = Number(process.env.PORT) || 3000;

const app = express();

// ==== Pembatas permintaan untuk endpoint AI ====
// Kuota Gemini dibayar per pemanggilan, jadi endpoint AI dibatasi per IP.
// Penghitung ini hidup di memori proses: di Vercel setiap instance punya hitungan
// sendiri, dan perangkat di balik satu NAT (lab sekolah) berbagi satu IP. Karena itu
// batasnya dibuat cukup longgar untuk satu kelas yang mengirim ujian bersamaan.
interface RateBucket {
  count: number;
  resetAt: number;
}

const RATE_BUCKETS_MAX_ENTRIES = 5000;

function createRateLimiter(options: { windowMs: number; max: number; message: string }) {
  const buckets = new Map<string, RateBucket>();

  const clientKey = (req: Request) => {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.trim()) {
      return forwarded.split(',')[0].trim();
    }
    return req.ip || req.socket?.remoteAddress || 'unknown';
  };

  // Buang entri kedaluwarsa agar Map tidak tumbuh tanpa batas (IP palsu / acak).
  const pruneExpired = (now: number) => {
    buckets.forEach((bucket, key) => {
      if (bucket.resetAt <= now) buckets.delete(key);
    });
  };

  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    if (buckets.size >= RATE_BUCKETS_MAX_ENTRIES) pruneExpired(now);

    const key = clientKey(req);
    const bucket = buckets.get(key);

    if (!bucket || bucket.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }

    if (bucket.count >= options.max) {
      const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({ error: options.message });
      return;
    }

    bucket.count += 1;
    next();
  };
}

// Pembuatan soal dan ekstraksi berkas adalah panggilan termahal: 10 permintaan/menit/IP.
const aiHeavyRateLimit = createRateLimiter({
  windowMs: 60_000,
  max: 10,
  message: 'Terlalu banyak permintaan AI dari jaringan ini. Tunggu satu menit lalu coba lagi.'
});

// Penilaian isian singkat dipanggil sekali per siswa saat mengirim ujian; satu kelas
// di balik satu IP bisa mengirim puluhan permintaan hampir bersamaan.
const aiGradingRateLimit = createRateLimiter({
  windowMs: 60_000,
  max: 60,
  message: 'Terlalu banyak permintaan penilaian dari jaringan ini. Tunggu satu menit lalu coba lagi.'
});

// Endpoint ujian dipanggil banyak perangkat sekaligus dari satu jaringan sekolah.
// Satu kelas berisi 30-40 perangkat di balik satu IP NAT, dan tiap siswa bisa memuat
// soal lebih dari sekali (muat ulang, pindah mode, ganti perangkat). Batas baca dibuat
// longgar supaya satu kelas tidak saling menghabiskan kuota.
const examReadRateLimit = createRateLimiter({
  windowMs: 60_000,
  max: 600,
  message: 'Terlalu banyak permintaan soal dari jaringan ini. Tunggu sebentar lalu coba lagi.'
});
const examAnswerRateLimit = createRateLimiter({
  windowMs: 60_000,
  max: 120,
  message: 'Terlalu banyak pemeriksaan jawaban dari jaringan ini. Tunggu sebentar lalu coba lagi.'
});
const examSubmitRateLimit = createRateLimiter({
  windowMs: 60_000,
  max: 60,
  message: 'Terlalu banyak pengiriman lembar jawaban dari jaringan ini. Tunggu satu menit lalu coba lagi.'
});

// Rute ekstraksi menerima berkas (data URL hingga ~3,5 MB dari klien) sehingga butuh
// batas lebih besar. Parser di bawahnya otomatis melewati body yang sudah dibaca.
app.use('/api/extract-quiz-from-file', express.json({ limit: '6mb' }));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// Initialize Gemini SDK with server-side environment key
function getGeminiClient(): GoogleGenAI | null {
  const key = process.env.GEMINI_API_KEY || '';
  if (!key) return null;
  return new GoogleGenAI({ apiKey: key });
}

function getFallbackMaterial(topic: string): string {
  const isAwangLong = /awang|kutai|mahakam|tenggarong|kalimantan/i.test(topic);
  if (isAwangLong) {
    return `BAHAN BACAAN MATERI: SEJARAH PERJUANGAN AWANG LONG & KUTAI KARTANEGARA\n\n1. Mengenal Panglima Awang Long\nAwang Long bergelar Senapati Pahlawan Sakti adalah seorang panglima perang yang memimpin perlawanan heroik rakyat Kesultanan Kutai Kartanegara ing Martadipura menentang agresi kolonial Belanda pada tahun 1844.\n\n2. Pertempuran di Sungai Mahakam\nMedan laga utama berpusat di perairan Sungai Mahakam dan benteng pertahanan Tenggarong, di mana armada rakyat berjuang mempertahankan kedaulatan tanah leluhur.\n\n3. Nilai Kepahlawanan\nKeteladanan Awang Long meliputi keberanian tanpa gentar, jiwa patriotisme membela tanah air, serta komitmen menjaga persatuan dan kelestarian budaya Kalimantan Timur.`;
  }
  return `BAHAN BACAAN & RINGKASAN MATERI: ${topic}\n\n1. Konsep Utama\nTopik mengenai "${topic}" membahas prinsip-prinsip fundamental, definisi esensial, serta analisis kontekstual yang mendalam.\n\n2. Poin Pembelajaran\n- Memahami terminologi dan ruang lingkup ${topic}.\n- Menelaah penerapan nyata serta studi kasus terkait.\n- Menguji pemahaman melalui evaluasi butir-butir soal latihan.\n\nSilakan baca ringkasan materi di atas dengan cermat sebelum mulai mengerjakan ujian kuis.`;
}

function adjustPointsTo100(questions: any[]): any[] {
  if (!questions || questions.length === 0) return [];
  const n = questions.length;
  const currentTotal = questions.reduce((sum, q) => sum + (Number(q.points) || 0), 0);

  if (currentTotal === 100) {
    return questions;
  }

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

interface GeminiCallRecord {
  timestamp: number;
  model: string;
  action: string;
  status: 'success' | 'retry' | 'failed';
  errorMessage?: string;
}

// Coerce a generated question into the requested type, keeping it usable in the quiz player.
function coerceQuestionType(q: any, type: string): any {
  if (type === 'multiple_choice') {
    return {
      ...q,
      type,
      options: Array.isArray(q.options) && q.options.length >= 2 ? q.options.slice(0, 4) : ['Jawaban benar', 'Pilihan B', 'Pilihan C', 'Pilihan D'],
      correctOption: typeof q.correctOption === 'number' ? q.correctOption : 0,
      acceptedAnswers: undefined,
      matchingPairs: undefined
    };
  }
  if (type === 'short_answer') {
    const fromOptions = q.options?.[typeof q.correctOption === 'number' ? q.correctOption : 0];
    return {
      ...q,
      type,
      options: undefined,
      correctOption: undefined,
      matchingPairs: undefined,
      acceptedAnswers: Array.isArray(q.acceptedAnswers) && q.acceptedAnswers.length ? q.acceptedAnswers : [String(fromOptions || 'jawaban')],
      caseSensitive: false
    };
  }
  return {
    ...q,
    type,
    options: undefined,
    correctOption: undefined,
    acceptedAnswers: undefined,
    matchingPairs: Array.isArray(q.matchingPairs) && q.matchingPairs.length
      ? q.matchingPairs
      : [{ id: 'p1', left: 'Istilah A', right: 'Pasangan A' }, { id: 'p2', left: 'Istilah B', right: 'Pasangan B' }]
  };
}

// Build a question list that follows the teacher's checklist (explicit counts + auto-detected types).
function applyTypePreferences(questions: any[], prefs: { type: string; count: number | null }[]): any[] {
  if (!prefs.length) return questions;
  const explicitOrder = prefs
    .filter((p) => p.count)
    .flatMap((p) => Array<string>(Math.min(p.count as number, 200)).fill(p.type));
  const autoTypes = prefs.filter((p) => p.count === null).map((p) => p.type);
  const autoSlots = autoTypes.length
    ? Array.from({ length: Math.max(questions.length - explicitOrder.length, autoTypes.length) }, (_, i) => autoTypes[i % autoTypes.length])
    : [];
  const order = [...explicitOrder, ...autoSlots].slice(0, 200);
  if (!order.length) return questions;
  return order.map((type, idx) => coerceQuestionType(questions[idx % questions.length], type));
}

const geminiCallHistory: GeminiCallRecord[] = [];

function recordGeminiCall(model: string, action: string, status: 'success' | 'retry' | 'failed', errorMessage?: string) {
  geminiCallHistory.push({
    timestamp: Date.now(),
    model,
    action,
    status,
    errorMessage
  });
  if (geminiCallHistory.length > 2000) {
    geminiCallHistory.splice(0, geminiCallHistory.length - 2000);
  }
}

// Helper to call Gemini with retry and fallback model on 503 / 429
async function generateGeminiWithRetry(
  genAI: GoogleGenAI,
  params: {
    contents: any;
    config?: any;
    action?: string;
  },
  models: string[] = ['gemini-3.1-flash-lite', 'gemini-3.8-flash', 'gemini-flash-latest']
): Promise<string> {
  let lastError: any = null;
  const actionName = params.action || 'gemini-generate';

  for (const model of models) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        if (attempt > 0) {
          console.log(`[Gemini] Retrying model ${model} (attempt ${attempt + 1})...`);
          await new Promise((r) => setTimeout(r, 1200));
        }
        const response = await genAI.models.generateContent({
          model,
          contents: params.contents,
          config: params.config
        });
        const text = response.text || '';
        if (text) {
          recordGeminiCall(model, actionName, attempt > 0 ? 'retry' : 'success');
          return text;
        }
      } catch (err: any) {
        lastError = err;
        const msg = err?.message || String(err);
        recordGeminiCall(model, actionName, 'failed', msg);
        console.warn(`[Gemini] Model ${model} attempt ${attempt + 1} error:`, msg);
        const isTransient = msg.includes('503') || msg.includes('high demand') || msg.includes('UNAVAILABLE') || msg.includes('429');
        if (!isTransient) {
          break;
        }
      }
    }
  }

  throw lastError;
}

// Fallback high-quality question generator if API key is unconfigured or rate limited
function getFallbackQuestions(topic: string, count: number = 5) {
  const isAwangLong = /awang|kutai|mahakam|tenggarong|kalimantan/i.test(topic);

  if (isAwangLong) {
    const list = [
      {
        id: 'q-demo-1',
        type: 'multiple_choice',
        category: 'Sejarah & Tokoh',
        points: 20,
        text: 'Siapakah Awang Long dalam sejarah Kesultanan Kutai Kartanegara?',
        options: [
          'Panglima perang tangguh yang memimpin perlawanan melawan penjajahan Belanda',
          'Raja pertama yang mendirikan Kerajaan Kutai Mulawarman',
          'Pedagang rempah dari Selat Malaka',
          'Penulis prasasti Yupa di abad ke-4'
        ],
        correctOption: 0,
        explanation: 'Awang Long bergelar Senapati Pahlawan Sakti adalah panglima Kesultanan Kutai Kartanegara ing Martadipura yang memimpin perlawanan rakyat melawan agresi Belanda pada tahun 1844 di Tenggarong.'
      },
      {
        id: 'q-demo-2',
        type: 'short_answer',
        category: 'Geografi Mahakam',
        points: 20,
        text: 'Di perairan sungai manakah pertempuran sengit antara armada Awang Long melawan kompeni Belanda terjadi?',
        acceptedAnswers: ['Mahakam', 'Sungai Mahakam'],
        caseSensitive: false,
        explanation: 'Pertempuran sengit terjadi di sepanjang Sungai Mahakam dan benteng pertahanan Tenggarong melawan armada perang Belanda pimpinan Kapten T.C. Bruijn.'
      },
      {
        id: 'q-demo-3',
        type: 'matching',
        category: 'Ekosistem & Budaya',
        points: 30,
        text: 'Jodohkan entitas khas Kalimantan Timur berikut dengan pasangannya!',
        matchingPairs: [
          { id: 'p1', left: 'Pesut Mahakam', right: 'Mamalia air tawar langka endemik' },
          { id: 'p2', left: 'Awang Long', right: 'Panglima Senapati Sakti Kutai' },
          { id: 'p3', left: 'Tenggarong', right: 'Pusat Kesultanan Kutai Kartanegara' }
        ],
        explanation: 'Pesut Mahakam dan pahlawan Awang Long adalah ikon tak terpisahkan dari bumi Kutai Kartanegara.'
      },
      {
        id: 'q-demo-4',
        type: 'multiple_choice',
        category: 'Kepahlawanan',
        points: 15,
        text: 'Nilai keteladanan luhur yang dapat dipetik dari perjuangan Pahlawan Awang Long adalah...',
        options: [
          'Keberanian membela kedaulatan tanah air dan persatuan rakyat',
          'Sikap mudah menyerah saat menghadapi musuh',
          'Menghindari tanggung jawab bela negara',
          'Mementingkan kepentingan pribadi di atas bangsa'
        ],
        correctOption: 0,
        explanation: 'Awang Long gugur sebagai kusuma bangsa dalam mempertahankan tanah Kutai demi kehormatan dan kemerdekaan generasi penerus.'
      },
      {
        id: 'q-demo-5',
        type: 'short_answer',
        category: 'Kepahlawanan',
        points: 15,
        text: 'Lengkapi gelar kehormatan sakti yang dianugerahkan Sultan kepada Awang Long: Senapati...',
        acceptedAnswers: ['Sakti', 'Pahlawan Sakti', 'Senapati Sakti'],
        caseSensitive: false,
        explanation: 'Awang Long bergelar Pangeran Senapati Sakti atas jasa kepemimpinan angkatan perangnya.'
      }
    ];
    if (count <= list.length) {
      return adjustPointsTo100(list.slice(0, count));
    }
    // If requested more than sample list, generate additional contextual questions
    const extra = Array.from({ length: count - list.length }, (_, idx) => {
      const i = list.length + idx + 1;
      return {
        id: `q-demo-extra-${i}`,
        type: i % 2 === 0 ? 'multiple_choice' : 'short_answer',
        category: 'Sejarah & Ekosistem Mahakam',
        points: 20,
        text: `Pertanyaan Soal #${i}: Bagaimana keterkaitan nilai perjuangan Awang Long dengan pelestarian identitas Kutai Kartanegara?`,
        options: [
          'Menjadi fondasi kearifan lokal dalam menjaga persatuan dan kelestarian alam',
          'Hanya relevan pada masa penjajahan kolonial',
          'Tidak memiliki pengaruh terhadap kebudayaan saat ini',
          'Mengabaikan hubungan sosial masyarakat perairan'
        ],
        correctOption: 0,
        acceptedAnswers: ['Persatuan', 'Kearifan lokal', 'Kelestarian'],
        caseSensitive: false,
        explanation: 'Nilai perjuangan pahlawan dan ekosistem Sungai Mahakam menjadi warisan luhur masyarakat Kutai yang terus dijaga.'
      };
    });
    return adjustPointsTo100([...list, ...extra]);
  }

  // Generic fallback generator based on topic
  const generic = Array.from({ length: count }, (_, i) => {
    if (i % 3 === 1) {
      return {
        id: `q-gen-${Date.now()}-${i}`,
        type: 'short_answer',
        category: topic,
        points: 20,
        text: `Pertanyaan Isian Singkat #${i + 1} terkait materi: ${topic}. Sebutkan kata kunci utamanya!`,
        acceptedAnswers: [topic, `${topic} Dasar`],
        caseSensitive: false,
        explanation: `Pemahaman inti materi ${topic} sangat esensial.`
      };
    }
    if (i % 3 === 2) {
      return {
        id: `q-gen-${Date.now()}-${i}`,
        type: 'matching',
        category: topic,
        points: 20,
        text: `Jodohkan istilah-istilah terkait ${topic} (Soal #${i + 1}):`,
        matchingPairs: [
          { id: `p-${i}-1`, left: `Konsep A (${topic})`, right: `Definisi A` },
          { id: `p-${i}-2`, left: `Konsep B (${topic})`, right: `Definisi B` }
        ],
        explanation: `Hubungan antar konsep dalam ${topic}.`
      };
    }
    return {
      id: `q-gen-${Date.now()}-${i}`,
      type: 'multiple_choice',
      category: topic,
      points: 20,
      text: `Pertanyaan Pilihan Ganda #${i + 1} terkait: ${topic}. Manakah pernyataan yang paling tepat?`,
      options: [
        `Konsep dasar yang benar mengenai ${topic}`,
        `Fakta pendukung sekunder dari ${topic}`,
        `Miskonsepsi umum terkait ${topic}`,
        `Pernyataan yang kurang tepat mengenai ${topic}`
      ],
      correctOption: 0,
      explanation: `Penjelasan edukatif: Konsep dasar ${topic} sangat esensial untuk dipahami siswa.`
    };
  });
  return adjustPointsTo100(generic);
}

// ==========================================
// LOCAL AI (OLLAMA) INTEGRATION
// ==========================================
const OLLAMA_BASE_URL = process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434';
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || 'qwen2.5:latest';
const AI_PROVIDER = (process.env.AI_PROVIDER || 'auto').toLowerCase();

async function testOllamaConnection(): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 1500);
    const res = await fetch(`${OLLAMA_BASE_URL}/api/tags`, { signal: controller.signal });
    clearTimeout(timeout);
    return res.ok;
  } catch {
    return false;
  }
}

async function callOllama(prompt: string, options: { model?: string; images?: string[] } = {}): Promise<string> {
  const model = options.model || OLLAMA_MODEL;
  const res = await fetch(`${OLLAMA_BASE_URL}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      prompt,
      format: 'json',
      stream: false,
      images: options.images
    })
  });
  if (!res.ok) {
    throw new Error(`Ollama API error [${res.status}]: ${res.statusText}`);
  }
  const data = (await res.json()) as any;
  return data.response || '';
}

async function streamOllama(
  prompt: string,
  onChunk: (chunk: string) => void,
  options: { model?: string } = {}
): Promise<string> {
  const model = options.model || OLLAMA_MODEL;
  const res = await fetch(`${OLLAMA_BASE_URL}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      prompt,
      format: 'json',
      stream: true
    })
  });
  if (!res.ok || !res.body) {
    throw new Error(`Ollama stream error [${res.status}]: ${res.statusText}`);
  }

  const reader = (res.body as any).getReader();
  const decoder = new TextDecoder();
  let fullText = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const raw = decoder.decode(value, { stream: true });
    const lines = raw.split('\n').filter(Boolean);
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line);
        if (parsed.response) {
          fullText += parsed.response;
          onChunk(parsed.response);
        }
      } catch {}
    }
  }

  return fullText;
}

async function determineActiveAI(): Promise<'gemini' | 'ollama' | 'fallback'> {
  if (AI_PROVIDER === 'ollama') {
    const ok = await testOllamaConnection();
    return ok ? 'ollama' : 'fallback';
  }
  if (AI_PROVIDER === 'gemini') {
    return getGeminiClient() ? 'gemini' : 'fallback';
  }
  // 'auto' mode: prefer Gemini if API key is set, otherwise check if Ollama is running locally
  if (getGeminiClient()) return 'gemini';
  const ollamaOk = await testOllamaConnection();
  if (ollamaOk) return 'ollama';
  return 'fallback';
}

/**
 * Meminta model menilai isian singkat dengan batas waktu server. Dipakai endpoint
 * penilaian lama dan endpoint kirim lembar jawaban ujian.
 */
async function generateShortAnswerText(
  prompt: string,
  action: string,
  provider?: 'gemini' | 'ollama'
): Promise<string> {
  const activeAI = provider ?? (await determineActiveAI());
  if (activeAI === 'fallback') {
    throw new Error('Mesin AI belum tersedia untuk menilai isian singkat.');
  }

  let timeoutHandle: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutHandle = setTimeout(() => reject(new Error('Waktu penilaian AI isian singkat habis')), 20000);
  });

  try {
    return await Promise.race([
      activeAI === 'ollama'
        ? callOllama(prompt)
        : generateGeminiWithRetry(
            getGeminiClient()!,
            {
              contents: prompt,
              config: { responseMimeType: 'application/json' },
              action
            },
            ['gemini-3.1-flash-lite', 'gemini-3.8-flash', 'gemini-flash-latest']
          ),
      timeoutPromise
    ]);
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
  }
}

// SSE Streaming AI Quiz Generator Endpoint
app.get('/api/generate-quiz-stream', aiHeavyRateLimit, async (req: Request, res: Response) => {
  const topic = String(req.query.topic || 'Sejarah Awang Long dan Kutai');
  const gradeLevel = String(req.query.gradeLevel || 'SMP');
  const count = Math.max(Number(req.query.count) || 5, 1);
  const difficulty = String(req.query.difficulty || 'Sedang');

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  const sendEvent = (event: string, data: any) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  const activeAI = await determineActiveAI();

  if (activeAI === 'fallback') {
    // Stream simulation with smart curated data
    sendEvent('status', { message: 'Merancang kisi-kisi soal interaktif...' });
    await new Promise((r) => setTimeout(r, 600));

    sendEvent('status', { message: 'Menyusun pilihan jawaban dan kunci edukatif...' });
    await new Promise((r) => setTimeout(r, 800));

    const questions = getFallbackQuestions(topic, count);
    sendEvent('status', { message: 'Menyelesaikan kuis Awang Long Quiz...' });
    await new Promise((r) => setTimeout(r, 400));

    sendEvent('complete', {
      title: `Kuis ${topic}`,
      description: `Kuis online interaktif materi ${topic} untuk tingkat ${gradeLevel} (${difficulty}).`,
      subject: topic,
      gradeLevel,
      materialContent: getFallbackMaterial(topic),
      questions
    });
    res.end();
    return;
  }

  const prompt = `Anda adalah asisten kurikulum cerdas untuk platform kuis interaktif "Awang Long Quiz".
Tugas Anda: Buat kuis sebanyak ${count} soal pilihan ganda tentang: "${topic}".
Tingkat pendidikan: ${gradeLevel}.
Tingkat kesulitan: ${difficulty}.

Instruksi Khusus:
1. Soal harus edukatif, menstimulasi penalaran (HOTS jika tingkat SMP/SMA), dan relevan dengan kurikulum Indonesia.
2. Setiap soal memiliki tepat 4 opsi pilihan jawaban (A, B, C, D).
3. Berikan 'correctOption' berupa indeks angka (0 = A, 1 = B, 2 = C, 3 = D).
4. Berikan 'explanation' singkat dan mendidik yang menjelaskan mengapa jawaban tersebut benar.
5. Berikan 'materialContent' berupa teks bahan bacaan atau ringkasan materi pembelajaran yang komprehensif untuk dibaca siswa di awal kuis.
6. TENTUKAN POIN: Tentukan poin untuk setiap soal secara otomatis dengan membagi 100 dengan total jumlah soal yang dibuat (${count}). Berikan variasi poin kecil berdasarkan tingkat kesulitan (${difficulty}) pada soal-soal tertentu (misal: soal sulit lebih besar, mudah lebih kecil), namun PASTIKAN TOTAL POIN dari seluruh soal tepat berjumlah 100.
7. Format output WAJIB HANYA berupa JSON valid tanpa markdown pembungkus (tanpa \`\`\`json).

Contoh skema JSON:
{
  "title": "Kuis: ...",
  "description": "Deskripsi singkat kuis...",
  "subject": "${topic}",
  "materialContent": "Bahan bacaan ringkasan materi...",
  "questions": [
    {
      "id": "q1",
      "text": "Pertanyaan...",
      "options": ["Opsi A", "Opsi B", "Opsi C", "Opsi D"],
      "correctOption": 0,
      "explanation": "Penjelasan...",
      "points": 20
    }
  ]
}`;

  try {
    let fullText = '';

    if (activeAI === 'ollama') {
      sendEvent('status', { message: `Menghubungkan ke Local AI (Ollama: ${OLLAMA_MODEL})...` });
      fullText = await streamOllama(prompt, (chunk) => {
        sendEvent('chunk', { chunk });
      });
    } else {
      const genAI = getGeminiClient()!;
      sendEvent('status', { message: 'Menghubungkan ke Google AI Studio (Gemini 3.8 Flash)...' });
      const responseStream = await genAI.models.generateContentStream({
        model: 'gemini-3.8-flash',
        contents: prompt,
        config: {
          responseMimeType: 'application/json'
        }
      });

      for await (const chunk of responseStream) {
        const text = chunk.text;
        if (text) {
          fullText += text;
          sendEvent('chunk', { chunk: text });
        }
      }
    }

    try {
      const cleaned = fullText.trim().replace(/^```json\s*/, '').replace(/```$/, '');
      const parsed = JSON.parse(cleaned);
      sendEvent('complete', {
        title: parsed.title || `Kuis ${topic}`,
        description: parsed.description || `Kuis edukasi ${topic}`,
        subject: parsed.subject || topic,
        gradeLevel,
        materialContent: parsed.materialContent || getFallbackMaterial(topic),
        questions: (parsed.questions || []).map((q: any, idx: number) => ({
          id: q.id || `ai-q-${idx + 1}`,
          type: q.type || 'multiple_choice',
          category: q.category || topic,
          points: q.points || 20,
          text: q.text || `Soal ${idx + 1}`,
          options: Array.isArray(q.options) && q.options.length >= 2 ? q.options : ['A', 'B', 'C', 'D'],
          correctOption: typeof q.correctOption === 'number' ? q.correctOption : 0,
          acceptedAnswers: Array.isArray(q.acceptedAnswers) ? q.acceptedAnswers : undefined,
          matchingPairs: Array.isArray(q.matchingPairs) ? q.matchingPairs : undefined,
          explanation: q.explanation || 'Pembahasan materi terkait.'
        }))
      });
    } catch (parseErr) {
      console.warn('JSON parse error from stream, falling back to curated:', parseErr);
      const fallback = getFallbackQuestions(topic, count);
      sendEvent('complete', {
        title: `Kuis ${topic}`,
        description: `Kuis online interaktif ${topic}`,
        subject: topic,
        gradeLevel,
        materialContent: getFallbackMaterial(topic),
        questions: fallback
      });
    }
  } catch (err: any) {
    console.error('AI Generation Error:', err);
    sendEvent('status', { message: 'Beralih ke mode cerdas cepat...' });
    const fallback = getFallbackQuestions(topic, count);
    sendEvent('complete', {
      title: `Kuis ${topic}`,
      description: `Kuis materi ${topic}`,
      subject: topic,
      gradeLevel,
      questions: fallback
    });
  }

  res.end();
});

// JSON Post endpoint for direct AI generation
app.post('/api/generate-quiz', aiHeavyRateLimit, async (req: Request, res: Response) => {
  const { topic = 'Sejarah Awang Long dan Kutai', gradeLevel = 'SMP', count: rawCount = 5, difficulty = 'Sedang' } = req.body;
  const count = Math.max(Number(rawCount) || 5, 1);
  const activeAI = await determineActiveAI();

  if (activeAI === 'fallback') {
    const fallback = getFallbackQuestions(topic, count);
    return res.json({
      title: `Kuis ${topic}`,
      description: `Kuis online materi ${topic} untuk jenjang ${gradeLevel}.`,
      subject: topic,
      gradeLevel,
      questions: fallback
    });
  }

  try {
    const prompt = `Anda adalah asisten kurikulum cerdas "Awang Long Quiz".
Buat kuis sebanyak ${count} soal pilihan ganda tentang topik: "${topic}".
Tingkat pendidikan: ${gradeLevel}. Tingkat kesulitan: ${difficulty}.

Instruksi Khusus:
- TENTUKAN POIN: Tentukan poin untuk setiap soal secara otomatis dengan membagi 100 dengan total jumlah soal yang dibuat (${count}). Berikan variasi poin kecil berdasarkan tingkat kesulitan (${difficulty}) pada soal-soal tertentu (misal: soal sulit lebih besar, mudah lebih kecil), namun PASTIKAN TOTAL POIN dari seluruh soal tepat berjumlah 100.
- Keluarkan HANYA JSON valid dengan skema:
{
  "title": "string",
  "description": "string",
  "subject": "string",
  "questions": [
    {
      "id": "q1",
      "text": "pertanyaan",
      "options": ["A", "B", "C", "D"],
      "correctOption": 0,
      "explanation": "alasan jawaban benar",
      "points": 20
    }
  ]
}`;

    let text = '';
    if (activeAI === 'ollama') {
      text = await callOllama(prompt);
    } else {
      const genAI = getGeminiClient()!;
      text = await generateGeminiWithRetry(genAI, {
        contents: prompt,
        config: {
          responseMimeType: 'application/json'
        }
      });
    }

    const cleaned = text.trim().replace(/^```json\s*/, '').replace(/```$/, '');
    const data = JSON.parse(cleaned);
    if (Array.isArray(data.questions)) {
      data.questions = adjustPointsTo100(data.questions);
    }
    res.json(data);
  } catch (err: any) {
    console.error('Gemini API error in POST:', err);
    const fallback = getFallbackQuestions(topic, count);
    res.json({
      title: `Kuis ${topic}`,
      description: `Kuis materi ${topic} jenjang ${gradeLevel}`,
      subject: topic,
      gradeLevel,
      questions: fallback
    });
  }
});

// AI Document / File Question Extractor Endpoint
app.post('/api/extract-quiz-from-file', aiHeavyRateLimit, async (req: Request, res: Response) => {
  const {
    base64Data,
    mimeType = 'text/plain',
    fileName = 'dokumen.txt',
    textContent = '',
    targetCount = 0,
    isUnlimited = false,
    preferredType = 'campuran',
    typePreferences = [],
    gradeLevel = 'SMP'
  } = req.body;

  const rawNum = Number(targetCount);
  const unlimitedMode = isUnlimited === true || targetCount === 'all' || targetCount === 0 || rawNum === 0 || isNaN(rawNum);
  const count = unlimitedMode ? null : Math.max(rawNum, 1);
  const activeAI = await determineActiveAI();

  const TYPE_LABELS: Record<string, string> = {
    multiple_choice: 'Pilihan Ganda',
    short_answer: 'Isian Singkat',
    matching: 'Menjodohkan'
  };

  // Checklist tipe soal dari guru: count null = AI mendeteksi jumlahnya otomatis dari file
  const typePrefs: { type: string; count: number | null }[] = (Array.isArray(typePreferences) ? typePreferences : [])
    .filter((p: any) => p && TYPE_LABELS[p?.type])
    .map((p: any) => {
      const n = Number(p.count);
      return { type: String(p.type), count: Number.isFinite(n) && n > 0 ? Math.max(1, Math.floor(n)) : null };
    });
  const explicitTypeTotal = typePrefs.reduce((sum, p) => sum + (p.count || 0), 0);
  const autoTypeCount = typePrefs.filter((p) => p.count === null).length;

  if (activeAI === 'fallback') {
    // Intelligent fallback for demo when no AI key is provided
    const topicExtracted = fileName.replace(/\.[^/.]+$/, '').replace(/[-_]/g, ' ');
    const effectiveCount = explicitTypeTotal > 0
      ? explicitTypeTotal + autoTypeCount * 2
      : unlimitedMode ? 10 : count!;
    const baseFallback = getFallbackQuestions(topicExtracted, effectiveCount);
    const fallback = applyTypePreferences(baseFallback, typePrefs);

    return res.json({
      title: `Kuis dari File: ${fileName.replace(/\.[^/.]+$/, '')}`,
      description: `Kuis hasil analisis dan ekstraksi otomatis tanpa batasan dari dokumen "${fileName}" (Jenjang ${gradeLevel}).`,
      subject: topicExtracted || 'Materi Umum',
      gradeLevel,
      categories: ['Ekstraksi Dokumen Lengkap', 'Materi Inti'],
      materialContent: textContent || getFallbackMaterial(topicExtracted),
      questions: fallback
    });
  }

  try {
    const typeSpecification = typePrefs.length === 0
      ? `- Preferensi Tipe Soal: ${preferredType} (Jika 'campuran', sertakan kombinasi variatif: 'multiple_choice', 'short_answer', dan 'matching').`
      : [
          `- Tipe soal yang dipilih guru (checklist aktif): ${typePrefs.map((p) => `${TYPE_LABELS[p.type]} ('${p.type}')`).join(', ')}. JANGAN membuat tipe soal di luar daftar ini.`,
          ...typePrefs.map((p) => p.count
            ? `  • ${TYPE_LABELS[p.type]} ('${p.type}'): buat TEPAT ${p.count} butir soal.`
            : `  • ${TYPE_LABELS[p.type]} ('${p.type}'): jumlah tidak ditentukan guru — deteksi otomatis: hitung dan ekstrak seluruh soal tipe ini yang benar-benar ada di file; bila file berisi materi bacaan tanpa soal jadi, tentukan jumlah yang wajar dan proporsional.`)
        ].join('\n');

    const questionGoal = explicitTypeTotal > 0
      ? `TUGAS UTAMA: Analisis file dokumen/gambar yang dilampirkan bernama "${fileName}".
Ekstrak/susun butir soal dengan tipe dan jumlah sesuai rincian pada Spesifikasi Kuis di bawah. Untuk tipe yang jumlahnya tidak ditentukan, deteksi otomatis dari isi file.`
      : unlimitedMode
      ? `TUGAS UTAMA: Analisis file dokumen/gambar yang dilampirkan bernama "${fileName}".
Ekstrak SELURUH butir soal, latihan evaluasi, dan pertanyaan yang terdapat dalam dokumen tersebut secara lengkap dan tuntas TANPA BATASAN JUMLAH (ekstrak 100% semua soal yang ada dalam file, berapapun jumlahnya).
Jika dokumen berupa modul/materi ajar bacaan (bukan lembar soal jadi), buatkan butir-butir soal komprehensif yang menguji setiap bab, sub-topik, dan konsep penting secara mendalam tanpa memotong atau membatasi jumlah butir soal.`
      : `TUGAS UTAMA: Analisis file dokumen/gambar yang dilampirkan bernama "${fileName}".
Ekstrak butir-butir soal yang terdapat dalam dokumen tersebut, atau rancang kuis sebanyak ${count} butir soal berkualitas tinggi berdasarkan isi materi dokumen ini tanpa batasan artifisial.`;

    const prompt = `Anda adalah asisten kurikulum AI "Awang Long Quiz".
${questionGoal}

Spesifikasi Kuis:
- Target Jenjang: ${gradeLevel}
${typeSpecification}
- Untuk 'multiple_choice': Wajib 4 pilihan options (A, B, C, D) dan correctOption (indeks 0, 1, 2, atau 3).
- Untuk 'short_answer': Wajib acceptedAnswers (array kata kunci jawaban benar yang fleksibel).
- Untuk 'matching': Wajib matchingPairs (array objek { id, left, right } minimal 2-4 pasang).
- Tetapkan poin yang adil. Pastikan total poin dari seluruh soal berjumlah tepat 100 dengan membagi 100 dengan total soal dan menyesuaikan berdasarkan tingkat kompleksitas soal.
- Berikan kategori materi (category) dan pembahasan edukatif (explanation) untuk setiap soal.
- Jika soal asli merujuk pada gambar, diagram, grafik, atau foto (misalnya "perhatikan gambar berikut"), pertahankan kalimat rujukan tersebut apa adanya pada "text". Jangan menghapus rujukan itu, jangan menggambarkannya, dan jangan menambahkan gambar karena gambar tidak ikut diekstrak.
- Berikan 'materialContent' berupa ringkasan bahan bacaan atau teks materi lengkap dari dokumen untuk dibaca siswa di awal kuis.

Keluarkan HANYA JSON valid tanpa blok markdown tambahan (\`\`\`json):
{
  "title": "string (Judul kuis representatif dari dokumen)",
  "description": "string (Ringkasan isi dokumen)",
  "subject": "string (Mata pelajaran terdeteksi)",
  "gradeLevel": "${gradeLevel}",
  "categories": ["Kategori 1", "Kategori 2"],
  "materialContent": "string (Bahan bacaan / teks materi lengkap)",
  "questions": [
    {
      "id": "q1",
      "type": "multiple_choice",
      "category": "Kategori",
      "points": 20,
      "text": "Pertanyaan...",
      "options": ["A", "B", "C", "D"],
      "correctOption": 0,
      "explanation": "Penjelasan..."
    },
    {
      "id": "q2",
      "type": "short_answer",
      "category": "Kategori",
      "points": 20,
      "text": "Pertanyaan isian...",
      "acceptedAnswers": ["Jawaban 1", "Jawaban Alternatif"],
      "explanation": "Penjelasan..."
    },
    {
      "id": "q3",
      "type": "matching",
      "category": "Kategori",
      "points": 30,
      "text": "Jodohkan istilah berikut...",
      "matchingPairs": [
        { "id": "p1", "left": "Kiri 1", "right": "Kanan 1" },
        { "id": "p2", "left": "Kiri 2", "right": "Kanan 2" }
      ],
      "explanation": "Penjelasan..."
    }
  ]
}`;

    let text = '';
    const cleanBase64 = base64Data ? base64Data.replace(/^data:[^;]+;base64,/, '') : undefined;

    if (activeAI === 'ollama') {
      const fullPrompt = textContent
        ? `${prompt}\n\nIsi teks dokumen:\n\n${textContent.slice(0, 150000)}`
        : prompt;
      text = await callOllama(fullPrompt, {
        images: cleanBase64 && mimeType.startsWith('image/') ? [cleanBase64] : undefined
      });
    } else {
      const genAI = getGeminiClient()!;
      let contentsParts: any[] = [{ text: prompt }];

      if (base64Data) {
        contentsParts.push({
          inlineData: {
            mimeType: mimeType || 'application/pdf',
            data: cleanBase64!
          }
        });
      } else if (textContent) {
        contentsParts.push({
          text: `Isi teks dokumen:\n\n${textContent.slice(0, 500000)}`
        });
      }

      text = await generateGeminiWithRetry(genAI, {
        contents: [
          {
            role: 'user',
            parts: contentsParts
          }
        ],
        config: {
          responseMimeType: 'application/json'
        },
        action: 'extract-quiz-from-file'
      });
    }

    const cleaned = text.trim().replace(/^```json\s*/, '').replace(/```$/, '');
    const data = JSON.parse(cleaned);

    if (Array.isArray(data.questions)) {
      data.questions = adjustPointsTo100(data.questions);
    }

    res.json(data);
  } catch (err: any) {
    console.warn('[Gemini] File Extraction using fallback due to API high demand / error:', err?.message || err);
    const topicExtracted = fileName.replace(/\.[^/.]+$/, '').replace(/[-_]/g, ' ');
    const effectiveCount = unlimitedMode ? 10 : count!;
    const fallback = getFallbackQuestions(topicExtracted, effectiveCount);

    res.json({
      title: `Kuis dari File: ${fileName.replace(/\.[^/.]+$/, '')}`,
      description: `Kuis hasil analisis materi file "${fileName}".`,
      subject: topicExtracted,
      gradeLevel,
      categories: ['Hasil Ekstraksi', topicExtracted],
      materialContent: textContent || getFallbackMaterial(topicExtracted),
      questions: fallback
    });
  }
});

// Endpoint to monitor AI engine usage, rate limit quota (RPM & RPD), and operational health
app.get('/api/gemini-usage', async (_req: Request, res: Response) => {
  res.setHeader('Content-Type', 'application/json');
  try {
    const genAI = getGeminiClient();
    const ollamaOnline = await testOllamaConnection().catch(() => false);
    const activeAI = await determineActiveAI().catch(() => (genAI ? 'gemini' : 'fallback'));
    const configured = !!genAI || ollamaOnline;
    const now = Date.now();

    const oneMinuteAgo = now - 60 * 1000;
    const oneDayAgo = now - 24 * 60 * 60 * 1000;

    const callsInMinute = geminiCallHistory.filter(c => c.timestamp >= oneMinuteAgo);
    const callsInDay = geminiCallHistory.filter(c => c.timestamp >= oneDayAgo);

    const requestsThisMinute = callsInMinute.length;
    const requestsToday = callsInDay.length;

    // AI Studio standard tier limits (RPM: 15, RPD: 1500)
    const minuteLimit = 15;
    const dailyLimit = 1500;

    // Seconds until the oldest request in the current 60s sliding window expires
    let secondsToMinuteReset = 0;
    if (callsInMinute.length > 0) {
      const oldestInMinute = Math.min(...callsInMinute.map(c => c.timestamp));
      secondsToMinuteReset = Math.max(0, Math.ceil((oldestInMinute + 60 * 1000 - now) / 1000));
    }

    // Calculate time remaining until next UTC midnight daily reset
    const nowUtc = new Date();
    const nextUtcMidnight = new Date(Date.UTC(
      nowUtc.getUTCFullYear(),
      nowUtc.getUTCMonth(),
      nowUtc.getUTCDate() + 1,
      0, 0, 0, 0
    ));
    const msToUtcMidnight = nextUtcMidnight.getTime() - nowUtc.getTime();
    const hoursToDailyReset = Math.floor(msToUtcMidnight / (1000 * 60 * 60));
    const minsToDailyReset = Math.floor((msToUtcMidnight % (1000 * 60 * 60)) / (1000 * 60));

    let status: 'healthy' | 'warning' | 'rate_limited' = 'healthy';
    let statusMessage = activeAI === 'ollama'
      ? `Local AI Ollama (${OLLAMA_MODEL}) aktif dan beroperasi tanpa kuota internet.`
      : 'API Gemini siap & beroperasi dengan prima.';

    if (!configured) {
      status = 'warning';
      statusMessage = 'AI Key Gemini / Ollama belum aktif. Mode simulasi cerdas lokal aktif.';
    } else if (activeAI === 'gemini' && requestsThisMinute >= minuteLimit) {
      status = 'rate_limited';
      statusMessage = `Batas permintaan per-menit (${minuteLimit} RPM) tercapai. Silakan tunggu ${secondsToMinuteReset} detik.`;
    } else if (activeAI === 'gemini' && requestsThisMinute >= 11) {
      status = 'warning';
      statusMessage = `Mendekati batas menit (${requestsThisMinute}/${minuteLimit} RPM). Jeda singkat beberapa detik disarankan.`;
    } else if (activeAI === 'gemini' && requestsToday >= dailyLimit) {
      status = 'rate_limited';
      statusMessage = `Batas harian (${dailyLimit} RPD) tercapai. Reset pada pukul 00:00 UTC.`;
    }

    const remainingDaily = Math.max(0, dailyLimit - requestsToday);
    const remainingMinute = Math.max(0, minuteLimit - requestsThisMinute);
    const lastCall = geminiCallHistory[geminiCallHistory.length - 1];

    res.json({
      configured,
      activeProvider: activeAI,
      ollama: {
        online: ollamaOnline,
        baseUrl: OLLAMA_BASE_URL,
        model: OLLAMA_MODEL
      },
      status,
      statusMessage,
      limits: {
        rpm: activeAI === 'ollama' ? 'Unlimited' : minuteLimit,
        rpd: activeAI === 'ollama' ? 'Unlimited' : dailyLimit,
        tpm: 1000000
      },
      usage: {
        requestsThisMinute,
        remainingMinute,
        secondsToMinuteReset,
        requestsToday,
        remainingDaily,
        dailyResetCountdown: `${hoursToDailyReset} jam ${minsToDailyReset} mnt (00:00 UTC)`
      },
      models: {
        primary: activeAI === 'ollama' ? `Ollama (${OLLAMA_MODEL})` : 'gemini-3.8-flash',
        fallbacks: ['gemini-3.1-flash-lite', 'gemini-flash-latest'],
        strategy: activeAI === 'ollama' ? 'Lokal PC Server (100% Offline)' : 'Failover otomatis jika terjadi lonjakan beban server 503 / 429'
      },
      lastCall: lastCall ? {
        model: lastCall.model,
        action: lastCall.action,
        status: lastCall.status,
        time: new Date(lastCall.timestamp).toLocaleTimeString('id-ID')
      } : null
    });
  } catch (err) {
    console.error('Error serving /api/gemini-usage:', err);
    res.json({
      configured: true,
      activeProvider: 'gemini',
      ollama: { online: false, baseUrl: OLLAMA_BASE_URL, model: OLLAMA_MODEL },
      status: 'healthy',
      statusMessage: 'API Gemini siap & beroperasi dengan prima.',
      limits: { rpm: 15, rpd: 1500, tpm: 1000000 },
      usage: {
        requestsThisMinute: 0,
        remainingMinute: 15,
        secondsToMinuteReset: 0,
        requestsToday: 0,
        remainingDaily: 1500,
        dailyResetCountdown: '24 jam (00:00 UTC)'
      },
      models: {
        primary: 'gemini-3.8-flash',
        fallbacks: ['gemini-3.1-flash-lite', 'gemini-flash-latest'],
        strategy: 'Failover otomatis jika terjadi lonjakan beban server 503 / 429'
      },
      lastCall: null
    });
  }
});

// Endpoint: AI Smart Point Allocation across all quiz questions (Total strictly 100 pts)
app.post('/api/smart-score-quiz', aiHeavyRateLimit, async (req: Request, res: Response) => {
  const { questions = [] } = req.body;
  if (!Array.isArray(questions) || questions.length === 0) {
    return res.status(400).json({ error: 'Tidak ada butir soal yang dikirim untuk penilaian.' });
  }

  // Exact 100-point allocator ensuring sum(points) is STRICTLY 100 for any question count
  const allocatePointsStrictly100 = (
    items: { question: any; weight: number; difficultyTag: string; reason: string }[]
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
        explanation: item.question.explanation || item.reason || ''
      };
    });

    let delta = 100 - allocated;
    if (delta !== 0 && scored.length > 0) {
      // Sort indices by weight descending so hardest questions absorb rounding adjustments first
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

  if (questions.length === 1) {
    return res.json({
      success: true,
      questions: [{ ...questions[0], points: 100, difficultyTag: 'Mudah' }],
      totalPoints: 100,
      source: 'AI Assessment',
      summary: 'Kuis dengan 1 butir soal: total skor otomatis bernilai tepat 100 poin.'
    });
  }

  const activeAI = await determineActiveAI();

  if (activeAI === 'ollama' || activeAI === 'gemini') {
    try {
      const simplifiedQuestions = questions.map((q, i) => ({
        index: i,
        type: q.type,
        text: (q.text || '').slice(0, 250),
        options: q.options ? q.options.slice(0, 4) : undefined,
        acceptedAnswers: q.acceptedAnswers,
        matchingPairsCount: q.matchingPairs ? q.matchingPairs.length : 0
      }));

      const prompt = `Anda adalah pakar penilai kurikulum dan evaluator asesmen pendidikan.
Analisis ${questions.length} butir soal kuis berikut untuk menentukan tingkat kesulitannya berdasarkan Taksonomi Bloom dan kompleksitas kognitif:
${JSON.stringify(simplifiedQuestions, null, 2)}

Pedoman Tingkat Kesulitan:
- 'Mudah': Menguji ingatan dasar (C1-C2), definisi, nama, atau pertanyaan faktual singkat.
- 'Sedang': Menguji pemahaman, penerapan kontekstual (C3), atau penalaran sedang.
- 'Sulit (HOTS)': Menguji analisis mendalam (C4-C6), hubungan sebab-akibat, perbandingan kritis, menjodohkan banyak pasangan, atau soal isian analitis.

Keluarkan HANYA JSON array:
[
  { "index": 0, "difficulty": "Mudah" | "Sedang" | "Sulit (HOTS)", "reason": "alasan pedagogis singkat" }
]`;

      let responseText = '';
      if (activeAI === 'ollama') {
        responseText = await callOllama(prompt);
      } else {
        const genAI = getGeminiClient()!;
        const timeoutPromise = new Promise((_, reject) =>
          setTimeout(() => reject(new Error('AI scoring timed out')), 18000)
        );

        responseText = (await Promise.race([
          generateGeminiWithRetry(genAI, {
            contents: prompt,
            action: 'smart-score'
          }, ['gemini-3.1-flash-lite', 'gemini-3.8-flash', 'gemini-flash-latest']),
          timeoutPromise
        ])) as string;
      }

      const cleaned = responseText.trim().replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```$/i, '').trim();
      const aiAnalysis = JSON.parse(cleaned);

      if (Array.isArray(aiAnalysis) && aiAnalysis.length === questions.length) {
        const weightedItems = questions.map((q, idx) => {
          const item = aiAnalysis.find((a: any) => a.index === idx) || aiAnalysis[idx];
          const diff = String(item?.difficulty || 'Sedang').trim();
          let weight = 2.0;
          let tag = 'Sedang';

          if (/sulit|hots|tinggi|analisis/i.test(diff)) {
            weight = q.type === 'matching' ? 3.8 : 3.0;
            tag = 'Sulit (HOTS)';
          } else if (/mudah|faktual|dasar|rendah/i.test(diff)) {
            weight = 1.0;
            tag = 'Mudah';
          } else {
            weight = q.type === 'matching' ? 2.5 : q.type === 'short_answer' ? 2.2 : 1.8;
            tag = 'Sedang';
          }

          return {
            question: q,
            weight,
            difficultyTag: tag,
            reason: item?.reason || `Dinilai sebagai soal ${tag} oleh AI.`
          };
        });

        const scored = allocatePointsStrictly100(weightedItems);
        const hardCount = scored.filter((q) => q.difficultyTag === 'Sulit (HOTS)').length;
        const medCount = scored.filter((q) => q.difficultyTag === 'Sedang').length;
        const easyCount = scored.filter((q) => q.difficultyTag === 'Mudah').length;

        return res.json({
          success: true,
          questions: scored,
          totalPoints: 100,
          source: 'Gemini AI Assessment',
          breakdown: { hardCount, medCount, easyCount },
          summary: `AI berhasil menganalisis ${questions.length} butir soal berdasarkan tingkat kesulitan (${hardCount} Sulit/HOTS, ${medCount} Sedang, ${easyCount} Mudah). Total seluruh skor tepat 100 poin.`
        });
      }
    } catch (err: any) {
      console.warn('[Gemini] Smart scoring using cognitive heuristic fallback:', err?.message || err);
    }
  }

  // Fallback: Intelligent pedagogical cognitive analysis
  const fallbackWeighted = questions.map((q) => {
    let weight = 1.8;
    let tag = 'Sedang';
    const text = q.text || '';
    const isHots = /mengapa|analisis|kesimpulan|dampak|hubungan|perbandingan|jelaskan mekanisme|faktor penyebab/i.test(text);
    const isFactual = /siapakah|kapan|di mana|apa nama|sebutkan|siapa/i.test(text) && text.length < 90;

    if (q.type === 'matching') {
      const pairCount = Array.isArray(q.matchingPairs) ? q.matchingPairs.length : 3;
      weight = 2.6 + Math.min(pairCount * 0.3, 1.2);
      tag = 'Sulit (HOTS)';
    } else if (isHots || text.length > 130) {
      weight = 2.8;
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
      reason: `Analisis kognitif mengklasifikasikan butir ini sebagai soal ${tag}.`
    };
  });

  const scored = allocatePointsStrictly100(fallbackWeighted);
  const hardCount = scored.filter((q) => q.difficultyTag === 'Sulit (HOTS)').length;
  const medCount = scored.filter((q) => q.difficultyTag === 'Sedang').length;
  const easyCount = scored.filter((q) => q.difficultyTag === 'Mudah').length;

  return res.json({
    success: true,
    questions: scored,
    totalPoints: 100,
    source: 'Pedagogical Cognitive Engine',
    breakdown: { hardCount, medCount, easyCount },
    summary: `Sistem cerdas menganalisis ${questions.length} butir soal berdasarkan tingkat kesulitan (${hardCount} Sulit/HOTS, ${medCount} Sedang, ${easyCount} Mudah). Total seluruh skor tepat 100 poin.`
  });
});

// AI Answer-Key Verification Endpoint
// Memeriksa apakah kunci jawaban tiap butir soal benar. Hasil hanya SARAN; guru yang memutuskan.
type AnswerKeyStatus = 'sesuai' | 'mencurigakan' | 'ambigu';

interface VerifiedAnswerKey {
  index: number;
  status: AnswerKeyStatus;
  confidence: 'tinggi' | 'sedang' | 'rendah';
  reason: string;
  suggestedCorrectOption?: number;
  suggestedAcceptedAnswers?: string[];
  suggestedPairs?: { left: string; right: string }[];
  suggestedExplanation?: string;
}

app.post('/api/verify-answer-keys', aiHeavyRateLimit, async (req: Request, res: Response) => {
  const { questions = [], subject = '', gradeLevel = '', quizTitle = '' } = req.body || {};

  if (!Array.isArray(questions) || questions.length === 0) {
    return res.status(400).json({ error: 'Tidak ada butir soal yang dikirim untuk diperiksa.' });
  }
  if (questions.length > 15) {
    return res.status(400).json({ error: 'Maksimal 15 butir soal per pemeriksaan. Kirim dalam beberapa batch.' });
  }

  // Resolusi AI disamakan dengan pembuat soal: AI_PROVIDER + kunci dari environment
  // (Vercel Environment Variables / .env lokal). Tidak ada kunci yang ditulis di file aplikasi.
  const activeAI = await determineActiveAI();
  if (activeAI === 'fallback') {
    return res.status(503).json({
      error:
        'Mesin AI belum tersedia. Pastikan GEMINI_API_KEY sudah diisi pada environment server (Vercel Environment Variables / .env lokal).'
    });
  }

  const payload = questions.map((q: any, index: number) => {
    const options: string[] = Array.isArray(q.options) ? q.options : [];
    const pairs: any[] = Array.isArray(q.matchingPairs) ? q.matchingPairs : [];
    const accepted: string[] = Array.isArray(q.acceptedAnswers) ? q.acceptedAnswers : [];

    return {
      index,
      type: q.type,
      question: String(q.text || ''),
      ...(q.type === 'multiple_choice'
        ? {
            options: options.map((opt, i) => `${String.fromCharCode(65 + i)}. ${opt}`),
            currentKey:
              typeof q.correctOption === 'number' && options[q.correctOption] !== undefined
                ? `${String.fromCharCode(65 + q.correctOption)}. ${options[q.correctOption]}`
                : 'belum ditentukan'
          }
        : {}),
      ...(q.type === 'short_answer' ? { currentAcceptedAnswers: accepted } : {}),
      ...(q.type === 'matching'
        ? { currentPairs: pairs.map((p: any) => ({ left: String(p.left || ''), right: String(p.right || '') })) }
        : {}),
      explanation: String(q.explanation || '')
    };
  });

  const prompt = `Anda adalah pemeriksa kunci jawaban asesmen pendidikan yang teliti dan konservatif.
Verifikasi apakah kunci jawaban setiap butir soal berikut benar, memakai pengetahuan faktual bidang "${subject || 'umum'}" untuk jenjang ${gradeLevel || 'umum'}${quizTitle ? ` pada kuis "${quizTitle}"` : ''}.

BUTIR SOAL:
${JSON.stringify(payload, null, 2)}

ATURAN PENILAIAN:
- "sesuai": kunci sudah benar dan tidak ada opsi/jawaban lain yang lebih tepat.
- "mencurigakan": kunci tampak keliru, atau ada opsi/jawaban lain yang jelas lebih tepat.
- "ambigu": soal atau kunci cacat (lebih dari satu jawaban benar, tidak ada jawaban benar, opsi rancu, informasi kurang) sehingga guru harus meninjau.
- Gunakan "mencurigakan" HANYA bila Anda yakin; bila ragu gunakan "ambigu".
- suggestedCorrectOption = indeks 0-based opsi yang benar (hanya untuk type "multiple_choice").
- suggestedAcceptedAnswers = daftar variasi jawaban benar yang bisa diterima (hanya untuk type "short_answer"), maksimal 6.
- suggestedPairs = pasangan kiri-kanan yang benar untuk SEMUA item kiri (hanya untuk type "matching").
- suggestedExplanation = penjelasan singkat mengapa jawaban itu benar (opsional, bahasa Indonesia).
- reason = alasan singkat dalam bahasa Indonesia, maksimal 2 kalimat.

Keluarkan HANYA JSON array valid (tanpa markdown) berisi satu objek per soal, urut sesuai index:
[
  {
    "index": 0,
    "status": "sesuai" | "mencurigakan" | "ambigu",
    "confidence": "tinggi" | "sedang" | "rendah",
    "reason": "alasan singkat",
    "suggestedCorrectOption": 1,
    "suggestedAcceptedAnswers": ["variasi 1", "variasi 2"],
    "suggestedPairs": [{ "left": "item kiri", "right": "pasangan benar" }],
    "suggestedExplanation": "penjelasan singkat"
  }
]`;

  try {
    const responseText =
      activeAI === 'ollama'
        ? await callOllama(prompt)
        : await generateGeminiWithRetry(
            getGeminiClient()!,
            {
              contents: prompt,
              config: { responseMimeType: 'application/json' },
              action: 'verify-answer-keys'
            },
            ['gemini-3.1-flash-lite', 'gemini-3.8-flash', 'gemini-flash-latest']
          );

    const cleaned = responseText
      .trim()
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/```$/i, '')
      .trim();
    const parsed = JSON.parse(cleaned);
    const rawResults: any[] = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.results) ? parsed.results : [];

    const results: VerifiedAnswerKey[] = [];

    for (const raw of rawResults) {
      const index = Number(raw?.index);
      if (!Number.isInteger(index) || index < 0 || index >= questions.length) continue;

      const question: any = questions[index];
      const status: AnswerKeyStatus = ['sesuai', 'mencurigakan', 'ambigu'].includes(raw?.status)
        ? raw.status
        : 'ambigu';
      const confidence = ['tinggi', 'sedang', 'rendah'].includes(raw?.confidence) ? raw.confidence : 'sedang';

      const result: VerifiedAnswerKey = {
        index,
        status,
        confidence,
        reason: String(raw?.reason || '').trim().slice(0, 400)
      };

      if (question?.type === 'multiple_choice') {
        const optionCount = Array.isArray(question.options) ? question.options.length : 0;
        const suggested = Number(raw?.suggestedCorrectOption);
        if (Number.isInteger(suggested) && suggested >= 0 && suggested < optionCount) {
          result.suggestedCorrectOption = suggested;
        }
      }

      if (question?.type === 'short_answer' && Array.isArray(raw?.suggestedAcceptedAnswers)) {
        const list = raw.suggestedAcceptedAnswers
          .map((a: any) => String(a || '').trim())
          .filter((a: string) => a.length > 0)
          .slice(0, 6);
        if (list.length) result.suggestedAcceptedAnswers = list;
      }

      if (question?.type === 'matching' && Array.isArray(raw?.suggestedPairs)) {
        const pairs = raw.suggestedPairs
          .map((p: any) => ({ left: String(p?.left || '').trim(), right: String(p?.right || '').trim() }))
          .filter((p: { left: string; right: string }) => p.left && p.right)
          .slice(0, 30);
        if (pairs.length) result.suggestedPairs = pairs;
      }

      const suggestedExplanation = String(raw?.suggestedExplanation || '').trim();
      if (suggestedExplanation) result.suggestedExplanation = suggestedExplanation.slice(0, 600);

      if (!result.reason) {
        result.reason = result.status === 'sesuai' ? 'Kunci jawaban sesuai.' : 'Perlu ditinjau ulang oleh guru.';
      }

      results.push(result);
    }

    if (results.length === 0) {
      return res.status(502).json({ error: 'AI tidak mengembalikan hasil pemeriksaan yang valid. Coba lagi.' });
    }

    return res.json({ success: true, results });
  } catch (err: any) {
    console.error('Gemini API error in verify-answer-keys:', err?.message || err);
    return res.status(502).json({
      error: 'Gagal memeriksa kunci jawaban dengan AI. Periksa koneksi/kuota Gemini lalu coba lagi.'
    });
  }
});

// AI Short-Answer Grading Endpoint
// Menilai jawaban isian singkat berdasarkan MAKNA (bukan kecocokan karakter teks),
// sehingga sinonim, salah ketik kecil, atau urutan kata berbeda tetap dinilai benar.

app.post('/api/grade-short-answers', aiGradingRateLimit, async (req: Request, res: Response) => {
  const { items = [], subject = '', gradeLevel = '', quizTitle = '' } = req.body || {};

  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'Tidak ada jawaban isian singkat yang dikirim untuk dinilai.' });
  }
  if (items.length > 60) {
    return res.status(400).json({ error: 'Maksimal 60 jawaban per pemeriksaan. Kirim dalam beberapa batch.' });
  }

  const activeAI = await determineActiveAI();
  if (activeAI === 'fallback') {
    return res.status(503).json({
      error:
        'Mesin AI belum tersedia. Pastikan GEMINI_API_KEY sudah diisi pada environment server (Vercel Environment Variables / .env lokal).'
    });
  }

  try {
    // Prompt dan pembacaan balasan ada di server/shortAnswerAi.ts, sama dengan yang
    // dipakai endpoint kirim lembar jawaban, supaya kedua jalur menilai dengan aturan sama.
    const verdicts = await gradeShortAnswersWithAi(
      items,
      { subject, gradeLevel, quizTitle },
      (prompt) => generateShortAnswerText(prompt, 'grade-short-answers', activeAI)
    );

    if (verdicts.length === 0) {
      return res.status(502).json({ error: 'AI tidak mengembalikan hasil penilaian yang valid. Coba lagi.' });
    }

    return res.json({
      success: true,
      source: activeAI === 'ollama' ? 'Ollama AI' : 'Gemini AI',
      verdicts
    });
  } catch (err: any) {
    console.error('AI error in grade-short-answers:', err?.message || err);
    return res.status(502).json({
      error: 'Gagal menilai jawaban isian singkat dengan AI. Periksa koneksi/kuota AI lalu coba lagi.'
    });
  }
});

// ==== Endpoint ujian: soal bersih, cek jawaban, dan kirim lembar jawaban ====
// Siswa tidak membaca koleksi quizzes lagi. Kunci jawaban tetap di dokumen kuis dan
// hanya dibaca server (Admin SDK) serta akun guru; siswa menerima soal tanpa kunci.
function sendExamError(res: Response, error: unknown) {
  if (error instanceof ExamApiError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  const message = error instanceof Error ? error.message : String(error);
  console.error('[exam] kesalahan server ujian:', error);
  if (/does not exist for project|5 NOT_FOUND|NOT_FOUND.*database/i.test(message)) {
    res.status(503).json({
      error:
        'Server ujian menunjuk database Firestore yang tidak ada. Guru/admin perlu memeriksa FIREBASE_DATABASE_ID di environment server.'
    });
    return;
  }
  res.status(500).json({ error: 'Terjadi kesalahan pada server ujian. Coba lagi.' });
}

app.get('/api/exam/:code', examReadRateLimit, async (req: Request, res: Response) => {
  try {
    const exam = await loadExamByCode(String(req.params.code || ''));
    res.setHeader('Cache-Control', 'no-store');
    res.json(exam);
  } catch (error) {
    sendExamError(res, error);
  }
});

app.post('/api/exam/:code/answer', examAnswerRateLimit, async (req: Request, res: Response) => {
  try {
    res.json(await checkExamAnswer(String(req.params.code || ''), req.body || {}));
  } catch (error) {
    sendExamError(res, error);
  }
});

app.post('/api/exam/:code/submit', examSubmitRateLimit, async (req: Request, res: Response) => {
  try {
    const result = await submitExamAnswers(String(req.params.code || ''), req.body || {}, {
      gradeShortAnswers: async (items, meta) => {
        const verdicts = await gradeShortAnswersWithAi(items, meta, (prompt) =>
          generateShortAnswerText(prompt, 'submit-exam')
        );
        return Object.fromEntries(
          verdicts.map((verdict) => [verdict.questionId, { isCorrect: verdict.isCorrect, reason: verdict.reason }])
        );
      }
    });
    res.json(result);
  } catch (error) {
    sendExamError(res, error);
  }
});

// Balasan JSON (bukan halaman HTML bawaan body-parser) saat body terlalu besar atau rusak.
app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
  if (err?.type === 'entity.too.large') {
    res.status(413).json({ error: 'Data yang dikirim terlalu besar. Perkecil berkas lalu coba lagi.' });
    return;
  }
  if (err instanceof SyntaxError && 'body' in err) {
    res.status(400).json({ error: 'Format JSON pada permintaan tidak valid.' });
    return;
  }
  next(err);
});

// Setup Vite middleware in dev or static files in production
async function startServer() {
  if (!isProd) {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: { middlewareMode: true },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Awang Long Quiz Server running at http://0.0.0.0:${PORT}`);
  });
}

// In local dev, Docker, or standalone Node environments, start the listener
if (!process.env.VERCEL) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}

export default app;
