import type { Worker } from 'tesseract.js';
import { labelNutrients, parseLabelNutrition } from './labelNutrition';

export function validateLabelImage(file: Pick<File, 'type' | 'size'>) {
  if (!/^image\/(jpeg|png|webp|bmp)$/.test(file.type)) throw new Error('请选择 JPG、PNG、WebP 或 BMP 图片；HEIC 照片请先转为 JPG。');
  if (!file.size || file.size > 15 * 1024 * 1024) throw new Error('请选择不超过 15 MB 的有效图片。');
}

async function prepareImage(file: File, signal: AbortSignal): Promise<HTMLCanvasElement> {
  const image = new Image();
  const url = URL.createObjectURL(file);
  try {
    await new Promise<void>((resolve, reject) => {
      const abort = () => reject(new DOMException('已取消识别', 'AbortError'));
      const cleanup = () => signal.removeEventListener('abort', abort);
      image.onload = () => { cleanup(); resolve(); };
      image.onerror = () => { cleanup(); reject(new Error('图片无法打开，请重新拍照或选择有效图片。')); };
      signal.addEventListener('abort', abort, { once: true });
      image.src = url;
    });
    signal.throwIfAborted();
    // Bound working memory on phones without enlarging already small labels.
    const scale = Math.min(1, 2200 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('当前浏览器无法处理图片，请换一个浏览器重试。');
    context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    image.onload = null; image.onerror = null; image.src = ''; URL.revokeObjectURL(url);
  }
}

export async function recognizeLabel(file: File, signal: AbortSignal, onProgress: (message: string) => void): Promise<string> {
  validateLabelImage(file);
  signal.throwIfAborted();
  const image = await prepareImage(file, signal);
  const { createWorker, OEM, PSM } = await import('tesseract.js');
  signal.throwIfAborted();
  const root = new URL(`${import.meta.env.BASE_URL}ocr/`, window.location.origin).href;
  let worker: Worker | undefined;
  let rejectAborted: (reason: unknown) => void = () => {};
  const interrupted = new Promise<never>((_, reject) => { rejectAborted = reject; });
  const abort = () => { rejectAborted(new DOMException('已取消识别', 'AbortError')); void worker?.terminate().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  const timeout = window.setTimeout(() => {
    rejectAborted(new Error('识别时间过长，请检查网络，或拍摄更清晰的标签后重试。'));
    void worker?.terminate().catch(() => {});
  }, 90000);
  let finished = false;
  try {
    onProgress('正在加载识别工具，首次使用需要一些时间…');
    const creating = createWorker(['chi_sim', 'eng'], OEM.LSTM_ONLY, {
      workerPath: `${root}worker.min.js`, corePath: root, langPath: root.replace(/\/$/, ''),
      workerBlobURL: false,
      logger: message => { if (!signal.aborted && !finished && message.status === 'recognizing text') onProgress(`正在识别标签…${Math.round(message.progress * 100)}%`); },
      errorHandler: error => rejectAborted(new Error(typeof error === 'string' ? error : '图片识别失败，请重试。')),
    });
    // Initialization may finish after cancellation; terminate that worker too.
    void creating.then(created => { if (finished || signal.aborted) void created.terminate().catch(() => {}); }, () => {});
    worker = await Promise.race([creating, interrupted]);
    signal.throwIfAborted();
    await Promise.race([worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK, preserve_interword_spaces: '1' }), interrupted]);
    const { data } = await Promise.race([worker.recognize(image, { rotateAuto: true }), interrupted]);
    const score = (text: string) => {
      const result = parseLabelNutrition(text);
      return labelNutrients.filter(key => result.values[key] !== null).length + (result.basis ? 1 : 0);
    };
    // A mixed-language model sometimes classifies Chinese glyphs as Latin text.
    // Retry Chinese labels with the Chinese model alone, keeping the more complete result.
    if (/[\u3400-\u9fff]/.test(data.text) && score(data.text) < 5) {
      onProgress('正在核对中文标签…');
      await Promise.race([worker.reinitialize('chi_sim', OEM.LSTM_ONLY), interrupted]);
      const alternate = await Promise.race([worker.recognize(image, { rotateAuto: true }), interrupted]);
      if (score(alternate.data.text) >= score(data.text)) return alternate.data.text;
    }
    return data.text;
  } finally {
    finished = true;
    window.clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
    await worker?.terminate().catch(() => {});
    image.width = 0; image.height = 0;
  }
}
