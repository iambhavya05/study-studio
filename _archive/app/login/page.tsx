"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Suspense,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { AlertCircle, BookMarked, Eye, EyeOff, ShieldCheck } from "lucide-react";

type AuthMode = "login" | "register";
type FieldName = "name" | "email" | "password";

interface GisTokenResponse {
  access_token?: string;
  error?: string;
  error_description?: string;
}

interface GisOAuth2Client {
  requestAccessToken: (opts?: { prompt?: string }) => void;
}

interface GisGlobal {
  accounts?: {
    oauth2?: {
      initTokenClient: (cfg: {
        client_id: string;
        scope: string;
        callback: (resp: GisTokenResponse) => void;
        error_callback?: (err: { type: string; message?: string }) => void;
      }) => GisOAuth2Client;
    };
  };
}

const ENV_GOOGLE_CLIENT_ID = (
  process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || ""
).trim();
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

let gisLoadPromise: Promise<void> | null = null;

function loadGoogleIdentityScript(): Promise<void> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("Browser required for Google Sign-In."));
  }
  const g = (window as unknown as { google?: GisGlobal }).google;
  if (g?.accounts?.oauth2) return Promise.resolve();
  if (gisLoadPromise) return gisLoadPromise;

  gisLoadPromise = new Promise<void>((resolve, reject) => {
    const finishResolve = () => {
      window.clearTimeout(timer);
      resolve();
    };
    const finishReject = (message: string) => {
      window.clearTimeout(timer);
      gisLoadPromise = null;
      reject(new Error(message));
    };

    const timer = window.setTimeout(() => {
      finishReject("Timed out loading Google Sign-In script.");
    }, 15_000);

    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://accounts.google.com/gsi/client"]'
    );
    if (existing) {
      if (existing.dataset.gisError === "1") {
        existing.remove();
      } else if (existing.dataset.gisLoaded === "1") {
        const loaded = (window as unknown as { google?: GisGlobal }).google;
        if (loaded?.accounts?.oauth2) {
          finishResolve();
        } else {
          finishReject("Google Sign-In did not initialize.");
        }
        return;
      } else {
        existing.addEventListener(
          "load",
          () => {
            existing.dataset.gisLoaded = "1";
            finishResolve();
          },
          { once: true }
        );
        existing.addEventListener(
          "error",
          () => {
            existing.dataset.gisError = "1";
            finishReject("Failed to load Google Sign-In script.");
          },
          { once: true }
        );
        return;
      }
    }

    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.defer = true;
    script.onload = () => {
      script.dataset.gisLoaded = "1";
      finishResolve();
    };
    script.onerror = () => {
      script.dataset.gisError = "1";
      finishReject("Failed to load Google Sign-In script.");
    };
    document.head.appendChild(script);
  });

  return gisLoadPromise;
}

function validateField(
  field: FieldName,
  value: string,
  mode: AuthMode
): string {
  if (field === "name") {
    if (mode !== "register") return "";
    const trimmed = value.trim();
    if (!trimmed) return "Please enter your full name.";
    if (trimmed.length > 120) {
      return "Full name must be 120 characters or fewer.";
    }
    return "";
  }

  if (field === "email") {
    const trimmed = value.trim();
    if (!trimmed) return "Please enter your email address.";
    if (!EMAIL_PATTERN.test(trimmed)) {
      return "Please enter a valid email address (for example, name@example.com).";
    }
    return "";
  }

  if (!value) {
    return "Please enter your password.";
  }
  if (mode === "register" && value.length < 8) {
    return "Password must be at least 8 characters.";
  }
  return "";
}

function LoginView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const baseId = useId();

  const initialMode: AuthMode =
    searchParams.get("mode") === "register" ? "register" : "login";
  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  const [touched, setTouched] = useState<Record<FieldName, boolean>>({
    name: false,
    email: false,
    password: false,
  });
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [googleSubmitting, setGoogleSubmitting] = useState(false);
  const [serverError, setServerError] = useState("");
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const [userCount, setUserCount] = useState<number | null>(null);

  const nameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const announceTimerRef = useRef<number | null>(null);

  const clearAnnounceTimer = useCallback(() => {
    if (announceTimerRef.current !== null) {
      window.clearTimeout(announceTimerRef.current);
      announceTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => clearAnnounceTimer();
  }, [clearAnnounceTimer]);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth/me", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { userCount?: number } | null) => {
        if (!cancelled && data && typeof data.userCount === "number") {
          setUserCount(data.userCount);
        }
      })
      .catch(() => {
        // Ignore non-critical workspace status fetch failures
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const nameErrorText = validateField("name", displayName, mode);
  const emailErrorText = validateField("email", email, mode);
  const passwordErrorText = validateField("password", password, mode);

  const nameInvalid =
    mode === "register" &&
    (touched.name || submitAttempted) &&
    Boolean(nameErrorText);
  const emailInvalid =
    (touched.email || submitAttempted) && Boolean(emailErrorText);
  const passwordInvalid =
    (touched.password || submitAttempted) && Boolean(passwordErrorText);

  const nameErrorId = `${baseId}-name-error`;
  const emailErrorId = `${baseId}-email-error`;
  const passwordHintId = `${baseId}-password-hint`;
  const passwordErrorId = `${baseId}-password-error`;

  const scheduleBlurAnnouncement = useCallback(
    (label: string, message: string) => {
      clearAnnounceTimer();
      setLiveAnnouncement("");
      if (!message) return;
      announceTimerRef.current = window.setTimeout(() => {
        setLiveAnnouncement(`${label}: ${message}`);
      }, 450);
    },
    [clearAnnounceTimer]
  );

  const switchMode = (nextMode: AuthMode) => {
    if (nextMode === mode) return;
    clearAnnounceTimer();
    setMode(nextMode);
    setTouched({ name: false, email: false, password: false });
    setSubmitAttempted(false);
    setServerError("");
    setLiveAnnouncement("");
  };

  const handleFieldBlur = (field: FieldName, value: string) => {
    setTouched((prev) => ({ ...prev, [field]: true }));
    const err = validateField(field, value, mode);
    if (err) {
      const label =
        field === "name"
          ? "Full name"
          : field === "email"
            ? "Email"
            : "Password";
      scheduleBlurAnnouncement(label, err);
    }
  };

  const handleFieldChange = (field: FieldName, nextVal: string) => {
    if (field === "name") setDisplayName(nextVal);
    else if (field === "email") setEmail(nextVal);
    else setPassword(nextVal);

    if (serverError) setServerError("");

    const err = validateField(field, nextVal, mode);
    if (!err) {
      clearAnnounceTimer();
      setLiveAnnouncement("");
    }
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    clearAnnounceTimer();
    setServerError("");
    setSubmitAttempted(true);

    const nextNameErr = validateField("name", displayName, mode);
    const nextEmailErr = validateField("email", email, mode);
    const nextPasswordErr = validateField("password", password, mode);

    if (nextNameErr && mode === "register") {
      nameRef.current?.focus();
      return;
    }
    if (nextEmailErr) {
      emailRef.current?.focus();
      return;
    }
    if (nextPasswordErr) {
      passwordRef.current?.focus();
      return;
    }

    setSubmitting(true);
    try {
      const endpoint =
        mode === "login" ? "/api/auth/login" : "/api/auth/register";
      const payload =
        mode === "login"
          ? { email: email.trim(), password }
          : {
              email: email.trim(),
              displayName: displayName.trim(),
              password,
            };

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = (await res.json().catch(() => null)) as {
        error?: string;
      } | null;

      if (!res.ok) {
        setServerError(
          data?.error ||
            (mode === "login"
              ? "Sign in failed. Please check your credentials."
              : "Could not create account. Please try again.")
        );
        return;
      }

      router.push("/");
      router.refresh();
    } catch {
      setServerError("Network error while connecting to Study Studio.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleSignIn = async () => {
    if (!ENV_GOOGLE_CLIENT_ID || googleSubmitting || submitting) return;
    clearAnnounceTimer();
    setServerError("");
    setGoogleSubmitting(true);

    try {
      await loadGoogleIdentityScript();
      const g = (window as unknown as { google?: GisGlobal }).google;
      if (!g?.accounts?.oauth2) {
        throw new Error("Google Identity Services did not initialize.");
      }

      const accessToken = await new Promise<string>((resolve, reject) => {
        let settled = false;
        const client = g.accounts!.oauth2!.initTokenClient({
          client_id: ENV_GOOGLE_CLIENT_ID,
          scope: "openid email profile",
          callback: (resp) => {
            if (settled) return;
            settled = true;
            if (resp.error || !resp.access_token) {
              reject(
                new Error(
                  resp.error_description ||
                    resp.error ||
                    "Google sign-in was cancelled."
                )
              );
              return;
            }
            resolve(resp.access_token);
          },
          error_callback: (err) => {
            if (settled) return;
            settled = true;
            reject(
              new Error(
                err.type === "popup_closed"
                  ? "Google sign-in popup was closed before completing."
                  : err.type === "popup_failed_to_open"
                    ? "Google sign-in popup was blocked by your browser."
                    : err.message || "Google sign-in failed."
              )
            );
          },
        });
        client.requestAccessToken({ prompt: "select_account" });
      });

      const res = await fetch("/api/auth/google", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accessToken }),
      });

      const data = (await res.json().catch(() => null)) as {
        error?: string;
      } | null;

      if (!res.ok) {
        setServerError(data?.error || "Google sign-in failed.");
        return;
      }

      router.push("/");
      router.refresh();
    } catch (err) {
      setServerError(
        err instanceof Error ? err.message : "Google sign-in failed."
      );
    } finally {
      setGoogleSubmitting(false);
    }
  };

  const passwordDescribedBy = [
    mode === "register" ? passwordHintId : "",
    passwordInvalid ? passwordErrorId : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="min-h-screen bg-[#faf8f5] text-[#1c1917] flex flex-col">
      <header className="border-b border-[#e5dfd5] bg-[#faf8f5]/95">
        <div className="mx-auto flex h-14 max-w-4xl items-center justify-between px-4 sm:px-6">
          <Link
            href="/"
            className="inline-flex items-center gap-2 text-sm font-semibold tracking-tight text-[#1c1917] hover:text-[#9a3412] focus-visible:outline-2 focus-visible:outline-[#9a3412] focus-visible:outline-offset-2 rounded-md px-1 py-1"
          >
            <BookMarked className="h-4 w-4 text-[#9a3412]" aria-hidden="true" />
            <span>Study Studio</span>
          </Link>
          <Link
            href="/"
            className="text-xs font-medium text-[#57534e] hover:text-[#1c1917] focus-visible:outline-2 focus-visible:outline-[#9a3412] focus-visible:outline-offset-2 rounded-md px-2 py-1.5"
          >
            Back to Workspace
          </Link>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-4 py-8 sm:py-12">
        <div className="rounded-2xl border border-[#e5dfd5] bg-white p-6 shadow-sm sm:p-8">
          <div
            className="mb-6 grid grid-cols-2 gap-1 rounded-xl border border-[#e5dfd5] bg-[#f3efe9] p-1"
            role="group"
            aria-label="Account action"
          >
            <button
              type="button"
              aria-pressed={mode === "login"}
              onClick={() => switchMode("login")}
              className={`min-h-[44px] rounded-lg px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-[#9a3412] focus-visible:outline-offset-2 ${
                mode === "login"
                  ? "bg-white text-[#1c1917] shadow-xs"
                  : "text-[#57534e] hover:text-[#1c1917]"
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              aria-pressed={mode === "register"}
              onClick={() => switchMode("register")}
              className={`min-h-[44px] rounded-lg px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-[#9a3412] focus-visible:outline-offset-2 ${
                mode === "register"
                  ? "bg-white text-[#1c1917] shadow-xs"
                  : "text-[#57534e] hover:text-[#1c1917]"
              }`}
            >
              Create Account
            </button>
          </div>

          <h1 className="text-2xl font-semibold tracking-tight text-[#1c1917]">
            {mode === "login"
              ? "Sign in to Study Studio"
              : "Create your Study Studio account"}
          </h1>
          <p className="mt-1.5 text-sm text-[#57534e]">
            {mode === "login"
              ? "Access your subjects, notes, evaluations, and API settings."
              : "Set up a private workspace for your study materials and progress."}
          </p>

          <div
            role="status"
            aria-live="polite"
            className={
              serverError
                ? "mt-4 flex items-start gap-2.5 rounded-xl border border-[#fecaca] bg-[#fef2f2] px-3.5 py-3 text-sm text-[#991b1b]"
                : "sr-only"
            }
          >
            {serverError ? (
              <>
                <AlertCircle
                  className="mt-0.5 h-4 w-4 shrink-0 text-[#b91c1c]"
                  aria-hidden="true"
                />
                <span>{serverError}</span>
              </>
            ) : (
              liveAnnouncement
            )}
          </div>

          <form
            method="post"
            onSubmit={handleSubmit}
            noValidate
            className="mt-5 space-y-4"
          >
            {mode === "register" && (
              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="auth-display-name"
                  className="text-sm font-medium text-[#1c1917]"
                >
                  Full name{" "}
                  <span className="text-[#9a3412]" aria-hidden="true">
                    *
                  </span>
                </label>
                <input
                  ref={nameRef}
                  id="auth-display-name"
                  name="name"
                  type="text"
                  autoComplete="name"
                  enterKeyHint="next"
                  required
                  value={displayName}
                  onChange={(e) => handleFieldChange("name", e.target.value)}
                  onBlur={(e) => handleFieldBlur("name", e.target.value)}
                  aria-invalid={nameInvalid ? "true" : "false"}
                  aria-describedby={nameInvalid ? nameErrorId : undefined}
                  className="min-h-[48px] w-full rounded-xl border border-[#d6cbbd] bg-white px-3.5 py-2.5 text-base text-[#1c1917] placeholder:text-[#78716c] focus-visible:outline-2 focus-visible:outline-[#9a3412] focus-visible:outline-offset-2 [&:user-invalid]:border-[#b91c1c] aria-invalid:border-[#b91c1c]"
                />
                {nameInvalid && (
                  <span
                    id={nameErrorId}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-[#b91c1c]"
                  >
                    <AlertCircle
                      className="h-3.5 w-3.5 shrink-0"
                      aria-hidden="true"
                    />
                    <span>{nameErrorText}</span>
                  </span>
                )}
              </div>
            )}

            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="auth-email"
                className="text-sm font-medium text-[#1c1917]"
              >
                Email{" "}
                <span className="text-[#9a3412]" aria-hidden="true">
                  *
                </span>
              </label>
              <input
                ref={emailRef}
                id="auth-email"
                name="email"
                type="email"
                autoComplete="username"
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                enterKeyHint="next"
                required
                value={email}
                onChange={(e) => handleFieldChange("email", e.target.value)}
                onBlur={(e) => handleFieldBlur("email", e.target.value)}
                aria-invalid={emailInvalid ? "true" : "false"}
                aria-describedby={emailInvalid ? emailErrorId : undefined}
                className="min-h-[48px] w-full rounded-xl border border-[#d6cbbd] bg-white px-3.5 py-2.5 text-base text-[#1c1917] placeholder:text-[#78716c] focus-visible:outline-2 focus-visible:outline-[#9a3412] focus-visible:outline-offset-2 [&:user-invalid]:border-[#b91c1c] aria-invalid:border-[#b91c1c]"
              />
              {emailInvalid && (
                <span
                  id={emailErrorId}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[#b91c1c]"
                >
                  <AlertCircle
                    className="h-3.5 w-3.5 shrink-0"
                    aria-hidden="true"
                  />
                  <span>{emailErrorText}</span>
                </span>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="auth-password"
                  className="text-sm font-medium text-[#1c1917]"
                >
                  Password{" "}
                  <span className="text-[#9a3412]" aria-hidden="true">
                    *
                  </span>
                </label>
                <button
                  type="button"
                  aria-pressed={showPassword}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="inline-flex min-h-[32px] items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9] hover:text-[#1c1917] focus-visible:outline-2 focus-visible:outline-[#9a3412] focus-visible:outline-offset-2"
                >
                  {showPassword ? (
                    <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>{showPassword ? "Hide" : "Show"}</span>
                </button>
              </div>
              {mode === "register" && (
                <p id={passwordHintId} className="text-xs text-[#57534e]">
                  At least 8 characters. Password managers and pasting are
                  supported.
                </p>
              )}
              <input
                ref={passwordRef}
                id="auth-password"
                name="password"
                type={showPassword ? "text" : "password"}
                autoComplete={
                  mode === "login" ? "current-password" : "new-password"
                }
                minLength={mode === "register" ? 8 : undefined}
                enterKeyHint="done"
                required
                value={password}
                onChange={(e) => handleFieldChange("password", e.target.value)}
                onBlur={(e) => handleFieldBlur("password", e.target.value)}
                aria-invalid={passwordInvalid ? "true" : "false"}
                aria-describedby={passwordDescribedBy || undefined}
                className="min-h-[48px] w-full rounded-xl border border-[#d6cbbd] bg-white px-3.5 py-2.5 text-base text-[#1c1917] placeholder:text-[#78716c] focus-visible:outline-2 focus-visible:outline-[#9a3412] focus-visible:outline-offset-2 [&:user-invalid]:border-[#b91c1c] aria-invalid:border-[#b91c1c]"
              />
              {passwordInvalid && (
                <span
                  id={passwordErrorId}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[#b91c1c]"
                >
                  <AlertCircle
                    className="h-3.5 w-3.5 shrink-0"
                    aria-hidden="true"
                  />
                  <span>{passwordErrorText}</span>
                </span>
              )}
            </div>

            <button
              type="submit"
              disabled={submitting || googleSubmitting}
              className="mt-2 inline-flex min-h-[48px] w-full items-center justify-center rounded-xl bg-[#9a3412] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#7c2d12] disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-[#9a3412] focus-visible:outline-offset-2"
            >
              {submitting
                ? mode === "login"
                  ? "Signing in…"
                  : "Creating account…"
                : mode === "login"
                  ? "Sign In"
                  : "Create Account"}
            </button>
          </form>

          {ENV_GOOGLE_CLIENT_ID && (
            <div className="mt-5">
              <div className="relative flex items-center py-2">
                <div className="grow border-t border-[#e5dfd5]" />
                <span className="mx-3 shrink text-xs font-medium uppercase tracking-wider text-[#78716c]">
                  or
                </span>
                <div className="grow border-t border-[#e5dfd5]" />
              </div>

              <button
                type="button"
                disabled={submitting || googleSubmitting}
                onClick={handleGoogleSignIn}
                className="mt-2 inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border border-[#d6cbbd] bg-white px-4 py-2.5 text-sm font-medium text-[#1c1917] transition-colors hover:bg-[#f3efe9] disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-[#9a3412] focus-visible:outline-offset-2"
              >
                <svg
                  className="h-4 w-4 shrink-0"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                >
                  <path
                    fill="#4285F4"
                    d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                  />
                </svg>
                <span>
                  {googleSubmitting
                    ? "Connecting Google…"
                    : "Continue with Google"}
                </span>
              </button>
            </div>
          )}
        </div>

        <section
          aria-labelledby="workspace-isolation-heading"
          className="mt-5 rounded-2xl border border-[#e5dfd5] bg-[#f3efe9]/75 p-4 text-xs leading-relaxed text-[#57534e]"
        >
          <div className="flex items-start gap-2.5">
            <ShieldCheck
              className="mt-0.5 h-4 w-4 shrink-0 text-[#0f766e]"
              aria-hidden="true"
            />
            <div>
              <h2
                id="workspace-isolation-heading"
                className="font-semibold text-[#1c1917]"
              >
                Local Workspace Claim &amp; Multi-User Isolation
              </h2>
              <p className="mt-1">
                {userCount === 0 ? (
                  <>
                    <strong className="font-medium text-[#1c1917]">
                      No accounts exist yet:
                    </strong>{" "}
                    Creating the first account automatically claims your
                    existing local subjects, study materials, notes, and BYOK
                    settings into your private workspace.
                  </>
                ) : (
                  <>
                    When the very first account is created on a local instance,
                    it automatically claims any pre-existing local guest
                    subjects and settings.
                  </>
                )}{" "}
                Every additional account gets its own isolated subjects,
                highlights, evaluations, tutor history, and API keys.
              </p>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#faf8f5] text-[#1c1917] flex items-center justify-center">
          <p className="text-sm text-[#57534e]">Loading sign-in…</p>
        </div>
      }
    >
      <LoginView />
    </Suspense>
  );
}
