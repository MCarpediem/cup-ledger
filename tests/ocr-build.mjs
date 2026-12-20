import assert from 'node:assert/strict';
import { chromium, webkit } from '@playwright/test';
import { build, preview } from 'vite';
import '../scripts/prepare-ocr.mjs';

// Verify the production bundle under the same subpath used by GitHub Pages.
// Use a separate guest-mode build so local Supabase credentials are never used.
const buildOptions = { outDir: 'test-results/ocr-build' };
await build({ base: '/cup-ledger/', build: buildOptions, logLevel: 'error', define: {
  'import.meta.env.VITE_SUPABASE_URL': '""', 'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY': '""',
} });
const server = await preview({ base: '/cup-ledger/', build: buildOptions, preview: { host: '127.0.0.1', port: 4174, strictPort: true } });
try {
  for (const [name, engine] of [['Chromium', chromium], ['WebKit', webkit]]) {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 850 } });
      const requests = [];
      const errors = [];
      page.on('request', request => requests.push(request.url()));
      page.on('pageerror', error => errors.push(error.message));
      await page.goto('http://127.0.0.1:4174/cup-ledger/');
      try { await page.getByRole('button', { name: '开始我的饮品日记' }).waitFor({ timeout: 10000 }); }
      catch { throw new Error(`Production app failed to open: ${errors.join('; ')}; ${await page.locator('body').innerText()}`); }
      await page.getByRole('button', { name: '开始我的饮品日记' }).click();
      await page.getByRole('heading', { name: '今天，喝了些什么？', exact: true }).waitFor();
      await page.goto('http://127.0.0.1:4174/cup-ledger/templates/new');
      await page.getByRole('button', { name: '拍照识别营养标签' }).click();
      const data = await page.evaluate(() => {
        const canvas = document.createElement('canvas'); canvas.width = 1000; canvas.height = 400;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 1000, 400);
        ctx.fillStyle = '#000'; ctx.font = '40px Arial';
        ['Per 100 ml', 'Protein 1.2 g', 'Total Sugars 10.6 g'].forEach((line, index) => ctx.fillText(line, 50, 90 + index * 100));
        return canvas.toDataURL('image/png').split(',')[1];
      });
      await page.getByLabel('选择营养标签图片').setInputFiles({ name: 'label.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') });
      await page.getByRole('heading', { name: '核对识别结果' }).waitFor({ timeout: 90000 });
      assert.equal(await page.getByRole('spinbutton', { name: '识别蛋白质', exact: true }).inputValue(), '1.2');
      assert.equal(await page.getByRole('spinbutton', { name: '识别饮品总糖', exact: true }).inputValue(), '10.6');
      assert(requests.some(url => url.includes('/cup-ledger/ocr/worker.min.js')));
      assert(requests.some(url => /\/cup-ledger\/ocr\/tesseract-core.*\.wasm\.js$/.test(url)));
      assert(requests.some(url => url.includes('/cup-ledger/ocr/chi_sim.traineddata.gz')));
      assert(requests.some(url => url.includes('/cup-ledger/ocr/eng.traineddata.gz')));
      assert(requests.every(url => !/^https?:/.test(url) || url.startsWith('http://127.0.0.1:4174/cup-ledger/')), 'OCR must load entirely from the deployment subpath.');
      assert.deepEqual(errors, []);
      console.log(`${name}: production OCR works under /cup-ledger/ using only local assets.`);
    } finally { await browser.close(); }
  }
} finally {
  await new Promise((resolve, reject) => server.httpServer.close(error => error ? reject(error) : resolve()));
}
