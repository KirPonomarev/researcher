export const maxImportBytes = 10 * 1024 * 1024;
export const maxOcrPages = 12;
const maxText = 750_000;
const ocrTimeout = 90_000;

export async function inspectFile(file) {
  if (!file?.size) throw new Error('Выберите непустой файл.');
  if (file.size > maxImportBytes) throw new Error('Максимальный размер файла — 10 МБ.');
  const extension = file.name.split('.').pop().toLowerCase();
  if (!['txt', 'md', 'pdf'].includes(extension)) throw new Error('Поддерживаются TXT, Markdown и PDF.');
  const buffer = await file.arrayBuffer();
  const hash = await crypto.subtle.digest('SHA-256', buffer);
  const digest = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  return { buffer, digest, extension };
}

function textPages(text) {
  const sections = text.replace(/\r\n?/g, '\n').split('\f').filter(part => part.trim());
  const pages = [];
  for (const section of sections) {
    const segments = section.split(/\n\s*\n/).flatMap(paragraph => paragraph.match(/[\s\S]{1,4000}/gu) ?? []);
    let buffer = '';
    for (const segment of segments) {
      if (buffer.length + segment.length > 4500) {
        pages.push(buffer.trim());
        buffer = '';
      }
      buffer += (buffer ? '\n\n' : '') + segment;
    }
    if (buffer.trim()) pages.push(buffer.trim());
  }
  return pages.map((text, i) => ({ label: 'Фрагмент ' + (i + 1), text }));
}

function recognizeImage(worker, image, report) {
  const result = new Promise((resolve, reject) => {
    const fail = () => reject(new Error('Распознавание не удалось. Попробуйте загрузить скан ещё раз.'));
    worker.onmessage = ({ data }) => {
      if (data.type === 'progress') report(data.status, data.progress);
      if (data.type === 'result') resolve(data.text);
      if (data.type === 'error') fail();
    };
    worker.onerror = fail;
    worker.onmessageerror = fail;
    worker.postMessage({ image });
  });
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error('Распознавание страницы заняло слишком много времени.'));
    }, ocrTimeout);
  });
  return Promise.race([result, timeout]).finally(() => {
    clearTimeout(timer);
    worker.onmessage = worker.onerror = worker.onmessageerror = null;
  });
}

async function pageImage(page) {
  const size = page.getViewport({ scale: 1 });
  const scale = Math.min(2.5, 2450 / Math.max(size.width, size.height));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(viewport.width));
  canvas.height = Math.max(1, Math.ceil(viewport.height));
  try {
    await page.render({ canvas, viewport }).promise;
    return await new Promise((resolve, reject) => {
      canvas.toBlob(blob => {
        if (blob) resolve(blob);
        else reject(new Error('Не удалось подготовить изображение страницы.'));
      }, 'image/png');
    });
  } finally {
    canvas.width = canvas.height = 0;
  }
}

async function needsOcr(page, text, ops) {
  if (text.replace(/[^\p{L}\p{N}]/gu, '').length >= 12) return false;
  const { fnArray } = await page.getOperatorList();
  if (!text && fnArray.length > 0) return true;
  return fnArray.some(operation => operation === ops.paintImageXObject ||
    operation === ops.paintInlineImageXObject || operation === ops.paintImageXObjectRepeat ||
    operation === ops.paintInlineImageXObjectGroup || operation === ops.paintImageMaskXObject);
}

async function pdfPages(bytes, onProgress, { completed, onPage }) {
  const { getDocument, GlobalWorkerOptions, OPS } = await import('../vendor/pdf.mjs');
  GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.mjs', import.meta.url).href;
  const task = getDocument({
    data: bytes.slice(0), isEvalSupported: false, useSystemFonts: true,
    cMapUrl: new URL('../vendor/cmaps/', import.meta.url).href, cMapPacked: true,
    wasmUrl: new URL('../vendor/wasm/', import.meta.url).href,
    standardFontDataUrl: new URL('../vendor/standard_fonts/', import.meta.url).href
  });
  const pages = [];
  let worker;
  let scanned = 0;
  try {
    const pdf = await task.promise;
    if (pdf.numPages > 150) throw new Error('Импорт поддерживает PDF до 150 страниц.');
    let length = 0;
    for (let i = 1; i <= pdf.numPages; i++) {
      const checkpoint = completed.get(i);
      if (checkpoint) {
        pages.push(checkpoint);
        length += checkpoint.text.length;
        scanned += Number(checkpoint.method === 'ocr');
        if (length > maxText || scanned > maxOcrPages) throw new Error('Сохранённые страницы превышают лимит обработки.');
        continue;
      }
      const page = await pdf.getPage(i);
      try {
        const content = await page.getTextContent();
        let text = content.items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '').join('').trim();
        let method;
        if (await needsOcr(page, text, OPS)) {
          if (++scanned > maxOcrPages) {
            throw new Error(`Один PDF может содержать до ${maxOcrPages} страниц для распознавания. Разделите скан на части.`);
          }
          const report = (status, progress) => onProgress({ page: i, total: pdf.numPages, status, progress });
          report('ocr-render', 0);
          const image = await pageImage(page);
          worker ??= new Worker(new URL('./ocr-worker.js', import.meta.url), { type: 'module' });
          const recognized = await recognizeImage(worker, image, report);
          if (recognized) {
            text = recognized;
            method = 'ocr';
          }
          report('ocr-done', 1);
        }
        length += text.length;
        if (length > maxText) throw new Error('В источнике слишком много текста.');
        const item = { label: 'Страница ' + i, text, ...(method ? { method } : {}) };
        await onPage(i, item);
        pages.push(item);
      } finally {
        page.cleanup();
      }
    }
  } finally {
    worker?.terminate();
    await task.destroy();
  }
  return pages;
}

export async function extractPages(fileInfo, onProgress = () => {}, checkpoints = {}) {
  const { completed = new Map(), onPage = async () => {} } = checkpoints;
  const { buffer, extension } = fileInfo;
  let pages;
  if (extension === 'pdf') {
    pages = await pdfPages(buffer, onProgress, { completed, onPage });
  } else {
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(buffer).replace(/\0/g, '');
    } catch {
      throw new Error('Сохраните текстовый файл в кодировке UTF-8.');
    }
    if (text.length > maxText) throw new Error('В источнике слишком много текста.');
    pages = textPages(text);
    for (const [i, page] of pages.entries()) {
      if (!completed.has(i + 1)) await onPage(i + 1, page);
    }
  }
  if (!pages.some(page => page.text.trim())) {
    throw new Error('В документе не удалось найти или распознать текст.');
  }
  return pages;
}
