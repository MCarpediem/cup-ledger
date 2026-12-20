import { copyFile, mkdir, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const destination = fileURLToPath(new URL('../public/ocr/', import.meta.url));
await mkdir(destination, { recursive: true });
const workerRoot = dirname(require.resolve('tesseract.js/package.json'));
const coreRoot = dirname(require.resolve('tesseract.js-core/package.json'));
await copyFile(join(workerRoot, 'dist/worker.min.js'), join(destination, 'worker.min.js'));
// Include every engine variant, so the library can select the device's SIMD support.
for (const file of await readdir(coreRoot)) {
  if (file.endsWith('.wasm.js')) await copyFile(join(coreRoot, file), join(destination, file));
}
for (const language of ['chi_sim', 'eng']) {
  const root = dirname(require.resolve(`@tesseract.js-data/${language}/package.json`));
  await copyFile(join(root, '4.0.0_best_int', `${language}.traineddata.gz`), join(destination, `${language}.traineddata.gz`));
}
await copyFile(join(workerRoot, 'LICENSE.md'), join(destination, 'tesseract-LICENSE.txt'));
await copyFile(join(coreRoot, 'LICENSE'), join(destination, 'core-LICENSE.txt'));
console.log('Local OCR worker, engines and language models prepared.');
