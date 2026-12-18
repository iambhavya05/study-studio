"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  CaGateOptions,
  CaIngestionJob,
  CaJobStageTimings,
  CaJobStatus,
  CaPageGateEntry,
} from "@/lib/current-affairs/epaper-types";

export interface CreateEpaperJobParams {
  file: File;
  subjectId?: string;
  includeSportPages?: boolean;
  editionDate?: string;
  publicationName?: string;
  trackName?: string;
}

export interface UseCaEpaperJobsOptions {
  onJobCompleted?: (job: CaIngestionJob) => void;
  onError?: (msg: string) => void;
}

export interface UseCaEpaperJobsResult {
  jobs: CaIngestionJob[];
  loading: boolean;
  elapsedSecondsByJobId: Record<string, number>;
  activeLoopJobIds: string[];
  refreshJobs: () => Promise<void>;
  createJobFromFile: (params: CreateEpaperJobParams) => Promise<CaIngestionJob>;
  resumeJob: (jobId: string) => Promise<void>;
  pauseJob: (jobId: string) => Promise<void>;
  cancelJob: (jobId: string) => Promise<void>;
}

interface LoopHandle {
  cancelled: boolean;
  abortController: AbortController;
  leaseToken?: string;
}

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function getJobPageMap(job: CaIngestionJob): CaPageGateEntry[] {
  if (Array.isArray(job.page_map)) {
    return job.page_map;
  }
  return parseJsonSafe<CaPageGateEntry[]>(job.page_map_json, []);
}

export function getJobStageTimings(job: CaIngestionJob): CaJobStageTimings {
  if (job.stage_timings && typeof job.stage_timings === "object") {
    return job.stage_timings;
  }
  return parseJsonSafe<CaJobStageTimings>(job.stage_timings_json, {});
}

export function getJobOptions(job: CaIngestionJob): CaGateOptions {
  if (job.options && typeof job.options === "object") {
    return job.options;
  }
  return parseJsonSafe<CaGateOptions>(job.options_json, {});
}

export function computeJobElapsedSeconds(
  job: CaIngestionJob,
  nowMs: number
): number {
  const timings = getJobStageTimings(job);
  const baseMs =
    typeof timings.total_elapsed_ms === "number" &&
    Number.isFinite(timings.total_elapsed_ms)
      ? Math.max(0, timings.total_elapsed_ms)
      : 0;

  if (job.status === "running") {
    const anchorIso =
      job.heartbeat_at ||
      job.updated_at ||
      timings.started_at ||
      job.created_at;
    const anchorMs = anchorIso ? Date.parse(anchorIso) : NaN;
    const deltaMs =
      nowMs > 0 && Number.isFinite(anchorMs)
        ? Math.max(0, nowMs - anchorMs)
        : 0;
    return Math.floor((baseMs + deltaMs) / 1000);
  }

  if (baseMs > 0) {
    return Math.floor(baseMs / 1000);
  }

  if (job.status !== "queued" && timings.started_at) {
    const startMs = Date.parse(timings.started_at);
    const endIso = timings.completed_at || job.updated_at;
    const endMs = endIso ? Date.parse(endIso) : NaN;
    if (Number.isFinite(startMs) && Number.isFinite(endMs)) {
      return Math.max(0, Math.floor((endMs - startMs) / 1000));
    }
  }

  return 0;
}

function sendPauseBeacon(jobId: string): void {
  const url = `/api/ca/jobs/${encodeURIComponent(jobId)}/pause`;
  const payload = JSON.stringify({});
  let delivered = false;
  if (
    typeof navigator !== "undefined" &&
    typeof navigator.sendBeacon === "function"
  ) {
    const blob = new Blob([payload], { type: "application/json" });
    delivered = navigator.sendBeacon(url, blob);
  }
  if (!delivered && typeof fetch === "function") {
    void fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
      keepalive: true,
    }).catch(() => {});
  }
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(new DOMException("Aborted", "AbortError"));
  }
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function useCaEpaperJobs(
  subjectId: string,
  options?: UseCaEpaperJobsOptions
): UseCaEpaperJobsResult {
  const [jobs, setJobs] = useState<CaIngestionJob[]>([]);
  const [loadedSubjectId, setLoadedSubjectId] = useState<string>("");
  const [tickNowMs, setTickNowMs] = useState<number>(0);
  const [activeLoopJobIds, setActiveLoopJobIds] = useState<string[]>([]);

  const loading = Boolean(subjectId) && loadedSubjectId !== subjectId;

  const onJobCompletedRef = useRef(options?.onJobCompleted);
  const onErrorRef = useRef(options?.onError);
  useEffect(() => {
    onJobCompletedRef.current = options?.onJobCompleted;
    onErrorRef.current = options?.onError;
  }, [options?.onJobCompleted, options?.onError]);

  const isMountedRef = useRef(true);
  const activeLoopsRef = useRef<Map<string, LoopHandle>>(new Map());
  const prevStatusesRef = useRef<Map<string, CaJobStatus>>(new Map());
  const pollGenerationRef = useRef(0);

  const syncActiveLoopIds = useCallback(() => {
    if (!isMountedRef.current) return;
    setActiveLoopJobIds(Array.from(activeLoopsRef.current.keys()));
  }, []);

  const stopLoop = useCallback(
    (jobId: string) => {
      const existing = activeLoopsRef.current.get(jobId);
      if (existing) {
        existing.cancelled = true;
        existing.abortController.abort();
        activeLoopsRef.current.delete(jobId);
        syncActiveLoopIds();
      }
    },
    [syncActiveLoopIds]
  );

  const upsertJob = useCallback((incoming: CaIngestionJob) => {
    const prevStatus = prevStatusesRef.current.get(incoming.id);
    prevStatusesRef.current.set(incoming.id, incoming.status);
    const transitionedToCompleted =
      prevStatus !== undefined &&
      prevStatus !== "completed" &&
      incoming.status === "completed";

    setJobs((prev) => {
      const idx = prev.findIndex((item) => item.id === incoming.id);
      if (idx === -1) {
        return [incoming, ...prev];
      }
      const existing = prev[idx];
      if (
        existing.updated_at &&
        incoming.updated_at &&
        incoming.updated_at < existing.updated_at
      ) {
        return prev;
      }
      const next = [...prev];
      next[idx] = incoming;
      return next;
    });

    if (transitionedToCompleted) {
      onJobCompletedRef.current?.(incoming);
    }
  }, []);

  const fetchSingleJob = useCallback(
    async (jobId: string): Promise<CaIngestionJob | null> => {
      const res = await fetch(`/api/ca/jobs/${encodeURIComponent(jobId)}`);
      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      return (data?.job as CaIngestionJob) ?? null;
    },
    []
  );

  const refreshJobs = useCallback(async () => {
    if (!subjectId) return;
    const res = await fetch(
      `/api/ca/jobs?subjectId=${encodeURIComponent(subjectId)}`
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || "Failed to load E-Paper jobs.");
    }
    const list = (data.jobs || []) as CaIngestionJob[];
    if (!isMountedRef.current) return;
    for (const j of list) {
      prevStatusesRef.current.set(j.id, j.status);
    }
    setJobs(list);
    setTickNowMs(Date.now());
  }, [subjectId]);

  const startStepLoop = useCallback(
    (
      jobId: string,
      opts?: { forceResume?: boolean }
    ): Promise<void> => {
      const forceResume = Boolean(opts?.forceResume);
      if (activeLoopsRef.current.has(jobId)) {
        if (!forceResume) return Promise.resolve();
        stopLoop(jobId);
      }

      pollGenerationRef.current += 1;
      const handle: LoopHandle = {
        cancelled: false,
        abortController: new AbortController(),
      };
      activeLoopsRef.current.set(jobId, handle);
      syncActiveLoopIds();

      let resolveFirstStep!: () => void;
      const firstStepPromise = new Promise<void>((resolve) => {
        resolveFirstStep = resolve;
      });

      const runLoop = async () => {
        let isFirstStep = true;
        let firstStepSettled = false;
        const settleFirstStep = () => {
          if (!firstStepSettled) {
            firstStepSettled = true;
            resolveFirstStep();
          }
        };

        try {
          while (!handle.cancelled && isMountedRef.current) {
            const body: Record<string, unknown> = {
              batchSize: 3,
              leaseDurationMs: 30000,
            };
            if (handle.leaseToken) {
              body.leaseToken = handle.leaseToken;
            }
            if (isFirstStep || !handle.leaseToken) {
              body.resume = true;
            }
            isFirstStep = false;

            const res = await fetch(
              `/api/ca/jobs/${encodeURIComponent(jobId)}/step`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body),
                signal: handle.abortController.signal,
              }
            );

            const data = await res.json().catch(() => ({}));
            if (handle.cancelled || !isMountedRef.current) {
              settleFirstStep();
              break;
            }

            if (!res.ok) {
              if (res.status === 409) {
                const refreshed = await fetchSingleJob(jobId).catch(() => null);
                if (refreshed && isMountedRef.current) {
                  upsertJob(refreshed);
                  setTickNowMs(Date.now());
                }
                settleFirstStep();
                break;
              }
              throw new Error(
                data.error || `E-Paper step failed (${res.status})`
              );
            }

            if (typeof data.leaseToken === "string" && data.leaseToken) {
              handle.leaseToken = data.leaseToken;
            }

            const updatedJob = data.job as CaIngestionJob | undefined;
            if (updatedJob && isMountedRef.current) {
              upsertJob(updatedJob);
              setTickNowMs(Date.now());
            }

            settleFirstStep();

            if (!updatedJob || updatedJob.status !== "running") {
              break;
            }

            await abortableDelay(150, handle.abortController.signal);
          }
        } catch (err) {
          settleFirstStep();
          if (
            !handle.cancelled &&
            !(err instanceof DOMException && err.name === "AbortError")
          ) {
            const msg =
              err instanceof Error
                ? err.message
                : "E-Paper processing failed.";
            onErrorRef.current?.(msg);
            const refreshed = await fetchSingleJob(jobId).catch(() => null);
            if (refreshed && isMountedRef.current) {
              upsertJob(refreshed);
              setTickNowMs(Date.now());
            }
          }
        } finally {
          settleFirstStep();
          if (activeLoopsRef.current.get(jobId) === handle) {
            activeLoopsRef.current.delete(jobId);
            syncActiveLoopIds();
          }
        }
      };

      void runLoop();
      return firstStepPromise;
    },
    [fetchSingleJob, stopLoop, syncActiveLoopIds, upsertJob]
  );

  // Load jobs on mount / subjectId change
  useEffect(() => {
    if (!subjectId) return;
    let cancelled = false;

    fetch(`/api/ca/jobs?subjectId=${encodeURIComponent(subjectId)}`)
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || "Failed to load E-Paper jobs.");
        }
        return (data.jobs || []) as CaIngestionJob[];
      })
      .then((loaded) => {
        if (cancelled) return;
        prevStatusesRef.current.clear();
        for (const j of loaded) {
          prevStatusesRef.current.set(j.id, j.status);
        }
        setJobs(loaded);
        setTickNowMs(Date.now());
      })
      .catch((err) => {
        if (!cancelled) {
          onErrorRef.current?.(
            err instanceof Error ? err.message : "Failed to load E-Paper jobs."
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoadedSubjectId(subjectId);
      });

    return () => {
      cancelled = true;
    };
  }, [subjectId]);

  const runningJobIdsKey = useMemo(
    () =>
      jobs
        .filter((j) => j.status === "running")
        .map((j) => j.id)
        .join(","),
    [jobs]
  );

  // Poll GET /api/ca/jobs/[id] every 1500ms while any job is running
  useEffect(() => {
    if (!runningJobIdsKey) return;
    const ids = runningJobIdsKey.split(",").filter(Boolean);
    let cancelled = false;

    const pollAll = async () => {
      const genAtStart = pollGenerationRef.current;
      for (const id of ids) {
        if (cancelled) return;
        try {
          const incoming = await fetchSingleJob(id);
          if (
            cancelled ||
            !incoming ||
            genAtStart !== pollGenerationRef.current
          ) {
            continue;
          }
          upsertJob(incoming);
          setTickNowMs(Date.now());
          if (incoming.status !== "running") {
            stopLoop(id);
          }
        } catch {
          // Transient poll failure; retry on next 1500ms interval
        }
      }
    };

    const timer = window.setInterval(() => {
      void pollAll();
    }, 1500);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [fetchSingleJob, runningJobIdsKey, stopLoop, upsertJob]);

  // Tick every 1000ms for live elapsedSeconds while any job is running
  useEffect(() => {
    if (!runningJobIdsKey) return;
    const timer = window.setInterval(() => {
      setTickNowMs(Date.now());
    }, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [runningJobIdsKey]);

  // Attach pagehide + beforeunload pause beacon whenever a job is running in this tab's step loop
  useEffect(() => {
    if (activeLoopJobIds.length === 0 || typeof window === "undefined") {
      return;
    }

    const handleTabUnload = () => {
      const ids = Array.from(activeLoopsRef.current.keys());
      for (const id of ids) {
        sendPauseBeacon(id);
      }
    };

    window.addEventListener("pagehide", handleTabUnload);
    window.addEventListener("beforeunload", handleTabUnload);

    return () => {
      window.removeEventListener("pagehide", handleTabUnload);
      window.removeEventListener("beforeunload", handleTabUnload);
    };
  }, [activeLoopJobIds]);

  // Cleanup any in-flight loops on unmount
  useEffect(() => {
    isMountedRef.current = true;
    const loops = activeLoopsRef.current;
    return () => {
      isMountedRef.current = false;
      for (const [id, handle] of loops.entries()) {
        handle.cancelled = true;
        handle.abortController.abort();
        sendPauseBeacon(id);
      }
      loops.clear();
    };
  }, []);

  const createJobFromFile = useCallback(
    async (params: CreateEpaperJobParams): Promise<CaIngestionJob> => {
      const targetSubjectId = params.subjectId || subjectId;
      const fd = new FormData();
      fd.append("file", params.file);
      if (targetSubjectId) fd.append("subjectId", targetSubjectId);
      fd.append(
        "includeSportPages",
        params.includeSportPages ? "true" : "false"
      );
      if (params.editionDate) fd.append("editionDate", params.editionDate);
      if (params.publicationName) {
        fd.append("publicationName", params.publicationName);
      }
      if (params.trackName) fd.append("trackName", params.trackName);

      const res = await fetch("/api/ca/jobs", {
        method: "POST",
        body: fd,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data.error || "Failed to create E-Paper ingestion job.";
        onErrorRef.current?.(msg);
        throw new Error(msg);
      }

      const job = data.job as CaIngestionJob;
      pollGenerationRef.current += 1;
      upsertJob(job);
      setTickNowMs(Date.now());

      // Immediately launch sequential step loop outside modal lifecycle
      void startStepLoop(job.id, { forceResume: true });
      return job;
    },
    [startStepLoop, subjectId, upsertJob]
  );

  const resumeJob = useCallback(
    async (jobId: string): Promise<void> => {
      await startStepLoop(jobId, { forceResume: true });
    },
    [startStepLoop]
  );

  const pauseJob = useCallback(
    async (jobId: string): Promise<void> => {
      pollGenerationRef.current += 1;
      stopLoop(jobId);
      const res = await fetch(
        `/api/ca/jobs/${encodeURIComponent(jobId)}/pause`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data.error || "Failed to pause E-Paper job.";
        onErrorRef.current?.(msg);
        throw new Error(msg);
      }
      if (data.job) {
        upsertJob(data.job as CaIngestionJob);
        setTickNowMs(Date.now());
      }
    },
    [stopLoop, upsertJob]
  );

  const cancelJob = useCallback(
    async (jobId: string): Promise<void> => {
      pollGenerationRef.current += 1;
      stopLoop(jobId);
      const res = await fetch(
        `/api/ca/jobs/${encodeURIComponent(jobId)}/cancel`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data.error || "Failed to cancel E-Paper job.";
        onErrorRef.current?.(msg);
        throw new Error(msg);
      }
      if (data.job) {
        upsertJob(data.job as CaIngestionJob);
        setTickNowMs(Date.now());
      }
    },
    [stopLoop, upsertJob]
  );

  const elapsedSecondsByJobId = useMemo(() => {
    const out: Record<string, number> = {};
    for (const job of jobs) {
      out[job.id] = computeJobElapsedSeconds(job, tickNowMs);
    }
    return out;
  }, [jobs, tickNowMs]);

  return {
    jobs,
    loading,
    elapsedSecondsByJobId,
    activeLoopJobIds,
    refreshJobs,
    createJobFromFile,
    resumeJob,
    pauseJob,
    cancelJob,
  };
}
