import sharp from "sharp";
import type { DesktopWindow } from "./desktop-activity.ts";
import type { ComputerResult, Content } from "./session.ts";

type Image = Extract<Content, { type: "image" }>;
const sources = new WeakMap<Image, string>();
const INPUT_BYTES = 12 * 1024 * 1024;
const DATA_LIMIT = 48 * 1024;

export type ActivityPreview = { target: DesktopWindow; data: string };

/** No projected, incomplete or unknown accessibility coverage qualifies a HUD image. */
export function hasPreviewCoverage(state: Record<string, unknown>, projected: boolean): boolean {
  return !projected && state.elements_complete === true && state.truncated !== true &&
    Array.isArray(state.elements) && state.elements.length > 0 &&
    state.elements.every(element => element && typeof element.role === "string" &&
      element.is_password !== true && (element.role !== "Edit" || element.is_password === false));
}

export function markPreview(image: Image, window: string): void { sources.set(image, window); }

export function lastImage(result: ComputerResult | undefined): Image | undefined {
  if (result) for (let i = result.content.length - 1; i >= 0; --i) {
    const block = result.content[i];
    if (block?.type === "image") return block;
  }
  return undefined;
}

export function inheritPreview(image: Image, source: ComputerResult | undefined): Image {
  const prior = lastImage(source);
  const window = prior && sources.get(prior);
  if (window) markPreview(image, window);
  return image;
}

export function previewSource(image: Image): string | undefined { return sources.get(image); }

export async function encodePreview(image: Image): Promise<string | undefined> {
  if (!["image/png", "image/jpeg"].includes(image.mimeType) ||
      image.data.length > Math.ceil(INPUT_BYTES / 3) * 4) return;
  const bytes = await sharp(Buffer.from(image.data, "base64"), { limitInputPixels: 32 * 1024 * 1024 })
    .resize(320, 180, { fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#151d29" }).jpeg({ quality: 72 }).toBuffer();
  const data = bytes.toString("base64");
  if (data.length <= DATA_LIMIT) return data;
}
