"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Loader2,
  RefreshCw,
} from "lucide-react";

interface VerifyResponse {
  ok?: boolean;
  verified?: boolean;
  email?: string;
  error?: string;
  code?: string;
}

interface ResendResponse {
  ok?: boolean;
  deliveryMode?: "resend" | "dev_preview" | "unconfigured";
  previewUrl?: string;
  warning?: string;
  error?: string;
  retryAfterSec?: number;
}

export interface VerifyEmailClientProps {
  token?: string;
  initialError?: string;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RESEND_COOLDOWN_SEC = 60;

function sanitizeSafeHref(raw?: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

function mapVerificationError(codeOrMessage?: string): {
  title: string;
  description: string;
  alreadyUsed?: boolean;
} {
  switch (codeOrMessage) {
    case "EXPIRED_TOKEN":
      return {
        title: "Verification link expired",
        description:
          "This verification link has expired (links stay valid for 24 hours). Request a new one below.",
      };
    case "ALREADY_USED_TOKEN":
      return {
        title: "Verification link already used",
        description:
          "This link was already redeemed. If you already verified your email, you can sign in right away.",
        alreadyUsed: true,
      };
    case "INVALID_TOKEN":
      return {
        title: "Invalid verification link",
        description:
          "This link could not be matched to a pending verification request. Check that you opened the full URL or request a new link below.",
      };
    default:
      return {
        title: "Could not verify email",
        description:
          codeOrMessage ||
          "This verification link is invalid or expired. Request a new verification email below.",
      };
  }
}

function validateEmail(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return "Enter your email address.";
  if (trimmed.length > 254 || !EMAIL_PATTERN.test(trimmed)) {
    return "Enter an email address in the format you@example.com.";
  }
  return null;
}

export function VerifyEmailClient({
  token,
  initialError,
}: VerifyEmailClientProps) {
  const hasToken = Boolean(token && token.trim().length > 0);
  const [status, setStatus] = useState<"verifying" | "success" | "error">(
    hasToken ? "verifying" : "error"
  );
  const [verifiedEmail, setVerifiedEmail] = useState<string | null>(null);
  const [errorInfo, setErrorInfo] = useState<{
    title: string;
    description: string;
    alreadyUsed?: boolean;
  }>(() =>
    hasToken
      ? { title: "", description: "" }
      : initialError
        ? mapVerificationError(initialError)
        : {
            title: "Missing verification token",
            description:
              "Open the full verification link sent to your inbox, or enter your email below to request a new link.",
          }
  );

  // Resend form state
  const [resendEmail, setResendEmail] = useState("");
  const [resendDirty, setResendDirty] = useState(false);
  const [resendBlurred, setResendBlurred] = useState(false);
  const [resendSubmitAttempted, setResendSubmitAttempted] = useState(false);
  const [resending, setResending] = useState(false);
  const [cooldownSec, setCooldownSec] = useState(0);
  const [resendResult, setResendResult] = useState<{
    kind: "success" | "warning" | "error";
    text: string;
    previewUrl?: string;
  } | null>(null);

  const emailInputRef = useRef<HTMLInputElement>(null);
  // Prevent React Strict Mode double-effect invocation from consuming single-use tokens twice
  const startedTokenRef = useRef<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const trimmed = token?.trim();
    if (!trimmed) return;
    if (startedTokenRef.current === trimmed) return;
    startedTokenRef.current = trimmed;

    fetch("/api/auth/verify-email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: trimmed }),
    })
      .then(async (res) => {
        const data = (await res.json().catch(() => ({}))) as VerifyResponse;
        if (!mountedRef.current) return;
        if (res.ok && data.ok && data.verified) {
          setVerifiedEmail(data.email ?? null);
          setStatus("success");
          return;
        }
        setErrorInfo(mapVerificationError(data.code || data.error));
        setStatus("error");
      })
      .catch(() => {
        if (!mountedRef.current) return;
        setErrorInfo({
          title: "Verification request failed",
          description:
            "Unable to reach the server to verify your email. Check your connection and reload this page.",
        });
        setStatus("error");
      });
  }, [token]);

  const cooldownActive = cooldownSec > 0;
  useEffect(() => {
    if (!cooldownActive) return;
    const interval = window.setInterval(() => {
      setCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(interval);
  }, [cooldownActive]);

  const emailError =
    resendSubmitAttempted || (resendDirty && resendBlurred)
      ? validateEmail(resendEmail)
      : null;

  async function handleResendSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setResendSubmitAttempted(true);
    setResendResult(null);

    const validationErr = validateEmail(resendEmail);
    if (validationErr) {
      emailInputRef.current?.focus();
      return;
    }
    if (resending || cooldownSec > 0) return;

    setResending(true);
    try {
      const normalized = resendEmail.trim().toLowerCase();
      const res = await fetch("/api/auth/resend-verification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: normalized }),
      });
      const data = (await res.json().catch(() => ({}))) as ResendResponse;

      if (res.status === 429) {
        const retry =
          typeof data.retryAfterSec === "number" && data.retryAfterSec > 0
            ? Math.ceil(data.retryAfterSec)
            : RESEND_COOLDOWN_SEC;
        setCooldownSec(retry);
        setResendResult({
          kind: "warning",
          text:
            data.error ||
            `Please wait ${retry} seconds before requesting another verification email.`,
        });
        return;
      }

      if (!res.ok || data.ok === false) {
        setResendResult({
          kind: "error",
          text: data.error || "Could not send verification email.",
        });
        return;
      }

      setCooldownSec(RESEND_COOLDOWN_SEC);
      const previewUrl = sanitizeSafeHref(data.previewUrl) ?? undefined;
      if (data.deliveryMode === "unconfigured") {
        setResendResult({
          kind: "warning",
          text:
            data.warning ||
            "Email delivery is not configured on this server yet.",
        });
      } else if (data.deliveryMode === "dev_preview") {
        setResendResult({
          kind: "success",
          text: "A fresh local dev verification link is ready below.",
          previewUrl,
        });
      } else {
        setResendResult({
          kind: "success",
          text: `If an unverified account exists for ${normalized}, a fresh verification email has been sent.`,
        });
      }
    } catch {
      setResendResult({
        kind: "error",
        text: "Network error while requesting a new link. Please try again.",
      });
    } finally {
      setResending(false);
    }
  }

  return (
    <div className="w-full max-w-md rounded-2xl border border-[#e5dfd5] bg-white p-7 shadow-sm sm:p-8">
      <div className="mb-6 flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#9a3412]/10 text-[#9a3412]">
          <BookOpen className="h-5 w-5" aria-hidden="true" />
        </div>
        <div>
          <p className="font-serif text-xl font-semibold tracking-tight text-[#1c1917]">
            Study Studio
          </p>
          <p className="text-xs text-[#57534e]">Email Verification</p>
        </div>
      </div>

      {status === "verifying" && (
        <div role="status" aria-live="polite" className="py-6 text-center">
          <Loader2
            className="mx-auto h-7 w-7 animate-spin text-[#9a3412]"
            aria-hidden="true"
          />
          <h1 className="mt-4 font-serif text-xl font-semibold text-[#1c1917]">
            Verifying your email address…
          </h1>
          <p className="mt-1.5 text-sm text-[#57534e]">
            Please hold on while we confirm your single-use verification link.
          </p>
        </div>
      )}

      {status === "success" && (
        <div role="status" aria-live="polite" className="text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-[#0f766e]/12 text-[#0f766e]">
            <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
          </div>
          <h1 className="font-serif text-2xl font-semibold text-[#1c1917]">
            Email verified
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-[#57534e]">
            {verifiedEmail ? (
              <>
                <span className="font-medium text-[#1c1917]">
                  {verifiedEmail}
                </span>{" "}
                is now confirmed. Sign in to enter your Study Studio workspace.
              </>
            ) : (
              "Your email address is now confirmed. Sign in to enter your Study Studio workspace."
            )}
          </p>
          <Link
            href="/signin?verified=1"
            className="mt-6 inline-flex w-full items-center justify-center rounded-xl bg-[#9a3412] px-4 py-2.5 text-sm font-medium text-white transition hover:bg-[#7c2d12] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412]"
          >
            Continue to Sign In
          </Link>
        </div>
      )}

      {status === "error" && (
        <div>
          <div
            role="alert"
            className="mb-5 flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-amber-950"
          >
            <AlertCircle
              className="mt-0.5 h-4 w-4 shrink-0 text-amber-700"
              aria-hidden="true"
            />
            <div>
              <h1 className="text-sm font-semibold">{errorInfo.title}</h1>
              <p className="mt-1 text-xs leading-relaxed text-amber-900">
                {errorInfo.description}
              </p>
            </div>
          </div>

          {errorInfo.alreadyUsed && (
            <Link
              href="/signin"
              className="mb-5 inline-flex w-full items-center justify-center rounded-xl bg-[#9a3412] px-4 py-2.5 text-sm font-medium text-white transition hover:bg-[#7c2d12] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412]"
            >
              Go to Sign In
            </Link>
          )}

          <form
            onSubmit={handleResendSubmit}
            noValidate
            className="space-y-3 border-t border-[#e5dfd5] pt-5"
          >
            <p className="text-sm font-semibold text-[#1c1917]">
              Resend verification email
            </p>
            <div>
              <label
                htmlFor="resend-email"
                className="block text-xs font-medium text-[#1c1917]"
              >
                Email address
              </label>
              <span
                id="resend-email-hint"
                className="mt-0.5 block text-[11px] text-[#57534e]"
              >
                Format: you@example.com
              </span>
              <input
                ref={emailInputRef}
                id="resend-email"
                name="email"
                type="email"
                autoComplete="email"
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                enterKeyHint="done"
                required
                value={resendEmail}
                aria-invalid={emailError ? "true" : "false"}
                aria-describedby={
                  emailError
                    ? "resend-email-hint resend-email-error"
                    : "resend-email-hint"
                }
                onChange={(e) => {
                  setResendEmail(e.target.value);
                  if (!resendDirty) setResendDirty(true);
                }}
                onBlur={() => {
                  if (!resendBlurred) setResendBlurred(true);
                }}
                placeholder="you@example.com"
                className={`mt-1.5 block w-full rounded-xl border px-3.5 py-2.5 text-sm text-[#1c1917] placeholder:text-[#a8a29e] transition focus:outline-none ${
                  emailError
                    ? "border-[#b91c1c] bg-[#fef2f2]/60 focus:border-[#b91c1c] focus:ring-2 focus:ring-[#b91c1c]/15"
                    : "border-[#d6cbbd] bg-white focus:border-[#9a3412] focus:ring-2 focus:ring-[#9a3412]/15"
                }`}
              />
              {emailError && (
                <p
                  id="resend-email-error"
                  className="mt-1.5 flex items-start gap-1.5 text-xs text-[#b91c1c]"
                >
                  <AlertCircle
                    className="mt-0.5 h-3.5 w-3.5 shrink-0"
                    aria-hidden="true"
                  />
                  <span>
                    <span className="sr-only">Error: </span>
                    {emailError}
                  </span>
                </p>
              )}
            </div>

            <button
              type="submit"
              disabled={resending || cooldownSec > 0}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-[#d6cbbd] bg-[#faf8f5] px-4 py-2.5 text-sm font-medium text-[#1c1917] transition hover:bg-[#f3efe9] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {resending ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
              )}
              <span>
                {cooldownSec > 0
                  ? `Resend in ${cooldownSec}s`
                  : "Send new verification link"}
              </span>
            </button>

            {resendResult && (
              <div
                role="status"
                className={`rounded-xl border p-3 text-xs leading-relaxed ${
                  resendResult.kind === "error"
                    ? "border-red-200 bg-red-50 text-red-900"
                    : resendResult.kind === "warning"
                      ? "border-amber-300 bg-amber-50 text-amber-950"
                      : "border-[#0f766e]/30 bg-[#f0fdfa] text-[#115e59]"
                }`}
              >
                <p>{resendResult.text}</p>
                {resendResult.previewUrl && (
                  <a
                    href={resendResult.previewUrl}
                    className="mt-2 inline-flex items-center font-semibold text-[#0f766e] underline underline-offset-2 hover:text-[#115e59]"
                  >
                    Verify email (local dev preview) →
                  </a>
                )}
              </div>
            )}
          </form>

          <div className="mt-5 text-center">
            <Link
              href="/signin"
              className="text-xs font-medium text-[#9a3412] underline underline-offset-2 hover:text-[#7c2d12]"
            >
              ← Back to Sign In
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
