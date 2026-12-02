import sharp from "sharp";

const mediaFormats: Record<string, string> = {
  "image/jpeg": "jpeg",
  "image/png": "png",
  "image/webp": "webp",
};

export async function prepareCatalogPhoto(file: File) {
  const format = mediaFormats[file.type];
  if (!format || file.size < 1 || file.size > 900_000) {
    throw new Error("Escolha uma fotografia JPEG, PNG ou WebP até 900 KB.");
  }
  const image = sharp(Buffer.from(await file.arrayBuffer()), {
    limitInputPixels: 16_000_000,
    failOn: "warning",
  });
  const metadata = await image.metadata();
  if (metadata.format !== format || (metadata.pages ?? 1) !== 1) {
    throw new Error("O ficheiro deve corresponder ao formato de uma fotografia estática.");
  }
  return image.rotate().resize({
    width: 1200, height: 1200, fit: "inside", withoutEnlargement: true,
  }).webp().toBuffer();
}
