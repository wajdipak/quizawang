import { cert, getApps, initializeApp, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

function parseServiceAccount(): Record<string, unknown> | null {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
  if (!raw || !raw.trim()) return null;
  const text = raw.trim();
  try {
    const parsed = JSON.parse(text);
    // Sebagian penyedia menyimpan JSON dalam bentuk base64.
    if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown>;
  } catch {
    // coba base64
  }
  try {
    const decoded = Buffer.from(text, 'base64').toString('utf8');
    const parsed = JSON.parse(decoded);
    if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown>;
  } catch {
    // abaikan
  }
  throw new Error('FIREBASE_SERVICE_ACCOUNT_KEY bukan JSON service account yang valid.');
}

export function getAdminApp() {
  const existing = getApps()[0];
  if (existing) return existing;

  const serviceAccount = parseServiceAccount();
  if (serviceAccount && typeof serviceAccount.private_key === 'string') {
    serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, '\n');
  }

  return initializeApp({
    credential: serviceAccount ? cert(serviceAccount as any) : applicationDefault()
  });
}

export function getAdminAuth() {
  getAdminApp();
  return getAuth();
}

export function getAdminFirestore() {
  getAdminApp();
  return getFirestore();
}
