"use client";

import Link from "next/link";
import { AlertTriangle, RefreshCw, ShieldAlert } from "lucide-react";

export type DriveFileBannerStatus =
  | "unavailable"
  | "reconsent_required"
  | "forbidden"
  | "error";

export interface DriveFileStatusBannerProps {
  status: DriveFileBannerStatus;
  fileName?: string | null;
  message?: string | null;
  reason?: string | null;
  reconnectUrl?: string;
  onRetry?: () => void;
  className?: string;
}

const DEFAULT_RECONNECT_URL = "/signin?reason=reconsent";

function getBannerCopy(
  status: DriveFileBannerStatus,
  fileName?: string | null
): { title: string; fallbackMessage: string; showReconnect: boolean } {
  const label = fileName ? `"${fileName}"` : "This PDF";
  switch (status) {
    case "reconsent_required":
      return {
        title: "Google Drive authorization expired",
        fallbackMessage: `Reconnect Google Drive to restore access to ${label}.`,
        showReconnect: true,
      };
    case "forbidden":
      return {
        title: "Access denied",
        fallbackMessage: `You do not have permission to view ${label}. If this is your Drive file, reconnect the Google account that owns it.`,
        showReconnect: true,
      };
    case "unavailable":
      return {
        title: "PDF unavailable in Google Drive",
        fallbackMessage: `${label} could not be loaded because it was moved, deleted, or its Drive access was revoked.`,
        showReconnect: true,
      };
    default:
      return {
        title: "Unable to load PDF",
        fallbackMessage: `We could not stream ${label} right now.`,
        showReconnect: true,
      };
  }
}

export function DriveFileStatusBanner({
  status,
  fileName,
  message,
  reason,
  reconnectUrl = DEFAULT_RECONNECT_URL,
  onRetry,
  className = "",
}: DriveFileStatusBannerProps) {
  const copy = getBannerCopy(status, fileName);
  const isDanger = status === "forbidden" || status === "error";
  const Icon = isDanger ? ShieldAlert : AlertTriangle;

  const containerStyle = isDanger
    ? "border-rose-300 bg-rose-50 text-rose-950"
    : "border-amber-300 bg-amber-50 text-amber-950";
  const iconStyle = isDanger ? "text-rose-700" : "text-amber-700";
  const secondaryTextStyle = isDanger ? "text-rose-800" : "text-amber-900/85";

  return (
    <div
      role="alert"
      className={`rounded-xl border px-4 py-3.5 shadow-sm ${containerStyle} ${className}`}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-3">
          <Icon className={`mt-0.5 h-5 w-5 shrink-0 ${iconStyle}`} aria-hidden="true" />
          <div className="min-w-0 space-y-1">
            <p className="text-sm font-semibold">{copy.title}</p>
            <p className={`text-sm ${secondaryTextStyle}`}>
              {message || copy.fallbackMessage}
            </p>
            {reason && reason !== message ? (
              <p className="text-xs text-stone-600">{reason}</p>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2 sm:pl-4">
          {onRetry ? (
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-800 transition-colors hover:bg-stone-100"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Retry
            </button>
          ) : null}
          {copy.showReconnect ? (
            <Link
              href={reconnectUrl}
              className="inline-flex items-center rounded-lg bg-[#0f766e] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#115e59]"
            >
              Reconnect Drive
            </Link>
          ) : null}
        </div>
      </div>
    </div>
  );
}
