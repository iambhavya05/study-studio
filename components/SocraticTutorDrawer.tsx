"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  AlertTriangle,
  BookmarkPlus,
  CheckCircle2,
  Eye,
  GraduationCap,
  HelpCircle,
  ImagePlus,
  KeyRound,
  Layers,
  Loader2,
  Plus,
  Send,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { MarkdownView } from "./MarkdownView";
import type {
  DiagnosedMistake,
  MediaAsset,
  TutorMode,
  TutorSession,
} from "@/types/study-studio-v5";

export interface SocraticTutorDrawerProps {
  open: boolean;
  onClose: () => void;
  subjectId: string;
  activeChunkId?: string | null;
  activeChunkTitle?: string | null;
  initialConceptPrompt?: string | null;
  hasAiKey?: boolean;
  onGapLogged?: () => void;
  onArtifactSaved?: () => void;
}

type UiTutorMode = "socratic_tutor" | "visual_solver";

const SEVERITY_BADGE_STYLES: Record<
  DiagnosedMistake["severity"],
  { label: string; className: string }
> = {
  minor: {
    label: "Minor slip",
    className: "border-amber-200 bg-amber-50 text-amber-900",
  },
  moderate: {
    label: "Moderate gap",
    className: "border-orange-200 bg-orange-50 text-orange-900",
  },
  critical: {
    label: "Critical gap",
    className: "border-rose-200 bg-rose-50 text-rose-900",
  },
};

function getHintBadgeText(hintLevel?: number): string {
  if (!hintLevel) return "Tutor";
  if (hintLevel >= 4) return "Worked Solution";
  return `Hint Level ${hintLevel}`;
}

function getModeBadgeLabel(mode: TutorMode): string {
  switch (mode) {
    case "visual_solver":
    case "whiteboard":
      return "Visual Solver";
    case "live_lecture":
      return "Lecture Capture";
    default:
      return "Socratic";
  }
}

export function SocraticTutorDrawer({
  open,
  onClose,
  subjectId,
  activeChunkId,
  activeChunkTitle,
  initialConceptPrompt,
  hasAiKey,
  onGapLogged,
  onArtifactSaved,
}: SocraticTutorDrawerProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const transcriptEndRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const titleId = useId();
  const sessionSelectId = useId();
  const promptInputId = useId();
  const photoInputId = useId();
  const revealCheckId = useId();

  const [sessions, setSessions] = useState<TutorSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [draftMode, setDraftMode] = useState<UiTutorMode>("socratic_tutor");
  const [inputText, setInputText] = useState("");
  const [revealSolution, setRevealSolution] = useState(false);

  const [attachedAsset, setAttachedAsset] = useState<MediaAsset | null>(null);
  const [assetCache, setAssetCache] = useState<Record<string, MediaAsset>>({});
  const [uploadingImage, setUploadingImage] = useState(false);

  const [loadingSessions, setLoadingSessions] = useState(false);
  const [busyAction, setBusyAction] = useState<
    "send" | "follow_up" | "save_board" | "delete" | null
  >(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [missingKeyFlag, setMissingKeyFlag] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const lastConceptRef = useRef<string | null>(null);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? null,
    [sessions, activeSessionId]
  );

  const currentMode: UiTutorMode = activeSession
    ? activeSession.mode === "visual_solver" || activeSession.mode === "whiteboard"
      ? "visual_solver"
      : "socratic_tutor"
    : draftMode;

  const displayedAsset = useMemo(() => {
    if (attachedAsset) return attachedAsset;
    if (activeSession?.problem_image_asset_id) {
      return assetCache[activeSession.problem_image_asset_id] ?? null;
    }
    return null;
  }, [attachedAsset, activeSession, assetCache]);

  // Native <dialog> close + Safari light-dismiss fallback
  useLayoutEffect(() => {
    const el = dialogRef.current;
    if (!el) return;

    const handleClose = () => {
      el.returnValue = "";
      onCloseRef.current();
    };
    el.addEventListener("close", handleClose);

    let cleanupLightDismiss: (() => void) | undefined;
    if (!("closedBy" in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const r = el.getBoundingClientRect();
        return (
          e.clientX < r.left ||
          e.clientX > r.right ||
          e.clientY < r.top ||
          e.clientY > r.bottom
        );
      };
      const onDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
      };
      const onUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e)) {
          el.close();
        }
        pressedOutside = false;
      };
      el.addEventListener("pointerdown", onDown);
      el.addEventListener("pointerup", onUp);
      cleanupLightDismiss = () => {
        el.removeEventListener("pointerdown", onDown);
        el.removeEventListener("pointerup", onUp);
      };
    }

    return () => {
      el.removeEventListener("close", handleClose);
      cleanupLightDismiss?.();
    };
  }, []);

  useLayoutEffect(() => {
    const el = dialogRef.current;
    if (!el) return;

    if (open) {
      if (!el.open) {
        el.showModal();
      }
    } else if (el.open) {
      el.close();
    }

    return () => {
      if (el.open) {
        el.close();
      }
    };
  }, [open]);

  // Load sessions on open
  useEffect(() => {
    if (!open) {
      lastConceptRef.current = null;
      return;
    }
    let cancelled = false;

    void (async () => {
      setLoadingSessions(true);
      setErrorMsg(null);
      setStatusBanner(null);
      try {
        const res = await fetch(
          `/api/subjects/${encodeURIComponent(subjectId)}/tutor`,
          { cache: "no-store" }
        );
        const data = (await res.json()) as {
          sessions?: TutorSession[];
          error?: string;
        };
        if (cancelled) return;
        if (!res.ok) {
          setErrorMsg(data.error || "Failed to load tutor sessions.");
          return;
        }
        const loaded = Array.isArray(data.sessions) ? data.sessions : [];
        setSessions(loaded);

        const concept = initialConceptPrompt?.trim() || "";
        if (concept && concept !== lastConceptRef.current) {
          lastConceptRef.current = concept;
          setActiveSessionId(null);
          setDraftMode("socratic_tutor");
          setInputText(concept);
          setRevealSolution(false);
          setAttachedAsset(null);
        } else if (loaded.length > 0) {
          const matchingChunkSession = activeChunkId
            ? loaded.find(
                (s) =>
                  s.chunk_id === activeChunkId && s.mode !== "live_lecture"
              )
            : undefined;
          const fallbackSession =
            matchingChunkSession ??
            loaded.find((s) => s.mode !== "live_lecture") ??
            loaded[0];
          setActiveSessionId((prev) =>
            prev && loaded.some((s) => s.id === prev) ? prev : fallbackSession.id
          );
        } else {
          setActiveSessionId(null);
        }
      } catch {
        if (!cancelled) {
          setErrorMsg("Network error while loading tutor sessions.");
        }
      } finally {
        if (!cancelled) {
          setLoadingSessions(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, subjectId, activeChunkId, initialConceptPrompt]);

  // Lazy-fetch asset metadata for saved sessions with problem_image_asset_id
  useEffect(() => {
    const assetId = activeSession?.problem_image_asset_id;
    if (!open || !assetId || assetCache[assetId]) return;
    let cancelled = false;

    void (async () => {
      try {
        const res = await fetch(`/api/media/${encodeURIComponent(assetId)}`);
        if (!res.ok) return;
        const data = (await res.json()) as { asset?: MediaAsset };
        if (!cancelled && data.asset) {
          setAssetCache((prev) => ({ ...prev, [assetId]: data.asset! }));
        }
      } catch {
        // Best-effort thumbnail lookup
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, activeSession?.problem_image_asset_id, assetCache]);

  // Scroll transcript to latest turn when updated
  useEffect(() => {
    if (open) {
      transcriptEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [open, activeSession?.turns.length]);

  const upsertSessionInList = useCallback((updated: TutorSession) => {
    setSessions((prev) => {
      const rest = prev.filter((s) => s.id !== updated.id);
      return [updated, ...rest];
    });
    setActiveSessionId(updated.id);
  }, []);

  const handleNewSession = (targetMode: UiTutorMode = currentMode) => {
    setActiveSessionId(null);
    setDraftMode(targetMode);
    setRevealSolution(false);
    setErrorMsg(null);
    setStatusBanner(null);
    if (!activeSession || activeSession.turns.length > 0) {
      setAttachedAsset(null);
    }
    textareaRef.current?.focus();
  };

  const handleModeToggle = (nextMode: UiTutorMode) => {
    setErrorMsg(null);
    setStatusBanner(null);
    if (!activeSession) {
      setDraftMode(nextMode);
      return;
    }
    if (currentMode === nextMode) return;
    handleNewSession(nextMode);
  };

  const handleImageFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    setUploadingImage(true);
    setErrorMsg(null);
    setStatusBanner(null);
    try {
      const formData = new FormData();
      formData.append("file", file);
      if (activeChunkId) {
        formData.append("chunkId", activeChunkId);
      }
      formData.append("caption", file.name);

      const res = await fetch(
        `/api/subjects/${encodeURIComponent(subjectId)}/media`,
        {
          method: "POST",
          body: formData,
        }
      );
      const data = (await res.json()) as {
        asset?: MediaAsset;
        error?: string;
      };
      if (!res.ok || !data.asset) {
        setErrorMsg(data.error || "Could not upload problem photo.");
        return;
      }
      const uploaded = data.asset;
      setAttachedAsset(uploaded);
      setAssetCache((prev) => ({ ...prev, [uploaded.id]: uploaded }));
      setStatusBanner("Problem photo attached and ready for analysis.");
    } catch {
      setErrorMsg("Network error while uploading problem photo.");
    } finally {
      setUploadingImage(false);
    }
  };

  const handleDeleteActiveSession = async () => {
    if (!activeSession || busyAction) return;
    setBusyAction("delete");
    setErrorMsg(null);
    setStatusBanner(null);
    try {
      const res = await fetch(
        `/api/subjects/${encodeURIComponent(subjectId)}/tutor?sessionId=${encodeURIComponent(activeSession.id)}`,
        { method: "DELETE" }
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setErrorMsg(data.error || "Failed to delete session.");
        return;
      }
      const remaining = sessions.filter((s) => s.id !== activeSession.id);
      setSessions(remaining);
      setActiveSessionId(remaining[0]?.id ?? null);
      setAttachedAsset(null);
      setStatusBanner("Tutor session deleted.");
    } catch {
      setErrorMsg("Network error while deleting session.");
    } finally {
      setBusyAction(null);
    }
  };

  const submitTurn = async (overrideReveal?: boolean) => {
    if (busyAction) return;
    const trimmed = inputText.trim();
    const shouldReveal = overrideReveal === true || revealSolution;
    const activeImageId =
      attachedAsset?.id ?? activeSession?.problem_image_asset_id ?? null;

    if (!trimmed && !activeImageId && !(currentMode === "socratic_tutor" && shouldReveal)) {
      setErrorMsg(
        currentMode === "visual_solver"
          ? "Enter a problem statement or attach a problem photo to solve step by step."
          : "Enter your attempt or question, or attach a problem photo."
      );
      textareaRef.current?.focus();
      return;
    }

    setBusyAction("send");
    setErrorMsg(null);
    setStatusBanner(null);

    try {
      let res: Response;
      if (!activeSession) {
        res = await fetch(
          `/api/subjects/${encodeURIComponent(subjectId)}/tutor`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              mode: currentMode,
              chunkId: activeChunkId ?? null,
              problemImageAssetId: attachedAsset?.id ?? null,
              initialMessage: trimmed || undefined,
              revealSolution:
                currentMode === "socratic_tutor" ? shouldReveal : undefined,
            }),
          }
        );
      } else {
        const action =
          currentMode === "visual_solver" ? "visual_solve" : "socratic_turn";
        res = await fetch(
          `/api/subjects/${encodeURIComponent(subjectId)}/tutor/${encodeURIComponent(activeSession.id)}/turn`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(
              action === "visual_solve"
                ? {
                    action,
                    problemPrompt: trimmed || undefined,
                    problemImageAssetId: attachedAsset?.id ?? undefined,
                  }
                : {
                    action,
                    userMessage: trimmed || undefined,
                    problemImageAssetId: attachedAsset?.id ?? undefined,
                    revealSolution: shouldReveal,
                  }
            ),
          }
        );
      }

      const data = (await res.json()) as {
        session?: TutorSession;
        result?: {
          diagnosedMistake?: DiagnosedMistake | null;
          loggedGap?: unknown;
        };
        error?: string;
        code?: string;
      };

      if (!res.ok || !data.session) {
        if (data.code === "MISSING_API_KEY") {
          setMissingKeyFlag(true);
        }
        setErrorMsg(data.error || "Tutor request failed.");
        return;
      }

      setMissingKeyFlag(false);
      upsertSessionInList(data.session);
      setInputText("");
      setAttachedAsset(null);
      if (shouldReveal) {
        setRevealSolution(false);
      }

      if (data.result?.diagnosedMistake || data.result?.loggedGap) {
        onGapLogged?.();
        setStatusBanner(
          `Diagnosed mistake logged to Knowledge Gaps: ${data.result.diagnosedMistake?.concept_label || "Concept slip"}.`
        );
      }
    } catch {
      setErrorMsg("Network error while communicating with tutor.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleFormSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void submitTurn();
  };

  const handleTextareaKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (e.nativeEvent.isComposing || e.keyCode === 229) {
        return;
      }
      e.currentTarget.form?.requestSubmit();
    }
  };

  const handleFollowUp = async () => {
    if (!activeSession || busyAction) return;
    setBusyAction("follow_up");
    setErrorMsg(null);
    setStatusBanner(null);
    try {
      const res = await fetch(
        `/api/subjects/${encodeURIComponent(subjectId)}/tutor/${encodeURIComponent(activeSession.id)}/turn`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "follow_up" }),
        }
      );
      const data = (await res.json()) as {
        session?: TutorSession;
        error?: string;
        code?: string;
      };
      if (!res.ok || !data.session) {
        if (data.code === "MISSING_API_KEY") {
          setMissingKeyFlag(true);
        }
        setErrorMsg(data.error || "Could not generate follow-up problem.");
        return;
      }
      upsertSessionInList(data.session);
      setStatusBanner("Generated a targeted follow-up practice problem.");
    } catch {
      setErrorMsg("Network error while generating follow-up problem.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveWhiteboard = async () => {
    if (!activeSession || activeSession.whiteboard_steps.length === 0 || busyAction) {
      return;
    }
    setBusyAction("save_board");
    setErrorMsg(null);
    setStatusBanner(null);
    try {
      const res = await fetch(
        `/api/subjects/${encodeURIComponent(subjectId)}/tutor/${encodeURIComponent(activeSession.id)}/turn`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "save_whiteboard",
            title: activeSession.title,
          }),
        }
      );
      const data = (await res.json()) as {
        session?: TutorSession;
        artifact?: { title: string };
        error?: string;
      };
      if (!res.ok) {
        setErrorMsg(data.error || "Could not save whiteboard to AI Studio.");
        return;
      }
      if (data.session) {
        upsertSessionInList(data.session);
      }
      setStatusBanner(
        `Saved "${data.artifact?.title || activeSession.title}" to AI Studio.`
      );
      onArtifactSaved?.();
    } catch {
      setErrorMsg("Network error while saving whiteboard.");
    } finally {
      setBusyAction(null);
    }
  };

  const showMissingKeyNotice = hasAiKey === false || missingKeyFlag;
  const whiteboardSteps = activeSession?.whiteboard_steps ?? [];
  const diagnosedMistakes = activeSession?.diagnosed_mistakes ?? [];

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      {...({ closedby: "any" } as Record<string, string>)}
      className="w-[calc(100vw-1.5rem)] max-w-5xl overflow-hidden"
    >
      <div className="flex h-[min(88dvh,47rem)] flex-col overflow-hidden bg-[#faf8f5] text-[#1c1917]">
        {/* Header */}
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[#e5dfd5] bg-white px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#fff7ed] text-[#9a3412] ring-1 ring-[#fed7aa]">
              <GraduationCap className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h1
                id={titleId}
                className="truncate text-base font-semibold tracking-tight text-[#1c1917]"
                style={{ textWrap: "balance" }}
              >
                Socratic Tutor &amp; Visual Solver
              </h1>
              <p className="truncate text-xs text-[#57534e]">
                {activeChunkTitle
                  ? `Anchored to: ${activeChunkTitle}`
                  : "Step-by-step error diagnosis, hints & visual whiteboard"}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Mode Toggle */}
            <div
              className="inline-flex rounded-lg border border-[#e5dfd5] bg-[#f3efe9] p-0.5"
              role="group"
              aria-label="Tutor mode"
            >
              <button
                type="button"
                aria-pressed={currentMode === "socratic_tutor"}
                onClick={() => handleModeToggle("socratic_tutor")}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  currentMode === "socratic_tutor"
                    ? "bg-white text-[#9a3412] shadow-xs"
                    : "text-[#57534e] hover:text-[#1c1917]"
                }`}
              >
                Socratic Guided Tutor
              </button>
              <button
                type="button"
                aria-pressed={currentMode === "visual_solver"}
                onClick={() => handleModeToggle("visual_solver")}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  currentMode === "visual_solver"
                    ? "bg-white text-[#9a3412] shadow-xs"
                    : "text-[#57534e] hover:text-[#1c1917]"
                }`}
              >
                Visual Step Solver
              </button>
            </div>

            <button
              type="button"
              onClick={() => dialogRef.current?.close()}
              aria-label="Close Socratic Tutor"
              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-transparent text-[#57534e] transition-colors hover:bg-[#f3efe9] hover:text-[#1c1917]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </header>

        {/* Session Switcher Toolbar */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#e5dfd5] bg-[#faf8f5] px-5 py-2.5">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <label
              htmlFor={sessionSelectId}
              className="shrink-0 text-xs font-medium text-[#57534e]"
            >
              Session
            </label>
            <select
              id={sessionSelectId}
              value={activeSessionId ?? ""}
              onChange={(e) => {
                const nextId = e.target.value || null;
                setActiveSessionId(nextId);
                setAttachedAsset(null);
                setErrorMsg(null);
                setStatusBanner(null);
              }}
              disabled={loadingSessions}
              className="min-w-0 max-w-sm flex-1 rounded-md border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs text-[#1c1917] focus:border-[#9a3412] focus:outline-none"
            >
              <option value="">
                {loadingSessions
                  ? "Loading sessions…"
                  : `New ${currentMode === "visual_solver" ? "Visual Solver" : "Socratic"} draft`}
              </option>
              {sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  [{getModeBadgeLabel(s.mode)}] {s.title} ({s.turns.length} turns)
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleNewSession(currentMode)}
              disabled={busyAction !== null}
              className="inline-flex items-center gap-1 rounded-md border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1c1917] transition-colors hover:bg-[#f3efe9] disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              New Session
            </button>

            <button
              type="button"
              onClick={() => void handleDeleteActiveSession()}
              disabled={!activeSession || busyAction !== null}
              aria-label="Delete selected tutor session"
              className="inline-flex items-center gap-1 rounded-md border border-[#e5dfd5] bg-white px-2.5 py-1.5 text-xs font-medium text-[#57534e] transition-colors hover:border-rose-200 hover:bg-rose-50 hover:text-rose-800 disabled:opacity-40"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              Delete
            </button>
          </div>
        </div>

        {/* Missing AI Key Notice */}
        {showMissingKeyNotice && (
          <div
            role="status"
            className="flex shrink-0 items-center gap-2.5 border-b border-amber-200 bg-amber-50 px-5 py-2 text-xs text-amber-950"
          >
            <KeyRound
              className="h-4 w-4 shrink-0 text-amber-700"
              aria-hidden="true"
            />
            <span>
              <strong>AI API key required:</strong> Configure your AI provider
              key in <strong>Settings</strong> to start new Socratic Tutor or
              Visual Step Solver turns. Saved sessions and whiteboards remain
              viewable below.
            </span>
          </div>
        )}

        {/* Main Split Workspace */}
        <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-[1.2fr_0.8fr]">
          {/* Left Column: Conversation + Composer */}
          <section className="flex min-h-0 flex-col border-b border-[#e5dfd5] bg-[#faf8f5] lg:border-b-0 lg:border-e">
            {/* Diagnosed Mistakes Strip */}
            {diagnosedMistakes.length > 0 && (
              <div className="shrink-0 border-b border-[#e5dfd5] bg-white px-5 py-2.5">
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#9a3412]">
                    <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                    Diagnosed Mistakes ({diagnosedMistakes.length})
                  </span>
                  <span className="text-[11px] text-[#57534e]">
                    Auto-logged to Knowledge Gaps
                  </span>
                </div>
                <ul className="flex flex-wrap gap-1.5">
                  {diagnosedMistakes.map((m, idx) => {
                    const sev =
                      SEVERITY_BADGE_STYLES[m.severity] ??
                      SEVERITY_BADGE_STYLES.moderate;
                    return (
                      <li
                        key={`${m.concept_label}-${m.recorded_at}-${idx}`}
                        className={`inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${sev.className}`}
                        title={`${m.step_reference}: ${m.misconception}`}
                      >
                        <span className="truncate font-semibold">
                          {m.concept_label}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="shrink-0">{sev.label}</span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            {/* Chat Turns Feed */}
            <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
              {(!activeSession || activeSession.turns.length === 0) && (
                <div className="rounded-xl border border-dashed border-[#d6cbbd] bg-white/90 p-5 text-xs leading-relaxed text-[#57534e]">
                  <p className="font-semibold text-[#1c1917]">
                    {currentMode === "visual_solver"
                      ? "Visual Step-by-Step Whiteboard Solver"
                      : "Socratic Guided Practice"}
                  </p>
                  <p className="mt-1">
                    {currentMode === "visual_solver"
                      ? "Paste a problem or upload a problem photo below to break it into structured whiteboard steps with formulas, diagrams, and a verified final answer."
                      : "Share your current attempt, reasoning step, or upload a photo of your problem. The tutor diagnoses exact step slips and gives targeted hints without spoiling the final answer unless you opt in."}
                  </p>
                </div>
              )}

              {activeSession?.turns.map((turn) => {
                const isUser = turn.role === "user";
                return (
                  <article
                    key={turn.id}
                    className={`rounded-xl border p-3.5 text-xs ${
                      isUser
                        ? "ml-6 border-[#d6cbbd] bg-[#f3efe9]"
                        : "mr-4 border-[#e5dfd5] bg-white shadow-2xs"
                    }`}
                  >
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] font-semibold uppercase tracking-wider text-[#57534e]">
                          {isUser ? "Your Attempt" : "Socratic Tutor"}
                        </span>

                        {!isUser && typeof turn.hint_level === "number" && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-[#fed7aa] bg-[#fff7ed] px-2 py-0.5 text-[10px] font-semibold text-[#9a3412]">
                            <HelpCircle
                              className="h-3 w-3"
                              aria-hidden="true"
                            />
                            {getHintBadgeText(turn.hint_level)}
                          </span>
                        )}

                        {!isUser && turn.is_correct_attempt === true && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                            <CheckCircle2
                              className="h-3 w-3"
                              aria-hidden="true"
                            />
                            Valid Step
                          </span>
                        )}

                        {!isUser && turn.is_correct_attempt === false && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-800">
                            <AlertTriangle
                              className="h-3 w-3"
                              aria-hidden="true"
                            />
                            Step Slip Detected
                          </span>
                        )}
                      </div>
                    </div>

                    <MarkdownView
                      content={turn.content_markdown}
                      variant="companion"
                    />
                  </article>
                );
              })}

              <div ref={transcriptEndRef} />
            </div>

            {/* Alerts & Status */}
            {errorMsg && (
              <div
                role="alert"
                className="mx-5 mb-2 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900"
              >
                <AlertTriangle
                  className="mt-0.5 h-3.5 w-3.5 shrink-0"
                  aria-hidden="true"
                />
                <span>{errorMsg}</span>
              </div>
            )}

            {statusBanner && !errorMsg && (
              <div
                role="status"
                aria-live="polite"
                className="mx-5 mb-2 flex items-center gap-2 rounded-lg border border-teal-200 bg-teal-50 px-3 py-1.5 text-xs text-teal-900"
              >
                <CheckCircle2
                  className="h-3.5 w-3.5 shrink-0"
                  aria-hidden="true"
                />
                <span>{statusBanner}</span>
              </div>
            )}

            {/* Composer */}
            <form
              onSubmit={handleFormSubmit}
              className="shrink-0 space-y-2.5 border-t border-[#e5dfd5] bg-white px-5 py-3.5"
            >
              {/* Problem Photo Preview */}
              {displayedAsset && (
                <div className="flex items-center justify-between gap-3 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] p-2">
                  <div className="flex min-w-0 items-center gap-2.5">
                    {displayedAsset.public_url && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={displayedAsset.public_url}
                        alt={
                          displayedAsset.alt_text ||
                          displayedAsset.caption ||
                          "Attached problem photo"
                        }
                        className="h-12 w-12 shrink-0 rounded-md border border-[#d6cbbd] object-cover"
                      />
                    )}
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium text-[#1c1917]">
                        {displayedAsset.caption || "Problem image attached"}
                      </p>
                      <p className="text-[11px] text-[#57534e]">
                        Included in multimodal tutor analysis
                      </p>
                    </div>
                  </div>
                  {attachedAsset && (
                    <button
                      type="button"
                      onClick={() => setAttachedAsset(null)}
                      aria-label="Remove attached problem photo"
                      className="rounded-md px-2 py-1 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9] hover:text-[#1c1917]"
                    >
                      Remove
                    </button>
                  )}
                </div>
              )}

              <div>
                <label
                  htmlFor={promptInputId}
                  className="mb-1 block text-xs font-medium text-[#44403c]"
                >
                  {currentMode === "visual_solver"
                    ? "Problem statement or question"
                    : "Your attempt, working step, or question"}
                </label>
                <textarea
                  ref={textareaRef}
                  id={promptInputId}
                  name="prompt"
                  rows={3}
                  autoFocus
                  value={inputText}
                  onChange={(e) => setInputText(e.target.value)}
                  onKeyDown={handleTextareaKeyDown}
                  placeholder={
                    currentMode === "visual_solver"
                      ? "e.g., Solve ∫ x·e^(2x) dx step by step…"
                      : "e.g., I set 2x - 4 = 10 so x = 3 — where did I slip?"
                  }
                  className="w-full resize-y rounded-lg border border-[#d6cbbd] bg-[#faf8f5] px-3 py-2 text-sm text-[#1c1917] focus:border-[#9a3412] focus:bg-white focus:outline-none"
                />
              </div>

              {/* Action Controls Row */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    ref={fileInputRef}
                    id={photoInputId}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    onChange={handleImageFileChange}
                    className="sr-only"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={uploadingImage || busyAction !== null}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1c1917] transition-colors hover:bg-[#f3efe9] disabled:opacity-50"
                  >
                    {uploadingImage ? (
                      <Loader2
                        className="h-3.5 w-3.5 animate-spin"
                        aria-hidden="true"
                      />
                    ) : (
                      <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    Attach Problem Photo
                  </button>

                  {currentMode === "socratic_tutor" && (
                    <>
                      <label
                        htmlFor={revealCheckId}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-xs text-[#44403c]"
                      >
                        <input
                          id={revealCheckId}
                          type="checkbox"
                          checked={revealSolution}
                          onChange={(e) => setRevealSolution(e.target.checked)}
                          className="accent-[#9a3412]"
                        />
                        <span>Request Explicit Final Answer</span>
                      </label>

                      {activeSession && activeSession.turns.length > 0 && (
                        <button
                          type="button"
                          onClick={() => void submitTurn(true)}
                          disabled={busyAction !== null}
                          className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-medium text-amber-950 transition-colors hover:bg-amber-100 disabled:opacity-50"
                        >
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                          Reveal Answer Now
                        </button>
                      )}
                    </>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {activeSession && (
                    <button
                      type="button"
                      onClick={() => void handleFollowUp()}
                      disabled={busyAction !== null}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6cbbd] bg-white px-3 py-1.5 text-xs font-medium text-[#1c1917] transition-colors hover:bg-[#f3efe9] disabled:opacity-50"
                    >
                      {busyAction === "follow_up" ? (
                        <Loader2
                          className="h-3.5 w-3.5 animate-spin"
                          aria-hidden="true"
                        />
                      ) : (
                        <Sparkles
                          className="h-3.5 w-3.5 text-[#9a3412]"
                          aria-hidden="true"
                        />
                      )}
                      1-Click Follow-Up Practice
                    </button>
                  )}

                  <button
                    type="submit"
                    disabled={busyAction !== null}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#9a3412] px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#7c2d12] disabled:opacity-55"
                  >
                    {busyAction === "send" ? (
                      <Loader2
                        className="h-3.5 w-3.5 animate-spin"
                        aria-hidden="true"
                      />
                    ) : (
                      <Send className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    {currentMode === "visual_solver"
                      ? "Solve on Whiteboard"
                      : "Send Step"}
                  </button>
                </div>
              </div>
            </form>
          </section>

          {/* Right Column: Visual Whiteboard Steps Panel */}
          <aside className="flex min-h-0 flex-col bg-white">
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[#e5dfd5] px-4 py-3">
              <div className="flex items-center gap-2">
                <Layers
                  className="h-4 w-4 text-[#0f766e]"
                  aria-hidden="true"
                />
                <h2 className="text-xs font-semibold uppercase tracking-wide text-[#1c1917]">
                  Visual Whiteboard ({whiteboardSteps.length})
                </h2>
              </div>

              <button
                type="button"
                onClick={() => void handleSaveWhiteboard()}
                disabled={
                  !activeSession ||
                  whiteboardSteps.length === 0 ||
                  busyAction !== null
                }
                className="inline-flex items-center gap-1.5 rounded-md border border-[#0f766e]/30 bg-[#f0fdfa] px-2.5 py-1 text-xs font-semibold text-[#0f766e] transition-colors hover:bg-[#ccfbf1] disabled:opacity-40"
              >
                {busyAction === "save_board" ? (
                  <Loader2
                    className="h-3.5 w-3.5 animate-spin"
                    aria-hidden="true"
                  />
                ) : (
                  <BookmarkPlus className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                Save Board to AI Studio
              </button>
            </div>

            <div className="flex-1 space-y-3 overflow-y-auto p-4">
              {whiteboardSteps.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[#d6cbbd] bg-[#faf8f5] p-4 text-xs leading-relaxed text-[#57534e]">
                  <p className="font-medium text-[#1c1917]">
                    No whiteboard steps yet
                  </p>
                  <p className="mt-1">
                    Switch to <strong>Visual Step Solver</strong> and submit a
                    problem or photo to generate structured step cards that you
                    can save directly to AI Studio.
                  </p>
                </div>
              ) : (
                <ol className="space-y-3">
                  {whiteboardSteps.map((step) => (
                    <li
                      key={`${step.step_number}-${step.title}`}
                      className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5] p-3"
                    >
                      <div className="mb-1.5 flex items-center gap-2">
                        <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[#1c1917] px-1.5 font-mono text-[10px] font-semibold text-white">
                          {step.step_number}
                        </span>
                        <h3 className="text-xs font-semibold text-[#1c1917]">
                          {step.title}
                        </h3>
                      </div>
                      <pre className="mb-2 overflow-x-auto rounded-lg bg-[#1c1917] p-2.5 font-mono text-[11px] leading-relaxed text-[#faf8f5]">
                        <code>{step.expression_or_diagram}</code>
                      </pre>
                      <p className="text-xs leading-relaxed text-[#44403c]">
                        {step.explanation}
                      </p>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </aside>
        </div>
      </div>
    </dialog>
  );
}
