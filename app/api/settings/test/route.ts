import { NextRequest, NextResponse } from "next/server";
import { getPublicSettings } from "@/lib/db";
import {
  isValidAIProvider,
  normalizeDeprecatedGeminiModel,
  type AIProviderId,
} from "@/lib/ai/models";
import { aiProvider } from "@/lib/ai/provider";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      aiProvider?: string;
      apiKey?: string;
      aiModel?: string;
      localBaseUrl?: string;
    };

    const current = getPublicSettings();
    const provider: AIProviderId = isValidAIProvider(body.aiProvider)
      ? body.aiProvider
      : current.aiProvider;
    const rawModel =
      body.aiModel?.trim() || current.aiModel || "gemini-4-hydrogen";
    const model =
      provider === "gemini"
        ? normalizeDeprecatedGeminiModel(rawModel)
        : rawModel;

    const result = await aiProvider.testConnection({
      provider,
      apiKey: body.apiKey,
      model,
      baseUrl: body.localBaseUrl,
    });
    return NextResponse.json(result, { status: result.ok ? 200 : 400 });
  } catch (err) {
    console.error("[/api/settings/test] Unexpected error:", err);
    const message =
      err instanceof Error ? err.message : "Connection test failed.";
    return NextResponse.json(
      { ok: false, model: "", message },
      { status: 400 }
    );
  }
}
