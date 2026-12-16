import dotenv from 'dotenv';
import { chromium } from 'playwright-core';

dotenv.config({ quiet: true });

const BROWSERLESS_ENDPOINT = 'wss://production-sfo.browserless.io/chromium';
const TARGET_URL = 'https://example.com/';

async function main() {
  const token = process.env.BROWSERLESS_TOKEN?.trim();
  if (!token) {
    console.error('BROWSERLESS_TOKEN belum diisi. Tambahkan token Browserless ke environment atau file .env.');
    process.exitCode = 1;
    return;
  }

  const endpoint = new URL(BROWSERLESS_ENDPOINT);
  endpoint.searchParams.set('token', token);

  let browser;
  try {
    browser = await chromium.connectOverCDP(endpoint.toString());
    const context = browser.contexts()[0];
    const page = await context.newPage();

    await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    console.log(`Browserless OK: ${await page.title()} (${TARGET_URL})`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Gagal menjalankan Browserless: ${message.split(token).join('***')}`);
  } finally {
    await browser?.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
