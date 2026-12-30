import { auth } from '../firebase.js';

/** Ambil ID token akun guru yang sedang masuk. */
export async function getTeacherIdToken(): Promise<string> {
  const user = auth.currentUser;
  if (!user) throw new Error('Akun guru belum masuk.');
  return user.getIdToken();
}

/**
 * Panggil endpoint API guru dengan token akun guru di header Authorization.
 * Endpoint guru di server wajib token ini (lihat requireTeacher).
 */
export async function teacherApiFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const token = await getTeacherIdToken();
  const headers = new Headers(init.headers || {});
  headers.set('Authorization', `Bearer ${token}`);
  return fetch(input, { ...init, headers });
}
