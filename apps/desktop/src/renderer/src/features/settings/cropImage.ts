export const PHOTO_SIZE = 256;
/** Largest file Flint will try to decode for a profile picture. */
export const MAX_SOURCE_BYTES = 25 * 1024 * 1024;

/** The centered square inside a width x height image, as a source rectangle. */
export function squareCrop(width: number, height: number): { sx: number; sy: number; side: number } {
  const side = Math.min(width, height);
  return { sx: Math.floor((width - side) / 2), sy: Math.floor((height - side) / 2), side };
}

/** Crops an image file to its centered square, scales it to 256px and returns a PNG data URL. */
export async function cropToSquare(file: Blob, size = PHOTO_SIZE): Promise<string> {
  if (!file.type.startsWith("image/")) throw new Error("请选择图片文件。");
  if (file.size > MAX_SOURCE_BYTES) throw new Error("该图片过大，请选择小于 25 MB 的图片。");
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("Flint 无法读取该图片，请尝试 PNG 或 JPEG 格式。");
  }
  try {
    const { sx, sy, side } = squareCrop(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Flint 无法处理该图片。");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, size, size);
    return canvas.toDataURL("image/png");
  } finally {
    bitmap.close();
  }
}
