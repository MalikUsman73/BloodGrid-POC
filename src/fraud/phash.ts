/**
 * Perceptual hash of an image, so a photo, screenshot or re-save of the same prescription page can be
 * matched with an earlier upload even though its bytes (and so its SHA-256) differ.
 *
 * The method is a difference hash: shrink the image to 9 by 8 grey cells by averaging, then record for
 * each cell whether it is brighter than its right-hand neighbour. That gives 64 bits, written as 16 hex
 * digits. Two pictures of the same page differ in a few bits; unrelated pages differ in about half.
 *
 * This file is copied into supabase/functions/_shared/phash.ts for the server-side function. A test
 * checks the two are identical, so browser and server always compute the same value.
 */

export const HASH_COLS = 9;
export const HASH_ROWS = 8;
/** Two hashes this many bits apart or fewer are treated as the same page. */
export const NEAR_DUPLICATE_BITS = 3;
/**
 * A cell counts as brighter only when it is more than this many grey levels (of 255) above its neighbour.
 * Without it, two blank paper cells that differ by a hair decide a bit at random, and sensor noise or a
 * re-save flips those bits, so the same page would stop matching itself.
 */
export const BRIGHTER_BY = 2;

/** `data` is RGBA, row by row, `width * height * 4` bytes. */
export function dHashFromRGBA(data: ArrayLike<number>, width: number, height: number): string {
  if (width < 1 || height < 1 || data.length < width * height * 4) throw new Error('Image data does not match its size.');
  const grey = new Float64Array(HASH_COLS * HASH_ROWS);
  for (let cy = 0; cy < HASH_ROWS; cy += 1) {
    const y0 = Math.floor((cy * height) / HASH_ROWS);
    const y1 = Math.max(y0 + 1, Math.floor(((cy + 1) * height) / HASH_ROWS));
    for (let cx = 0; cx < HASH_COLS; cx += 1) {
      const x0 = Math.floor((cx * width) / HASH_COLS);
      const x1 = Math.max(x0 + 1, Math.floor(((cx + 1) * width) / HASH_COLS));
      let sum = 0;
      let n = 0;
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          const i = (y * width + x) * 4;
          // Transparent pixels count as white paper.
          const a = data[i + 3] / 255;
          const r = data[i] * a + 255 * (1 - a);
          const g = data[i + 1] * a + 255 * (1 - a);
          const b = data[i + 2] * a + 255 * (1 - a);
          sum += 0.299 * r + 0.587 * g + 0.114 * b;
          n += 1;
        }
      }
      grey[cy * HASH_COLS + cx] = sum / n;
    }
  }
  let bits = '';
  for (let cy = 0; cy < HASH_ROWS; cy += 1) {
    for (let cx = 0; cx < HASH_COLS - 1; cx += 1) {
      bits += grey[cy * HASH_COLS + cx] > grey[cy * HASH_COLS + cx + 1] + BRIGHTER_BY ? '1' : '0';
    }
  }
  let hex = '';
  for (let i = 0; i < 64; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  return hex;
}

const POP = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];

/** Number of differing bits between two 16-digit hashes. */
export function hammingHex(a: string, b: string): number {
  if (a.length !== b.length) return Infinity;
  let d = 0;
  for (let i = 0; i < a.length; i += 1) d += POP[parseInt(a[i], 16) ^ parseInt(b[i], 16)];
  return d;
}

export const isPHash = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{16}$/.test(v);

/**
 * Perceptual hash of an image file in the browser. Returns null for a PDF, or when the image cannot be
 * decoded here; a missing hash means the near-duplicate check is skipped for that file, not failed.
 */
export async function pHashOfFile(file: Blob): Promise<string | null> {
  if (!/^image\/(png|jpeg)$/.test(file.type)) return null;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 256 / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close?.();
    return dHashFromRGBA(ctx.getImageData(0, 0, w, h).data, w, h);
  } catch {
    return null;
  }
}
