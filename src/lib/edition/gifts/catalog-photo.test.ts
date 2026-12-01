import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { prepareCatalogPhoto } from "./catalog-photo";

test("re-encodes a valid photo as WebP without metadata and bounds the dimensions", async () => {
  const source = await sharp({ create: { width: 1400, height: 700, channels: 3, background: "#e5bcae" } })
    .withMetadata({ orientation: 1 }).jpeg().toBuffer();
  const resized = await prepareCatalogPhoto(new File([new Uint8Array(source)], "synthetic.jpg", { type: "image/jpeg" }));
  const metadata = await sharp(resized).metadata();
  assert.equal(metadata.format, "webp");
  assert.equal(metadata.width, 1200);
  assert.equal(metadata.height, 600);
  assert.equal(metadata.exif, undefined);
});

test("rejects corrupted content, an incorrect MIME, unsupported MIME and excessive size", async () => {
  const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: "#ffffff" } }).png().toBuffer();
  for (const file of [
    new File(["not a photo"], "file.png", { type: "image/png" }),
    new File([new Uint8Array(png)], "file.jpg", { type: "image/jpeg" }),
    new File([new Uint8Array(png)], "file.svg", { type: "image/svg+xml" }),
    new File([new Uint8Array(900_001)], "oversize.webp", { type: "image/webp" }),
  ]) await assert.rejects(prepareCatalogPhoto(file));
});
