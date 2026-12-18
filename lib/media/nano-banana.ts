import { GoogleGenAI, Modality } from "@google/genai";
import { getSetting } from "@/lib/db";
import {
  getMediaAsset,
  readMediaAssetBytes,
  saveMediaAssetBuffer,
} from "@/lib/media/store";
import type { MediaAsset } from "@/types/study-studio-v5";

export type NanoBananaMode = "diagram" | "subject" | "clean_whiteboard";

export class NanoBananaError extends Error {
  status: number;
  statusCode: number;
  code: string;

  constructor(message: string, status = 500, code = "NANO_BANANA_ERROR") {
    super(message);
    this.name = "NanoBananaError";
    this.status = status;
    this.statusCode = status;
    this.code = code;
  }
}

function mapGeminiIsolationError(err: unknown): NanoBananaError {
  if (err instanceof NanoBananaError) return err;

  const rawStatus =
    typeof err === "object" && err !== null
      ? Number(
          (err as { status?: unknown; statusCode?: unknown }).status ??
            (err as { statusCode?: unknown }).statusCode ??
            0
        )
      : 0;
  const rawMessage = err instanceof Error ? err.message : String(err || "");
  const lower = rawMessage.toLowerCase();

  if (
    rawStatus === 402 ||
    lower.includes("402") ||
    lower.includes("billing") ||
    lower.includes("payment") ||
    lower.includes("credit")
  ) {
    return new NanoBananaError(
      "Nano Banana 3 requires an active Gemini billing plan or credits (HTTP 402). Check your Google AI billing status and try again.",
      402,
      "NANO_BANANA_BILLING_REQUIRED"
    );
  }

  if (
    rawStatus === 429 ||
    lower.includes("429") ||
    lower.includes("quota") ||
    lower.includes("rate limit") ||
    lower.includes("resource_exhausted")
  ) {
    return new NanoBananaError(
      "Gemini API quota or rate limit exceeded for Nano Banana 3 (HTTP 429). Please wait or check your Gemini quota.",
      429,
      "NANO_BANANA_QUOTA_EXCEEDED"
    );
  }

  if (
    rawStatus === 403 ||
    lower.includes("403") ||
    lower.includes("permission") ||
    lower.includes("forbidden") ||
    lower.includes("access denied") ||
    lower.includes("api_key_invalid")
  ) {
    return new NanoBananaError(
      "Nano Banana 3 access was denied for this Gemini API key (HTTP 403). Verify your Gemini API key permissions and model access.",
      403,
      "NANO_BANANA_FORBIDDEN"
    );
  }

  if (rawStatus === 400) {
    return new NanoBananaError(
      `Nano Banana 3 rejected the isolation request: ${rawMessage}`,
      400,
      "NANO_BANANA_BAD_REQUEST"
    );
  }

  return new NanoBananaError(
    rawMessage
      ? `Nano Banana 3 isolation failed: ${rawMessage}`
      : "Nano Banana 3 isolation failed due to an upstream Gemini API error.",
    502,
    "NANO_BANANA_UPSTREAM_ERROR"
  );
}

function buildIsolationPrompt(
  mode: NanoBananaMode = "diagram",
  customPrompt?: string
): string {
  const modeGuidance =
    mode === "subject"
      ? "Focus on cleanly cutting out the main physical object, specimen, or visual subject while removing the entire background."
      : mode === "clean_whiteboard"
        ? "Extract the handwritten or whiteboard sketch cleanly with crisp, high-contrast strokes and remove board glare, shadows, and wall background."
        : "Focus on isolating the entire technical diagram, chart, equation block, schematic, or figure cleanly.";

  const base = [
    "Perform an exact, as-it-is diagram extraction without hallucinations.",
    "Output a PNG image with a true transparent RGBA background (alpha = 0 outside the isolated diagram/subject).",
    "Remove surrounding paper texture, background tint, scanner shadows, grid lines, and unrelated margin text.",
    "Preserve every original label, symbol, arrow, curve, axis, and color sharply and faithfully without inventing or altering details.",
    modeGuidance,
  ];

  const extra = (customPrompt || "").trim();
  if (extra) {
    base.push(`Additional user instruction: ${extra}`);
  }

  return base.join(" ");
}

export async function isolateMediaAssetWithNanoBanana(params: {
  assetId: string;
  prompt?: string;
  mode?: NanoBananaMode;
}): Promise<MediaAsset> {
  const { assetId, prompt, mode = "diagram" } = params;

  const asset = await getMediaAsset(assetId);
  if (!asset) {
    throw new NanoBananaError("Media asset not found.", 404, "ASSET_NOT_FOUND");
  }

  const bytes = readMediaAssetBytes(asset);
  if (!bytes) {
    throw new NanoBananaError(
      "Source media file could not be read from storage.",
      404,
      "ASSET_FILE_MISSING"
    );
  }

  const apiKey = (
    (await getSetting("gemini_api_key")) ||
    process.env.GEMINI_API_KEY ||
    ""
  ).trim();

  if (!apiKey) {
    throw new NanoBananaError(
      "Gemini API key is required for Nano Banana 3 isolation. Configure your Gemini key in Settings or GEMINI_API_KEY.",
      400,
      "MISSING_API_KEY"
    );
  }

  const promptText = buildIsolationPrompt(mode, prompt);
  const ai = new GoogleGenAI({ apiKey });

  let response: Awaited<ReturnType<typeof ai.models.generateContent>>;
  try {
    response = await ai.models.generateContent({
      model: "gemini-nano-banana-3",
      contents: [
        {
          inlineData: {
            data: bytes.buffer.toString("base64"),
            mimeType: bytes.mimeType,
          },
        },
        promptText,
      ],
      config: {
        responseModalities: [Modality.IMAGE],
      },
    });
  } catch (err) {
    throw mapGeminiIsolationError(err);
  }

  const parts = response.candidates?.[0]?.content?.parts || [];
  const imagePart = parts.find(
    (p) => (p as { inlineData?: { data?: string } }).inlineData?.data
  ) as { inlineData?: { data?: string; mimeType?: string } } | undefined;

  const b64 = imagePart?.inlineData?.data;
  if (!b64) {
    throw new NanoBananaError(
      "Nano Banana 3 did not return an isolated PNG image.",
      502,
      "EMPTY_IMAGE_RESPONSE"
    );
  }

  const outputBuffer = Buffer.from(b64, "base64");
  if (outputBuffer.length === 0) {
    throw new NanoBananaError(
      "Nano Banana 3 returned an empty image payload.",
      502,
      "EMPTY_IMAGE_RESPONSE"
    );
  }

  const outputMime = imagePart?.inlineData?.mimeType || "image/png";
  const baseCaption = asset.caption
    ? `${asset.caption} (Isolated PNG)`
    : "Isolated transparent PNG";

  return saveMediaAssetBuffer({
    subjectId: asset.subject_id,
    materialId: asset.material_id,
    chunkId: asset.chunk_id,
    originType: "nano_banana_isolated",
    buffer: outputBuffer,
    mimeType: outputMime,
    pageNumber: asset.page_number,
    bbox: asset.bbox_json,
    caption: baseCaption,
    altText: asset.alt_text || baseCaption,
    sourceUrl: asset.source_url,
    parentAssetId: asset.id,
    isIsolatedTransparent: true,
  });
}
