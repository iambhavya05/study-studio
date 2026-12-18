"use client";

import { useEffect, useState } from "react";
import { ExternalLink, FileText, Loader2, RefreshCw } from "lucide-react";
import {
  DriveFileStatusBanner,
  type DriveFileBannerStatus,
} from "@/components/DriveFileStatusBanner";

export interface DrivePdfReaderProps {
  fileId: string;
  fileName?: string | null;
  initialStatus?: "available" | "unavailable";
  initialUnavailableReason?: string | null;
  className?: string;
  heightClassName?: string;
}

type ReaderState =
  | { kind: "loading" }
  | { kind: "ready" }
  | {
      kind: "error";
      bannerStatus: DriveFileBannerStatus;
      message: string;
      reason?: string | null;
      reconnectUrl: string;
    };

const DEFAULT_RECONNECT_URL = "/signin?reason=reconsent";

function buildFileUrl(fileId: string): string {
  return `/api/storage/drive-file/${encodeURIComponent(fileId)}`;
}

async function parseErrorState(res: Response): Promise<ReaderState> {
  let payload: {
    error?: string;
    code?: string;
    reason?: string;
    reconnectUrl?: string;
  } = {};
  try {
    payload = (await res.json()) as typeof payload;
  } catch {
    // Non-JSON error response
  }

  const reconnectUrl =
    typeof payload.reconnectUrl === "string" && payload.reconnectUrl.trim()
      ? payload.reconnectUrl.trim()
      : DEFAULT_RECONNECT_URL;

  if (res.status === 401 || payload.code === "DRIVE_RECONSENT_REQUIRED") {
    return {
      kind: "error",
      bannerStatus: "reconsent_required",
      message:
        payload.error ||
        "Google Drive authorization expired. Please reconnect Drive.",
      reason: payload.reason ?? null,
      reconnectUrl,
    };
  }

  if (
    res.status === 404 ||
    res.status === 403 ||
    payload.code === "DRIVE_FILE_UNAVAILABLE"
  ) {
    const isForbiddenOwner =
      res.status === 403 && payload.code === "FORBIDDEN";
    return {
      kind: "error",
      bannerStatus: isForbiddenOwner ? "forbidden" : "unavailable",
      message:
        payload.error ||
        (res.status === 403
          ? "Access to this PDF in Google Drive was revoked or denied."
          : "This PDF is no longer available in Google Drive."),
      reason: payload.reason ?? null,
      reconnectUrl,
    };
  }

  return {
    kind: "error",
    bannerStatus: "error",
    message: payload.error || `Failed to load PDF (HTTP ${res.status}).`,
    reason: payload.reason ?? null,
    reconnectUrl,
  };
}

export function DrivePdfReader({
  fileId,
  fileName,
  initialStatus = "available",
  initialUnavailableReason = null,
  className = "",
  heightClassName = "h-[70vh] min-h-[460px]",
}: DrivePdfReaderProps) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<ReaderState>(() => {
    if (initialStatus === "unavailable") {
      return {
        kind: "error",
        bannerStatus: "unavailable",
        message: "This PDF is marked unavailable in Google Drive.",
        reason: initialUnavailableReason,
        reconnectUrl: DEFAULT_RECONNECT_URL,
      };
    }
    return { kind: "loading" };
  });

  const fileUrl = buildFileUrl(fileId);
  const shouldProbe = initialStatus !== "unavailable" || attempt > 0;

  useEffect(() => {
    if (!shouldProbe) {
      return;
    }

    const controller = new AbortController();

    async function probeAvailability() {
      try {
        const res = await fetch(fileUrl, {
          method: "GET",
          headers: { Range: "bytes=0-0" },
          cache: "no-store",
          signal: controller.signal,
        });

        if (controller.signal.aborted) return;

        if (res.ok || res.status === 206) {
          // Cancel body immediately so the Range probe stays tiny
          await res.body?.cancel().catch(() => {});
          setState({ kind: "ready" });
          return;
        }

        const nextErr = await parseErrorState(res);
        if (!controller.signal.aborted) {
          setState(nextErr);
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        setState({
          kind: "error",
          bannerStatus: "error",
          message:
            err instanceof Error
              ? err.message
              : "Network error while contacting Drive PDF storage.",
          reconnectUrl: DEFAULT_RECONNECT_URL,
        });
      }
    }

    void probeAvailability();
    return () => {
      controller.abort();
    };
  }, [fileUrl, attempt, shouldProbe]);

  function handleRetry() {
    setState({ kind: "loading" });
    setAttempt((prev) => prev + 1);
  }

  const displayName = fileName || "PDF Document";

  return (
    <div
      className={`overflow-hidden rounded-xl border border-stone-200 bg-white shadow-sm ${className}`}
    >
      <div className="flex items-center justify-between gap-3 border-b border-stone-200 bg-stone-50 px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <FileText className="h-4 w-4 shrink-0 text-[#0f766e]" aria-hidden="true" />
          <span className="truncate text-sm font-medium text-stone-800">
            {displayName}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={handleRetry}
            className="inline-flex items-center gap-1 rounded-md border border-stone-200 bg-white px-2.5 py-1 text-xs font-medium text-stone-700 transition-colors hover:bg-stone-100"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Reload
          </button>
          {state.kind === "ready" ? (
            <a
              href={fileUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-md border border-stone-200 bg-white px-2.5 py-1 text-xs font-medium text-stone-700 transition-colors hover:bg-stone-100"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              Open
            </a>
          ) : null}
        </div>
      </div>

      {state.kind === "loading" ? (
        <div
          className={`flex flex-col items-center justify-center gap-2 bg-stone-50/50 text-sm text-stone-600 ${heightClassName}`}
        >
          <Loader2 className="h-5 w-5 animate-spin text-[#0f766e]" aria-hidden="true" />
          <span>Loading PDF preview…</span>
        </div>
      ) : state.kind === "error" ? (
        <div className="p-4">
          <DriveFileStatusBanner
            status={state.bannerStatus}
            fileName={displayName}
            message={state.message}
            reason={state.reason}
            reconnectUrl={state.reconnectUrl}
            onRetry={handleRetry}
          />
        </div>
      ) : (
        <iframe
          key={`${fileId}-${attempt}`}
          src={fileUrl}
          title={displayName}
          className={`w-full border-0 bg-stone-100 ${heightClassName}`}
        />
      )}
    </div>
  );
}
