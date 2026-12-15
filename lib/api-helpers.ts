import { NextResponse } from "next/server";
import { AIProviderError, MissingApiKeyError } from "@/lib/ai/provider";
import {
  AuthValidationError,
  EmailConflictError,
  UnauthorizedError,
} from "@/lib/auth/session";

export function errorResponse(err: unknown, fallbackStatus = 500) {
  if (err instanceof UnauthorizedError) {
    return NextResponse.json(
      { error: err.message, code: err.code },
      { status: 401 }
    );
  }
  if (err instanceof AuthValidationError) {
    return NextResponse.json(
      { error: err.message, code: err.code },
      { status: 400 }
    );
  }
  if (err instanceof EmailConflictError) {
    return NextResponse.json(
      { error: err.message, code: err.code },
      { status: 409 }
    );
  }
  if (
    typeof err === "object" &&
    err !== null &&
    "status" in err &&
    typeof (err as { status?: unknown }).status === "number"
  ) {
    const status = (err as { status: number }).status;
    const code =
      "code" in err && typeof (err as { code?: unknown }).code === "string"
        ? (err as { code: string }).code
        : undefined;
    const message =
      err instanceof Error ? err.message : "An unexpected error occurred.";
    return NextResponse.json(
      code ? { error: message, code } : { error: message },
      { status }
    );
  }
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
