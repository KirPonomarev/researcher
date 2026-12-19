import tesseract from '../vendor/ocr/tesseract.mjs';

let engine;

function reportError(error) {
  self.postMessage({ type: 'error', message: String(error?.message ?? error) });
}

self.onmessage = async ({ data: { image } }) => {
  try {
    engine ??= await tesseract.createWorker('rus+eng', tesseract.OEM.LSTM_ONLY, {
      workerPath: new URL('../vendor/ocr/worker.min.js', import.meta.url).href,
      corePath: new URL('../vendor/ocr/core/', import.meta.url).href,
      langPath: new URL('../vendor/ocr/lang/', import.meta.url).href,
      cachePath: 'researcher-ocr-v1-best-int',
      workerBlobURL: false,
      logger({ status, progress }) {
        self.postMessage({
          type: 'progress', status: status === 'recognizing text' ? 'ocr-recognize' : 'ocr-load',
          progress
        });
      },
      errorHandler: reportError
    });
    const result = await engine.recognize(image);
    self.postMessage({ type: 'result', text: result.data.text.trim() });
  } catch (error) {
    reportError(error);
  }
};
