"use client";

import { useCallback, useEffect, useId, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Clock,
  CloudUpload,
  FileText,
  Info,
  Link2,
  Link2Off,
  Loader2,
  LogIn,
  LogOut,
  Plus,
  RefreshCw,
  Settings,
  Sparkles,
  StickyNote,
  XCircle,
} from "lucide-react";
import type {
  NotebookSourceEntityType,
  NotebookSourceSyncStatus,
  NotebookSyncStatus,
  NotebookSyncSummary,
} from "@/types/study-studio-v5";

export interface NotebookSyncPanelProps {
  subjectId: string;
  subjectTitle: string;
  googleOauthClientId?: string;
  googleCloudProjectId?: string;
  onOpenSettings?: () => void;
}

interface RemoteNotebookOption {
  name: string;
  notebookId: string;
  title: string;
}

interface NotebookCapabilities {
  queryNotebook: boolean;
  deleteSource: boolean;
  generateStudioArtifact: boolean;
}

interface NotebookApiResponse extends NotebookSyncSummary {
  capabilities?: NotebookCapabilities;
  syncableCount?: number;
  remoteNotebooks?: RemoteNotebookOption[];
  syncReport?: {
    synced: number;
    skipped: number;
    failed: number;
  };
  error?: string;
  code?: string;
  details?: string;
}

// ---------------- LOCAL GIS OAUTH HELPER (NOTEBOOK SCOPE) ----------------

const NOTEBOOK_OAUTH_SCOPE =
  "https://www.googleapis.com/auth/notebook https://www.googleapis.com/auth/userinfo.email";
const SESSION_NOTEBOOK_TOKEN_KEY = "study_studio_notebook_token_v1";
const ENV_GOOGLE_CLIENT_ID = (
  process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || ""
).trim();

interface GisTokenClient {
  requestAccessToken: (opts?: { prompt?: string }) => void;
}

interface GisGlobal {
  accounts?: {
    oauth2?: {
      initTokenClient: (cfg: {
        client_id: string;
        scope: string;
        callback: (resp: {
          access_token?: string;
          expires_in?: number;
          error?: string;
          error_description?: string;
        }) => void;
        error_callback?: (err: { type: string; message?: string }) => void;
      }) => GisTokenClient;
    };
  };
}

interface CachedNotebookSession {
  token: string;
  expiresAt: number;
  clientId: string;
  email?: string;
}

let cachedNotebookSession: CachedNotebookSession | null = null;
let gisLoadPromise: Promise<void> | null = null;

function getEffectiveGoogleClientId(fallback?: string): string {
  return ENV_GOOGLE_CLIENT_ID || (fallback || "").trim();
}

function readNotebookSession(clientId: string): CachedNotebookSession | null {
  if (!clientId) return null;
  if (
    cachedNotebookSession &&
    cachedNotebookSession.clientId === clientId &&
    cachedNotebookSession.expiresAt > Date.now() + 60_000
  ) {
    return cachedNotebookSession;
  }
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(SESSION_NOTEBOOK_TOKEN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedNotebookSession>;
    if (
      parsed.token &&
      parsed.clientId === clientId &&
      typeof parsed.expiresAt === "number" &&
      parsed.expiresAt > Date.now() + 60_000
    ) {
      cachedNotebookSession = {
        token: parsed.token,
        expiresAt: parsed.expiresAt,
        clientId,
        email: parsed.email,
      };
      return cachedNotebookSession;
    }
  } catch {
    // ignore storage access errors
  }
  return null;
}

function writeNotebookSession(session: CachedNotebookSession) {
  cachedNotebookSession = session;
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(
      SESSION_NOTEBOOK_TOKEN_KEY,
      JSON.stringify(session)
    );
  } catch {
    // ignore storage access errors
  }
}

function clearNotebookTokenCache() {
  cachedNotebookSession = null;
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(SESSION_NOTEBOOK_TOKEN_KEY);
  } catch {
    // ignore storage access errors
  }
}

function loadGisScript(): Promise<void> {
  if (typeof window === "undefined") {
    return Promise.reject(
      new Error("Browser environment required for Google sign-in.")
    );
  }
  const g = (window as unknown as { google?: GisGlobal }).google;
  if (g?.accounts?.oauth2) return Promise.resolve();
  if (gisLoadPromise) return gisLoadPromise;

  gisLoadPromise = new Promise<void>((resolve, reject) => {
    const finishResolve = () => {
      window.clearTimeout(timer);
      resolve();
    };
    const finishReject = (msg: string) => {
      window.clearTimeout(timer);
      gisLoadPromise = null;
      reject(new Error(msg));
    };

    const timer = window.setTimeout(() => {
      finishReject("Timed out loading Google Identity Services script.");
    }, 15_000);

    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://accounts.google.com/gsi/client"]'
    );
    if (existing) {
      if (existing.dataset.gisError === "1") {
        existing.remove();
      } else if (existing.dataset.gisLoaded === "1") {
        const loadedGlobal = (window as unknown as { google?: GisGlobal })
          .google;
        if (loadedGlobal?.accounts?.oauth2) {
          finishResolve();
        } else {
          finishReject("Google Identity Services loaded without oauth2.");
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
            finishReject("Failed to load Google Identity Services script.");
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
      finishReject("Failed to load Google Identity Services script.");
    };
    document.head.appendChild(script);
  });

  return gisLoadPromise;
}

async function fetchGoogleEmail(accessToken: string): Promise<string> {
  try {
    const res = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return "";
    const data = (await res.json()) as { email?: string };
    return data.email || "";
  } catch {
    return "";
  }
}

async function requestNotebookAccessToken(
  clientId?: string,
  interactivePrompt = ""
): Promise<{ token: string; email: string }> {
  const trimmed = getEffectiveGoogleClientId(clientId);
  if (!trimmed) {
    throw new Error(
      "Missing Google OAuth Client ID. Configure NEXT_PUBLIC_GOOGLE_CLIENT_ID in .env.local or Settings."
    );
  }

  if (!interactivePrompt) {
    const cached = readNotebookSession(trimmed);
    if (cached) {
      return { token: cached.token, email: cached.email || "" };
    }
  }

  await loadGisScript();
  const g = (window as unknown as { google?: GisGlobal }).google;
  if (!g?.accounts?.oauth2) {
    throw new Error("Google Identity Services did not initialize.");
  }

  const tokenResult = await new Promise<{ token: string; expiresAt: number }>(
    (resolve, reject) => {
      let settled = false;
      const finishReject = (msg: string) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        reject(new Error(msg));
      };

      const timer = window.setTimeout(
        () => {
          finishReject(
            "Google Workspace sign-in timed out. Please allow popups and try again."
          );
        },
        interactivePrompt ? 120_000 : 30_000
      );

      const client = g.accounts!.oauth2!.initTokenClient({
        client_id: trimmed,
        scope: NOTEBOOK_OAUTH_SCOPE,
        callback: (resp) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          if (resp.error || !resp.access_token) {
            reject(
              new Error(
                resp.error_description ||
                  resp.error ||
                  "Google Notebook authorization was cancelled."
              )
            );
            return;
          }
          const ttl = (resp.expires_in || 3500) * 1000;
          resolve({
            token: resp.access_token,
            expiresAt: Date.now() + ttl,
          });
        },
        error_callback: (err) => {
          const detail =
            err.type === "popup_closed"
              ? "Google sign-in popup was closed before completing."
              : err.type === "popup_failed_to_open"
                ? "Google sign-in popup was blocked by your browser. Allow popups and retry."
                : err.message || `Google sign-in failed (${err.type}).`;
          finishReject(detail);
        },
      });

      client.requestAccessToken({ prompt: interactivePrompt });
    }
  );

  const email = await fetchGoogleEmail(tokenResult.token);
  writeNotebookSession({
    token: tokenResult.token,
    expiresAt: tokenResult.expiresAt,
    clientId: trimmed,
    email,
  });

  return { token: tokenResult.token, email };
}

// ---------------- DISPLAY HELPERS ----------------

function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return "Never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Unknown";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(d);
}

const ENTITY_META: Record<
  NotebookSourceEntityType,
  { label: string; icon: typeof FileText; badgeClass: string }
> = {
  material: {
    label: "Material",
    icon: FileText,
    badgeClass: "border-stone-200 bg-stone-100 text-stone-800",
  },
  note: {
    label: "Note",
    icon: StickyNote,
    badgeClass: "border-amber-200 bg-amber-50 text-amber-900",
  },
  studio_artifact: {
    label: "Studio",
    icon: Sparkles,
    badgeClass: "border-indigo-200 bg-indigo-50 text-indigo-800",
  },
};

const SOURCE_STATUS_META: Record<
  NotebookSourceSyncStatus,
  { label: string; icon: typeof CheckCircle2; pillClass: string }
> = {
  ready: {
    label: "Ready",
    icon: CheckCircle2,
    pillClass: "border-teal-200 bg-teal-50 text-teal-800",
  },
  processing: {
    label: "Processing",
    icon: Loader2,
    pillClass: "border-sky-200 bg-sky-50 text-sky-800",
  },
  pending: {
    label: "Pending",
    icon: Clock,
    pillClass: "border-amber-200 bg-amber-50 text-amber-900",
  },
  failed: {
    label: "Failed",
    icon: XCircle,
    pillClass: "border-rose-200 bg-rose-50 text-rose-800",
  },
};

const LINK_STATUS_META: Record<
  NotebookSyncStatus,
  { label: string; pillClass: string }
> = {
  linked: {
    label: "Linked",
    pillClass: "border-teal-200 bg-teal-50 text-teal-800",
  },
  syncing: {
    label: "Syncing",
    pillClass: "border-sky-200 bg-sky-50 text-sky-800",
  },
  error: {
    label: "Attention Needed",
    pillClass: "border-rose-200 bg-rose-50 text-rose-800",
  },
  disconnected: {
    label: "Disconnected",
    pillClass: "border-stone-200 bg-stone-100 text-stone-700",
  },
};

export function NotebookSyncPanel({
  subjectId,
  subjectTitle,
  googleOauthClientId,
  googleCloudProjectId,
  onOpenSettings,
}: NotebookSyncPanelProps) {
  const createTitleId = useId();
  const remoteSelectId = useId();

  const effectiveClientId = getEffectiveGoogleClientId(googleOauthClientId);
  const effectiveProjectId = (googleCloudProjectId || "").trim();

  const [summary, setSummary] = useState<NotebookSyncSummary | null>(null);
  const [capabilities, setCapabilities] = useState<NotebookCapabilities>({
    queryNotebook: false,
    deleteSource: false,
    generateStudioArtifact: false,
  });
  const [syncableCount, setSyncableCount] = useState(0);
  const [loading, setLoading] = useState(true);

  const [authToken, setAuthToken] = useState<string | null>(null);
  const [signedInEmail, setSignedInEmail] = useState("");
  const [signingIn, setSigningIn] = useState(false);

  const [newNotebookTitleDraft, setNewNotebookTitleDraft] = useState<{
    subjectId: string;
    value: string;
  } | null>(null);
  const newNotebookTitle =
    newNotebookTitleDraft && newNotebookTitleDraft.subjectId === subjectId
      ? newNotebookTitleDraft.value
      : subjectTitle;
  const [remoteNotebooks, setRemoteNotebooks] = useState<
    RemoteNotebookOption[]
  >([]);
  const [remoteListLoaded, setRemoteListLoaded] = useState(false);
  const [selectedNotebookName, setSelectedNotebookName] = useState("");
  const [loadingRemote, setLoadingRemote] = useState(false);

  const [busyAction, setBusyAction] = useState<
    null | "create" | "link" | "sync" | "refresh" | "unlink"
  >(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorState, setErrorState] = useState<{
    code?: string;
    message: string;
  } | null>(null);

  const applyResponsePayload = useCallback((data: NotebookApiResponse) => {
    setSummary({
      link: data.link ?? null,
      sources: Array.isArray(data.sources) ? data.sources : [],
      counts: data.counts ?? {
        total: 0,
        ready: 0,
        processing: 0,
        pending: 0,
        failed: 0,
      },
    });
    if (data.capabilities) {
      setCapabilities(data.capabilities);
    }
    if (typeof data.syncableCount === "number") {
      setSyncableCount(data.syncableCount);
    }
  }, []);

  const loadSummary = useCallback(async () => {
    const res = await fetch(
      `/api/subjects/${encodeURIComponent(subjectId)}/notebook`
    );
    const data = (await res.json()) as NotebookApiResponse;
    if (!res.ok) {
      throw new Error(data.error || "Failed to load Notebook sync status.");
    }
    applyResponsePayload(data);
  }, [subjectId, applyResponsePayload]);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      setLoading(true);
      setErrorState(null);
      const cached = readNotebookSession(effectiveClientId);
      if (!cancelled) {
        setAuthToken(cached?.token || null);
        setSignedInEmail(cached?.email || "");
      }
      try {
        await loadSummary();
      } catch (err) {
        if (!cancelled) {
          setErrorState({
            message:
              err instanceof Error
                ? err.message
                : "Failed to load Notebook sync status.",
          });
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }
    void init();
    return () => {
      cancelled = true;
    };
  }, [loadSummary, effectiveClientId]);

  const handleApiFailure = useCallback((data: NotebookApiResponse, fallback: string) => {
    if (data.code === "AUTH_EXPIRED") {
      clearNotebookTokenCache();
      setAuthToken(null);
      setSignedInEmail("");
    }
    if (data.link !== undefined) {
      applyResponsePayload(data);
    }
    setErrorState({
      code: data.code,
      message: data.error || fallback,
    });
  }, [applyResponsePayload]);

  async function ensureToken(interactivePrompt = "consent"): Promise<string | null> {
    if (!effectiveClientId) {
      setErrorState({
        code: "MISSING_CLIENT_ID",
        message:
          "Google OAuth Client ID is not configured. Open Settings or set NEXT_PUBLIC_GOOGLE_CLIENT_ID in .env.local.",
      });
      return null;
    }

    const existing =
      interactivePrompt === "select_account"
        ? null
        : readNotebookSession(effectiveClientId);
    if (existing) {
      setAuthToken(existing.token);
      setSignedInEmail(existing.email || "");
      return existing.token;
    }

    setSigningIn(true);
    setErrorState(null);
    try {
      const res = await requestNotebookAccessToken(
        effectiveClientId,
        interactivePrompt
      );
      setAuthToken(res.token);
      setSignedInEmail(res.email);
      setStatusMessage(
        res.email
          ? `Signed in to Google Workspace (${res.email}) with Notebook scope.`
          : "Signed in to Google with Notebook scope."
      );
      return res.token;
    } catch (err) {
      setErrorState({
        message:
          err instanceof Error
            ? err.message
            : "Google Workspace sign-in failed.",
      });
      return null;
    } finally {
      setSigningIn(false);
    }
  }

  function handleSignOut() {
    clearNotebookTokenCache();
    setAuthToken(null);
    setSignedInEmail("");
    setRemoteNotebooks([]);
    setRemoteListLoaded(false);
    setSelectedNotebookName("");
    setStatusMessage("Signed out of Google Notebook session in this browser tab.");
  }

  async function handleLoadRemoteNotebooks() {
    setErrorState(null);
    setStatusMessage(null);
    if (!effectiveProjectId) {
      setErrorState({
        code: "MISSING_PROJECT_ID",
        message:
          "Configure your Google Cloud Project ID in Settings before loading remote notebooks.",
      });
      return;
    }
    const token = authToken || (await ensureToken("consent"));
    if (!token) return;

    setLoadingRemote(true);
    try {
      const url = `/api/subjects/${encodeURIComponent(subjectId)}/notebook?listRemote=1&projectId=${encodeURIComponent(effectiveProjectId)}`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = (await res.json()) as NotebookApiResponse;
      if (!res.ok) {
        handleApiFailure(data, "Failed to load existing Google Notebooks.");
        return;
      }
      applyResponsePayload(data);
      const list = data.remoteNotebooks || [];
      setRemoteNotebooks(list);
      setRemoteListLoaded(true);
      if (list.length > 0) {
        setSelectedNotebookName(list[0].name);
        setStatusMessage(`Loaded ${list.length} notebook(s) from Google.`);
      } else {
        setSelectedNotebookName("");
        setStatusMessage("No existing Google Notebooks found for this account.");
      }
    } catch (err) {
      setErrorState({
        message:
          err instanceof Error
            ? err.message
            : "Failed to load remote notebooks.",
      });
    } finally {
      setLoadingRemote(false);
    }
  }

  async function handleCreateNotebook(e: React.FormEvent) {
    e.preventDefault();
    setErrorState(null);
    setStatusMessage(null);
    if (!effectiveProjectId) {
      setErrorState({
        code: "MISSING_PROJECT_ID",
        message:
          "Configure your Google Cloud Project ID in Settings before creating a notebook.",
      });
      return;
    }
    const token = authToken || (await ensureToken("consent"));
    if (!token) return;

    const title = newNotebookTitle.trim() || subjectTitle;
    setBusyAction("create");
    try {
      const res = await fetch(
        `/api/subjects/${encodeURIComponent(subjectId)}/notebook`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            action: "create",
            title,
            projectId: effectiveProjectId,
          }),
        }
      );
      const data = (await res.json()) as NotebookApiResponse;
      if (!res.ok) {
        handleApiFailure(data, "Failed to create Google Notebook.");
        return;
      }
      applyResponsePayload(data);
      setStatusMessage(`Created and linked Google Notebook "${title}".`);
    } catch (err) {
      setErrorState({
        message:
          err instanceof Error
            ? err.message
            : "Failed to create Google Notebook.",
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleLinkExisting(e: React.FormEvent) {
    e.preventDefault();
    setErrorState(null);
    setStatusMessage(null);
    if (!selectedNotebookName.trim()) {
      setErrorState({
        message: "Select an existing Google Notebook before linking.",
      });
      return;
    }
    if (!effectiveProjectId) {
      setErrorState({
        code: "MISSING_PROJECT_ID",
        message:
          "Configure your Google Cloud Project ID in Settings before linking.",
      });
      return;
    }
    const token = authToken || (await ensureToken("consent"));
    if (!token) return;

    setBusyAction("link");
    try {
      const picked = remoteNotebooks.find(
        (n) => n.name === selectedNotebookName
      );
      const res = await fetch(
        `/api/subjects/${encodeURIComponent(subjectId)}/notebook`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            action: "link",
            notebookName: selectedNotebookName,
            title: picked?.title,
            projectId: effectiveProjectId,
          }),
        }
      );
      const data = (await res.json()) as NotebookApiResponse;
      if (!res.ok) {
        handleApiFailure(data, "Failed to link existing Google Notebook.");
        return;
      }
      applyResponsePayload(data);
      setStatusMessage(
        `Linked notebook "${data.link?.notebook_title || selectedNotebookName}".`
      );
    } catch (err) {
      setErrorState({
        message:
          err instanceof Error
            ? err.message
            : "Failed to link existing Google Notebook.",
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSyncSources(forceResync = false) {
    setErrorState(null);
    setStatusMessage(null);
    if (!effectiveProjectId) {
      setErrorState({
        code: "MISSING_PROJECT_ID",
        message:
          "Configure your Google Cloud Project ID in Settings before syncing sources.",
      });
      return;
    }
    const token = authToken || (await ensureToken("consent"));
    if (!token) return;

    setBusyAction("sync");
    try {
      const res = await fetch(
        `/api/subjects/${encodeURIComponent(subjectId)}/notebook/sync`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            action: "sync",
            projectId: effectiveProjectId,
            forceResync,
          }),
        }
      );
      const data = (await res.json()) as NotebookApiResponse;
      if (!res.ok) {
        handleApiFailure(data, "Failed to sync sources to Google Notebook.");
        return;
      }
      applyResponsePayload(data);
      const rep = data.syncReport;
      setStatusMessage(
        rep
          ? `Sync finished: ${rep.synced} uploaded, ${rep.skipped} unchanged/skipped, ${rep.failed} failed.`
          : "Sources synced to Google Notebook."
      );
    } catch (err) {
      setErrorState({
        message:
          err instanceof Error ? err.message : "Failed to sync sources.",
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRefreshStatus() {
    setErrorState(null);
    setStatusMessage(null);
    if (!effectiveProjectId) {
      setErrorState({
        code: "MISSING_PROJECT_ID",
        message:
          "Configure your Google Cloud Project ID in Settings before refreshing statuses.",
      });
      return;
    }
    const token = authToken || (await ensureToken("consent"));
    if (!token) return;

    setBusyAction("refresh");
    try {
      const res = await fetch(
        `/api/subjects/${encodeURIComponent(subjectId)}/notebook/sync`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            action: "refresh",
            projectId: effectiveProjectId,
          }),
        }
      );
      const data = (await res.json()) as NotebookApiResponse;
      if (!res.ok) {
        handleApiFailure(data, "Failed to refresh Notebook source statuses.");
        return;
      }
      applyResponsePayload(data);
      setStatusMessage("Refreshed source ingestion statuses from Google Notebook.");
    } catch (err) {
      setErrorState({
        message:
          err instanceof Error
            ? err.message
            : "Failed to refresh source statuses.",
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleUnlink() {
    setErrorState(null);
    setStatusMessage(null);
    setBusyAction("unlink");
    try {
      const res = await fetch(
        `/api/subjects/${encodeURIComponent(subjectId)}/notebook`,
        { method: "DELETE" }
      );
      const data = (await res.json()) as NotebookApiResponse;
      if (!res.ok) {
        handleApiFailure(data, "Failed to unlink notebook.");
        return;
      }
      applyResponsePayload(data);
      setStatusMessage(
        "Unlinked Google Notebook locally. Your remote notebook in Google remains untouched."
      );
    } catch (err) {
      setErrorState({
        message:
          err instanceof Error ? err.message : "Failed to unlink notebook.",
      });
    } finally {
      setBusyAction(null);
    }
  }

  const isWorkspaceError =
    errorState?.code === "WORKSPACE_ACCOUNT_REQUIRED" ||
    /WORKSPACE_ACCOUNT_NOT_SUPPORTED|Account not found/i.test(
      errorState?.message || ""
    );

  const missingConfig = !effectiveProjectId || !effectiveClientId;
  const link = summary?.link ?? null;
  const sources = summary?.sources ?? [];
  const counts = summary?.counts ?? {
    total: 0,
    ready: 0,
    processing: 0,
    pending: 0,
    failed: 0,
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-[#e5dfd5] bg-white p-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <BookOpen className="h-4 w-4 text-[#9a3412]" aria-hidden="true" />
            <h2 className="text-base font-semibold text-[#1c1917]">
              Gemini Notebook Sync
            </h2>
            <span className="rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 font-mono text-[11px] text-[#57534e]">
              notebook.googleapis.com/v1
            </span>
          </div>
          <p className="text-xs text-[#57534e]">
            Mirror active materials, study notes, and Studio artifacts from{" "}
            <strong className="font-medium text-[#1c1917]">
              {subjectTitle}
            </strong>{" "}
            into an enterprise Google Notebook.
          </p>
        </div>

        {/* Auth Status & Sign-in Controls */}
        <div className="flex flex-wrap items-center gap-2">
          {authToken ? (
            <>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-teal-200 bg-teal-50 px-2.5 py-1 text-xs font-medium text-teal-800">
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  Signed in{signedInEmail ? ` (${signedInEmail})` : ""}
                </span>
              </span>
              <button
                type="button"
                onClick={() => void ensureToken("select_account")}
                disabled={signingIn || !effectiveClientId}
                className="min-h-[36px] rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412] disabled:opacity-50"
              >
                Switch Account
              </button>
              <button
                type="button"
                onClick={handleSignOut}
                className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412]"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                Sign Out
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => void ensureToken("consent")}
              disabled={signingIn || !effectiveClientId}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[#1c1917] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#292524] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412] disabled:opacity-50"
            >
              {signingIn ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              Sign in with Google Workspace (Notebook Scope)
            </button>
          )}
        </div>
      </div>

      {/* Configuration & Project ID Banner */}
      {missingConfig ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0 text-amber-700"
              aria-hidden="true"
            />
            <div className="space-y-1">
              <p className="font-semibold">
                Google Notebook API configuration incomplete
              </p>
              <p className="text-amber-900">
                {!effectiveProjectId && (
                  <span>
                    Missing <strong>Google Cloud Project ID</strong> (sent via{" "}
                    <code>x-goog-user-project</code>).{" "}
                  </span>
                )}
                {!effectiveClientId && (
                  <span>
                    Missing <strong>Google OAuth Client ID</strong> (
                    <code>NEXT_PUBLIC_GOOGLE_CLIENT_ID</code>).{" "}
                  </span>
                )}
                Local Study Studio works without this, or configure these in
                Settings to enable Notebook Sync.
              </p>
            </div>
          </div>
          {onOpenSettings && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-amber-400 bg-white px-3 py-1.5 text-xs font-semibold text-amber-950 hover:bg-amber-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412]"
            >
              <Settings className="h-3.5 w-3.5" aria-hidden="true" />
              Open Settings
            </button>
          )}
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3.5 py-2 text-xs text-[#57534e]">
          <span>
            Cloud Project (<code>x-goog-user-project</code>):{" "}
            <strong className="font-mono text-[#1c1917]">
              {effectiveProjectId}
            </strong>
          </span>
          <span>
            Syncable subject items:{" "}
            <strong className="text-[#1c1917]">{syncableCount}</strong>
          </span>
        </div>
      )}

      {/* Workspace / Gmail Rejection Callout */}
      {errorState && isWorkspaceError && (
        <div
          role="alert"
          className="space-y-2 rounded-xl border border-amber-300 bg-[#fffbeb] p-4 text-xs text-amber-950"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0 text-[#9a3412]"
              aria-hidden="true"
            />
            <div className="space-y-1.5">
              <p className="text-sm font-semibold text-[#1c1917]">
                Google Workspace Account Required (
                <code>WORKSPACE_ACCOUNT_NOT_SUPPORTED</code>)
              </p>
              <p className="leading-relaxed text-[#44403c]">
                Google rejected this account (<code>Account not found</code> /{" "}
                <code>WORKSPACE_ACCOUNT_NOT_SUPPORTED</code>). Personal{" "}
                <code>@gmail.com</code> accounts cannot access{" "}
                <code>notebook.googleapis.com/v1</code> unless enrolled in an
                eligible Google Workspace or Cloud organization.
              </p>
              <p className="font-medium text-teal-800">
                Local Study Studio remains 100% functional — all reading, AI
                explanations, notes, Studio artifacts, and evaluations continue
                to work offline/locally.
              </p>
              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => void ensureToken("select_account")}
                  disabled={signingIn || !effectiveClientId}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-amber-400 bg-white px-3 py-1.5 text-xs font-semibold text-[#1c1917] hover:bg-amber-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412]"
                >
                  Switch to Workspace Account
                </button>
                {onOpenSettings && (
                  <button
                    type="button"
                    onClick={onOpenSettings}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#e5dfd5] bg-white px-3 py-1.5 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412]"
                  >
                    Open Settings
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* General Error Banner */}
      {errorState && !isWorkspaceError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-900"
        >
          <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-700" aria-hidden="true" />
          <div className="space-y-0.5">
            <p className="font-semibold">
              {errorState.code ? `Notebook API (${errorState.code})` : "Sync Notice"}
            </p>
            <p>{errorState.message}</p>
          </div>
        </div>
      )}

      {/* Polite Status Announcement */}
      {statusMessage && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center gap-2 rounded-xl border border-teal-200 bg-teal-50 px-4 py-2.5 text-xs font-medium text-teal-900"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0 text-teal-700" aria-hidden="true" />
          <span>{statusMessage}</span>
        </div>
      )}

      {/* Main Content */}
      {loading ? (
        <div className="flex items-center gap-2 rounded-xl border border-[#e5dfd5] bg-white p-6 text-xs text-[#57534e]">
          <Loader2 className="h-4 w-4 animate-spin text-[#9a3412]" aria-hidden="true" />
          <progress className="sr-only" aria-label="Loading Notebook sync status" />
          <span>Loading Notebook sync status...</span>
        </div>
      ) : !link ? (
        /* Unlinked State */
        <div className="grid gap-4 md:grid-cols-2">
          {/* Create Notebook Form */}
          <form
            onSubmit={handleCreateNotebook}
            className="flex flex-col justify-between space-y-3 rounded-xl border border-[#e5dfd5] bg-white p-4"
          >
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-[#1c1917]">
                Create New Google Notebook
              </h3>
              <p className="text-xs text-[#57534e]">
                Provisions a fresh remote notebook under your Google Cloud
                project and links it to this subject.
              </p>
              <div className="space-y-1 pt-1">
                <label
                  htmlFor={createTitleId}
                  className="block text-xs font-medium text-[#44403c]"
                >
                  Notebook Title
                </label>
                <input
                  id={createTitleId}
                  name="notebookTitle"
                  type="text"
                  required
                  value={newNotebookTitle}
                  onChange={(e) =>
                    setNewNotebookTitleDraft({
                      subjectId,
                      value: e.target.value,
                    })
                  }
                  className="min-h-[40px] w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-sm text-[#1c1917] focus:border-[#9a3412] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412]"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={busyAction !== null || missingConfig}
              className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-lg bg-[#9a3412] px-4 py-2 text-xs font-semibold text-white hover:bg-[#7c2d12] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412] disabled:opacity-50"
            >
              {busyAction === "create" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              Create Notebook in Google
            </button>
          </form>

          {/* Load & Link Existing Notebook Form */}
          <form
            onSubmit={handleLinkExisting}
            className="flex flex-col justify-between space-y-3 rounded-xl border border-[#e5dfd5] bg-white p-4"
          >
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-[#1c1917]">
                  Link Existing Notebook
                </h3>
                <button
                  type="button"
                  onClick={() => void handleLoadRemoteNotebooks()}
                  disabled={loadingRemote || busyAction !== null || missingConfig}
                  className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-2.5 py-1 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412] disabled:opacity-50"
                >
                  {loadingRemote ? (
                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                  ) : (
                    <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  )}
                  Load &amp; Link Existing Notebook
                </button>
              </div>
              <p className="text-xs text-[#57534e]">
                Fetch notebooks already stored in your Workspace account and
                attach one to this subject.
              </p>

              <div className="space-y-1">
                <label
                  htmlFor={remoteSelectId}
                  className="block text-xs font-medium text-[#44403c]"
                >
                  Available Remote Notebooks
                </label>
                <select
                  id={remoteSelectId}
                  name="remoteNotebookName"
                  value={selectedNotebookName}
                  onChange={(e) => setSelectedNotebookName(e.target.value)}
                  disabled={!remoteListLoaded || remoteNotebooks.length === 0}
                  className="min-h-[40px] w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-sm text-[#1c1917] focus:border-[#9a3412] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412] disabled:bg-[#faf8f5] disabled:text-[#78716c]"
                >
                  {!remoteListLoaded ? (
                    <option value="">
                      Click &ldquo;Load &amp; Link Existing Notebook&rdquo; to fetch
                    </option>
                  ) : remoteNotebooks.length === 0 ? (
                    <option value="">No notebooks found in this account</option>
                  ) : (
                    remoteNotebooks.map((nb) => (
                      <option key={nb.name} value={nb.name}>
                        {nb.title} ({nb.notebookId})
                      </option>
                    ))
                  )}
                </select>
              </div>
            </div>

            <button
              type="submit"
              disabled={
                busyAction !== null ||
                missingConfig ||
                !selectedNotebookName.trim()
              }
              className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-[#1c1917] px-4 py-2 text-xs font-semibold text-white hover:bg-[#292524] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412] disabled:opacity-50"
            >
              {busyAction === "link" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              Link Selected Notebook
            </button>
          </form>
        </div>
      ) : (
        /* Linked State */
        <div className="space-y-4">
          <div className="rounded-xl border border-[#e5dfd5] bg-white p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold text-[#1c1917]">
                    {link.notebook_title}
                  </h3>
                  <span
                    className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${LINK_STATUS_META[link.sync_status].pillClass}`}
                  >
                    {LINK_STATUS_META[link.sync_status].label}
                  </span>
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-[#57534e]">
                  <span>
                    Resource:{" "}
                    <code className="font-mono text-[#1c1917]">
                      {link.notebook_name}
                    </code>
                  </span>
                  {link.google_project_id && (
                    <span>
                      Project:{" "}
                      <code className="font-mono text-[#1c1917]">
                        {link.google_project_id}
                      </code>
                    </span>
                  )}
                  <span>
                    Last synced:{" "}
                    <strong className="font-medium text-[#1c1917]">
                      {formatTimestamp(link.last_synced_at)}
                    </strong>
                  </span>
                </div>
                {link.last_error && (
                  <p className="pt-1 text-xs text-rose-700">{link.last_error}</p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleSyncSources(false)}
                  disabled={busyAction !== null || missingConfig}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[#9a3412] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#7c2d12] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412] disabled:opacity-50"
                >
                  {busyAction === "sync" ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <CloudUpload className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  Sync Sources Now ({syncableCount})
                </button>

                <button
                  type="button"
                  onClick={() => void handleRefreshStatus()}
                  disabled={busyAction !== null || missingConfig}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412] disabled:opacity-50"
                >
                  {busyAction === "refresh" ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  Refresh Status
                </button>

                {sources.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleSyncSources(true)}
                    disabled={busyAction !== null || missingConfig}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-1.5 text-xs font-medium text-[#44403c] hover:bg-[#f3efe9] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412] disabled:opacity-50"
                  >
                    Re-sync All
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => void handleUnlink()}
                  disabled={busyAction !== null}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-rose-200 bg-white px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412] disabled:opacity-50"
                >
                  {busyAction === "unlink" ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Link2Off className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  Unlink
                </button>
              </div>
            </div>

            {/* Source Status Summary Counts */}
            <div className="mt-4 flex flex-wrap gap-2 border-t border-[#e5dfd5] pt-3 text-xs">
              <span className="rounded-md border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1 text-[#1c1917]">
                Synced: <strong>{counts.total}</strong>
              </span>
              <span className="rounded-md border border-teal-200 bg-teal-50 px-2.5 py-1 text-teal-900">
                Ready: <strong>{counts.ready}</strong>
              </span>
              <span className="rounded-md border border-sky-200 bg-sky-50 px-2.5 py-1 text-sky-900">
                Processing: <strong>{counts.processing}</strong>
              </span>
              <span className="rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1 text-amber-900">
                Pending: <strong>{counts.pending}</strong>
              </span>
              <span className="rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1 text-rose-900">
                Failed: <strong>{counts.failed}</strong>
              </span>
            </div>
          </div>

          {/* Synced Sources List */}
          <div className="rounded-xl border border-[#e5dfd5] bg-white p-4">
            <h3 className="mb-3 text-sm font-semibold text-[#1c1917]">
              Synced Notebook Sources
            </h3>
            {sources.length === 0 ? (
              <p className="rounded-lg border border-dashed border-[#d6cbbd] bg-[#faf8f5] px-4 py-5 text-center text-xs text-[#57534e]">
                No sources pushed yet. Click{" "}
                <strong>Sync Sources Now</strong> to upload active materials,
                notes, and Studio artifacts (throttled safely to 20 uploads/min).
              </p>
            ) : (
              <ul className="space-y-2">
                {sources.map((src) => {
                  const entityMeta = ENTITY_META[src.entity_type];
                  const statusMeta = SOURCE_STATUS_META[src.sync_status];
                  const EntityIcon = entityMeta.icon;
                  const StatusIcon = statusMeta.icon;
                  return (
                    <li
                      key={src.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-2.5 text-xs"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${entityMeta.badgeClass}`}
                          >
                            <EntityIcon className="h-3 w-3" aria-hidden="true" />
                            {entityMeta.label}
                          </span>
                          <span className="truncate font-medium text-[#1c1917]">
                            {src.source_title || src.entity_id}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-[#78716c]">
                          {src.source_id && (
                            <span className="font-mono">
                              ID: {src.source_id}
                            </span>
                          )}
                          <span>
                            Synced {formatTimestamp(src.last_synced_at)}
                          </span>
                        </div>
                        {src.last_error && (
                          <p className="text-[11px] text-rose-700">
                            {src.last_error}
                          </p>
                        )}
                      </div>

                      <span
                        className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${statusMeta.pillClass}`}
                      >
                        <StatusIcon
                          className={`h-3 w-3 ${src.sync_status === "processing" ? "animate-spin" : ""}`}
                          aria-hidden="true"
                        />
                        {statusMeta.label}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}

      {/* Forward-Compatible Adapter Capability Notice */}
      {!capabilities.queryNotebook &&
        !capabilities.deleteSource &&
        !capabilities.generateStudioArtifact && (
          <div className="flex items-start gap-2 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3.5 py-2.5 text-[11px] text-[#57534e]">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#78716c]" aria-hidden="true" />
            <span>
              Public <code>notebook.googleapis.com/v1</code> currently supports
              notebook management and source ingestion. Remote Q&amp;A, remote
              source deletion, and remote Studio generation remain disabled in
              the adapter until Google exposes public endpoints — Study Studio
              runs those features locally.
            </span>
          </div>
        )}
    </div>
  );
}
