"use client";

import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import Link from "next/link";
import { signIn } from "next-auth/react";
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  MailCheck,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from "lucide-react";

type AuthTab = "signin" | "signup";

interface DeliveryResponse {
  ok?: boolean;
  email?: string;
  requiresVerification?: boolean;
  deliveryMode?: "resend" | "dev_preview" | "unconfigured";
  previewUrl?: string;
  warning?: string;
  error?: string;
  code?: string;
  retryAfterSec?: number;
}

interface PendingVerificationState {
  email: string;
  deliveryMode: "resend" | "dev_preview" | "unconfigured";
  previewUrl?: string;
  warning?: string;
}

export interface SignInCardProps {
  callbackUrl?: string;
  reason?: string;
  error?: string;
  verified?: string;
  initialTab?: AuthTab;
  allowLocalGuest: boolean;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 1024;
const MAX_DISPLAY_NAME_LENGTH = 120;
const RESEND_COOLDOWN_SEC = 60;

function sanitizeCallbackUrl(raw?: string): string {
  if (!raw) return "/";
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) {
    return "/";
  }
  return trimmed;
}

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

function mapOAuthErrorMessage(errorCode?: string): string | null {
  if (!errorCode) return null;
  switch (errorCode) {
    case "OAuthAccountNotLinked":
      return "An account with this email already exists. Sign in with your email and password or the original sign-in method.";
    case "AccessDenied":
      return "Google sign-in access was denied. Please check your account permissions and try again.";
    case "Configuration":
      return "Sign-in is not fully configured on the server. Please check server OAuth settings.";
    case "CredentialsSignin":
      return "Invalid email or password, or your email address has not been verified yet.";
    case "Verification":
      return "The verification link is invalid or has expired.";
    default:
      return "Sign-in could not be completed. Please try again.";
  }
}

function validateEmailValue(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return "Enter your email address.";
  }
  if (trimmed.length > 254 || !EMAIL_PATTERN.test(trimmed)) {
    return "Enter an email address in the format you@example.com.";
  }
  return null;
}

function validateDisplayNameValue(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return "Enter your display name.";
  }
  if (trimmed.length > MAX_DISPLAY_NAME_LENGTH) {
    return `Display name must be ${MAX_DISPLAY_NAME_LENGTH} characters or fewer.`;
  }
  return null;
}

function validateSignInPasswordValue(value: string): string | null {
  if (!value) {
    return "Enter your password.";
  }
  return null;
}

function validateSignUpPasswordValue(value: string): string | null {
  if (!value) {
    return "Create a password with at least 8 characters.";
  }
  if (value.length < MIN_PASSWORD_LENGTH) {
    return `Use at least ${MIN_PASSWORD_LENGTH} characters for your password.`;
  }
  if (value.length > MAX_PASSWORD_LENGTH) {
    return `Password must be ${MAX_PASSWORD_LENGTH} characters or fewer.`;
  }
  return null;
}

function validateConfirmPasswordValue(
  password: string,
  confirmPassword: string
): string | null {
  if (!confirmPassword) {
    return "Re-enter your password to confirm it.";
  }
  if (password !== confirmPassword) {
    return "Passwords do not match. Check both fields and try again.";
  }
  return null;
}

function FieldError({ id, message }: { id: string; message: string | null }) {
  if (!message) return null;
  return (
    <p
      id={id}
      className="mt-1.5 flex items-start gap-1.5 text-xs leading-snug text-[#b91c1c]"
    >
      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>
        <span className="sr-only">Error: </span>
        {message}
      </span>
    </p>
  );
}

export function SignInCard({
  callbackUrl,
  reason,
  error,
  verified,
  initialTab = "signin",
  allowLocalGuest,
}: SignInCardProps) {
  const safeCallbackUrl = sanitizeCallbackUrl(callbackUrl);
  const isReconsent = reason === "reconsent";
  const isVerifiedBanner = verified === "1" || verified === "true";

  const [activeTab, setActiveTab] = useState<AuthTab>(initialTab);
  const [googleSubmitting, setGoogleSubmitting] = useState(false);
  const [googleError, setGoogleError] = useState<string | null>(null);
  const [guestSubmitting, setGuestSubmitting] = useState(false);
  const [guestError, setGuestError] = useState<string | null>(null);

  // Single polite live region for blur validation announcements
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const announceTimerRef = useRef<number | null>(null);

  // Sign In state
  const [signInEmail, setSignInEmail] = useState("");
  const [signInPassword, setSignInPassword] = useState("");
  const [showSignInPassword, setShowSignInPassword] = useState(false);
  const [signInDirty, setSignInDirty] = useState({
    email: false,
    password: false,
  });
  const [signInBlurred, setSignInBlurred] = useState({
    email: false,
    password: false,
  });
  const [signInSubmitAttempted, setSignInSubmitAttempted] = useState(false);
  const [signInSubmitting, setSignInSubmitting] = useState(false);
  const [signInServerError, setSignInServerError] = useState<string | null>(
    null
  );
  const [unverifiedState, setUnverifiedState] =
    useState<PendingVerificationState | null>(null);

  // Create Account state
  const [signUpName, setSignUpName] = useState("");
  const [signUpEmail, setSignUpEmail] = useState("");
  const [signUpPassword, setSignUpPassword] = useState("");
  const [signUpConfirm, setSignUpConfirm] = useState("");
  const [showSignUpPassword, setShowSignUpPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [signUpDirty, setSignUpDirty] = useState({
    name: false,
    email: false,
    password: false,
    confirm: false,
  });
  const [signUpBlurred, setSignUpBlurred] = useState({
    name: false,
    email: false,
    password: false,
    confirm: false,
  });
  const [signUpSubmitAttempted, setSignUpSubmitAttempted] = useState(false);
  const [signUpSubmitting, setSignUpSubmitting] = useState(false);
  const [signUpServerError, setSignUpServerError] = useState<string | null>(
    null
  );
  const [pendingVerification, setPendingVerification] =
    useState<PendingVerificationState | null>(null);

  // Resend verification shared cooldown & feedback
  const [resending, setResending] = useState(false);
  const [resendCooldownSec, setResendCooldownSec] = useState(0);
  const [resendFeedback, setResendFeedback] = useState<{
    kind: "success" | "warning" | "error";
    text: string;
  } | null>(null);

  const signInTabRef = useRef<HTMLButtonElement>(null);
  const signUpTabRef = useRef<HTMLButtonElement>(null);
  const signInEmailRef = useRef<HTMLInputElement>(null);
  const signInPasswordRef = useRef<HTMLInputElement>(null);
  const signUpNameRef = useRef<HTMLInputElement>(null);
  const signUpEmailRef = useRef<HTMLInputElement>(null);
  const signUpPasswordRef = useRef<HTMLInputElement>(null);
  const signUpConfirmRef = useRef<HTMLInputElement>(null);

  const cooldownActive = resendCooldownSec > 0;
  useEffect(() => {
    if (!cooldownActive) return;
    const interval = window.setInterval(() => {
      setResendCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(interval);
  }, [cooldownActive]);

  useEffect(() => {
    return () => {
      if (announceTimerRef.current !== null) {
        window.clearTimeout(announceTimerRef.current);
      }
    };
  }, []);

  function scheduleErrorAnnouncement(label: string, message: string | null) {
    if (announceTimerRef.current !== null) {
      window.clearTimeout(announceTimerRef.current);
      announceTimerRef.current = null;
    }
    if (!message) {
      setLiveAnnouncement("");
      return;
    }
    setLiveAnnouncement("");
    announceTimerRef.current = window.setTimeout(() => {
      setLiveAnnouncement(`${label}: Error: ${message}`);
    }, 500);
  }

  // Computed validation messages (shown only after interaction + blur, or submit attempt)
  const signInEmailError =
    (signInSubmitAttempted || (signInDirty.email && signInBlurred.email))
      ? validateEmailValue(signInEmail)
      : null;
  const signInPasswordError =
    (signInSubmitAttempted || (signInDirty.password && signInBlurred.password))
      ? validateSignInPasswordValue(signInPassword)
      : null;

  const signUpNameError =
    (signUpSubmitAttempted || (signUpDirty.name && signUpBlurred.name))
      ? validateDisplayNameValue(signUpName)
      : null;
  const signUpEmailError =
    (signUpSubmitAttempted || (signUpDirty.email && signUpBlurred.email))
      ? validateEmailValue(signUpEmail)
      : null;
  const signUpPasswordError =
    (signUpSubmitAttempted || (signUpDirty.password && signUpBlurred.password))
      ? validateSignUpPasswordValue(signUpPassword)
      : null;
  const signUpConfirmError =
    (signUpSubmitAttempted || (signUpDirty.confirm && signUpBlurred.confirm))
      ? validateConfirmPasswordValue(signUpPassword, signUpConfirm)
      : null;

  const oauthErrorMessage = mapOAuthErrorMessage(error);

  function selectTab(nextTab: AuthTab, focusTab = false) {
    setActiveTab(nextTab);
    setResendFeedback(null);
    if (nextTab === "signin") {
      setSignUpServerError(null);
      if (focusTab) signInTabRef.current?.focus();
    } else {
      setSignInServerError(null);
      if (focusTab) signUpTabRef.current?.focus();
    }
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      const next: AuthTab = activeTab === "signin" ? "signup" : "signin";
      selectTab(next, true);
    } else if (event.key === "Home") {
      event.preventDefault();
      selectTab("signin", true);
    } else if (event.key === "End") {
      event.preventDefault();
      selectTab("signup", true);
    }
  }

  async function handleGoogleSignIn() {
    setGoogleSubmitting(true);
    setGoogleError(null);
    setGuestError(null);
    try {
      await signIn("google", { redirectTo: safeCallbackUrl });
    } catch {
      setGoogleError(
        "Unable to start Google sign-in. Please check server OAuth configuration and try again."
      );
      setGoogleSubmitting(false);
    }
  }

  async function handleGuestSignIn() {
    if (guestSubmitting) return;
    setGuestSubmitting(true);
    setGuestError(null);
    try {
      const res = await fetch("/api/auth/guest", { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setGuestError(
          data.error || "Could not start temporary guest session. Please try again."
        );
        setGuestSubmitting(false);
        return;
      }
      window.location.assign(safeCallbackUrl);
    } catch {
      setGuestError(
        "Unable to reach the server to start a guest session. Please try again."
      );
      setGuestSubmitting(false);
    }
  }

  async function handleResendVerification(
    email: string,
    target: "signin" | "signup"
  ) {
    if (resending || resendCooldownSec > 0) return;
    setResending(true);
    setResendFeedback(null);
    try {
      const res = await fetch("/api/auth/resend-verification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = (await res.json().catch(() => ({}))) as DeliveryResponse;

      if (res.status === 429) {
        const retry =
          typeof data.retryAfterSec === "number" && data.retryAfterSec > 0
            ? Math.ceil(data.retryAfterSec)
            : RESEND_COOLDOWN_SEC;
        setResendCooldownSec(retry);
        setResendFeedback({
          kind: "warning",
          text:
            data.error ||
            `Please wait ${retry} seconds before requesting another email.`,
        });
        return;
      }

      if (!res.ok || data.ok === false) {
        setResendFeedback({
          kind: "error",
          text: data.error || "Could not resend the verification email.",
        });
        return;
      }

      const mode = data.deliveryMode ?? "unconfigured";
      const safePreview = sanitizeSafeHref(data.previewUrl) ?? undefined;
      const updatedState: PendingVerificationState = {
        email,
        deliveryMode: mode,
        previewUrl: safePreview,
        warning: data.warning,
      };
      if (target === "signin") {
        setUnverifiedState(updatedState);
      } else {
        setPendingVerification(updatedState);
      }

      setResendCooldownSec(RESEND_COOLDOWN_SEC);

      if (mode === "unconfigured") {
        setResendFeedback({
          kind: "warning",
          text:
            data.warning ||
            "Email delivery is not configured on this server. A new link could not be emailed.",
        });
      } else if (mode === "dev_preview") {
        setResendFeedback({
          kind: "success",
          text: "A fresh local dev verification link is ready below.",
        });
      } else {
        setResendFeedback({
          kind: "success",
          text: `Verification email sent to ${email}. Check your inbox and spam folder.`,
        });
      }
    } catch {
      setResendFeedback({
        kind: "error",
        text: "Network error while resending verification email. Please try again.",
      });
    } finally {
      setResending(false);
    }
  }

  async function handleSignInSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSignInSubmitAttempted(true);
    setSignInServerError(null);
    setResendFeedback(null);

    const emailErr = validateEmailValue(signInEmail);
    const passwordErr = validateSignInPasswordValue(signInPassword);

    if (emailErr) {
      signInEmailRef.current?.focus();
      return;
    }
    if (passwordErr) {
      signInPasswordRef.current?.focus();
      return;
    }

    setSignInSubmitting(true);
    setUnverifiedState(null);

    try {
      const normalizedEmail = signInEmail.trim().toLowerCase();
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: normalizedEmail,
          password: signInPassword,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as DeliveryResponse;

      if (res.ok && data.ok) {
        window.location.assign(safeCallbackUrl);
        return;
      }

      if (res.status === 403 && data.code === "EMAIL_NOT_VERIFIED") {
        setUnverifiedState({
          email: data.email || normalizedEmail,
          deliveryMode: data.deliveryMode ?? "resend",
          previewUrl: sanitizeSafeHref(data.previewUrl) ?? undefined,
          warning: data.warning,
        });
        setSignInSubmitting(false);
        return;
      }

      setSignInServerError(
        data.error || "Invalid email or password. Please try again."
      );
      setSignInSubmitting(false);
    } catch {
      setSignInServerError(
        "Unable to reach the sign-in server. Please check your connection and try again."
      );
      setSignInSubmitting(false);
    }
  }

  async function handleSignUpSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSignUpSubmitAttempted(true);
    setSignUpServerError(null);
    setResendFeedback(null);

    const nameErr = validateDisplayNameValue(signUpName);
    const emailErr = validateEmailValue(signUpEmail);
    const passwordErr = validateSignUpPasswordValue(signUpPassword);
    const confirmErr = validateConfirmPasswordValue(
      signUpPassword,
      signUpConfirm
    );

    if (nameErr) {
      signUpNameRef.current?.focus();
      return;
    }
    if (emailErr) {
      signUpEmailRef.current?.focus();
      return;
    }
    if (passwordErr) {
      signUpPasswordRef.current?.focus();
      return;
    }
    if (confirmErr) {
      signUpConfirmRef.current?.focus();
      return;
    }

    setSignUpSubmitting(true);
    try {
      const normalizedEmail = signUpEmail.trim().toLowerCase();
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          displayName: signUpName.trim(),
          email: normalizedEmail,
          password: signUpPassword,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as DeliveryResponse;

      if (res.status === 201 && data.ok) {
        setPendingVerification({
          email: data.email || normalizedEmail,
          deliveryMode: data.deliveryMode ?? "unconfigured",
          previewUrl: sanitizeSafeHref(data.previewUrl) ?? undefined,
          warning: data.warning,
        });
        setSignUpPassword("");
        setSignUpConfirm("");
        setSignUpSubmitting(false);
        return;
      }

      setSignUpServerError(
        data.error || "Could not create your account. Please try again."
      );
      setSignUpSubmitting(false);
    } catch {
      setSignUpServerError(
        "Unable to reach the registration server. Please check your connection and try again."
      );
      setSignUpSubmitting(false);
    }
  }

  function inputBorderClass(hasError: boolean, isValidAfterBlur: boolean) {
    if (hasError) {
      return "border-[#b91c1c] bg-[#fef2f2]/60 focus:border-[#b91c1c] focus:ring-2 focus:ring-[#b91c1c]/15";
    }
    if (isValidAfterBlur) {
      return "border-[#0f766e]/70 bg-white focus:border-[#0f766e] focus:ring-2 focus:ring-[#0f766e]/15";
    }
    return "border-[#d6cbbd] bg-white focus:border-[#9a3412] focus:ring-2 focus:ring-[#9a3412]/15";
  }

  const signInEmailDescribedBy = signInEmailError
    ? "signin-email-hint signin-email-error"
    : "signin-email-hint";
  const signInPasswordDescribedBy = signInPasswordError
    ? "signin-password-error"
    : undefined;

  const signUpNameDescribedBy = signUpNameError
    ? "signup-name-hint signup-name-error"
    : "signup-name-hint";
  const signUpEmailDescribedBy = signUpEmailError
    ? "signup-email-hint signup-email-error"
    : "signup-email-hint";
  const signUpPasswordDescribedBy = signUpPasswordError
    ? "signup-password-hint signup-password-error"
    : "signup-password-hint";
  const signUpConfirmDescribedBy = signUpConfirmError
    ? "signup-confirm-error"
    : undefined;

  const unverifiedPreviewHref = sanitizeSafeHref(unverifiedState?.previewUrl);
  const pendingPreviewHref = sanitizeSafeHref(pendingVerification?.previewUrl);

  return (
    <div className="w-full max-w-md rounded-2xl border border-[#e5dfd5] bg-white p-6 shadow-sm sm:p-8">
      <div aria-live="polite" className="sr-only">
        {liveAnnouncement}
      </div>

      {/* Compact brand header on smaller screens; desktop shows the editorial column */}
      <div className="mb-5 flex items-center gap-3 lg:hidden">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#9a3412]/10 text-[#9a3412]">
          <BookOpen className="h-5 w-5" aria-hidden="true" />
        </div>
        <div>
          <p className="font-serif text-2xl font-semibold tracking-tight text-[#1c1917]">
            Study Studio
          </p>
          <p className="text-xs text-[#57534e]">Private Beta Workspace</p>
        </div>
      </div>

      <div className="mb-5">
        <h1 className="font-serif text-2xl font-semibold tracking-tight text-[#1c1917]">
          {activeTab === "signin" ? "Welcome back" : "Create your account"}
        </h1>
        <p className="mt-1 text-sm text-[#57534e]">
          {activeTab === "signin"
            ? "Sign in to access your isolated subjects, notes, and PDF library."
            : "Set up a private Study Studio workspace with verified email access."}
        </p>
      </div>

      {isReconsent && (
        <div
          role="alert"
          className="mb-4 flex items-start gap-2.5 rounded-xl border border-[#9a3412]/30 bg-[#fff7ed] p-3.5 text-sm text-[#7c2d12]"
        >
          <AlertCircle
            className="mt-0.5 h-4 w-4 shrink-0 text-[#9a3412]"
            aria-hidden="true"
          />
          <div>
            <p className="font-medium">Google Drive re-authorization required</p>
            <p className="mt-1 text-xs leading-relaxed text-[#9a3412]">
              Your Google Drive authorization expired or was revoked. Sign in
              with Google again and grant access to continue opening or
              uploading PDFs.
            </p>
          </div>
        </div>
      )}

      {isVerifiedBanner && (
        <div
          role="status"
          className="mb-4 flex items-start gap-2.5 rounded-xl border border-[#0f766e]/30 bg-[#f0fdfa] p-3.5 text-sm text-[#115e59]"
        >
          <CheckCircle2
            className="mt-0.5 h-4 w-4 shrink-0 text-[#0f766e]"
            aria-hidden="true"
          />
          <p className="text-xs font-medium leading-relaxed">
            Email verified — sign in below to open your workspace.
          </p>
        </div>
      )}

      {(oauthErrorMessage || googleError) && (
        <div
          role="alert"
          className="mb-4 flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm text-red-900"
        >
          <AlertCircle
            className="mt-0.5 h-4 w-4 shrink-0 text-red-700"
            aria-hidden="true"
          />
          <p className="text-xs leading-relaxed">
            {googleError || oauthErrorMessage}
          </p>
        </div>
      )}

      {/* Google Sign-On */}
      <button
        type="button"
        onClick={handleGoogleSignIn}
        disabled={googleSubmitting}
        className="flex w-full items-center justify-center gap-2.5 rounded-xl border border-[#d6cbbd] bg-white px-4 py-2.5 text-sm font-medium text-[#1c1917] shadow-2xs transition hover:border-[#9a3412]/40 hover:bg-[#faf8f5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412] disabled:cursor-not-allowed disabled:opacity-60"
      >
        {googleSubmitting ? (
          <Loader2
            className="h-4 w-4 shrink-0 animate-spin text-[#57534e]"
            aria-hidden="true"
          />
        ) : (
          <svg
            className="h-4 w-4 shrink-0"
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <path
              fill="#4285F4"
              d="M21.35 11.1h-9.18v2.92h5.27c-.23 1.24-.94 2.29-2 2.99v2.48h3.23c1.89-1.74 2.98-4.3 2.98-7.35 0-.69-.06-1.35-.3-2.04Z"
            />
            <path
              fill="#34A853"
              d="M12.17 22c2.7 0 4.96-.9 6.62-2.51l-3.23-2.48c-.9.6-2.04.96-3.39.96-2.61 0-4.82-1.76-5.61-4.13H3.23v2.56A9.99 9.99 0 0 0 12.17 22Z"
            />
            <path
              fill="#FBBC05"
              d="M6.56 13.84A6.01 6.01 0 0 1 6.24 12c0-.64.11-1.26.32-1.84V7.6H3.23A9.99 9.99 0 0 0 2.17 12c0 1.61.39 3.14 1.06 4.4l3.33-2.56Z"
            />
            <path
              fill="#EA4335"
              d="M12.17 6.03c1.47 0 2.79.5 3.82 1.5l2.87-2.87C17.13 3.04 14.87 2 12.17 2a9.99 9.99 0 0 0-8.94 5.6l3.33 2.56c.79-2.37 3-4.13 5.61-4.13Z"
            />
          </svg>
        )}
        <span>
          {googleSubmitting ? "Redirecting to Google…" : "Continue with Google"}
        </span>
      </button>

      <div className="mt-2.5 flex items-start gap-2 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2 text-[11px] leading-relaxed text-[#57534e]">
        <ShieldCheck
          className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#0f766e]"
          aria-hidden="true"
        />
        <span>
          Requests only{" "}
          <code className="font-mono text-[10.5px] text-[#1c1917]">
            drive.file
          </code>{" "}
          access — Study Studio sees only files it creates or uploads into your
          own Google Drive folder.
        </span>
      </div>

      {/* Divider */}
      <div className="my-5 flex items-center gap-3">
        <div className="h-px flex-1 bg-[#e5dfd5]" aria-hidden="true" />
        <span className="text-[11px] font-medium uppercase tracking-wider text-[#57534e]">
          or continue with email
        </span>
        <div className="h-px flex-1 bg-[#e5dfd5]" aria-hidden="true" />
      </div>

      {/* Accessible Tab Switcher (WCAG 1.4.1 underline indicator via globals.css) */}
      <div
        role="tablist"
        aria-label="Email account access"
        className="mb-5 grid grid-cols-2 border-b border-[#e5dfd5]"
      >
        <button
          ref={signInTabRef}
          type="button"
          role="tab"
          id="tab-signin"
          aria-selected={activeTab === "signin"}
          aria-controls="panel-signin"
          tabIndex={activeTab === "signin" ? 0 : -1}
          onClick={() => selectTab("signin")}
          onKeyDown={handleTabKeyDown}
          className={`px-3 py-2.5 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#9a3412] ${
            activeTab === "signin"
              ? "text-[#1c1917]"
              : "text-[#57534e] hover:text-[#1c1917]"
          }`}
        >
          Sign In
        </button>
        <button
          ref={signUpTabRef}
          type="button"
          role="tab"
          id="tab-signup"
          aria-selected={activeTab === "signup"}
          aria-controls="panel-signup"
          tabIndex={activeTab === "signup" ? 0 : -1}
          onClick={() => selectTab("signup")}
          onKeyDown={handleTabKeyDown}
          className={`px-3 py-2.5 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#9a3412] ${
            activeTab === "signup"
              ? "text-[#1c1917]"
              : "text-[#57534e] hover:text-[#1c1917]"
          }`}
        >
          Create Account
        </button>
      </div>

      {/* Sign In Panel */}
      <div
        role="tabpanel"
        id="panel-signin"
        aria-labelledby="tab-signin"
        hidden={activeTab !== "signin"}
      >
        {unverifiedState && (
          <div
            role="alert"
            className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-amber-950"
          >
            <div className="flex items-start gap-2">
              <AlertCircle
                className="mt-0.5 h-4 w-4 shrink-0 text-amber-700"
                aria-hidden="true"
              />
              <div className="min-w-0 flex-1 text-xs leading-relaxed">
                <p className="font-semibold">Verify your email to sign in</p>
                <p className="mt-1 text-amber-900">
                  <span className="font-medium">{unverifiedState.email}</span>{" "}
                  has not been verified yet. Open the link in your inbox or
                  request a fresh verification email below.
                </p>

                {unverifiedState.deliveryMode === "unconfigured" && (
                  <p className="mt-2 rounded-lg border border-amber-300/80 bg-white/70 px-2.5 py-1.5 text-[11px] text-amber-950">
                    {unverifiedState.warning ||
                      "Email delivery is not configured on this server yet."}
                  </p>
                )}

                {unverifiedPreviewHref && (
                  <a
                    href={unverifiedPreviewHref}
                    className="mt-2 inline-flex items-center gap-1 rounded-lg border border-[#0f766e]/40 bg-[#f0fdfa] px-2.5 py-1.5 text-[11px] font-semibold text-[#0f766e] hover:bg-[#ccfbf1]"
                  >
                    Verify email (local dev preview) →
                  </a>
                )}

                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={resending || resendCooldownSec > 0}
                    onClick={() =>
                      handleResendVerification(unverifiedState.email, "signin")
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400 bg-white px-2.5 py-1.5 text-xs font-medium text-amber-950 transition hover:bg-amber-100/70 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {resending ? (
                      <Loader2
                        className="h-3.5 w-3.5 animate-spin"
                        aria-hidden="true"
                      />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    {resendCooldownSec > 0
                      ? `Resend in ${resendCooldownSec}s`
                      : "Resend verification email"}
                  </button>
                </div>

                {resendFeedback && (
                  <p
                    className={`mt-2 text-[11px] font-medium ${
                      resendFeedback.kind === "error"
                        ? "text-[#b91c1c]"
                        : resendFeedback.kind === "warning"
                          ? "text-amber-900"
                          : "text-[#0f766e]"
                    }`}
                  >
                    {resendFeedback.text}
                  </p>
                )}
              </div>
            </div>
          </div>
        )}

        {signInServerError && (
          <div
            role="alert"
            className="mb-4 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs leading-relaxed text-red-900"
          >
            <AlertCircle
              className="mt-0.5 h-4 w-4 shrink-0 text-red-700"
              aria-hidden="true"
            />
            <span>{signInServerError}</span>
          </div>
        )}

        <form onSubmit={handleSignInSubmit} noValidate className="space-y-4">
          <div>
            <label
              htmlFor="signin-email"
              className="block text-sm font-medium text-[#1c1917]"
            >
              Email address
            </label>
            <span
              id="signin-email-hint"
              className="mt-0.5 block text-xs text-[#57534e]"
            >
              Format: you@example.com
            </span>
            <input
              ref={signInEmailRef}
              id="signin-email"
              name="email"
              type="email"
              autoComplete="username"
              spellCheck={false}
              autoCapitalize="none"
              autoCorrect="off"
              enterKeyHint="next"
              required
              value={signInEmail}
              aria-invalid={signInEmailError ? "true" : "false"}
              aria-describedby={signInEmailDescribedBy}
              onChange={(e) => {
                const next = e.target.value;
                setSignInEmail(next);
                setSignInDirty((prev) =>
                  prev.email ? prev : { ...prev, email: true }
                );
                if (signInEmailError && !validateEmailValue(next)) {
                  setLiveAnnouncement("");
                }
              }}
              onBlur={() => {
                setSignInBlurred((prev) =>
                  prev.email ? prev : { ...prev, email: true }
                );
                if (signInDirty.email) {
                  scheduleErrorAnnouncement(
                    "Email address",
                    validateEmailValue(signInEmail)
                  );
                }
              }}
              className={`mt-1.5 block w-full rounded-xl border px-3.5 py-2.5 text-sm text-[#1c1917] placeholder:text-[#a8a29e] transition focus:outline-none ${inputBorderClass(
                Boolean(signInEmailError),
                signInDirty.email &&
                  signInBlurred.email &&
                  !validateEmailValue(signInEmail)
              )}`}
              placeholder="you@example.com"
            />
            <FieldError id="signin-email-error" message={signInEmailError} />
          </div>

          <div>
            <label
              htmlFor="signin-password"
              className="block text-sm font-medium text-[#1c1917]"
            >
              Password
            </label>
            <div className="relative mt-1.5">
              <input
                ref={signInPasswordRef}
                id="signin-password"
                name="password"
                type={showSignInPassword ? "text" : "password"}
                autoComplete="current-password"
                enterKeyHint="done"
                required
                value={signInPassword}
                aria-invalid={signInPasswordError ? "true" : "false"}
                aria-describedby={signInPasswordDescribedBy}
                onChange={(e) => {
                  const next = e.target.value;
                  setSignInPassword(next);
                  setSignInDirty((prev) =>
                    prev.password ? prev : { ...prev, password: true }
                  );
                }}
                onBlur={() => {
                  setSignInBlurred((prev) =>
                    prev.password ? prev : { ...prev, password: true }
                  );
                  if (signInDirty.password) {
                    scheduleErrorAnnouncement(
                      "Password",
                      validateSignInPasswordValue(signInPassword)
                    );
                  }
                }}
                className={`block w-full rounded-xl border py-2.5 pl-3.5 pr-11 text-sm text-[#1c1917] placeholder:text-[#a8a29e] transition focus:outline-none ${inputBorderClass(
                  Boolean(signInPasswordError),
                  signInDirty.password &&
                    signInBlurred.password &&
                    !validateSignInPasswordValue(signInPassword)
                )}`}
                placeholder="Enter your password"
              />
              <button
                type="button"
                aria-pressed={showSignInPassword}
                aria-label={
                  showSignInPassword ? "Hide password" : "Show password"
                }
                onClick={() => setShowSignInPassword((prev) => !prev)}
                className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-r-xl text-[#57534e] transition hover:text-[#1c1917] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#9a3412]"
              >
                {showSignInPassword ? (
                  <EyeOff className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Eye className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
            </div>
            <FieldError
              id="signin-password-error"
              message={signInPasswordError}
            />
          </div>

          <button
            type="submit"
            disabled={signInSubmitting}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#9a3412] px-4 py-2.5 text-sm font-medium text-white transition hover:bg-[#7c2d12] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {signInSubmitting && (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            )}
            <span>{signInSubmitting ? "Signing in…" : "Sign In"}</span>
          </button>
        </form>
      </div>

      {/* Create Account Panel */}
      <div
        role="tabpanel"
        id="panel-signup"
        aria-labelledby="tab-signup"
        hidden={activeTab !== "signup"}
      >
        {pendingVerification ? (
          <div className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-5 text-center">
            <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-[#0f766e]/12 text-[#0f766e]">
              <MailCheck className="h-5 w-5" aria-hidden="true" />
            </div>
            <h2 className="font-serif text-xl font-semibold text-[#1c1917]">
              Check your inbox
            </h2>
            <p className="mt-2 text-xs leading-relaxed text-[#57534e]">
              We prepared a single-use verification link (valid for 24 hours)
              for{" "}
              <span className="font-semibold text-[#1c1917]">
                {pendingVerification.email}
              </span>
              . Verify your email before signing in.
            </p>

            {pendingVerification.deliveryMode === "unconfigured" && (
              <div
                role="alert"
                className="mt-4 flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-left text-xs leading-relaxed text-amber-950"
              >
                <AlertCircle
                  className="mt-0.5 h-4 w-4 shrink-0 text-amber-700"
                  aria-hidden="true"
                />
                <span>
                  {pendingVerification.warning ||
                    "Email delivery is not configured on this server (missing RESEND_API_KEY / EMAIL_FROM). Your account remains unverified until email delivery is enabled."}
                </span>
              </div>
            )}

            {pendingPreviewHref && (
              <div className="mt-4">
                <a
                  href={pendingPreviewHref}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#0f766e] px-4 py-2.5 text-sm font-medium text-white transition hover:bg-[#115e59] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0f766e]"
                >
                  Verify email (local dev preview) →
                </a>
                <p className="mt-1.5 text-[11px] text-[#57534e]">
                  Shown only because local dev preview mode is enabled on this
                  server.
                </p>
              </div>
            )}

            <div className="mt-4 flex flex-col gap-2">
              <button
                type="button"
                disabled={resending || resendCooldownSec > 0}
                onClick={() =>
                  handleResendVerification(pendingVerification.email, "signup")
                }
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-[#d6cbbd] bg-white px-4 py-2 text-xs font-medium text-[#1c1917] transition hover:bg-[#f3efe9] disabled:cursor-not-allowed disabled:opacity-60"
              >
                {resending ? (
                  <Loader2
                    className="h-3.5 w-3.5 animate-spin"
                    aria-hidden="true"
                  />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {resendCooldownSec > 0
                  ? `Resend in ${resendCooldownSec}s`
                  : "Resend verification email"}
              </button>

              <button
                type="button"
                onClick={() => {
                  setSignInEmail(pendingVerification.email);
                  setPendingVerification(null);
                  selectTab("signin", true);
                }}
                className="inline-flex w-full items-center justify-center rounded-xl px-3 py-2 text-xs font-medium text-[#9a3412] underline underline-offset-2 hover:text-[#7c2d12]"
              >
                Back to Sign In
              </button>
            </div>

            {resendFeedback && (
              <p
                role="status"
                className={`mt-3 text-xs font-medium ${
                  resendFeedback.kind === "error"
                    ? "text-[#b91c1c]"
                    : resendFeedback.kind === "warning"
                      ? "text-amber-900"
                      : "text-[#0f766e]"
                }`}
              >
                {resendFeedback.text}
              </p>
            )}
          </div>
        ) : (
          <>
            {signUpServerError && (
              <div
                role="alert"
                className="mb-4 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs leading-relaxed text-red-900"
              >
                <AlertCircle
                  className="mt-0.5 h-4 w-4 shrink-0 text-red-700"
                  aria-hidden="true"
                />
                <span>{signUpServerError}</span>
              </div>
            )}

            <form
              onSubmit={handleSignUpSubmit}
              noValidate
              className="space-y-4"
            >
              <div>
                <label
                  htmlFor="signup-name"
                  className="block text-sm font-medium text-[#1c1917]"
                >
                  Display name
                </label>
                <span
                  id="signup-name-hint"
                  className="mt-0.5 block text-xs text-[#57534e]"
                >
                  Single name or full name shown in your workspace
                </span>
                <input
                  ref={signUpNameRef}
                  id="signup-name"
                  name="displayName"
                  type="text"
                  autoComplete="name"
                  enterKeyHint="next"
                  maxLength={MAX_DISPLAY_NAME_LENGTH}
                  required
                  value={signUpName}
                  aria-invalid={signUpNameError ? "true" : "false"}
                  aria-describedby={signUpNameDescribedBy}
                  onChange={(e) => {
                    const next = e.target.value;
                    setSignUpName(next);
                    setSignUpDirty((prev) =>
                      prev.name ? prev : { ...prev, name: true }
                    );
                  }}
                  onBlur={() => {
                    setSignUpBlurred((prev) =>
                      prev.name ? prev : { ...prev, name: true }
                    );
                    if (signUpDirty.name) {
                      scheduleErrorAnnouncement(
                        "Display name",
                        validateDisplayNameValue(signUpName)
                      );
                    }
                  }}
                  className={`mt-1.5 block w-full rounded-xl border px-3.5 py-2.5 text-sm text-[#1c1917] placeholder:text-[#a8a29e] transition focus:outline-none ${inputBorderClass(
                    Boolean(signUpNameError),
                    signUpDirty.name &&
                      signUpBlurred.name &&
                      !validateDisplayNameValue(signUpName)
                  )}`}
                  placeholder="Aarav Sharma"
                />
                <FieldError id="signup-name-error" message={signUpNameError} />
              </div>

              <div>
                <label
                  htmlFor="signup-email"
                  className="block text-sm font-medium text-[#1c1917]"
                >
                  Email address
                </label>
                <span
                  id="signup-email-hint"
                  className="mt-0.5 block text-xs text-[#57534e]"
                >
                  Format: you@example.com
                </span>
                <input
                  ref={signUpEmailRef}
                  id="signup-email"
                  name="email"
                  type="email"
                  autoComplete="username"
                  spellCheck={false}
                  autoCapitalize="none"
                  autoCorrect="off"
                  enterKeyHint="next"
                  required
                  value={signUpEmail}
                  aria-invalid={signUpEmailError ? "true" : "false"}
                  aria-describedby={signUpEmailDescribedBy}
                  onChange={(e) => {
                    const next = e.target.value;
                    setSignUpEmail(next);
                    setSignUpDirty((prev) =>
                      prev.email ? prev : { ...prev, email: true }
                    );
                  }}
                  onBlur={() => {
                    setSignUpBlurred((prev) =>
                      prev.email ? prev : { ...prev, email: true }
                    );
                    if (signUpDirty.email) {
                      scheduleErrorAnnouncement(
                        "Email address",
                        validateEmailValue(signUpEmail)
                      );
                    }
                  }}
                  className={`mt-1.5 block w-full rounded-xl border px-3.5 py-2.5 text-sm text-[#1c1917] placeholder:text-[#a8a29e] transition focus:outline-none ${inputBorderClass(
                    Boolean(signUpEmailError),
                    signUpDirty.email &&
                      signUpBlurred.email &&
                      !validateEmailValue(signUpEmail)
                  )}`}
                  placeholder="you@example.com"
                />
                <FieldError
                  id="signup-email-error"
                  message={signUpEmailError}
                />
              </div>

              <div>
                <label
                  htmlFor="signup-password"
                  className="block text-sm font-medium text-[#1c1917]"
                >
                  Password
                </label>
                <span
                  id="signup-password-hint"
                  className="mt-0.5 block text-xs text-[#57534e]"
                >
                  At least 8 characters
                </span>
                <div className="relative mt-1.5">
                  <input
                    ref={signUpPasswordRef}
                    id="signup-password"
                    name="password"
                    type={showSignUpPassword ? "text" : "password"}
                    autoComplete="new-password"
                    enterKeyHint="next"
                    minLength={MIN_PASSWORD_LENGTH}
                    maxLength={MAX_PASSWORD_LENGTH}
                    required
                    value={signUpPassword}
                    aria-invalid={signUpPasswordError ? "true" : "false"}
                    aria-describedby={signUpPasswordDescribedBy}
                    onChange={(e) => {
                      const next = e.target.value;
                      setSignUpPassword(next);
                      setSignUpDirty((prev) =>
                        prev.password ? prev : { ...prev, password: true }
                      );
                    }}
                    onBlur={() => {
                      setSignUpBlurred((prev) =>
                        prev.password ? prev : { ...prev, password: true }
                      );
                      if (signUpDirty.password) {
                        scheduleErrorAnnouncement(
                          "Password",
                          validateSignUpPasswordValue(signUpPassword)
                        );
                      }
                    }}
                    className={`block w-full rounded-xl border py-2.5 pl-3.5 pr-11 text-sm text-[#1c1917] placeholder:text-[#a8a29e] transition focus:outline-none ${inputBorderClass(
                      Boolean(signUpPasswordError),
                      signUpDirty.password &&
                        signUpBlurred.password &&
                        !validateSignUpPasswordValue(signUpPassword)
                    )}`}
                    placeholder="Choose a strong password"
                  />
                  <button
                    type="button"
                    aria-pressed={showSignUpPassword}
                    aria-label={
                      showSignUpPassword ? "Hide password" : "Show password"
                    }
                    onClick={() => setShowSignUpPassword((prev) => !prev)}
                    className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-r-xl text-[#57534e] transition hover:text-[#1c1917] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#9a3412]"
                  >
                    {showSignUpPassword ? (
                      <EyeOff className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Eye className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
                <FieldError
                  id="signup-password-error"
                  message={signUpPasswordError}
                />
              </div>

              <div>
                <label
                  htmlFor="signup-confirm-password"
                  className="block text-sm font-medium text-[#1c1917]"
                >
                  Confirm password
                </label>
                <div className="relative mt-1.5">
                  <input
                    ref={signUpConfirmRef}
                    id="signup-confirm-password"
                    name="confirmPassword"
                    type={showConfirmPassword ? "text" : "password"}
                    autoComplete="new-password"
                    enterKeyHint="done"
                    minLength={MIN_PASSWORD_LENGTH}
                    maxLength={MAX_PASSWORD_LENGTH}
                    required
                    value={signUpConfirm}
                    aria-invalid={signUpConfirmError ? "true" : "false"}
                    aria-describedby={signUpConfirmDescribedBy}
                    onChange={(e) => {
                      const next = e.target.value;
                      setSignUpConfirm(next);
                      setSignUpDirty((prev) =>
                        prev.confirm ? prev : { ...prev, confirm: true }
                      );
                    }}
                    onBlur={() => {
                      setSignUpBlurred((prev) =>
                        prev.confirm ? prev : { ...prev, confirm: true }
                      );
                      if (signUpDirty.confirm) {
                        scheduleErrorAnnouncement(
                          "Confirm password",
                          validateConfirmPasswordValue(
                            signUpPassword,
                            signUpConfirm
                          )
                        );
                      }
                    }}
                    className={`block w-full rounded-xl border py-2.5 pl-3.5 pr-11 text-sm text-[#1c1917] placeholder:text-[#a8a29e] transition focus:outline-none ${inputBorderClass(
                      Boolean(signUpConfirmError),
                      signUpDirty.confirm &&
                        signUpBlurred.confirm &&
                        !validateConfirmPasswordValue(
                          signUpPassword,
                          signUpConfirm
                        )
                    )}`}
                    placeholder="Re-enter your password"
                  />
                  <button
                    type="button"
                    aria-pressed={showConfirmPassword}
                    aria-label={
                      showConfirmPassword
                        ? "Hide confirmed password"
                        : "Show confirmed password"
                    }
                    onClick={() => setShowConfirmPassword((prev) => !prev)}
                    className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-r-xl text-[#57534e] transition hover:text-[#1c1917] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#9a3412]"
                  >
                    {showConfirmPassword ? (
                      <EyeOff className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Eye className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
                <FieldError
                  id="signup-confirm-error"
                  message={signUpConfirmError}
                />
              </div>

              <button
                type="submit"
                disabled={signUpSubmitting}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#9a3412] px-4 py-2.5 text-sm font-medium text-white transition hover:bg-[#7c2d12] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412] disabled:cursor-not-allowed disabled:opacity-60"
              >
                {signUpSubmitting && (
                  <Loader2
                    className="h-4 w-4 animate-spin"
                    aria-hidden="true"
                  />
                )}
                <span>
                  {signUpSubmitting ? "Creating account…" : "Create Account"}
                </span>
              </button>
            </form>
          </>
        )}
      </div>

      {/* Ephemeral Guest Testing Mode */}
      <div className="mt-6 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-4">
        <div className="flex items-start gap-2.5">
          <Sparkles
            className="mt-0.5 h-4 w-4 shrink-0 text-[#9a3412]"
            aria-hidden="true"
          />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-[#1c1917]">
              Explore everything as a temporary Guest
            </p>
            <p className="mt-0.5 text-[11px] leading-relaxed text-[#57534e]">
              Test all Study Studio features — Subjects, Exam Prep Wizard, PDF
              uploads, and AI tools — using temporary isolated storage (clears
              after 24 hours).
            </p>
          </div>
        </div>

        {guestError && (
          <p
            role="alert"
            className="mt-2.5 rounded-lg border border-[#b91c1c]/30 bg-[#fef2f2] px-2.5 py-1.5 text-[11px] font-medium text-[#b91c1c]"
          >
            {guestError}
          </p>
        )}

        <button
          type="button"
          disabled={guestSubmitting || googleSubmitting}
          onClick={handleGuestSignIn}
          className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl border border-[#d6cbbd] bg-white px-4 py-2.5 text-xs font-semibold text-[#1c1917] shadow-xs transition hover:border-[#9a3412]/50 hover:bg-[#fff7ed] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412] disabled:cursor-not-allowed disabled:opacity-60"
        >
          {guestSubmitting ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Sparkles className="h-3.5 w-3.5 text-[#9a3412]" aria-hidden="true" />
          )}
          <span>
            {guestSubmitting
              ? "Preparing temporary workspace…"
              : "Try as Guest (Temporary Storage)"}
          </span>
        </button>
      </div>

      {allowLocalGuest && (
        <div className="mt-6 border-t border-[#e5dfd5] pt-4 text-xs text-[#57534e]">
          <p className="mb-1.5">
            Local guest mode is explicitly enabled on this server (
            <code className="font-mono text-[11px] text-[#1c1917]">
              ALLOW_LOCAL_GUEST=true
            </code>
            ).
          </p>
          <Link
            href={safeCallbackUrl}
            className="font-medium text-[#9a3412] underline underline-offset-2 hover:text-[#7c2d12]"
          >
            Continue in local guest workspace →
          </Link>
        </div>
      )}
    </div>
  );
}
