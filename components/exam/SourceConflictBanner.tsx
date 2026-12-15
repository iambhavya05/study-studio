"use client";

import { useMemo, useState } from "react";
import {
  AlertTriangle,
  Calendar,
  Check,
  FileText,
  Globe,
  Loader2,
  Scale,
  Trash2,
  Video,
} from "lucide-react";
import type { SourceConflictItem, SyllabusLinkType } from "@/types/study-studio-v6-5";

export type ConflictResolutionChoice = "keep_this" | "dismiss_this" | "keep_both";

export interface SourceConflictBannerProps {
  trackId: string;
  conflicts: SourceConflictItem[];
  syllabusNodeId?: string;
  onResolved?: (result: {
    linkId: string;
    resolution: ConflictResolutionChoice;
    remainingConflicts: SourceConflictItem[];
  }) => void;
  compact?: boolean;
}

function getOriginBadge(
  linkType: SyllabusLinkType,
  sourcePageRef: string | null
): {
  label: string;
  className: string;
  kind: "pdf" | "ca" | "video" | "web" | "material";
} {
  const ref = (sourcePageRef || "").trim();
  if (linkType === "ca_entry" || /^ca\b/i.test(ref)) {
    return {
      kind: "ca",
      label: ref ? `[CA · ${ref.replace(/^CA\s*/i, "")}]` : "[CA]",
      className: "border-teal-200 bg-teal-50 text-[#0f766e]",
    };
  }
  if (linkType === "video_segment") {
    return {
      kind: "video",
      label: ref ? `[Video ${ref}]` : "[Video]",
      className: "border-violet-200 bg-violet-50 text-violet-800",
    };
  }
  if (ref && /^https?:\/\//i.test(ref)) {
    return {
      kind: "web",
      label: "[Web]",
      className: "border-sky-200 bg-sky-50 text-sky-800",
    };
  }
  if (linkType === "material") {
    return {
      kind: "material",
      label: ref ? `[Material · ${ref}]` : "[Material]",
      className: "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e]",
    };
  }
  return {
    kind: "pdf",
    label: ref ? `[PDF ${ref}]` : "[PDF]",
    className: "border-amber-200 bg-amber-50 text-[#9a3412]",
  };
}

function OriginBadgeIcon({
  kind,
}: {
  kind: "pdf" | "ca" | "video" | "web" | "material";
}) {
  if (kind === "ca") return <Calendar className="h-3 w-3" aria-hidden="true" />;
  if (kind === "video") return <Video className="h-3 w-3" aria-hidden="true" />;
  if (kind === "web") return <Globe className="h-3 w-3" aria-hidden="true" />;
  return <FileText className="h-3 w-3" aria-hidden="true" />;
}

export function SourceConflictBanner({
  trackId,
  conflicts,
  syllabusNodeId,
  onResolved,
  compact = false,
}: SourceConflictBannerProps) {
  const [busyLinkId, setBusyLinkId] = useState<string | null>(null);
  const [locallyResolvedIds, setLocallyResolvedIds] = useState<
    Record<string, boolean>
  >({});
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const visibleConflicts = useMemo(() => {
    return conflicts.filter((item) => {
      if (locallyResolvedIds[item.link_id]) return false;
      if (!item.conflict_flag) return false;
      if (syllabusNodeId && item.syllabus_node_id !== syllabusNodeId) {
        return false;
      }
      return true;
    });
  }, [conflicts, locallyResolvedIds, syllabusNodeId]);

  if (visibleConflicts.length === 0) {
    return null;
  }

  async function handleResolution(
    conflict: SourceConflictItem,
    resolution: ConflictResolutionChoice
  ) {
    setBusyLinkId(conflict.link_id);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/tracks/${encodeURIComponent(trackId)}/conflicts`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            linkId: conflict.link_id,
            resolution,
          }),
        }
      );

      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        throw new Error(
          errBody.error || `Failed to resolve source conflict (${res.status}).`
        );
      }

      const data = (await res.json()) as {
        resolved?: boolean;
        conflicts?: SourceConflictItem[];
      };

      setLocallyResolvedIds((prev) => ({
        ...prev,
        [conflict.link_id]: true,
      }));

      const remaining = Array.isArray(data.conflicts)
        ? data.conflicts
        : visibleConflicts.filter((c) => c.link_id !== conflict.link_id);

      onResolved?.({
        linkId: conflict.link_id,
        resolution,
        remainingConflicts: remaining,
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not resolve conflict."
      );
    } finally {
      setBusyLinkId(null);
    }
  }

  return (
    <section
      role="alert"
      aria-label="Source conflicts detected"
      className={`rounded-xl border border-amber-300 bg-[#fff7ed] ${
        compact ? "p-3.5" : "p-4"
      } shadow-2xs`}
    >
      <div className="flex items-start gap-3">
        <AlertTriangle
          className="mt-0.5 h-5 w-5 shrink-0 text-[#9a3412]"
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#1c1917]">
                Source Contradiction{visibleConflicts.length > 1 ? "s" : ""} Flagged (
                {visibleConflicts.length})
              </h2>
              <p className="mt-0.5 text-xs text-[#57534e]">
                Incompatible statutory, numeric, or dated claims were preserved
                for audit. Choose which source should remain authoritative.
              </p>
            </div>
          </div>

          {errorMsg && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
              {errorMsg}
            </div>
          )}

          <div className="space-y-3">
            {visibleConflicts.map((conflict) => {
              const busy = busyLinkId === conflict.link_id;
              const newBadge = getOriginBadge(
                conflict.link_type,
                conflict.source_page_ref
              );
              const peer = conflict.peer_sources[0] ?? null;
              const peerBadge = peer
                ? getOriginBadge(peer.link_type, peer.source_page_ref)
                : null;

              return (
                <article
                  key={conflict.link_id}
                  className="rounded-lg border border-amber-200 bg-white p-3.5 space-y-3"
                >
                  {/* Node & Conflict Note */}
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 text-[11px] font-semibold text-[#1c1917]">
                          {conflict.syllabus_node_title}
                        </span>
                        <span className="font-mono text-[10px] text-[#57534e]">
                          Relevance {Math.round(conflict.relevance_score * 100)}%
                        </span>
                      </div>
                      {conflict.conflict_note && (
                        <p className="mt-1.5 text-xs font-medium text-[#9a3412]">
                          {conflict.conflict_note}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Side-by-side Competing Excerpts */}
                  <div className="grid gap-2.5 md:grid-cols-2">
                    <div className="rounded-lg border border-amber-200 bg-[#fff7ed]/60 p-2.5">
                      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${newBadge.className}`}
                        >
                          <OriginBadgeIcon kind={newBadge.kind} />
                          {newBadge.label}
                        </span>
                        <span className="text-[10px] font-medium uppercase tracking-wider text-[#9a3412]">
                          Flagged New · {conflict.provenance_layer}
                        </span>
                      </div>
                      <p className="text-xs font-semibold text-[#1c1917]">
                        {conflict.target_title}
                      </p>
                      <p className="mt-1 text-xs leading-relaxed text-[#57534e]">
                        {conflict.cleaned_excerpt ||
                          conflict.raw_excerpt ||
                          "(No excerpt)"}
                      </p>
                    </div>

                    <div className="rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-2.5">
                      {peer && peerBadge ? (
                        <>
                          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5">
                            <span
                              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${peerBadge.className}`}
                            >
                              <OriginBadgeIcon kind={peerBadge.kind} />
                              {peerBadge.label}
                            </span>
                            <span className="text-[10px] font-medium uppercase tracking-wider text-[#57534e]">
                              Existing Peer · {peer.provenance_layer}
                            </span>
                          </div>
                          <p className="text-xs font-semibold text-[#1c1917]">
                            {peer.target_title}
                          </p>
                          <p className="mt-1 text-xs leading-relaxed text-[#57534e]">
                            {peer.excerpt || "(No excerpt)"}
                          </p>
                        </>
                      ) : (
                        <div className="flex h-full items-center justify-center py-4 text-center text-xs text-[#57534e]">
                          Competing source excerpt unavailable.
                        </div>
                      )}
                    </div>
                  </div>

                  {/* 1-Click Resolution Actions */}
                  <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[#e5dfd5]/80 pt-2.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleResolution(conflict, "keep_this")}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#0f766e] px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#0d5f59] disabled:opacity-50"
                    >
                      {busy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      Keep This Authoritative
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleResolution(conflict, "dismiss_this")}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-900 transition-colors hover:bg-rose-100 disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Dismiss New
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleResolution(conflict, "keep_both")}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#e5dfd5] bg-white px-3 py-1.5 text-xs font-medium text-[#1c1917] transition-colors hover:bg-[#f3efe9] disabled:opacity-50"
                    >
                      <Scale className="h-3.5 w-3.5" aria-hidden="true" />
                      Keep Both &amp; Resolve
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
