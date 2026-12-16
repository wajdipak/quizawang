# Browserless

Contoh `scripts/browserless-example.ts` membuka `https://example.com/` di Chromium remote
Browserless memakai Playwright (`chromium.connectOverCDP`).

## Persiapan

1. Buat akun di <https://browserless.io/account/> lalu salin API token.
2. Salin `.env.example` menjadi `.env` (file ini diabaikan Git).
3. Isi token tanpa tanda kutip di `.env`:
   ```dotenv
   BROWSERLESS_TOKEN="token-anda"
   ```
   Token juga bisa diberikan lewat environment variable `BROWSERLESS_TOKEN`.
   Jangan commit token ke repositori.
4. Pasang dependency proyek:
   ```bash
   npm ci
   ```

## Menjalankan

```bash
npm run browserless:example
```

Jika berhasil, skrip mencetak judul halaman, misalnya:

```text
Browserless OK: Example Domain (https://example.com/)
```

Skrip terhubung ke endpoint US West `wss://production-sfo.browserless.io/chromium`.
Ganti host di `scripts/browserless-example.ts` ke `production-lon.browserless.io` atau
`production-ams.browserless.io` jika ingin region Eropa. Token dikirim sebagai query
`?token=...` sesuai dokumentasi Browserless dan tidak dicetak ke log.
