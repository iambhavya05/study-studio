import { NextRequest, NextResponse } from "next/server";
import { getPublicSettings } from "@/lib/db";
import { withUserScope } from "@/lib/auth/guards";
import { errorResponse } from "@/lib/api-helpers";
import {
  isValidAIProvider,
  normalizeDeprecatedGeminiModel,
  type AIProviderId,
} from "@/lib/ai/models";
import { aiProvider } from "@/lib/ai/provider";

export async function POST(req: NextRequest) {
  try {
    return await withUserScope(req, async ({ scope }) => {
      const body = (await req.json()) as {
        aiProvider?: string;
        apiKey?: string;
        aiModel?: string;
        localBaseUrl?: string;
      };

      const current = await getPublicSettings(scope);
      const provider: AIProviderId = isValidAIProvider(body.aiProvider)
        ? body.aiProvider
        : current.aiProvider;
      const rawModel =
        body.aiModel?.trim() || current.aiModel || "gemini-helium";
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
    });
  } catch (err) {
    if (
      typeof err === "object" &&
      err !== null &&
      "status" in err &&
      (err as { status?: number }).status === 401
    ) {
      return errorResponse(err, 401);
    }
    console.error("[/api/settings/test] Unexpected error:", err);
    const message =
      err instanceof Error ? err.message : "Connection test failed.";
    return NextResponse.json(
      { ok: false, model: "", message },
      { status: 400 }
    );
  }
}
