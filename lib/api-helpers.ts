import { NextResponse } from "next/server";
import { AIProviderError, MissingApiKeyError } from "@/lib/ai/provider";
import {
  AuthValidationError,
  EmailConflictError,
  UnauthorizedError,
} from "@/lib/auth/session";

const PG_INTERNAL_SQLSTATE_RE = /^(08|22|25|42|53|54|57|58|XX)[0-9A-Z]{3}$/;

function isInternalDatabaseError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code =
    "code" in err && typeof (err as { code?: unknown }).code === "string"
      ? (err as { code: string }).code
      : "";
  if (
    PG_INTERNAL_SQLSTATE_RE.test(code) ||
    code.startsWith("SQLITE_") ||
    code === "ECONNREFUSED" ||
    code === "ETIMEDOUT"
  ) {
    return true;
  }
  const message = err instanceof Error ? err.message : "";
  return /\b(column .+ does not exist|relation .+ does not exist|no such column|no such table|syntax error at or near|for SELECT DISTINCT, ORDER BY)\b/i.test(
    message
  );
}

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
  if (isInternalDatabaseError(err)) {
    console.error("[api] Database query error:", err);
    return NextResponse.json(
      {
        error:
          process.env.NODE_ENV === "production"
            ? "A database error occurred while processing the request."
            : err instanceof Error
              ? err.message
              : "Database error.",
        code: "DATABASE_ERROR",
      },
      { status: 500 }
    );
  }
  const message =
    err instanceof Error ? err.message : "An unexpected error occurred.";
  return NextResponse.json({ error: message }, { status: fallbackStatus });
}
