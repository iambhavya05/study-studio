import { NextResponse } from "next/server";
import { AIProviderError, MissingApiKeyError } from "@/lib/ai/provider";

export function errorResponse(err: unknown, fallbackStatus = 500) {
  if (err instanceof MissingApiKeyError) {
    return NextResponse.json(
      { error: err.message, code: err.code },
      { status: 400 }
    );
  }
  if (err instanceof AIProviderError) {
    return NextResponse.json(
      { error: err.message, code: "AI_PROVIDER_ERROR" },
      { status: 502 }
    );
  }
  const message =
    err instanceof Error ? err.message : "An unexpected error occurred.";
  return NextResponse.json({ error: message }, { status: fallbackStatus });
}
