import { Quiz, StudentSubmission } from '../types/quiz.js';
import { stripQuestionTags } from './quizLogic.js';

const QUIZZES_STORAGE_KEY = 'awang_long_quizzes_v2';
const SUBMISSIONS_STORAGE_KEY = 'awang_long_submissions_v2';
const CATEGORIES_STORAGE_KEY = 'awang_long_categories_v2';
const CATEGORY_COLORS_STORAGE_KEY = 'awang_long_category_colors_v2';

/** Warna aksen yang bisa dipilih guru untuk tiap kategori kuis. */
export const CATEGORY_COLOR_PALETTE: string[] = [
  '#c2410c',
  '#15803d',
  '#1d4ed8',
  '#7e22ce',
  '#b91c1c',
  '#0f766e',
  '#a16207',
  '#be185d'
];

/** Warna kategori: warna pilihan guru, atau warna tetap dari nama kategori. */
export function getCategoryColor(name: string, colors: Record<string, string>): string {
  if (colors[name]) return colors[name];
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) % 1000000;
  return CATEGORY_COLOR_PALETTE[hash % CATEGORY_COLOR_PALETTE.length];
}

export const DEFAULT_GLOBAL_CATEGORIES: string[] = [
  'Sejarah & Tokoh',
  'Biologi & Satwa',
  'Geografi & Budaya',
  'Konservasi Lingkungan',
  'Matematika & Logika',
  'Bahasa & Sastra',
  'Umum'
];

export const INITIAL_QUIZZES: Quiz[] = [];

export const INITIAL_SUBMISSIONS: StudentSubmission[] = [];

export function loadStoredQuizzes(): Quiz[] {
  try {
    const raw = localStorage.getItem(QUIZZES_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((q: Quiz) => stripQuestionTags(q).quiz) : [];
  } catch {
    return [];
  }
}

export function saveStoredQuizzes(quizzes: Quiz[]): void {
  try {
    localStorage.setItem(QUIZZES_STORAGE_KEY, JSON.stringify(quizzes));
  } catch (e) {
    console.error('Failed to save quizzes to localStorage', e);
  }
}

export function loadStoredSubmissions(): StudentSubmission[] {
  try {
    const raw = localStorage.getItem(SUBMISSIONS_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveStoredSubmissions(submissions: StudentSubmission[]): void {
  try {
    localStorage.setItem(SUBMISSIONS_STORAGE_KEY, JSON.stringify(submissions));
  } catch (e) {
    console.error('Failed to save submissions to localStorage', e);
  }
}

export function loadStoredCategories(): string[] {
  try {
    const raw = localStorage.getItem(CATEGORIES_STORAGE_KEY);
    if (!raw) {
      saveStoredCategories(DEFAULT_GLOBAL_CATEGORIES);
      return DEFAULT_GLOBAL_CATEGORIES;
    }
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : DEFAULT_GLOBAL_CATEGORIES;
  } catch {
    return DEFAULT_GLOBAL_CATEGORIES;
  }
}

export function saveStoredCategories(categories: string[]): void {
  try {
    localStorage.setItem(CATEGORIES_STORAGE_KEY, JSON.stringify(categories));
  } catch (e) {
    console.error('Failed to save categories to localStorage', e);
  }
}

export function loadStoredCategoryColors(): Record<string, string> {
  try {
    const raw = localStorage.getItem(CATEGORY_COLORS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function saveStoredCategoryColors(colors: Record<string, string>): void {
  try {
    localStorage.setItem(CATEGORY_COLORS_STORAGE_KEY, JSON.stringify(colors));
  } catch (e) {
    console.error('Failed to save category colors to localStorage', e);
  }
}
