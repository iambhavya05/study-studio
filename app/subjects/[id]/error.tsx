"use client";

import { useEffect } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowLeft, RotateCcw } from "lucide-react";
import { reportClientError } from "@/lib/errors/client-reporter";

export default function SubjectWorkspaceError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    reportClientError({
      source: "ui_error",
      feature: "subject_workspace",
      message: error?.message || "Failed to load study workspace.",
      detail: {
        errorName: error?.name || "Error",
        ...(error?.digest ? { digest: error.digest } : {}),
        ...(error?.stack ? { stack: error.stack.slice(0, 400) } : {}),
      },
    });
  }, [error]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#faf8f5] px-4 py-12 text-[#1c1917]">
      <div className="w-full max-w-md rounded-2xl border border-[#e5dfd5] bg-white p-6 shadow-sm">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-rose-50 text-rose-700">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h1 className="text-base font-semibold text-[#1c1917]">
              Could not load this study workspace
            </h1>
            <p className="mt-1 text-sm text-[#57534e]">
              Something went wrong while loading the subject data. Try again, or
              head back to your library.
            </p>
            {error?.digest && (
              <p className="mt-2 font-mono text-[11px] text-[#78716c]">
                Reference ID: {error.digest}
              </p>
            )}
          </div>
        </div>
        <div className="mt-5 flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => reset()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#9a3412] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#7c2d12]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Try again
          </button>
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3.5 py-2 text-xs font-medium text-[#1c1917] hover:bg-[#f3efe9]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to library
          </Link>
        </div>
      </div>
    </div>
  );
}
