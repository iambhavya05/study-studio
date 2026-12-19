"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  Activity,
  AlertTriangle,
  Bug,
  Check,
  CheckCircle2,
  Crosshair,
  Flag,
  GripVertical,
  HelpCircle,
  Inbox,
  ListChecks,
  Loader2,
  MessageSquarePlus,
  MinusCircle,
  PlusCircle,
  RefreshCw,
  Send,
  ShieldAlert,
  Square,
  SquareDashed,
  StickyNote,
  Trash2,
  X,
} from "lucide-react";
import { GLITCH_FEATURE_KEY } from "@/lib/feedback/types";
import {
  shouldSkipClientErrorDuplicate,
  type ReportClientErrorPayload,
} from "@/lib/errors/client-reporter";

type FeedbackMark = "clear" | "confusing" | "missing_needed" | "unwanted";
type FeedbackTargetKind = "element" | "empty_space" | "session";
type FeedbackSeverity = "low" | "medium" | "high";
type FeedbackItemStatus =
  | "open"
  | "triaged"
  | "prompted"
  | "resolved"
  | "dismissed";

interface FeedbackInteractionEvent {
  type: "route" | "click" | "error" | "api_error" | "mark" | "glitch" | "state";
  label: string;
  route: string;
  ts: string;
  meta?: Record<string, string | number | boolean | null>;
}

interface FeedbackItemRecord {
  id: string;
  user_id: string;
  author_name: string | null;
  author_email: string | null;
  session_id: string | null;
  route: string;
  element_mark: FeedbackMark;
  target_kind: FeedbackTargetKind;
  element_label: string | null;
  element_selector: string | null;
  element_tag: string | null;
  feature_key: string | null;
  bbox_json: string | null;
  point_json: string | null;
  note: string | null;
  severity: FeedbackSeverity;
  viewport_json: string | null;
  recent_events_json: string | null;
  status: FeedbackItemStatus;
  owner_note: string | null;
  created_at: string;
  updated_at: string;
}

interface FeedbackCounts {
  total: number;
  clear: number;
  confusing: number;
  missing_needed: number;
  unwanted: number;
  open: number;
}

interface PinTarget {
  targetKind: FeedbackTargetKind;
  elementLabel: string | null;
  elementSelector: string | null;
  elementTag: string | null;
  featureKey: string | null;
  bbox: { x: number; y: number; width: number; height: number } | null;
  point: { x: number; y: number } | null;
}

interface HoverPreview {
  targetKind: "element" | "empty_space";
  label: string;
  rect: { left: number; top: number; width: number; height: number };
}

type WidgetPanel = "closed" | "menu" | "composer" | "glitch_composer" | "mine";

interface GlitchRecordingStorage {
  active: boolean;
  startedAtMs: number;
  steps: FeedbackInteractionEvent[];
  anomalyCount: number;
  primarySelector: string | null;
}

const MAX_EVENTS = 40;
const MAX_GLITCH_STEPS = 50;
const MAX_LABEL_LEN = 60;
const SESSION_STORAGE_KEY = "study_studio_feedback_session_id";
const GLITCH_STORAGE_KEY = "study_studio_glitch_recording_v1";
const EMPTY_SPACE_MIN_AREA = 25000;
const EMPTY_SPACE_MAX_DIRECT_TEXT = 20;
const STRUCTURAL_TAGS = new Set([
  "MAIN",
  "BODY",
  "SECTION",
  "DIV",
  "ARTICLE",
  "ASIDE",
  "HTML",
]);
const INTERACTIVE_SELECTOR =
  "a,button,input,select,textarea,[role='button'],[role='link'],[role='tab'],[role='menuitem'],[role='checkbox'],[role='switch'],summary,label";
const SENSITIVE_TAG_NAMES = new Set(["INPUT", "TEXTAREA", "SELECT"]);

const MARK_OPTIONS: ReadonlyArray<{
  value: FeedbackMark;
  label: string;
  hint: string;
  icon: typeof CheckCircle2;
  idleClass: string;
  activeClass: string;
  badgeClass: string;
  dotClass: string;
}> = [
  {
    value: "clear",
    label: "Clear",
    hint: "Easy to understand",
    icon: CheckCircle2,
    idleClass:
      "border-emerald-200/90 bg-white text-emerald-900 hover:bg-emerald-50/70",
    activeClass:
      "border-emerald-600 bg-emerald-50 text-emerald-950 ring-2 ring-emerald-600/25",
    badgeClass: "border-emerald-200 bg-emerald-50 text-emerald-800",
    dotClass: "bg-emerald-600",
  },
  {
    value: "confusing",
    label: "Confusing",
    hint: "Hard to parse or locate",
    icon: HelpCircle,
    idleClass: "border-amber-200/90 bg-white text-amber-900 hover:bg-amber-50/70",
    activeClass:
      "border-amber-600 bg-amber-50 text-amber-950 ring-2 ring-amber-600/25",
    badgeClass: "border-amber-200 bg-amber-50 text-amber-800",
    dotClass: "bg-amber-500",
  },
  {
    value: "missing_needed",
    label: "Missing / Needed",
    hint: "Something belongs here",
    icon: PlusCircle,
    idleClass: "border-sky-200/90 bg-white text-sky-900 hover:bg-sky-50/70",
    activeClass: "border-sky-600 bg-sky-50 text-sky-950 ring-2 ring-sky-600/25",
    badgeClass: "border-sky-200 bg-sky-50 text-sky-800",
    dotClass: "bg-sky-600",
  },
  {
    value: "unwanted",
    label: "Unwanted",
    hint: "Clutter or remove this",
    icon: MinusCircle,
    idleClass: "border-rose-200/90 bg-white text-rose-900 hover:bg-rose-50/70",
    activeClass:
      "border-rose-600 bg-rose-50 text-rose-950 ring-2 ring-rose-600/25",
    badgeClass: "border-rose-200 bg-rose-50 text-rose-800",
    dotClass: "bg-rose-600",
  },
];

const SEVERITY_OPTIONS: ReadonlyArray<{
  value: FeedbackSeverity;
  label: string;
}> = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
];

const MARK_META = Object.fromEntries(
  MARK_OPTIONS.map((item) => [item.value, item])
) as Record<FeedbackMark, (typeof MARK_OPTIONS)[number]>;

function isSuppressedPath(pathname: string | null): boolean {
  if (!pathname) return false;
  return (
    pathname === "/signin" ||
    pathname.startsWith("/signin/") ||
    pathname === "/verify-email" ||
    pathname.startsWith("/verify-email/")
  );
}

function sanitizeText(raw: string, maxLen = MAX_LABEL_LEN): string {
  const cleaned = raw
    .replace(/\s+/g, " ")
    .replace(/\b[^\s@]+@[^\s@]+\.[^\s@]+\b/g, "[email]")
    .replace(/\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.?[A-Za-z0-9_-]*/g, "[token]")
    .replace(/([?&](?:token|key|secret|code|password|api_key|apikey)=)[^&\s]+/gi, "$1[redacted]")
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`;
}

function sanitizeRouteOrPath(raw: string): string {
  try {
    const url = new URL(raw, window.location.origin);
    const segments = url.pathname
      .split("/")
      .map((seg) =>
        /^[A-Za-z0-9_-]{28,}$/.test(seg) ? "[id]" : seg
      );
    return sanitizeText(segments.join("/") || "/", 120);
  } catch {
    const withoutQuery = raw.split("?")[0]?.split("#")[0] || "/";
    return sanitizeText(withoutQuery, 120);
  }
}

function getOrCreateSessionId(): string {
  const fallback = `fb_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 10)}`;
  try {
    const existing = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (existing && existing.trim().length > 0) {
      return existing.trim();
    }
    const created =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : fallback;
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, created);
    return created;
  } catch {
    return fallback;
  }
}

function persistSessionId(sessionId: string): void {
  try {
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, sessionId);
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

function getDirectTextLength(el: Element): number {
  let len = 0;
  for (const node of el.childNodes) {
    if (node.nodeType === Node.TEXT_NODE && node.nodeValue) {
      len += node.nodeValue.trim().length;
    }
  }
  return len;
}

function hasInteractiveChildAtPoint(
  container: Element,
  clientX: number,
  clientY: number
): boolean {
  const children = container.querySelectorAll(INTERACTIVE_SELECTOR);
  const limit = Math.min(children.length, 60);
  for (let i = 0; i < limit; i++) {
    const child = children[i];
    const rect = child.getBoundingClientRect();
    if (
      rect.width > 0 &&
      rect.height > 0 &&
      clientX >= rect.left &&
      clientX <= rect.right &&
      clientY >= rect.top &&
      clientY <= rect.bottom
    ) {
      return true;
    }
  }
  return false;
}

function escapeCssIdent(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/[^a-zA-Z0-9_-]/g, "\\$&");
}

function isUsefulClassToken(token: string): boolean {
  if (!token || token.length > 32) return false;
  if (token.includes(":") || token.includes("[") || token.includes("/")) {
    return false;
  }
  if (/^(p|m|px|py|pt|pb|pl|pr|mx|my|mt|mb|ml|mr|w|h|min|max|text|bg|border|rounded|flex|grid|gap|items|justify|font|leading|tracking|shadow|z|top|left|right|bottom|inset|overflow|opacity|transition|duration|cursor|select|pointer)-/.test(token)) {
    return false;
  }
  return /^[a-z][a-z0-9_-]*$/i.test(token);
}

function buildElementSelector(el: Element): string {
  const feedbackId = el.getAttribute("data-feedback-id");
  if (feedbackId) {
    return `[data-feedback-id="${escapeCssIdent(feedbackId)}"]`;
  }
  if (el.id && !/^:r[0-9a-z]+:?$/i.test(el.id) && el.id.length <= 40) {
    return `#${escapeCssIdent(el.id)}`;
  }

  const parts: string[] = [];
  let current: Element | null = el;
  let depth = 0;

  while (current && current.nodeType === Node.ELEMENT_NODE && depth < 4) {
    const tag = current.tagName.toLowerCase();
    if (tag === "html") break;

    const currentFeedbackId = current.getAttribute("data-feedback-id");
    if (currentFeedbackId) {
      parts.unshift(`[data-feedback-id="${escapeCssIdent(currentFeedbackId)}"]`);
      break;
    }

    if (
      current.id &&
      !/^:r[0-9a-z]+:?$/i.test(current.id) &&
      current.id.length <= 40
    ) {
      parts.unshift(`#${escapeCssIdent(current.id)}`);
      break;
    }

    let seg = tag;
    const classes = Array.from(current.classList)
      .filter(isUsefulClassToken)
      .slice(0, 2);
    if (classes.length > 0) {
      seg += classes.map((c) => `.${escapeCssIdent(c)}`).join("");
    } else if (current.parentElement) {
      const siblings = Array.from(current.parentElement.children).filter(
        (s) => s.tagName === current?.tagName
      );
      if (siblings.length > 1) {
        seg += `:nth-of-type(${siblings.indexOf(current) + 1})`;
      }
    }
    parts.unshift(seg);
    current = current.parentElement;
    depth += 1;
  }

  return sanitizeText(parts.join(" > ") || el.tagName.toLowerCase(), 180);
}

function getSafeElementLabel(el: Element): string {
  const explicitLabel =
    el.getAttribute("data-feedback-label") ||
    el.getAttribute("data-feedback-id") ||
    el.getAttribute("aria-label") ||
    el.getAttribute("title");
  if (explicitLabel && explicitLabel.trim()) {
    return sanitizeText(explicitLabel, MAX_LABEL_LEN);
  }

  if (SENSITIVE_TAG_NAMES.has(el.tagName) || (el as HTMLElement).isContentEditable) {
    const placeholder = el.getAttribute("placeholder");
    const nameAttr = el.getAttribute("name");
    const inputType = el.getAttribute("type");
    if (placeholder) return sanitizeText(placeholder, MAX_LABEL_LEN);
    if (nameAttr) return sanitizeText(`${el.tagName.toLowerCase()}[${nameAttr}]`, MAX_LABEL_LEN);
    if (inputType && inputType.toLowerCase() !== "password") {
      return `${el.tagName.toLowerCase()} (${sanitizeText(inputType, 20)})`;
    }
    return el.tagName.toLowerCase();
  }

  const text = el.textContent || "";
  const cleaned = sanitizeText(text, MAX_LABEL_LEN);
  if (cleaned) return cleaned;

  const alt = el.getAttribute("alt");
  if (alt && alt.trim()) return sanitizeText(alt, MAX_LABEL_LEN);

  return el.tagName.toLowerCase();
}

function inspectElementAtPoint(
  el: Element,
  clientX: number,
  clientY: number
): { target: PinTarget; hover: HoverPreview } {
  const rect = el.getBoundingClientRect();
  const area = rect.width * rect.height;
  const interactiveAncestor = el.closest(INTERACTIVE_SELECTOR);
  const directTextLen = getDirectTextLength(el);

  const isEmptySpace =
    STRUCTURAL_TAGS.has(el.tagName) &&
    area > EMPTY_SPACE_MIN_AREA &&
    directTextLen < EMPTY_SPACE_MAX_DIRECT_TEXT &&
    !interactiveAncestor &&
    !hasInteractiveChildAtPoint(el, clientX, clientY);

  if (isEmptySpace) {
    const featureNode = el.closest("[data-feedback-id],[data-feature]");
    const featureKey =
      featureNode?.getAttribute("data-feedback-id") ||
      featureNode?.getAttribute("data-feature") ||
      null;
    return {
      target: {
        targetKind: "empty_space",
        elementLabel: `Empty space in <${el.tagName.toLowerCase()}>`,
        elementSelector: buildElementSelector(el),
        elementTag: el.tagName.toLowerCase(),
        featureKey,
        bbox: {
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        },
        point: {
          x: Math.round(clientX),
          y: Math.round(clientY),
        },
      },
      hover: {
        targetKind: "empty_space",
        label: "Empty space · Click to mark Missing / Needed",
        rect: {
          left: Math.max(0, rect.left),
          top: Math.max(0, rect.top),
          width: Math.min(window.innerWidth, rect.width),
          height: Math.min(window.innerHeight, rect.height),
        },
      },
    };
  }

  const chosen = interactiveAncestor ?? el;
  const chosenRect = chosen.getBoundingClientRect();
  const label = getSafeElementLabel(chosen);
  const tag = chosen.tagName.toLowerCase();
  const featureNode = chosen.closest("[data-feedback-id],[data-feature]");
  const featureKey =
    featureNode?.getAttribute("data-feedback-id") ||
    featureNode?.getAttribute("data-feature") ||
    null;

  return {
    target: {
      targetKind: "element",
      elementLabel: label,
      elementSelector: buildElementSelector(chosen),
      elementTag: tag,
      featureKey,
      bbox: {
        x: Math.round(chosenRect.left),
        y: Math.round(chosenRect.top),
        width: Math.round(chosenRect.width),
        height: Math.round(chosenRect.height),
      },
      point: {
        x: Math.round(clientX),
        y: Math.round(clientY),
      },
    },
    hover: {
      targetKind: "element",
      label: `${label} · ${tag}`,
      rect: {
        left: Math.max(0, chosenRect.left),
        top: Math.max(0, chosenRect.top),
        width: Math.min(window.innerWidth, chosenRect.width),
        height: Math.min(window.innerHeight, chosenRect.height),
      },
    },
  };
}

function getViewportPayload(): string {
  return JSON.stringify({
    width: window.innerWidth,
    height: window.innerHeight,
    dpr: Number((window.devicePixelRatio || 1).toFixed(2)),
  });
}

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function findTopmostOpenModalDialog(): HTMLDialogElement | null {
  if (typeof document === "undefined") return null;
  const dialogs = Array.from(document.querySelectorAll("dialog[open]"));
  const modals = dialogs.filter((node): node is HTMLDialogElement => {
    if (!(node instanceof HTMLDialogElement)) return false;
    try {
      return node.matches(":modal");
    } catch {
      return node.open;
    }
  });
  return modals.length > 0 ? modals[modals.length - 1] : null;
}

function getDialogHeadingLabel(dialog: HTMLDialogElement): string {
  const labelledBy = dialog.getAttribute("aria-labelledby");
  if (labelledBy) {
    const heading = document.getElementById(labelledBy);
    if (heading?.textContent) {
      return sanitizeText(heading.textContent, 50);
    }
  }
  const ariaLabel = dialog.getAttribute("aria-label");
  if (ariaLabel) return sanitizeText(ariaLabel, 50);
  const firstHeading = dialog.querySelector("h1,h2,h3");
  if (firstHeading?.textContent) {
    return sanitizeText(firstHeading.textContent, 50);
  }
  return "modal dialog";
}

function loadGlitchStorage(): GlitchRecordingStorage | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(GLITCH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GlitchRecordingStorage>;
    if (!parsed || !Array.isArray(parsed.steps)) return null;
    return {
      active: Boolean(parsed.active),
      startedAtMs:
        typeof parsed.startedAtMs === "number" ? parsed.startedAtMs : Date.now(),
      steps: parsed.steps.slice(-MAX_GLITCH_STEPS),
      anomalyCount:
        typeof parsed.anomalyCount === "number" ? parsed.anomalyCount : 0,
      primarySelector:
        typeof parsed.primarySelector === "string"
          ? parsed.primarySelector
          : null,
    };
  } catch {
    return null;
  }
}

function saveGlitchStorage(state: GlitchRecordingStorage | null): void {
  if (typeof window === "undefined") return;
  try {
    if (!state) {
      window.sessionStorage.removeItem(GLITCH_STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(GLITCH_STORAGE_KEY, JSON.stringify(state));
    }
  } catch {
    // Ignore private-mode / quota errors.
  }
}

function buildComboSummaryFromSteps(steps: FeedbackInteractionEvent[]): string {
  const actions = steps
    .filter(
      (s) => s.type === "click" || s.type === "state" || s.type === "route"
    )
    .slice(-5)
    .map((s) => s.label);
  return actions.length > 0 ? actions.join(" -> ") : "";
}

function buildAutoConsequenceSummary(steps: FeedbackInteractionEvent[]): string {
  const anomalies = steps.filter(
    (s) => s.type === "glitch" || s.type === "error" || s.type === "api_error"
  );
  if (anomalies.length === 0) return "";
  return anomalies
    .slice(-3)
    .map((s) => s.label)
    .join("; ");
}

interface DraggableSurfaceProps {
  accessibleName: string;
  defaultClassName: string;
  initialAnchor?: { left: number; top: number } | null;
  className: string;
  dragEverywhere?: boolean;
  role?: string;
  ariaLive?: "polite" | "off";
  ariaModal?: boolean;
  ariaLabelledBy?: string;
  children: ReactNode;
}

function DraggableSurface({
  accessibleName,
  defaultClassName,
  initialAnchor,
  className,
  dragEverywhere = false,
  role,
  ariaLive,
  ariaModal,
  ariaLabelledBy,
  children,
}: DraggableSurfaceProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const dragOriginRef = useRef<{ offsetX: number; offsetY: number } | null>(
    null
  );
  const announceTimerRef = useRef<number | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [announcement, setAnnouncement] = useState("");

  const clampPosition = useCallback((rawLeft: number, rawTop: number) => {
    const el = boxRef.current;
    const width = el ? el.offsetWidth : 280;
    const height = el ? el.offsetHeight : 44;
    const margin = 8;
    const maxLeft = Math.max(margin, window.innerWidth - width - margin);
    const maxTop = Math.max(margin, window.innerHeight - height - margin);
    return {
      left: Math.round(Math.max(margin, Math.min(rawLeft, maxLeft))),
      top: Math.round(Math.max(margin, Math.min(rawTop, maxTop))),
    };
  }, []);

  const announceMove = useCallback(
    (msg: string) => {
      setAnnouncement(`${accessibleName} ${msg}`);
      if (announceTimerRef.current !== null) {
        window.clearTimeout(announceTimerRef.current);
      }
      announceTimerRef.current = window.setTimeout(() => {
        setAnnouncement("");
        announceTimerRef.current = null;
      }, 1000);
    },
    [accessibleName]
  );

  useEffect(() => {
    if (pos === null || typeof window === "undefined") return;
    const onResize = () => {
      setPos((prev) => (prev ? clampPosition(prev.left, prev.top) : prev));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [pos, clampPosition]);

  useEffect(() => {
    return () => {
      if (announceTimerRef.current !== null) {
        window.clearTimeout(announceTimerRef.current);
      }
    };
  }, []);

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const targetEl = e.target as Element | null;
    const interactive = targetEl?.closest("button, input, select, textarea, a");
    if (interactive && !interactive.hasAttribute("data-drag-handle")) {
      return;
    }
    if (
      !dragEverywhere &&
      !targetEl?.closest("[data-drag-zone='true'], [data-drag-handle='true']")
    ) {
      return;
    }
    const el = boxRef.current;
    if (!el) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = el.getBoundingClientRect();
    dragOriginRef.current = {
      offsetX: e.clientX - rect.left,
      offsetY: e.clientY - rect.top,
    };
    setDragging(true);
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture is unsupported
    }
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current;
    const el = boxRef.current;
    if (!origin || !el) return;
    if (
      typeof el.hasPointerCapture === "function" &&
      !el.hasPointerCapture(e.pointerId)
    ) {
      return;
    }
    setPos(
      clampPosition(e.clientX - origin.offsetX, e.clientY - origin.offsetY)
    );
  };

  const endDrag = () => {
    if (dragOriginRef.current) {
      dragOriginRef.current = null;
      setDragging(false);
    }
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const targetEl = e.target as Element | null;
    if (!targetEl?.closest("[data-drag-handle='true']")) return;
    const step = 16;
    let dx = 0;
    let dy = 0;
    let dirLabel = "";
    if (e.key === "ArrowLeft") {
      dx = -step;
      dirLabel = "moved left";
    } else if (e.key === "ArrowRight") {
      dx = step;
      dirLabel = "moved right";
    } else if (e.key === "ArrowUp") {
      dy = -step;
      dirLabel = "moved up";
    } else if (e.key === "ArrowDown") {
      dy = step;
      dirLabel = "moved down";
    } else {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const el = boxRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setPos(clampPosition(rect.left + dx, rect.top + dy));
    announceMove(dirLabel);
  };

  const resolvedAnchor = pos ?? initialAnchor ?? null;
  const cursorStyle = dragEverywhere
    ? dragging
      ? "grabbing"
      : "grab"
    : undefined;

  return (
    <div
      ref={boxRef}
      role={role}
      aria-live={ariaLive}
      aria-modal={ariaModal}
      aria-labelledby={ariaLabelledBy}
      data-drag-handle={dragEverywhere ? "true" : undefined}
      data-dragging={dragging ? "true" : "false"}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      onKeyDown={handleKeyDown}
      style={
        resolvedAnchor
          ? {
              left: `${resolvedAnchor.left}px`,
              top: `${resolvedAnchor.top}px`,
              ...(dragEverywhere
                ? {
                    touchAction: "none",
                    WebkitUserSelect: "none",
                    userSelect: "none",
                    cursor: cursorStyle,
                  }
                : {}),
            }
          : dragEverywhere
          ? {
              touchAction: "none",
              WebkitUserSelect: "none",
              userSelect: "none",
              cursor: cursorStyle,
            }
          : undefined
      }
      className={`${className} ${resolvedAnchor ? "" : defaultClassName}`}
    >
      <div className="sr-only" aria-live="polite">
        {announcement}
      </div>
      {children}
    </div>
  );
}

export function FeedbackWidget() {
  const pathname = usePathname();
  const suppressed = isSuppressedPath(pathname);
  const noteInputId = useId();
  const headingId = useId();
  const glitchComboInputId = useId();
  const glitchConsequenceInputId = useId();
  const glitchHeadingId = useId();

  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const portalHostRef = useRef<HTMLDivElement | null>(null);

  const [glitchActive, setGlitchActive] = useState(false);
  const [glitchSteps, setGlitchSteps] = useState<FeedbackInteractionEvent[]>(
    []
  );
  const [glitchAnomalyCount, setGlitchAnomalyCount] = useState(0);
  const [glitchDurationSec, setGlitchDurationSec] = useState(0);
  const [glitchComboText, setGlitchComboText] = useState("");
  const [glitchConsequenceText, setGlitchConsequenceText] = useState("");
  const [glitchMark, setGlitchMark] = useState<FeedbackMark>("confusing");
  const [glitchSeverity, setGlitchSeverity] =
    useState<FeedbackSeverity>("high");
  const [glitchTimelineExpanded, setGlitchTimelineExpanded] = useState(false);

  const glitchStateRef = useRef<GlitchRecordingStorage | null>(null);
  const lastBlurAtMsRef = useRef<number>(0);

  const [authState, setAuthState] = useState<"checking" | "ready" | "hidden">(
    "checking"
  );
  const [isOwner, setIsOwner] = useState(false);
  const [ownerLabel, setOwnerLabel] = useState("Bhavya Choudhary");
  const [openErrorCount, setOpenErrorCount] = useState(0);
  const [counts, setCounts] = useState<FeedbackCounts>({
    total: 0,
    clear: 0,
    confusing: 0,
    missing_needed: 0,
    unwanted: 0,
    open: 0,
  });
  const [myItems, setMyItems] = useState<FeedbackItemRecord[]>([]);
  const [loadingMine, setLoadingMine] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const [panel, setPanel] = useState<WidgetPanel>("closed");
  const [inspecting, setInspecting] = useState(false);
  const [hoverPreview, setHoverPreview] = useState<HoverPreview | null>(null);
  const [pinnedTarget, setPinnedTarget] = useState<PinTarget | null>(null);
  const [popoverAnchor, setPopoverAnchor] = useState<{
    left: number;
    top: number;
  } | null>(null);

  const [selectedMark, setSelectedMark] = useState<FeedbackMark | null>(null);
  const [severity, setSeverity] = useState<FeedbackSeverity>("medium");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [eventsExpanded, setEventsExpanded] = useState(false);
  const [recentEventsPreview, setRecentEventsPreview] = useState<
    FeedbackInteractionEvent[]
  >([]);

  const [syncingSession, setSyncingSession] = useState(false);
  const [sessionSyncNotice, setSessionSyncNotice] = useState<string | null>(
    null
  );
  const [toast, setToast] = useState<string | null>(null);
  const [eventCount, setEventCount] = useState(0);

  const eventsRef = useRef<FeedbackInteractionEvent[]>([]);
  const sessionIdRef = useRef<string>("");
  const lastPathRef = useRef<string>("");
  const pathRef = useRef<string>(pathname || "/");
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    pathRef.current = pathname || "/";
  }, [pathname]);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 3600);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const appendGlitchStep = useCallback(
    (
      step: Omit<FeedbackInteractionEvent, "ts" | "route"> & {
        route?: string;
      },
      options?: { isAnomaly?: boolean; selector?: string | null }
    ) => {
      const current = glitchStateRef.current;
      if (!current || !current.active) return;

      const offsetMs = Math.max(0, Date.now() - current.startedAtMs);
      const offsetLabel = `+${(offsetMs / 1000).toFixed(1)}s`;
      const nextStep: FeedbackInteractionEvent = {
        type: step.type,
        label: sanitizeText(step.label, 120),
        route: sanitizeRouteOrPath(step.route ?? pathRef.current),
        ts: new Date().toISOString(),
        meta: {
          ...(step.meta ?? {}),
          offset: offsetLabel,
        },
      };

      const nextSteps = [...current.steps, nextStep].slice(-MAX_GLITCH_STEPS);
      const nextAnomalies = current.anomalyCount + (options?.isAnomaly ? 1 : 0);
      const nextSelector = current.primarySelector || options?.selector || null;

      const updated: GlitchRecordingStorage = {
        active: true,
        startedAtMs: current.startedAtMs,
        steps: nextSteps,
        anomalyCount: nextAnomalies,
        primarySelector: nextSelector,
      };
      glitchStateRef.current = updated;
      saveGlitchStorage(updated);
      setGlitchSteps(nextSteps);
      setGlitchAnomalyCount(nextAnomalies);
    },
    []
  );

  const recordEvent = useCallback(
    (
      event: Omit<FeedbackInteractionEvent, "ts" | "route"> & {
        route?: string;
      }
    ) => {
      const nextEvent: FeedbackInteractionEvent = {
        type: event.type,
        label: sanitizeText(event.label, 80),
        route: sanitizeRouteOrPath(event.route ?? pathRef.current),
        ts: new Date().toISOString(),
        ...(event.meta ? { meta: event.meta } : {}),
      };
      const next = [...eventsRef.current, nextEvent].slice(-MAX_EVENTS);
      eventsRef.current = next;
      setEventCount(next.length);

      if (
        glitchStateRef.current?.active &&
        (event.type === "route" ||
          event.type === "error" ||
          event.type === "api_error")
      ) {
        appendGlitchStep(event, {
          isAnomaly: event.type === "error" || event.type === "api_error",
        });
      }
    },
    [appendGlitchStep]
  );

  // Initialize session ID & any active glitch recording lazily on client.
  useEffect(() => {
    if (typeof window === "undefined") return;
    sessionIdRef.current = getOrCreateSessionId();
    const saved = loadGlitchStorage();
    if (saved && saved.active) {
      glitchStateRef.current = saved;
      void Promise.resolve().then(() => {
        setGlitchActive(true);
        setGlitchSteps(saved.steps);
        setGlitchAnomalyCount(saved.anomalyCount);
        setGlitchDurationSec(0);
      });
    }
  }, []);

  // Track topmost open <dialog> modal so Feedback stays inside the active non-inert layer.
  useEffect(() => {
    if (suppressed || authState !== "ready" || typeof document === "undefined") {
      return;
    }

    const syncPortalHost = () => {
      const modal = findTopmostOpenModalDialog();
      if (modal) {
        let host = portalHostRef.current;
        if (!host) {
          host = document.createElement("div");
          host.setAttribute("data-feedback-portal-host", "true");
          host.setAttribute("data-feedback-ignore", "true");
          portalHostRef.current = host;
        }
        if (host.parentElement !== modal) {
          modal.appendChild(host);
        }
        setPortalTarget((prev) => (prev === host ? prev : host));
      } else {
        if (portalHostRef.current?.parentElement) {
          portalHostRef.current.remove();
        }
        setPortalTarget((prev) => (prev === null ? prev : null));
      }
    };

    syncPortalHost();

    const observer = new MutationObserver(() => {
      syncPortalHost();
    });
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["open"],
    });

    return () => {
      observer.disconnect();
      if (portalHostRef.current?.parentElement) {
        portalHostRef.current.remove();
      }
    };
  }, [suppressed, authState]);

  // Promote Feedback overlay into the browser Top Layer above modals and sticky chrome.
  useLayoutEffect(() => {
    if (suppressed || authState !== "ready") return;
    const el = overlayRef.current;
    if (!el || typeof el.showPopover !== "function") return;

    el.setAttribute("popover", "manual");

    const ensureTopLayer = () => {
      try {
        if (el.matches(":popover-open")) {
          el.hidePopover();
        }
        el.showPopover();
      } catch {
        // Ignore transient DOM detachment races.
      }
    };

    ensureTopLayer();

    const onToggle = (e: Event) => {
      const toggleEvt = e as ToggleEvent;
      if (toggleEvt.newState === "closed" && el.isConnected) {
        window.requestAnimationFrame(() => {
          try {
            if (el.isConnected && !el.matches(":popover-open")) {
              el.showPopover();
            }
          } catch {
            // Ignore
          }
        });
      }
    };
    el.addEventListener("toggle", onToggle);

    return () => {
      el.removeEventListener("toggle", onToggle);
    };
  }, [portalTarget, suppressed, authState]);

  // Load caller feedback metadata & detect 401/owner status.
  const refreshMetadata = useCallback(
    async (withLoading = false) => {
      if (suppressed) return;
      if (withLoading) setLoadingMine(true);
      try {
        const res = await fetch("/api/feedback?scope=mine", {
          cache: "no-store",
        });
        if (res.status === 401) {
          setAuthState("hidden");
          setPanel("closed");
          setInspecting(false);
          return;
        }
        if (!res.ok) {
          // Do not crash or spam errors if backend isn't ready yet.
          setAuthState((prev) => (prev === "checking" ? "hidden" : prev));
          return;
        }
        const data = (await res.json()) as {
          items?: FeedbackItemRecord[];
          isOwner?: boolean;
          ownerLabel?: string;
          counts?: FeedbackCounts;
          openErrorCount?: number;
        };
        setIsOwner(Boolean(data.isOwner));
        if (data.ownerLabel) setOwnerLabel(data.ownerLabel);
        if (data.counts) setCounts(data.counts);
        if (typeof data.openErrorCount === "number") {
          setOpenErrorCount(data.openErrorCount);
        }
        if (Array.isArray(data.items)) setMyItems(data.items);
        setAuthState("ready");
      } catch {
        setAuthState((prev) => (prev === "checking" ? "hidden" : prev));
      } finally {
        if (withLoading) setLoadingMine(false);
      }
    },
    [suppressed]
  );

  useEffect(() => {
    if (suppressed) return;
    let active = true;
    void (async () => {
      await Promise.resolve();
      if (!active) return;
      await refreshMetadata(false);
    })();
    return () => {
      active = false;
    };
  }, [suppressed, pathname, refreshMetadata]);

  // Record route changes cleanly in ring buffer.
  useEffect(() => {
    if (suppressed || !pathname) return;
    if (lastPathRef.current !== pathname) {
      lastPathRef.current = pathname;
      recordEvent({
        type: "route",
        label: `Visited ${sanitizeRouteOrPath(pathname)}`,
        route: pathname,
      });
    }
  }, [pathname, suppressed, recordEvent]);

  // Lightweight sanitized client-side telemetry listeners (clicks, errors, non-OK fetch).
  useEffect(() => {
    if (suppressed || authState !== "ready" || typeof window === "undefined") {
      return;
    }

    const onClick = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (!target || typeof target.closest !== "function") return;
      if (target.closest("[data-feedback-ignore='true']")) return;

      const interactive = target.closest(INTERACTIVE_SELECTOR);
      if (!interactive) return;
      if (SENSITIVE_TAG_NAMES.has(interactive.tagName)) return;

      const label = getSafeElementLabel(interactive);
      recordEvent({
        type: "click",
        label: `Clicked ${interactive.tagName.toLowerCase()}: ${label}`,
        meta: {
          tag: interactive.tagName.toLowerCase(),
        },
      });
    };

    const originalFetch = window.fetch.bind(window);
    let pageUnloading = false;
    const onPageHide = () => {
      pageUnloading = true;
    };
    const onPageShow = () => {
      pageUnloading = false;
    };

    const estimateBodyBytes = (body: BodyInit | null | undefined): number | null => {
      if (body == null) return null;
      if (typeof body === "string") {
        return new TextEncoder().encode(body).byteLength;
      }
      if (typeof Blob !== "undefined" && body instanceof Blob) {
        return body.size;
      }
      if (body instanceof ArrayBuffer) {
        return body.byteLength;
      }
      if (ArrayBuffer.isView(body)) {
        return body.byteLength;
      }
      if (body instanceof URLSearchParams) {
        return new TextEncoder().encode(body.toString()).byteLength;
      }
      return null;
    };

    const postAutoError = (payload: ReportClientErrorPayload) => {
      try {
        const msg = sanitizeText(payload.message || "", 900);
        if (!msg) return;
        const sig = `${payload.source}|${payload.statusCode ?? ""}|${
          payload.endpoint ?? ""
        }|${msg.slice(0, 140)}`;
        if (shouldSkipClientErrorDuplicate(sig)) return;

        const structuredEvents = eventsRef.current.slice(-6).map((ev) => ({
          type: ev.type,
          label: sanitizeText(ev.label, 120),
          route: sanitizeRouteOrPath(ev.route),
          ts: ev.ts,
          ...(ev.meta ? { meta: ev.meta } : {}),
        }));

        void originalFetch("/api/errors", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          keepalive: true,
          body: JSON.stringify({
            source: payload.source,
            statusCode: payload.statusCode ?? null,
            httpMethod: payload.httpMethod ?? null,
            endpoint: payload.endpoint ?? null,
            route: sanitizeRouteOrPath(payload.route ?? pathRef.current),
            feature: payload.feature ?? null,
            message: msg,
            detail: {
              ...(payload.detail ?? {}),
              recentEvents: structuredEvents,
            },
          }),
        }).catch(() => undefined);
      } catch {
        // Never disrupt UX when error telemetry fails.
      }
    };

    const onError = (e: ErrorEvent) => {
      const msg = e.message ? sanitizeText(e.message, 80) : "Runtime error";
      recordEvent({
        type: "error",
        label: `Error: ${msg}`,
      });
      postAutoError({
        source: "runtime_error",
        message: e.message || "Unhandled client runtime error",
        detail: {
          filename: e.filename ? sanitizeRouteOrPath(e.filename) : undefined,
          lineno: e.lineno,
          colno: e.colno,
        },
      });
    };

    const onUnhandledRejection = (e: PromiseRejectionEvent) => {
      const reason = e.reason;
      const raw =
        reason instanceof Error
          ? reason.message
          : typeof reason === "string"
          ? reason
          : "Unhandled rejection";
      recordEvent({
        type: "error",
        label: `Rejection: ${sanitizeText(raw, 80)}`,
      });
      postAutoError({
        source: "unhandled_rejection",
        message: raw,
      });
    };

    const onCustomErrorReport = (e: Event) => {
      const detail = (e as CustomEvent<ReportClientErrorPayload>).detail;
      if (detail && typeof detail.message === "string") {
        postAutoError(detail);
      }
    };

    const wrappedFetch: typeof window.fetch = async (input, init) => {
      const rawUrl =
        typeof input === "string"
          ? input
          : input instanceof URL
          ? input.href
          : input.url;
      const method = (
        init?.method ||
        (input instanceof Request ? input.method : "GET")
      ).toUpperCase();

      let res: Response;
      const startedAt =
        typeof performance !== "undefined" ? performance.now() : Date.now();
      try {
        res = await originalFetch(input, init);
      } catch (networkErr) {
        try {
          const parsedPath = sanitizeRouteOrPath(rawUrl);
          const errorName =
            networkErr instanceof Error ? networkErr.name : typeof networkErr;
          const isAborted =
            errorName === "AbortError" || init?.signal?.aborted === true;
          if (
            !isAborted &&
            !pageUnloading &&
            !parsedPath.startsWith("/api/errors")
          ) {
            const endedAt =
              typeof performance !== "undefined"
                ? performance.now()
                : Date.now();
            const durationMs = Math.max(0, Math.round(endedAt - startedAt));
            const online =
              typeof navigator !== "undefined" ? navigator.onLine : null;
            const payloadBytes = estimateBodyBytes(init?.body);
            const errMsg =
              networkErr instanceof Error
                ? networkErr.message
                : "Network request failed";
            recordEvent({
              type: "api_error",
              label: `${method} ${parsedPath} -> network error`,
              meta: { method, path: parsedPath },
            });
            postAutoError({
              source: "api_error",
              httpMethod: method,
              endpoint: parsedPath,
              message: `${method} ${parsedPath} failed: ${errMsg}`,
              detail: {
                errorName,
                durationMs,
                ...(online !== null ? { online } : {}),
                ...(payloadBytes !== null ? { payloadBytes } : {}),
              },
            });
          }
        } catch {
          // Ignore
        }
        throw networkErr;
      }

      try {
        const parsedPath = sanitizeRouteOrPath(rawUrl);
        if (
          !res.ok &&
          !parsedPath.startsWith("/api/errors") &&
          !parsedPath.startsWith("/api/feedback")
        ) {
          recordEvent({
            type: "api_error",
            label: `${method} ${parsedPath} -> ${res.status}`,
            meta: {
              method,
              path: parsedPath,
              status: res.status,
            },
          });

          const cloned = res.clone();
          void cloned
            .text()
            .then((bodyText) => {
              let extracted = "";
              const trimmed = bodyText.trim();
              if (trimmed.startsWith("{")) {
                try {
                  const json = JSON.parse(trimmed) as {
                    error?: unknown;
                    message?: unknown;
                  };
                  if (typeof json.error === "string") extracted = json.error;
                  else if (typeof json.message === "string")
                    extracted = json.message;
                } catch {
                  // Ignore JSON parse errors
                }
              }
              const summary =
                extracted ||
                sanitizeText(trimmed, 300) ||
                `HTTP ${res.status} from ${method} ${parsedPath}`;
              postAutoError({
                source: "api_error",
                statusCode: res.status,
                httpMethod: method,
                endpoint: parsedPath,
                message: summary,
              });
            })
            .catch(() => {
              postAutoError({
                source: "api_error",
                statusCode: res.status,
                httpMethod: method,
                endpoint: parsedPath,
                message: `HTTP ${res.status} from ${method} ${parsedPath}`,
              });
            });
        } else if (
          res.ok &&
          parsedPath.startsWith("/api/") &&
          !parsedPath.startsWith("/api/errors") &&
          (res.headers.get("content-type") || "")
            .toLowerCase()
            .includes("application/json")
        ) {
          const cloned = res.clone();
          void cloned
            .json()
            .then((payload: unknown) => {
              if (!payload || typeof payload !== "object") return;
              const obj = payload as Record<string, unknown>;
              const resObj =
                obj.result && typeof obj.result === "object"
                  ? (obj.result as Record<string, unknown>)
                  : obj;
              const warnings = Array.isArray(resObj.warnings)
                ? resObj.warnings.filter(
                    (w): w is string => typeof w === "string" && w.length > 0
                  )
                : [];
              const fallbackWarn = warnings.find((w) =>
                /fallback|unavailable|503|429|rate.?limit|failed/i.test(w)
              );
              if (fallbackWarn) {
                const codeMatch = fallbackWarn.match(/\b(429|503|502|500)\b/);
                postAutoError({
                  source: "ai_fallback",
                  statusCode: codeMatch ? Number(codeMatch[1]) : null,
                  httpMethod: method,
                  endpoint: parsedPath,
                  message: fallbackWarn,
                  detail: { warnings: warnings.slice(0, 5) },
                });
                return;
              }
              const bundle =
                obj.bundle && typeof obj.bundle === "object"
                  ? (obj.bundle as Record<string, unknown>)
                  : null;
              if (
                bundle &&
                bundle.portalStatus === "offline" &&
                typeof bundle.portalError === "string" &&
                bundle.portalError
              ) {
                postAutoError({
                  source: "ai_fallback",
                  httpMethod: method,
                  endpoint: parsedPath,
                  feature: "exam_scout",
                  message: bundle.portalError,
                });
              }
            })
            .catch(() => undefined);
        }
      } catch {
        // Never interfere with app fetches.
      }
      return res;
    };

    document.addEventListener("click", onClick, true);
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onUnhandledRejection);
    window.addEventListener("study-studio:report-error", onCustomErrorReport);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    window.fetch = wrappedFetch;

    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onUnhandledRejection);
      window.removeEventListener(
        "study-studio:report-error",
        onCustomErrorReport
      );
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("beforeunload", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      if (window.fetch === wrappedFetch) {
        window.fetch = originalFetch;
      }
    };
  }, [suppressed, authState, recordEvent]);

  const computePopoverAnchor = useCallback((x: number, y: number) => {
    const width = 368;
    const height = 430;
    const margin = 16;
    const maxLeft = Math.max(margin, window.innerWidth - width - margin);
    const maxTop = Math.max(margin, window.innerHeight - height - margin);
    const preferredLeft = x + 16 > maxLeft ? x - width - 16 : x + 16;
    const preferredTop = y - 24;
    return {
      left: Math.min(Math.max(margin, preferredLeft), maxLeft),
      top: Math.min(Math.max(margin, preferredTop), maxTop),
    };
  }, []);

  const resetComposer = useCallback(() => {
    setPinnedTarget(null);
    setHoverPreview(null);
    setPopoverAnchor(null);
    setSelectedMark(null);
    setSeverity("medium");
    setNote("");
    setSubmitError(null);
    setEventsExpanded(false);
  }, []);

  const openSessionComposer = useCallback(() => {
    setInspecting(false);
    setHoverPreview(null);
    setPinnedTarget({
      targetKind: "session",
      elementLabel: null,
      elementSelector: null,
      elementTag: null,
      featureKey: null,
      bbox: null,
      point: null,
    });
    setPopoverAnchor(null);
    setSelectedMark(null);
    setSeverity("medium");
    setNote("");
    setSubmitError(null);
    setEventsExpanded(false);
    setPanel("composer");
  }, []);

  const resetGlitchDraft = useCallback(() => {
    glitchStateRef.current = null;
    saveGlitchStorage(null);
    setGlitchActive(false);
    setGlitchSteps([]);
    setGlitchAnomalyCount(0);
    setGlitchDurationSec(0);
    setGlitchComboText("");
    setGlitchConsequenceText("");
    setGlitchMark("confusing");
    setGlitchSeverity("high");
    setGlitchTimelineExpanded(false);
    setSubmitError(null);
  }, []);

  const checkOpenDialogAnomalies = useCallback(() => {
    if (typeof document === "undefined" || !glitchStateRef.current?.active) {
      return;
    }
    const openDialogs = Array.from(document.querySelectorAll("dialog[open]"));
    for (const node of openDialogs) {
      if (!(node instanceof HTMLDialogElement)) continue;
      const heading = getDialogHeadingLabel(node);
      const rect = node.getBoundingClientRect();
      if (node.scrollTop > 2) {
        appendGlitchStep(
          {
            type: "glitch",
            label: `Anomaly: "${heading}" scrolled internally (scrollTop=${Math.round(
              node.scrollTop
            )}px)`,
          },
          { isAnomaly: true }
        );
      } else if (rect.top < -2) {
        appendGlitchStep(
          {
            type: "glitch",
            label: `Anomaly: "${heading}" header clipped above viewport (top=${Math.round(
              rect.top
            )}px)`,
          },
          { isAnomaly: true }
        );
      }
    }
  }, [appendGlitchStep]);

  const startGlitchRecording = useCallback(() => {
    setInspecting(false);
    setHoverPreview(null);
    resetComposer();
    setGlitchComboText("");
    setGlitchConsequenceText("");
    setGlitchMark("confusing");
    setGlitchSeverity("high");
    setGlitchTimelineExpanded(false);
    setSubmitError(null);
    setPanel("closed");

    const nowMs = Date.now();
    const openDialogCount =
      typeof document !== "undefined"
        ? document.querySelectorAll("dialog[open]").length
        : 0;
    const initStep: FeedbackInteractionEvent = {
      type: "state",
      label: `Started glitch recording on ${sanitizeRouteOrPath(
        pathRef.current
      )}${openDialogCount > 0 ? ` (${openDialogCount} modal open)` : ""}`,
      route: sanitizeRouteOrPath(pathRef.current),
      ts: new Date(nowMs).toISOString(),
      meta: { offset: "+0.0s" },
    };

    const initial: GlitchRecordingStorage = {
      active: true,
      startedAtMs: nowMs,
      steps: [initStep],
      anomalyCount: 0,
      primarySelector: null,
    };
    glitchStateRef.current = initial;
    saveGlitchStorage(initial);
    setGlitchDurationSec(0);
    setGlitchSteps([initStep]);
    setGlitchAnomalyCount(0);
    setGlitchActive(true);
    showToast("Recording glitch — reproduce the combo now");
  }, [resetComposer, showToast]);

  const markGlitchMoment = useCallback(() => {
    if (!glitchStateRef.current?.active) return;
    checkOpenDialogAnomalies();
    appendGlitchStep(
      {
        type: "glitch",
        label: `Tester marked unintended consequence @ ${sanitizeRouteOrPath(
          pathRef.current
        )}`,
      },
      { isAnomaly: true }
    );
    showToast("Marked unintended consequence moment");
  }, [appendGlitchStep, checkOpenDialogAnomalies, showToast]);

  const finishGlitchRecording = useCallback(() => {
    checkOpenDialogAnomalies();
    const current = glitchStateRef.current;
    const capturedSteps = current?.steps ?? [];
    const stopped: GlitchRecordingStorage | null = current
      ? { ...current, active: false }
      : null;
    glitchStateRef.current = stopped;
    saveGlitchStorage(null);
    setGlitchActive(false);
    setGlitchDurationSec(
      current?.startedAtMs
        ? Math.max(1, Math.round((Date.now() - current.startedAtMs) / 1000))
        : 0
    );

    if (!glitchComboText.trim()) {
      setGlitchComboText(buildComboSummaryFromSteps(capturedSteps));
    }
    if (!glitchConsequenceText.trim()) {
      const autoCons = buildAutoConsequenceSummary(capturedSteps);
      if (autoCons) setGlitchConsequenceText(autoCons);
    }
    setSubmitError(null);
    setPanel("glitch_composer");
  }, [checkOpenDialogAnomalies, glitchComboText, glitchConsequenceText]);

  // Capture combination steps & anomalies while Glitch Recorder is active.
  useEffect(() => {
    if (
      !glitchActive ||
      suppressed ||
      authState !== "ready" ||
      typeof window === "undefined"
    ) {
      return;
    }

    let trackedModals = new Map<HTMLDialogElement, string>();
    for (const node of document.querySelectorAll("dialog[open]")) {
      if (node instanceof HTMLDialogElement) {
        trackedModals.set(node, getDialogHeadingLabel(node));
      }
    }

    const onClickCapture = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (!target || typeof target.closest !== "function") return;
      if (target.closest("[data-feedback-ignore='true']")) return;

      const interactive = target.closest(INTERACTIVE_SELECTOR) ?? target;
      const tag = interactive.tagName.toLowerCase();
      const label = getSafeElementLabel(interactive);
      const selector = buildElementSelector(interactive);

      const isFileTrigger =
        (interactive instanceof HTMLInputElement &&
          interactive.type === "file") ||
        (interactive instanceof HTMLLabelElement &&
          Boolean(
            interactive.control instanceof HTMLInputElement &&
              interactive.control.type === "file"
          ));

      appendGlitchStep(
        {
          type: "click",
          label: isFileTrigger
            ? `Clicked file browse (${label})`
            : `Clicked ${tag}: ${label}`,
          meta: { tag },
        },
        { selector }
      );

      window.requestAnimationFrame(() => {
        window.setTimeout(() => {
          checkOpenDialogAnomalies();
        }, 60);
      });
    };

    const onKeyDownCapture = (e: KeyboardEvent) => {
      const hasModifier = e.ctrlKey || e.altKey || e.metaKey;
      const specialKeys = new Set([
        "Escape",
        "Enter",
        "Tab",
        "Backspace",
        "ArrowUp",
        "ArrowDown",
        "ArrowLeft",
        "ArrowRight",
      ]);
      if (!hasModifier && !specialKeys.has(e.key)) return;
      if (e.repeat) return;

      const parts: string[] = [];
      if (e.ctrlKey) parts.push("Ctrl");
      if (e.altKey) parts.push("Alt");
      if (e.shiftKey && e.key !== "Shift") parts.push("Shift");
      if (e.metaKey) parts.push("Meta");
      parts.push(e.key);

      appendGlitchStep({
        type: "state",
        label: `Key combo: ${parts.join("+")}`,
      });
    };

    const onChangeCapture = (e: Event) => {
      const target = e.target as Element | null;
      if (!target || target.closest?.("[data-feedback-ignore='true']")) return;
      if (target instanceof HTMLInputElement) {
        if (target.type === "file") {
          appendGlitchStep({
            type: "state",
            label: "Selected file in OS picker",
          });
        } else if (target.type === "checkbox" || target.type === "radio") {
          appendGlitchStep({
            type: "state",
            label: `Toggled ${target.type}: ${getSafeElementLabel(target)}`,
          });
        }
      } else if (target instanceof HTMLSelectElement) {
        appendGlitchStep({
          type: "state",
          label: `Changed select: ${getSafeElementLabel(target)}`,
        });
      }
      window.requestAnimationFrame(() => checkOpenDialogAnomalies());
    };

    const onScrollCapture = (e: Event) => {
      const target = e.target;
      if (target instanceof HTMLDialogElement && target.open) {
        if (target.scrollTop > 2) {
          const heading = getDialogHeadingLabel(target);
          appendGlitchStep(
            {
              type: "glitch",
              label: `Anomaly: "${heading}" container scrolled (scrollTop=${Math.round(
                target.scrollTop
              )}px)`,
            },
            { isAnomaly: true }
          );
        }
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        lastBlurAtMsRef.current = Date.now();
        appendGlitchStep({
          type: "state",
          label: "Browser tab switched / hidden",
        });
      } else {
        appendGlitchStep({
          type: "state",
          label: "Returned to browser tab",
        });
        window.requestAnimationFrame(() => checkOpenDialogAnomalies());
      }
    };

    const onWindowBlur = () => {
      lastBlurAtMsRef.current = Date.now();
      appendGlitchStep({
        type: "state",
        label: "Window lost focus (tab/OS dialog switch)",
      });
    };

    const onWindowFocus = () => {
      appendGlitchStep({
        type: "state",
        label: "Window regained focus",
      });
      window.requestAnimationFrame(() => checkOpenDialogAnomalies());
    };

    const dialogObserver = new MutationObserver(() => {
      const nextModals = new Map<HTMLDialogElement, string>();
      for (const node of document.querySelectorAll("dialog[open]")) {
        if (node instanceof HTMLDialogElement) {
          nextModals.set(node, getDialogHeadingLabel(node));
        }
      }

      for (const [dlg, title] of nextModals.entries()) {
        if (!trackedModals.has(dlg)) {
          appendGlitchStep({
            type: "state",
            label: `Modal opened: ${title}`,
          });
          window.requestAnimationFrame(() => checkOpenDialogAnomalies());
        }
      }

      for (const [dlg, title] of trackedModals.entries()) {
        if (!nextModals.has(dlg)) {
          const msSinceBlur = Date.now() - lastBlurAtMsRef.current;
          const closedOnBlur = msSinceBlur >= 0 && msSinceBlur <= 800;
          appendGlitchStep(
            {
              type: closedOnBlur ? "glitch" : "state",
              label: closedOnBlur
                ? `Anomaly: Modal "${title}" closed right after focus/tab switch`
                : `Modal closed: ${title}`,
            },
            { isAnomaly: closedOnBlur }
          );
        }
      }

      trackedModals = nextModals;
    });
    dialogObserver.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["open"],
    });

    let layoutShiftObserver: PerformanceObserver | null = null;
    if (typeof PerformanceObserver !== "undefined") {
      try {
        layoutShiftObserver = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            const shift = entry as PerformanceEntry & {
              value?: number;
              hadRecentInput?: boolean;
            };
            if (!shift.hadRecentInput && (shift.value ?? 0) >= 0.08) {
              appendGlitchStep(
                {
                  type: "glitch",
                  label: `Anomaly: Unexpected layout shift (CLS +${(
                    shift.value ?? 0
                  ).toFixed(2)})`,
                },
                { isAnomaly: true }
              );
            }
          }
        });
        layoutShiftObserver.observe({
          type: "layout-shift",
          buffered: false,
        } as PerformanceObserverInit);
      } catch {
        layoutShiftObserver = null;
      }
    }

    window.addEventListener("click", onClickCapture, true);
    window.addEventListener("keydown", onKeyDownCapture, true);
    window.addEventListener("change", onChangeCapture, true);
    document.addEventListener("scroll", onScrollCapture, true);
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("blur", onWindowBlur);
    window.addEventListener("focus", onWindowFocus);

    return () => {
      dialogObserver.disconnect();
      layoutShiftObserver?.disconnect();
      window.removeEventListener("click", onClickCapture, true);
      window.removeEventListener("keydown", onKeyDownCapture, true);
      window.removeEventListener("change", onChangeCapture, true);
      document.removeEventListener("scroll", onScrollCapture, true);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("blur", onWindowBlur);
      window.removeEventListener("focus", onWindowFocus);
    };
  }, [
    glitchActive,
    suppressed,
    authState,
    appendGlitchStep,
    checkOpenDialogAnomalies,
  ]);

  const syncSessionToServer = useCallback(
    async (silent = true): Promise<string | null> => {
      const currentId = sessionIdRef.current || getOrCreateSessionId();
      sessionIdRef.current = currentId;
      if (!silent) {
        setSyncingSession(true);
        setSessionSyncNotice(null);
      }
      try {
        const res = await fetch("/api/feedback/session", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: currentId,
            currentRoute: sanitizeRouteOrPath(pathRef.current),
            userAgent:
              typeof navigator !== "undefined"
                ? navigator.userAgent.slice(0, 200)
                : undefined,
            viewportJson: getViewportPayload(),
            events: eventsRef.current.slice(-MAX_EVENTS),
          }),
        });
        if (!res.ok) {
          if (!silent) setSessionSyncNotice("Sync failed");
          return null;
        }
        const data = (await res.json()) as {
          sessionId?: string;
          eventCount?: number;
        };
        if (data.sessionId) {
          sessionIdRef.current = data.sessionId;
          persistSessionId(data.sessionId);
        }
        if (!silent) {
          setSessionSyncNotice(
            `Synced ${data.eventCount ?? eventsRef.current.length} events`
          );
          window.setTimeout(() => setSessionSyncNotice(null), 2500);
        }
        return data.sessionId ?? currentId;
      } catch {
        if (!silent) setSessionSyncNotice("Sync unavailable");
        return null;
      } finally {
        if (!silent) setSyncingSession(false);
      }
    },
    []
  );

  const handleSubmitGlitch = useCallback(async () => {
    if (submitting) return;
    if (!glitchComboText.trim() && !glitchConsequenceText.trim()) {
      setSubmitError(
        "Describe either the combination you ran or the unintended consequence."
      );
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    try {
      const syncedSessionId = await syncSessionToServer(true);
      const combo =
        glitchComboText.trim() ||
        buildComboSummaryFromSteps(glitchSteps) ||
        "Recorded interaction combination";
      const consequence =
        glitchConsequenceText.trim() ||
        buildAutoConsequenceSummary(glitchSteps) ||
        "Unintended UI/state behavior observed";

      const timelineLines = glitchSteps.map((s, idx) => {
        const offset =
          typeof s.meta?.offset === "string" ? s.meta.offset : `#${idx + 1}`;
        return `${idx + 1}. [${offset}] (${s.type}) ${s.label}`;
      });

      const formattedNote = [
        `Trigger Combination: ${combo}`,
        `Unintended Consequence: ${consequence}`,
        timelineLines.length > 0
          ? `\nCaptured Sequence (${timelineLines.length} steps):\n${timelineLines.join(
              "\n"
            )}`
          : "",
      ]
        .filter(Boolean)
        .join("\n");

      const res = await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          route: sanitizeRouteOrPath(pathRef.current),
          elementMark: glitchMark,
          targetKind: "session",
          elementLabel: sanitizeText(`Glitch: ${consequence}`, 180),
          elementSelector: glitchStateRef.current?.primarySelector ?? undefined,
          featureKey: GLITCH_FEATURE_KEY,
          note: formattedNote,
          severity: glitchSeverity,
          viewportJson: getViewportPayload(),
          sessionId: syncedSessionId ?? (sessionIdRef.current || undefined),
          recentEvents: glitchSteps.slice(-MAX_GLITCH_STEPS),
        }),
      });

      if (res.status === 401) {
        setAuthState("hidden");
        resetGlitchDraft();
        setPanel("closed");
        return;
      }
      if (!res.ok) {
        const errPayload = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        setSubmitError(errPayload?.error || "Could not send glitch report.");
        return;
      }

      const data = (await res.json()) as { ownerLabel?: string };
      if (data.ownerLabel) setOwnerLabel(data.ownerLabel);

      recordEvent({
        type: "glitch",
        label: `Reported glitch: ${sanitizeText(consequence, 60)}`,
      });
      resetGlitchDraft();
      setPanel("closed");
      showToast("Glitch sent to flag");
      void refreshMetadata(false);
    } catch {
      setSubmitError("Network error while sending glitch report.");
    } finally {
      setSubmitting(false);
    }
  }, [
    submitting,
    syncSessionToServer,
    glitchComboText,
    glitchConsequenceText,
    glitchSteps,
    glitchMark,
    glitchSeverity,
    recordEvent,
    resetGlitchDraft,
    showToast,
    refreshMetadata,
  ]);

  const enterInspectMode = useCallback(() => {
    resetComposer();
    setPanel("closed");
    setInspecting(true);
  }, [resetComposer]);

  // Pin / Inspect Mode pointer hover & capture-phase click blocking.
  useEffect(() => {
    if (!inspecting || suppressed) {
      document.body.classList.remove("feedback-inspecting");
      return;
    }

    document.body.classList.add("feedback-inspecting");
    let rafId: number | null = null;
    let lastX = 0;
    let lastY = 0;

    const updateHover = () => {
      rafId = null;
      const el = document.elementFromPoint(lastX, lastY);
      if (!el || el.closest("[data-feedback-ignore='true']")) {
        setHoverPreview(null);
        return;
      }
      const { hover } = inspectElementAtPoint(el, lastX, lastY);
      setHoverPreview(hover);
    };

    const onMouseMove = (e: MouseEvent) => {
      lastX = e.clientX;
      lastY = e.clientY;
      if (rafId === null) {
        rafId = window.requestAnimationFrame(updateHover);
      }
    };

    const onClickCapture = (e: MouseEvent) => {
      const targetEl = e.target as Element | null;
      if (targetEl?.closest("[data-feedback-ignore='true']")) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();

      const hit = document.elementFromPoint(e.clientX, e.clientY) ?? targetEl;
      if (!hit || hit.closest("[data-feedback-ignore='true']")) return;

      const { target, hover } = inspectElementAtPoint(
        hit,
        e.clientX,
        e.clientY
      );
      setInspecting(false);
      setHoverPreview(hover);
      setPinnedTarget(target);
      setPopoverAnchor(computePopoverAnchor(e.clientX, e.clientY));
      setSelectedMark(
        target.targetKind === "empty_space" ? "missing_needed" : null
      );
      setSeverity("medium");
      setNote("");
      setSubmitError(null);
      setEventsExpanded(false);
      setPanel("composer");
    };

    const onSubmitCapture = (e: Event) => {
      const targetEl = e.target as Element | null;
      if (targetEl?.closest("[data-feedback-ignore='true']")) return;
      e.preventDefault();
      e.stopPropagation();
    };

    document.addEventListener("mousemove", onMouseMove, true);
    window.addEventListener("click", onClickCapture, true);
    window.addEventListener("submit", onSubmitCapture, true);

    return () => {
      document.body.classList.remove("feedback-inspecting");
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      document.removeEventListener("mousemove", onMouseMove, true);
      window.removeEventListener("click", onClickCapture, true);
      window.removeEventListener("submit", onSubmitCapture, true);
    };
  }, [inspecting, suppressed, computePopoverAnchor]);

  // Global Esc shortcut for Pin Mode and popovers (capture phase so underlying <dialog> stays open).
  useEffect(() => {
    if (!inspecting && panel === "closed") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (panel === "composer") {
        resetComposer();
        setPanel("closed");
      } else if (panel === "glitch_composer") {
        setPanel("closed");
      } else if (inspecting) {
        setInspecting(false);
        setHoverPreview(null);
      } else if (panel !== "closed") {
        setPanel("closed");
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [inspecting, panel, resetComposer]);

  const handleSubmit = useCallback(async () => {
    if (!pinnedTarget || !selectedMark || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const syncedSessionId = await syncSessionToServer(true);
      const res = await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          route: sanitizeRouteOrPath(pathRef.current),
          elementMark: selectedMark,
          targetKind: pinnedTarget.targetKind,
          elementLabel: pinnedTarget.elementLabel ?? undefined,
          elementSelector: pinnedTarget.elementSelector ?? undefined,
          elementTag: pinnedTarget.elementTag ?? undefined,
          featureKey: pinnedTarget.featureKey ?? undefined,
          bboxJson: pinnedTarget.bbox
            ? JSON.stringify(pinnedTarget.bbox)
            : undefined,
          pointJson: pinnedTarget.point
            ? JSON.stringify(pinnedTarget.point)
            : undefined,
          note: note.trim() || undefined,
          severity,
          viewportJson: getViewportPayload(),
          sessionId: syncedSessionId ?? (sessionIdRef.current || undefined),
          recentEvents: eventsRef.current.slice(-MAX_EVENTS),
        }),
      });
      if (res.status === 401) {
        setAuthState("hidden");
        resetComposer();
        setPanel("closed");
        return;
      }
      if (!res.ok) {
        const errPayload = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        setSubmitError(errPayload?.error || "Could not send feedback.");
        return;
      }
      const data = (await res.json()) as { ownerLabel?: string };
      if (data.ownerLabel) setOwnerLabel(data.ownerLabel);

      recordEvent({
        type: "mark",
        label: `Marked ${selectedMark} on ${
          pinnedTarget.elementLabel || pinnedTarget.targetKind
        }`,
      });
      resetComposer();
      setPanel("closed");
      showToast("Sent to flag");
      void refreshMetadata(false);
    } catch {
      setSubmitError("Network error while sending feedback.");
    } finally {
      setSubmitting(false);
    }
  }, [
    pinnedTarget,
    selectedMark,
    submitting,
    syncSessionToServer,
    note,
    severity,
    recordEvent,
    resetComposer,
    showToast,
    refreshMetadata,
  ]);

  const handleDeleteMine = useCallback(
    async (id: string) => {
      setDeletingId(id);
      try {
        const res = await fetch(`/api/feedback/${encodeURIComponent(id)}`, {
          method: "DELETE",
        });
        if (res.ok) {
          setMyItems((prev) => prev.filter((item) => item.id !== id));
          showToast("Feedback deleted");
          void refreshMetadata(false);
        }
      } finally {
        setDeletingId(null);
      }
    },
    [refreshMetadata, showToast]
  );

  const openMinePanel = useCallback(
    (e: ReactMouseEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      setPanel("mine");
      void refreshMetadata(true);
    },
    [refreshMetadata]
  );

  if (suppressed || authState !== "ready") {
    return null;
  }

  const overlayUi = (
    <div
      ref={overlayRef}
      data-feedback-ignore="true"
      className="feedback-top-layer-overlay"
    >
      {/* Force crisp crosshair cursor across interactive elements while inspecting */}
      {inspecting && (
        <style>{`
          body.feedback-inspecting,
          body.feedback-inspecting * {
            cursor: crosshair !important;
          }
          body.feedback-inspecting [data-feedback-ignore="true"],
          body.feedback-inspecting [data-feedback-ignore="true"] * {
            cursor: pointer !important;
          }
          body.feedback-inspecting [data-feedback-ignore="true"] [data-drag-handle="true"],
          body.feedback-inspecting [data-feedback-ignore="true"] [data-drag-handle="true"] * {
            cursor: grab !important;
          }
          body.feedback-inspecting [data-feedback-ignore="true"] [data-dragging="true"],
          body.feedback-inspecting [data-feedback-ignore="true"] [data-dragging="true"] * {
            cursor: grabbing !important;
          }
        `}</style>
      )}

      {/* Hover / Pinned highlight overlay */}
      {(inspecting || panel === "composer") && hoverPreview && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-[60]"
        >
          <div
            className={`fixed rounded-md transition-all duration-75 ${
              hoverPreview.targetKind === "empty_space"
                ? "border-2 border-dashed border-sky-600 bg-sky-500/10"
                : "border-2 border-[#9a3412] bg-[#9a3412]/10"
            }`}
            style={{
              left: `${hoverPreview.rect.left}px`,
              top: `${hoverPreview.rect.top}px`,
              width: `${Math.max(4, hoverPreview.rect.width)}px`,
              height: `${Math.max(4, hoverPreview.rect.height)}px`,
            }}
          >
            <span
              className={`absolute left-1.5 inline-flex max-w-[300px] items-center gap-1.5 truncate rounded px-2 py-0.5 font-mono text-[11px] font-medium shadow-sm ${
                hoverPreview.rect.top > 30 ? "-top-7" : "top-1.5"
              } ${
                hoverPreview.targetKind === "empty_space"
                  ? "bg-sky-700 text-white"
                  : "bg-[#1c1917] text-[#faf8f5]"
              }`}
            >
              {hoverPreview.targetKind === "empty_space" ? (
                <SquareDashed className="h-3 w-3 shrink-0" />
              ) : (
                <Crosshair className="h-3 w-3 shrink-0" />
              )}
              <span className="truncate">{hoverPreview.label}</span>
            </span>
          </div>
          {pinnedTarget?.point && panel === "composer" && (
            <span
              className={`fixed h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-md ${
                pinnedTarget.targetKind === "empty_space"
                  ? "bg-sky-600"
                  : "bg-[#9a3412]"
              }`}
              style={{
                left: `${pinnedTarget.point.x}px`,
                top: `${pinnedTarget.point.y}px`,
              }}
            />
          )}
        </div>
      )}

      {/* Inspect Mode HUD (draggable so nothing behind top center stays hidden) */}
      {inspecting && (
        <DraggableSurface
          accessibleName="Pin Mode bar"
          dragEverywhere
          role="status"
          ariaLive="polite"
          defaultClassName="left-1/2 top-4 -translate-x-1/2"
          className="pointer-events-auto fixed z-[70] flex max-w-[calc(100vw-2rem)] items-center gap-2.5 rounded-full border border-[#d6cbbd] bg-[#1c1917] px-3 py-2 text-xs text-[#faf8f5] shadow-xl"
        >
          <button
            type="button"
            data-drag-handle="true"
            aria-label="Pin Mode bar handle. Drag or use arrow keys to move."
            title="Drag or use arrow keys to move"
            style={{
              touchAction: "none",
              WebkitUserSelect: "none",
              userSelect: "none",
              cursor: "grab",
            }}
            className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[#a8a29e] hover:bg-white/10 hover:text-white"
          >
            <GripVertical className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <Crosshair className="h-3.5 w-3.5 shrink-0 text-[#fdba74]" />
          <span className="truncate font-medium">
            Pin Mode · Click an element or empty space ·{" "}
            <kbd className="rounded bg-white/15 px-1.5 py-0.5 font-mono text-[10px]">
              Esc
            </kbd>{" "}
            to cancel
          </span>
          <button
            type="button"
            onClick={() => {
              setInspecting(false);
              setHoverPreview(null);
            }}
            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-white/15 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-white/25"
          >
            <X className="h-3 w-3" />
            Exit
          </button>
        </DraggableSurface>
      )}

      {/* Live Glitch Recorder HUD (draggable) */}
      {glitchActive && (
        <DraggableSurface
          accessibleName="Glitch Recorder bar"
          dragEverywhere
          role="status"
          ariaLive="polite"
          defaultClassName="left-1/2 top-4 -translate-x-1/2"
          className="pointer-events-auto fixed z-[72] flex max-w-[calc(100vw-2rem)] flex-wrap items-center gap-2 rounded-full border border-rose-400/50 bg-[#1c1917] px-3 py-2 text-xs text-[#faf8f5] shadow-xl"
        >
          <button
            type="button"
            data-drag-handle="true"
            aria-label="Glitch Recorder bar handle. Drag or use arrow keys to move."
            title="Drag or use arrow keys to move"
            style={{
              touchAction: "none",
              WebkitUserSelect: "none",
              userSelect: "none",
              cursor: "grab",
            }}
            className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-rose-300/80 hover:bg-white/10 hover:text-white"
          >
            <GripVertical className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <span className="inline-flex items-center gap-1.5 font-semibold text-rose-300">
            <span className="h-2 w-2 animate-pulse rounded-full bg-rose-500" />
            Recording Glitch
          </span>
          <span className="font-mono text-[11px] text-[#e7e5e4]">
            {glitchSteps.length} step{glitchSteps.length === 1 ? "" : "s"}
          </span>
          {glitchAnomalyCount > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/20 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-300">
              <AlertTriangle className="h-3 w-3" />
              {glitchAnomalyCount} anomaly
            </span>
          )}
          <button
            type="button"
            onClick={markGlitchMoment}
            className="inline-flex items-center gap-1 rounded-full border border-white/20 bg-white/10 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-white/20"
          >
            <Flag className="h-3 w-3 text-amber-300" />
            Mark Consequence
          </button>
          <button
            type="button"
            onClick={finishGlitchRecording}
            className="inline-flex items-center gap-1 rounded-full bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-500"
          >
            <Square className="h-2.5 w-2.5 fill-current" />
            Finish &amp; Report
          </button>
          <button
            type="button"
            onClick={resetGlitchDraft}
            aria-label="Discard glitch recording"
            className="inline-flex items-center rounded-full p-1 text-[#d6d3d1] hover:bg-white/15 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </DraggableSurface>
      )}

      {/* Composer Popover (anchored inside viewport for pins, draggable from header) */}
      {panel === "composer" && pinnedTarget && (
        <DraggableSurface
          key={`${pinnedTarget.targetKind}-${popoverAnchor?.left ?? "d"}-${
            popoverAnchor?.top ?? "d"
          }`}
          accessibleName="Feedback composer"
          role="dialog"
          ariaModal={false}
          ariaLabelledBy={headingId}
          initialAnchor={popoverAnchor}
          defaultClassName="bottom-16 right-5"
          className="pointer-events-auto fixed z-[75] w-[min(368px,calc(100vw-2rem))] rounded-2xl border border-[#e5dfd5] bg-[#faf8f5] shadow-2xl shadow-[#1c1917]/20"
        >
          <div
            data-drag-zone="true"
            style={{
              touchAction: "none",
              WebkitUserSelect: "none",
              userSelect: "none",
              cursor: "grab",
            }}
            className="flex items-start justify-between gap-2 rounded-t-2xl border-b border-[#e5dfd5] bg-white px-4 py-3"
          >
            <div className="flex min-w-0 items-start gap-1.5">
              <button
                type="button"
                data-drag-handle="true"
                aria-label="Feedback composer handle. Drag or use arrow keys to move."
                title="Drag or use arrow keys to move"
                style={{
                  touchAction: "none",
                  WebkitUserSelect: "none",
                  userSelect: "none",
                  cursor: "grab",
                }}
                className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[#a8a29e] hover:bg-[#f3efe9] hover:text-[#57534e]"
              >
                <GripVertical className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                    pinnedTarget.targetKind === "empty_space"
                      ? "border-sky-200 bg-sky-50 text-sky-800"
                      : pinnedTarget.targetKind === "session"
                      ? "border-[#e5dfd5] bg-[#f3efe9] text-[#57534e]"
                      : "border-[#fed7aa] bg-[#fff7ed] text-[#9a3412]"
                  }`}
                >
                  {pinnedTarget.targetKind === "empty_space" ? (
                    <SquareDashed className="h-2.5 w-2.5" />
                  ) : pinnedTarget.targetKind === "session" ? (
                    <StickyNote className="h-2.5 w-2.5" />
                  ) : (
                    <Crosshair className="h-2.5 w-2.5" />
                  )}
                  {pinnedTarget.targetKind === "empty_space"
                    ? "Empty space"
                    : pinnedTarget.targetKind === "session"
                    ? "Session note"
                    : "Element"}
                </span>
              </div>
              <h2
                id={headingId}
                className="mt-1 truncate text-sm font-semibold text-[#1c1917]"
              >
                {pinnedTarget.targetKind === "session"
                  ? `General feedback on ${sanitizeRouteOrPath(pathname || "/")}`
                  : pinnedTarget.elementLabel || "Pinned target"}
              </h2>
              {pinnedTarget.elementSelector && (
                <p className="mt-0.5 truncate font-mono text-[10px] text-[#78716c]">
                  {pinnedTarget.elementSelector}
                  {pinnedTarget.point
                    ? ` · (${pinnedTarget.point.x}, ${pinnedTarget.point.y})`
                    : ""}
                </p>
              )}
            </div>
            </div>
            <button
              type="button"
              onClick={() => {
                resetComposer();
                setPanel("closed");
              }}
              aria-label="Close feedback composer"
              className="shrink-0 rounded-lg p-1 text-[#78716c] hover:bg-[#f3efe9] hover:text-[#1c1917]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="space-y-3 p-4">
            {/* 4 exact one-tap marks */}
            <div>
              <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-[#57534e]">
                Mark this{" "}
                {pinnedTarget.targetKind === "empty_space"
                  ? "space"
                  : pinnedTarget.targetKind === "session"
                  ? "screen"
                  : "element"}
              </p>
              <div className="grid grid-cols-2 gap-1.5">
                {MARK_OPTIONS.map((opt) => {
                  const Icon = opt.icon;
                  const active = selectedMark === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        setSelectedMark(opt.value);
                        setSubmitError(null);
                      }}
                      className={`flex items-start gap-2 rounded-xl border px-2.5 py-2 text-left transition ${
                        active ? opt.activeClass : opt.idleClass
                      }`}
                    >
                      <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span className="min-w-0">
                        <span className="block text-xs font-semibold leading-tight">
                          {opt.label}
                        </span>
                        <span className="block truncate text-[10px] opacity-75">
                          {opt.hint}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Optional note */}
            <div>
              <label
                htmlFor={noteInputId}
                className="mb-1 block text-[11px] font-medium text-[#57534e]"
              >
                Note <span className="font-normal text-[#78716c]">(optional)</span>
              </label>
              <textarea
                id={noteInputId}
                rows={2}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={
                  pinnedTarget.targetKind === "empty_space"
                    ? "What feature, control, or detail would help here?"
                    : "Share quick context so Bhavya can act on it…"
                }
                maxLength={1500}
                className="w-full resize-none rounded-xl border border-[#e5dfd5] bg-white px-3 py-2 text-xs text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none focus:ring-2 focus:ring-[#9a3412]/15"
              />
            </div>

            {/* Severity toggle */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-[#57534e]">
                Severity
              </span>
              <div
                role="group"
                aria-label="Severity"
                className="inline-flex rounded-lg border border-[#e5dfd5] bg-white p-0.5"
              >
                {SEVERITY_OPTIONS.map((opt) => {
                  const active = severity === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setSeverity(opt.value)}
                      className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                        active
                          ? "bg-[#1c1917] text-[#faf8f5]"
                          : "text-[#57534e] hover:text-[#1c1917]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Interaction attachment summary */}
            <div className="rounded-xl border border-[#e5dfd5] bg-[#f3efe9]/65 px-2.5 py-2">
              <button
                type="button"
                onClick={() => {
                  setEventsExpanded((v) => {
                    const next = !v;
                    if (next) {
                      setRecentEventsPreview(
                        eventsRef.current.slice(-6).reverse()
                      );
                    }
                    return next;
                  });
                }}
                className="flex w-full items-center justify-between gap-2 text-left text-[11px] text-[#57534e]"
              >
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <Activity className="h-3 w-3 shrink-0 text-[#9a3412]" />
                  <span className="truncate">
                    Attaching {eventCount} recent interaction
                    {eventCount === 1 ? "" : "s"} ·{" "}
                    <span className="font-mono text-[#1c1917]">
                      {sanitizeRouteOrPath(pathname || "/")}
                    </span>
                  </span>
                </span>
                <span className="shrink-0 text-[10px] font-medium text-[#9a3412]">
                  {eventsExpanded ? "Hide" : "Preview"}
                </span>
              </button>
              {eventsExpanded && (
                <ul className="mt-2 max-h-24 space-y-1 overflow-y-auto border-t border-[#e5dfd5] pt-2 font-mono text-[10px] text-[#57534e]">
                  {recentEventsPreview.length === 0 ? (
                    <li>No events recorded yet.</li>
                  ) : (
                    recentEventsPreview.map((ev, idx) => (
                      <li key={`${ev.ts}-${idx}`} className="truncate">
                        <span className="font-semibold text-[#1c1917]">
                          {ev.type}
                        </span>{" "}
                        · {ev.label}
                      </li>
                    ))
                  )}
                </ul>
              )}
            </div>

            {submitError && (
              <p
                role="alert"
                className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-800"
              >
                {submitError}
              </p>
            )}

            <button
              type="button"
              disabled={!selectedMark || submitting}
              onClick={() => void handleSubmit()}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#9a3412] px-4 py-2.5 text-xs font-semibold text-white shadow-sm transition hover:bg-[#7c2d12] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              <span>
                {selectedMark
                  ? "Send to flag"
                  : "Pick a mark to send"}
              </span>
            </button>
          </div>
        </DraggableSurface>
      )}

      {/* Glitch Combo Composer (draggable from header) */}
      {panel === "glitch_composer" && (
        <DraggableSurface
          accessibleName="Glitch composer"
          role="dialog"
          ariaModal={false}
          ariaLabelledBy={glitchHeadingId}
          defaultClassName="bottom-16 right-5"
          className="pointer-events-auto fixed z-[75] max-h-[min(560px,calc(100dvh-6rem))] w-[min(410px,calc(100vw-2rem))] overflow-y-auto rounded-2xl border border-rose-200 bg-[#faf8f5] shadow-2xl shadow-[#1c1917]/20"
        >
          <div
            data-drag-zone="true"
            style={{
              touchAction: "none",
              WebkitUserSelect: "none",
              userSelect: "none",
              cursor: "grab",
            }}
            className="flex items-start justify-between gap-2 rounded-t-2xl border-b border-rose-200/80 bg-white px-4 py-3"
          >
            <div className="flex min-w-0 items-start gap-1.5">
              <button
                type="button"
                data-drag-handle="true"
                aria-label="Glitch composer handle. Drag or use arrow keys to move."
                title="Drag or use arrow keys to move"
                style={{
                  touchAction: "none",
                  WebkitUserSelect: "none",
                  userSelect: "none",
                  cursor: "grab",
                }}
                className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[#a8a29e] hover:bg-[#f3efe9] hover:text-[#57534e]"
              >
                <GripVertical className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-rose-800">
                  <Bug className="h-2.5 w-2.5" />
                  Glitch Combo Report
                </span>
                <span className="rounded-full bg-[#f3efe9] px-2 py-0.5 font-mono text-[10px] text-[#57534e]">
                  {glitchSteps.length} step{glitchSteps.length === 1 ? "" : "s"}
                </span>
                {glitchAnomalyCount > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-800">
                    <AlertTriangle className="h-2.5 w-2.5" />
                    {glitchAnomalyCount} anomaly
                  </span>
                )}
              </div>
              <h2
                id={glitchHeadingId}
                className="mt-1 text-sm font-semibold text-[#1c1917]"
              >
                Combination &rarr; Unintended Consequence
              </h2>
            </div>
            </div>
            <button
              type="button"
              onClick={() => {
                resetGlitchDraft();
                setPanel("closed");
              }}
              aria-label="Discard glitch report"
              className="shrink-0 rounded-lg p-1 text-[#78716c] hover:bg-[#f3efe9] hover:text-[#1c1917]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="space-y-3 p-4">
            <div>
              <label
                htmlFor={glitchComboInputId}
                className="mb-1 block text-[11px] font-medium text-[#57534e]"
              >
                Trigger Combination (what sequence you ran)
              </label>
              <textarea
                id={glitchComboInputId}
                rows={2}
                value={glitchComboText}
                onChange={(e) => {
                  setGlitchComboText(e.target.value);
                  setSubmitError(null);
                }}
                placeholder="e.g., Opened wizard modal -> clicked Browse -> switched tab while scouting"
                maxLength={1200}
                className="w-full resize-none rounded-xl border border-[#e5dfd5] bg-white px-3 py-2 text-xs text-[#1c1917] placeholder:text-[#a8a29e] focus:border-rose-600 focus:outline-none focus:ring-2 focus:ring-rose-600/15"
              />
            </div>

            <div>
              <label
                htmlFor={glitchConsequenceInputId}
                className="mb-1 block text-[11px] font-medium text-[#57534e]"
              >
                Unintended Consequence (what broke or behaved weirdly)
              </label>
              <textarea
                id={glitchConsequenceInputId}
                rows={2}
                value={glitchConsequenceText}
                onChange={(e) => {
                  setGlitchConsequenceText(e.target.value);
                  setSubmitError(null);
                }}
                placeholder="e.g., Modal header jumped out of view, white blank area appeared, or dialog vanished"
                maxLength={1500}
                className="w-full resize-none rounded-xl border border-[#e5dfd5] bg-white px-3 py-2 text-xs text-[#1c1917] placeholder:text-[#a8a29e] focus:border-rose-600 focus:outline-none focus:ring-2 focus:ring-rose-600/15"
              />
            </div>

            <div>
              <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-[#57534e]">
                Tag this glitch
              </p>
              <div className="grid grid-cols-2 gap-1.5">
                {MARK_OPTIONS.map((opt) => {
                  const Icon = opt.icon;
                  const active = glitchMark === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setGlitchMark(opt.value)}
                      className={`flex items-start gap-2 rounded-xl border px-2.5 py-2 text-left transition ${
                        active ? opt.activeClass : opt.idleClass
                      }`}
                    >
                      <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span className="min-w-0">
                        <span className="block text-xs font-semibold leading-tight">
                          {opt.label}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-[#57534e]">
                Severity
              </span>
              <div
                role="group"
                aria-label="Glitch severity"
                className="inline-flex rounded-lg border border-[#e5dfd5] bg-white p-0.5"
              >
                {SEVERITY_OPTIONS.map((opt) => {
                  const active = glitchSeverity === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setGlitchSeverity(opt.value)}
                      className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                        active
                          ? "bg-[#1c1917] text-[#faf8f5]"
                          : "text-[#57534e] hover:text-[#1c1917]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="rounded-xl border border-[#e5dfd5] bg-[#f3efe9]/65 px-2.5 py-2">
              <button
                type="button"
                onClick={() => setGlitchTimelineExpanded((v) => !v)}
                className="flex w-full items-center justify-between gap-2 text-left text-[11px] text-[#57534e]"
              >
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <Activity className="h-3 w-3 shrink-0 text-rose-700" />
                  <span className="truncate">
                    Captured sequence ({glitchSteps.length} steps
                    {glitchDurationSec > 0 ? ` · ${glitchDurationSec}s` : ""})
                  </span>
                </span>
                <span className="shrink-0 text-[10px] font-medium text-rose-700">
                  {glitchTimelineExpanded ? "Hide" : "Inspect"}
                </span>
              </button>
              {glitchTimelineExpanded && (
                <ul className="mt-2 max-h-32 space-y-1 overflow-y-auto border-t border-[#e5dfd5] pt-2 font-mono text-[10px] text-[#57534e]">
                  {glitchSteps.length === 0 ? (
                    <li>No interaction steps captured.</li>
                  ) : (
                    glitchSteps.map((ev, idx) => (
                      <li
                        key={`${ev.ts}-${idx}`}
                        className={`truncate ${
                          ev.type === "glitch" ||
                          ev.type === "error" ||
                          ev.type === "api_error"
                            ? "font-semibold text-rose-700"
                            : ""
                        }`}
                      >
                        {typeof ev.meta?.offset === "string"
                          ? `[${ev.meta.offset}] `
                          : ""}
                        <span className="uppercase">{ev.type}</span> · {ev.label}
                      </li>
                    ))
                  )}
                </ul>
              )}
            </div>

            {submitError && (
              <p
                role="alert"
                className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-800"
              >
                {submitError}
              </p>
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={startGlitchRecording}
                className="rounded-xl border border-[#e5dfd5] bg-white px-3 py-2 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9]"
              >
                Re-record
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleSubmitGlitch()}
                className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-rose-700 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-rose-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submitting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                <span>Send to flag</span>
              </button>
            </div>
          </div>
        </DraggableSurface>
      )}

      {/* Compact Popover Menu */}
      {panel === "menu" && (
        <div
          role="menu"
          aria-label="Beta feedback menu"
          className="pointer-events-auto fixed bottom-16 right-5 z-50 w-72 overflow-hidden rounded-2xl border border-[#e5dfd5] bg-white shadow-2xl shadow-[#1c1917]/15"
        >
          <div className="flex items-center justify-between border-b border-[#e5dfd5] bg-[#faf8f5] px-3.5 py-2.5">
            <div>
              <p className="text-xs font-semibold text-[#1c1917]">
                Beta Feedback
              </p>
              <p className="text-[11px] text-[#78716c]">
                Flag UI or record glitches
              </p>
            </div>
            <button
              type="button"
              onClick={() => setPanel("closed")}
              aria-label="Close menu"
              className="rounded-lg p-1 text-[#78716c] hover:bg-[#f3efe9] hover:text-[#1c1917]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="p-1.5">
            <button
              type="button"
              role="menuitem"
              onClick={enterInspectMode}
              className="flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition hover:bg-[#faf8f5]"
            >
              <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[#fed7aa] bg-[#fff7ed] text-[#9a3412]">
                <Crosshair className="h-3.5 w-3.5" />
              </span>
              <span className="min-w-0">
                <span className="block text-xs font-semibold text-[#1c1917]">
                  Pin an Element / Empty Space
                </span>
                <span className="block text-[11px] text-[#78716c]">
                  Inspect &amp; tag UI or missing spots
                </span>
              </span>
            </button>

            <button
              type="button"
              role="menuitem"
              onClick={glitchActive ? finishGlitchRecording : startGlitchRecording}
              className="flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition hover:bg-rose-50/70"
            >
              <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-rose-200 bg-rose-50 text-rose-700">
                {glitchActive ? (
                  <Square className="h-3 w-3 fill-current" />
                ) : (
                  <Bug className="h-3.5 w-3.5" />
                )}
              </span>
              <span className="min-w-0">
                <span className="block text-xs font-semibold text-[#1c1917]">
                  {glitchActive
                    ? "Stop & Report Glitch"
                    : "Record Glitch (Combo Repro)"}
                </span>
                <span className="block text-[11px] text-[#78716c]">
                  Capture steps causing unintended consequences
                </span>
              </span>
            </button>

            <button
              type="button"
              role="menuitem"
              onClick={openSessionComposer}
              className="flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition hover:bg-[#faf8f5]"
            >
              <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[#e5dfd5] bg-[#f3efe9] text-[#57534e]">
                <StickyNote className="h-3.5 w-3.5" />
              </span>
              <span className="min-w-0">
                <span className="block text-xs font-semibold text-[#1c1917]">
                  Send Session Note
                </span>
                <span className="block text-[11px] text-[#78716c]">
                  General note with current route
                </span>
              </span>
            </button>

            <button
              type="button"
              role="menuitem"
              onClick={openMinePanel}
              className="flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition hover:bg-[#faf8f5]"
            >
              <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[#e5dfd5] bg-white text-[#57534e]">
                <ListChecks className="h-3.5 w-3.5" />
              </span>
              <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
                <span>
                  <span className="block text-xs font-semibold text-[#1c1917]">
                    My Feedback
                  </span>
                  <span className="block text-[11px] text-[#78716c]">
                    Review or delete your notes
                  </span>
                </span>
                {myItems.length > 0 && (
                  <span className="rounded-full bg-[#f3efe9] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#57534e]">
                    {myItems.length}
                  </span>
                )}
              </span>
            </button>

            {isOwner && (
              <>
                <Link
                  href="/feedback"
                  role="menuitem"
                  onClick={() => setPanel("closed")}
                  className="mt-0.5 flex w-full items-start gap-2.5 rounded-xl border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-2 text-left transition hover:border-[#9a3412]/40 hover:bg-[#fff7ed]/60"
                >
                  <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#9a3412] text-white">
                    <Inbox className="h-3.5 w-3.5" />
                  </span>
                  <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
                    <span>
                      <span className="block text-xs font-semibold text-[#1c1917]">
                        Owner Inbox
                      </span>
                      <span className="block text-[11px] text-[#78716c]">
                        Triage &amp; generate Helium prompt
                      </span>
                    </span>
                    {counts.open > 0 && (
                      <span className="rounded-full bg-[#9a3412] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-white">
                        {counts.open}
                      </span>
                    )}
                  </span>
                </Link>
                <Link
                  href="/errors"
                  role="menuitem"
                  onClick={() => setPanel("closed")}
                  className="mt-0.5 flex w-full items-start gap-2.5 rounded-xl border border-rose-200/70 bg-rose-50/40 px-2.5 py-2 text-left transition hover:border-rose-400 hover:bg-rose-50"
                >
                  <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-rose-700 text-white">
                    <ShieldAlert className="h-3.5 w-3.5" />
                  </span>
                  <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
                    <span>
                      <span className="block text-xs font-semibold text-[#1c1917]">
                        Error Inbox
                      </span>
                      <span className="block text-[11px] text-[#78716c]">
                        Auto-captured API &amp; runtime errors
                      </span>
                    </span>
                    {openErrorCount > 0 && (
                      <span className="rounded-full bg-rose-700 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-white">
                        {openErrorCount}
                      </span>
                    )}
                  </span>
                </Link>
              </>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-[#e5dfd5] bg-[#faf8f5] px-3 py-2 text-[10px] text-[#78716c]">
            <span className="truncate font-mono">
              {sessionSyncNotice ?? `${eventCount}/${MAX_EVENTS} events`}
            </span>
            <button
              type="button"
              disabled={syncingSession}
              onClick={() => void syncSessionToServer(false)}
              className="inline-flex shrink-0 items-center gap-1 font-medium text-[#57534e] hover:text-[#9a3412] disabled:opacity-50"
            >
              <RefreshCw
                className={`h-2.5 w-2.5 ${syncingSession ? "animate-spin" : ""}`}
              />
              Sync session
            </button>
          </div>
        </div>
      )}

      {/* My Feedback Panel */}
      {panel === "mine" && (
        <div
          role="dialog"
          aria-modal="false"
          aria-label="My submitted feedback"
          className="pointer-events-auto fixed bottom-16 right-5 z-50 flex max-h-[min(460px,calc(100vh-6rem))] w-[min(340px,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-[#e5dfd5] bg-white shadow-2xl shadow-[#1c1917]/15"
        >
          <div className="flex items-center justify-between border-b border-[#e5dfd5] bg-[#faf8f5] px-3.5 py-2.5">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPanel("menu")}
                className="rounded px-1.5 py-0.5 text-[11px] font-medium text-[#57534e] hover:bg-[#f3efe9]"
              >
                ← Back
              </button>
              <p className="text-xs font-semibold text-[#1c1917]">My Feedback</p>
            </div>
            <button
              type="button"
              onClick={() => setPanel("closed")}
              aria-label="Close my feedback"
              className="rounded-lg p-1 text-[#78716c] hover:bg-[#f3efe9] hover:text-[#1c1917]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-3">
            {loadingMine ? (
              <div className="flex items-center justify-center gap-2 py-8 text-xs text-[#78716c]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Loading submissions…
              </div>
            ) : myItems.length === 0 ? (
              <div className="py-8 text-center">
                <p className="text-xs font-medium text-[#1c1917]">
                  No feedback sent yet
                </p>
                <p className="mt-1 text-[11px] text-[#78716c]">
                  Pin an element or drop a session note anytime.
                </p>
              </div>
            ) : (
              <ul className="space-y-2">
                {myItems.map((item) => {
                  const meta =
                    MARK_META[item.element_mark] ?? MARK_META.confusing;
                  return (
                    <li
                      key={item.id}
                      className="rounded-xl border border-[#e5dfd5] bg-[#faf8f5]/70 p-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${meta.badgeClass}`}
                          >
                            {meta.label}
                          </span>
                          <span className="rounded-full bg-[#f3efe9] px-1.5 py-0.5 font-mono text-[10px] capitalize text-[#57534e]">
                            {item.status}
                          </span>
                        </div>
                        <button
                          type="button"
                          disabled={deletingId === item.id}
                          onClick={() => void handleDeleteMine(item.id)}
                          aria-label="Delete feedback item"
                          className="rounded p-1 text-[#78716c] hover:bg-rose-50 hover:text-rose-700 disabled:opacity-40"
                        >
                          {deletingId === item.id ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Trash2 className="h-3 w-3" />
                          )}
                        </button>
                      </div>
                      <p className="mt-1.5 truncate text-xs font-medium text-[#1c1917]">
                        {item.element_label ||
                          (item.target_kind === "session"
                            ? "Session note"
                            : "Pinned element")}
                      </p>
                      <p className="truncate font-mono text-[10px] text-[#78716c]">
                        {item.route} · {formatShortTime(item.created_at)}
                      </p>
                      {item.note && (
                        <p className="mt-1.5 text-[11px] leading-snug text-[#44403c]">
                          {item.note}
                        </p>
                      )}
                      {item.owner_note && (
                        <p className="mt-1.5 rounded-lg border border-[#e5dfd5] bg-white px-2 py-1 text-[10px] text-[#57534e]">
                          <span className="font-semibold text-[#1c1917]">
                            {ownerLabel}:
                          </span>{" "}
                          {item.owner_note}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}

      {/* Confirmation Toast */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-auto fixed bottom-16 right-5 z-[80] flex items-center gap-2 rounded-full border border-emerald-700/20 bg-[#1c1917] px-3.5 py-2 text-xs font-medium text-[#faf8f5] shadow-lg"
        >
          <Check className="h-3.5 w-3.5 text-emerald-400" />
          <span>{toast}</span>
        </div>
      )}

      {/* Always-on-top Floating Dock anchored bottom-right */}
      <div className="pointer-events-auto fixed bottom-5 right-5 z-40 flex items-center gap-2">
        <button
          type="button"
          onClick={() => {
            if (glitchActive) {
              finishGlitchRecording();
            } else {
              startGlitchRecording();
            }
          }}
          aria-pressed={glitchActive}
          aria-label={
            glitchActive
              ? "Stop glitch recording and report unintended consequences"
              : "Record glitch combination"
          }
          className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-2 text-xs font-medium shadow-md shadow-[#1c1917]/10 backdrop-blur transition ${
            glitchActive
              ? "border-rose-700 bg-rose-700 text-white"
              : "border-rose-200 bg-white/95 text-rose-800 hover:border-rose-400 hover:bg-rose-50"
          }`}
        >
          {glitchActive ? (
            <Square className="h-3 w-3 fill-current" />
          ) : (
            <Bug className="h-3.5 w-3.5 text-rose-700" />
          )}
          <span className="hidden sm:inline">
            {glitchActive
              ? `Stop Glitch (${glitchSteps.length})`
              : "Record Glitch"}
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            if (inspecting) {
              setInspecting(false);
              setHoverPreview(null);
              return;
            }
            if (panel === "composer") {
              resetComposer();
              setPanel("closed");
              return;
            }
            setPanel((prev) => (prev === "closed" ? "menu" : "closed"));
          }}
          aria-expanded={panel !== "closed"}
          aria-label={
            inspecting ? "Exit feedback pin mode" : "Open beta feedback menu"
          }
          className={`inline-flex items-center gap-2 rounded-full border px-3 py-2 text-xs font-medium shadow-md shadow-[#1c1917]/10 backdrop-blur transition ${
            inspecting
              ? "border-[#9a3412] bg-[#9a3412] text-white"
              : panel !== "closed"
              ? "border-[#1c1917] bg-[#1c1917] text-[#faf8f5]"
              : "border-[#e5dfd5] bg-white/95 text-[#1c1917] hover:border-[#9a3412]/50 hover:text-[#9a3412]"
          }`}
        >
          {inspecting ? (
            <Crosshair className="h-3.5 w-3.5" />
          ) : (
            <MessageSquarePlus className="h-3.5 w-3.5 text-[#9a3412]" />
          )}
          <span className="hidden sm:inline">
            {inspecting ? "Pinning…" : "Feedback"}
          </span>
          {isOwner && counts.open > 0 && !inspecting && panel === "closed" && (
            <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-[#9a3412] px-1 font-mono text-[10px] font-semibold text-white">
              {counts.open > 99 ? "99+" : counts.open}
            </span>
          )}
        </button>
      </div>
    </div>
  );

  return portalTarget ? createPortal(overlayUi, portalTarget) : overlayUi;
}
