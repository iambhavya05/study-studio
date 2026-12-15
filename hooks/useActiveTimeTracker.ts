"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { TimeActivityType } from "@/lib/exam/types";

export const IDLE_THRESHOLD_MS = 90_000;
export const FLUSH_INTERVAL_MS = 30_000;
const SESSION_STORAGE_KEY = "study_studio_active_time_session_id";

export type TimeTrackerPauseReason = "hidden" | "idle" | null;

export interface UseActiveTimeTrackerOptions {
  examProfileId: string | null;
  nodeId: string | null;
  activityType: TimeActivityType;
  enabled?: boolean;
  audioPlaying?: boolean;
}

export interface UseActiveTimeTrackerResult {
  activeSeconds: number;
  totalSessionSeconds: number;
  isPaused: boolean;
  pauseReason: TimeTrackerPauseReason;
  flushNow: () => Promise<void>;
}

interface TrackerContext {
  examProfileId: string | null;
  nodeId: string | null;
  activityType: TimeActivityType;
}

function makeSliceKey(ctx: TrackerContext): string {
  return `${ctx.examProfileId ?? ""}::${ctx.nodeId ?? ""}::${ctx.activityType}`;
}

function generateSessionId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function getOrCreateTabSessionId(): string {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      const existing = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
      if (existing && existing.trim()) {
        return existing;
      }
      const created = generateSessionId();
      window.sessionStorage.setItem(SESSION_STORAGE_KEY, created);
      return created;
    }
  } catch {
    // Ignore storage access errors in private browsing or sandboxed contexts
  }
  return generateSessionId();
}

export function useActiveTimeTracker(
  opts: UseActiveTimeTrackerOptions
): UseActiveTimeTrackerResult {
  const {
    examProfileId,
    nodeId,
    activityType,
    enabled = true,
    audioPlaying = false,
  } = opts;

  const currentSliceKey = makeSliceKey({ examProfileId, nodeId, activityType });

  const [sliceState, setSliceState] = useState<{
    sliceKey: string;
    seconds: number;
  }>({ sliceKey: currentSliceKey, seconds: 0 });
  const [totalSessionSeconds, setTotalSessionSeconds] = useState(0);
  const [isHidden, setIsHidden] = useState(false);
  const [isIdle, setIsIdle] = useState(false);

  const sessionIdRef = useRef<string>("");
  const lastInteractionAtRef = useRef<number>(0);
  const unsentSecondsRef = useRef<number>(0);
  const segmentStartIsoRef = useRef<string | null>(null);
  const contextRef = useRef<TrackerContext>({
    examProfileId,
    nodeId,
    activityType,
  });
  const enabledRef = useRef<boolean>(enabled);
  const audioPlayingRef = useRef<boolean>(audioPlaying);

  const ensureSessionId = useCallback((): string => {
    if (!sessionIdRef.current) {
      sessionIdRef.current = getOrCreateTabSessionId();
    }
    return sessionIdRef.current;
  }, []);

  const buildPayloadAndClearDelta = useCallback(
    (ctx: TrackerContext) => {
      const delta = unsentSecondsRef.current;
      if (delta <= 0) return null;

      const endedMs = Date.now();
      const endedAt = new Date(endedMs).toISOString();
      const startedAt =
        segmentStartIsoRef.current ??
        new Date(endedMs - delta * 1000).toISOString();

      unsentSecondsRef.current = 0;
      segmentStartIsoRef.current = null;

      return {
        sessionId: ensureSessionId(),
        examProfileId: ctx.examProfileId,
        nodeId: ctx.nodeId,
        activityType: ctx.activityType,
        activeSeconds: delta,
        startedAt,
        endedAt,
      };
    },
    [ensureSessionId]
  );

  const flushViaFetch = useCallback(
    async (ctx: TrackerContext, keepalive = false): Promise<void> => {
      const payload = buildPayloadAndClearDelta(ctx);
      if (!payload) return;

      try {
        const res = await fetch("/api/exam/time", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          keepalive,
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
      } catch {
        const current = contextRef.current;
        if (
          current.examProfileId === ctx.examProfileId &&
          current.nodeId === ctx.nodeId &&
          current.activityType === ctx.activityType
        ) {
          unsentSecondsRef.current += payload.activeSeconds;
          if (!segmentStartIsoRef.current) {
            segmentStartIsoRef.current = payload.startedAt;
          }
        }
      }
    },
    [buildPayloadAndClearDelta]
  );

  const flushViaBeacon = useCallback(
    (ctx: TrackerContext) => {
      const payload = buildPayloadAndClearDelta(ctx);
      if (!payload) return;

      const serialized = JSON.stringify(payload);
      if (
        typeof navigator !== "undefined" &&
        typeof navigator.sendBeacon === "function"
      ) {
        const blob = new Blob([serialized], { type: "application/json" });
        const queued = navigator.sendBeacon("/api/exam/time", blob);
        if (queued) return;
      }

      if (typeof fetch === "function") {
        void fetch("/api/exam/time", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: serialized,
          keepalive: true,
        }).catch(() => {});
      }
    },
    [buildPayloadAndClearDelta]
  );

  const flushNow = useCallback(async () => {
    await flushViaFetch(contextRef.current, false);
  }, [flushViaFetch]);

  // Flush clean delta when nodeId, activityType, or examProfileId changes.
  useEffect(() => {
    const prev = contextRef.current;
    const contextChanged =
      prev.examProfileId !== examProfileId ||
      prev.nodeId !== nodeId ||
      prev.activityType !== activityType;

    if (contextChanged) {
      void flushViaFetch(prev, true);
      contextRef.current = { examProfileId, nodeId, activityType };
    }
  }, [examProfileId, nodeId, activityType, flushViaFetch]);

  // Sync runtime refs and flush if tracking is paused via enabled=false.
  useEffect(() => {
    enabledRef.current = enabled;
    audioPlayingRef.current = audioPlaying;
    if (!enabled) {
      void flushViaFetch(contextRef.current, false);
    }
  }, [enabled, audioPlaying, flushViaFetch]);

  // Core listeners + 1s accumulation tick + 30s flush loop + beacon unload hooks.
  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") {
      return;
    }

    ensureSessionId();
    lastInteractionAtRef.current = Date.now();

    const handleUserInteraction = () => {
      lastInteractionAtRef.current = Date.now();
      setIsIdle(false);
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        setIsHidden(true);
        flushViaBeacon(contextRef.current);
      } else {
        setIsHidden(false);
        lastInteractionAtRef.current = Date.now();
        setIsIdle(false);
      }
    };

    const handlePageHide = () => {
      flushViaBeacon(contextRef.current);
    };

    const interactionEvents: Array<keyof WindowEventMap> = [
      "mousemove",
      "keydown",
      "scroll",
      "pointerdown",
      "touchstart",
    ];

    for (const evt of interactionEvents) {
      window.addEventListener(evt, handleUserInteraction, { passive: true });
    }
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("beforeunload", handlePageHide);

    const tickInterval = window.setInterval(() => {
      const hiddenNow = document.hidden;
      setIsHidden(hiddenNow);

      const idleNow =
        !audioPlayingRef.current &&
        Date.now() - lastInteractionAtRef.current >= IDLE_THRESHOLD_MS;
      setIsIdle(idleNow);

      if (!enabledRef.current || hiddenNow || idleNow) {
        return;
      }

      if (!segmentStartIsoRef.current) {
        segmentStartIsoRef.current = new Date().toISOString();
      }
      unsentSecondsRef.current += 1;

      const activeKey = makeSliceKey(contextRef.current);
      setSliceState((prev) => ({
        sliceKey: activeKey,
        seconds: (prev.sliceKey === activeKey ? prev.seconds : 0) + 1,
      }));
      setTotalSessionSeconds((prev) => prev + 1);
    }, 1000);

    const flushInterval = window.setInterval(() => {
      if (unsentSecondsRef.current > 0) {
        void flushViaFetch(contextRef.current, false);
      }
    }, FLUSH_INTERVAL_MS);

    return () => {
      for (const evt of interactionEvents) {
        window.removeEventListener(evt, handleUserInteraction);
      }
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("beforeunload", handlePageHide);
      window.clearInterval(tickInterval);
      window.clearInterval(flushInterval);

      if (unsentSecondsRef.current > 0) {
        flushViaBeacon(contextRef.current);
      }
    };
  }, [ensureSessionId, flushViaBeacon, flushViaFetch]);

  const activeSeconds =
    sliceState.sliceKey === currentSliceKey ? sliceState.seconds : 0;
  const pauseReason: TimeTrackerPauseReason = !enabled
    ? null
    : isHidden
      ? "hidden"
      : !audioPlaying && isIdle
        ? "idle"
        : null;
  const isPaused = !enabled || pauseReason !== null;

  return {
    activeSeconds,
    totalSessionSeconds,
    isPaused,
    pauseReason,
    flushNow,
  };
}
