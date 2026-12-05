import { coreRead, type OcrResult } from './extract';

/**
 * Runs OCR in the browser with Tesseract.js, loaded only when a seeker attaches a file. The text
 * stays on the device: only the fields read from it are sent with the request. The result is
 * advisory, because a modified browser could send anything; the server records it and checks it
 * against the typed values, but does not treat it as proof.
 */
export interface OcrEngine {
  recognise(file: Blob, onProgress?: (fraction: number) => void): Promise<OcrResult | null>;
}

export class TesseractEngine implements OcrEngine {
  async recognise(file: Blob, onProgress?: (fraction: number) => void): Promise<OcrResult | null> {
    if (!/^image\/(png|jpeg)$/.test(file.type)) return null; // PDFs are not read in the browser
    try {
      const { createWorker } = await import('tesseract.js');
      const worker = await createWorker('eng', 1, {
        logger: (m: { status: string; progress: number }) => {
          if (m.status === 'recognizing text') onProgress?.(m.progress);
        },
      });
      try {
        let { data } = await worker.recognize(file);
        // Forms laid out as bordered tables defeat the default page layout detection and read as almost nothing.
        // When too few of the fields we check came out, read again as one column of text and keep the better read.
        if (coreRead(data.text) < 3) {
          await worker.setParameters({ tessedit_pageseg_mode: '4' as never });
          const again = (await worker.recognize(file)).data;
          if (coreRead(again.text) > coreRead(data.text)) data = again;
        }
        return { text: data.text, confidence: data.confidence, engine: 'tesseract.js' };
      } finally {
        await worker.terminate();
      }
    } catch {
      return null;
    }
  }
}
