"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

const emptySubscribe = () => () => {};
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  CalendarDays,
  CheckCircle2,
  Clock,
  Compass,
  Film,
  GraduationCap,
  KeyRound,
  Layers,
  Plus,
  Trash2,
} from "lucide-react";
import { formatTimestamp } from "@/lib/youtube";
import { TopBar } from "./TopBar";
import { SettingsModal } from "./SettingsModal";
import { SearchModal } from "./SearchModal";
import { SubjectModal } from "./SubjectModal";
import { ExamPrepWizardModal } from "./ExamPrepWizardModal";
import { DOMAIN_MAP } from "@/lib/domains";
import type { TrackSummaryItem } from "@/lib/tracks/queries";
import type { AppSettings, Subject, SyllabusBlueprint } from "@/lib/types";
import type { UserProfile } from "@/types/study-studio-v5";

interface SubjectLibraryProps {
  initialSubjects: Subject[];
  initialTracks?: TrackSummaryItem[];
  initialSettings: AppSettings;
  initialUser?: UserProfile | null;
  userCount?: number;
}

function daysUntilTarget(targetDate: string | null | undefined): number | null {
  if (!targetDate) return null;
  const t = Date.parse(`${targetDate.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(t)) return null;
  const now = new Date();
  const todayUtc = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate()
  );
  return Math.ceil((t - todayUtc) / 86_400_000);
}

export function SubjectLibrary({
  initialSubjects,
  initialTracks = [],
  initialSettings,
  initialUser,
  userCount,
}: SubjectLibraryProps) {
  const router = useRouter();
  const mounted = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );
  const [subjects, setSubjects] = useState<Subject[]>(initialSubjects);
  const [tracks, setTracks] = useState<TrackSummaryItem[]>(initialTracks);
  const [settings, setSettings] = useState<AppSettings>(initialSettings);
  const [prevInitialSubjects, setPrevInitialSubjects] =
    useState<Subject[]>(initialSubjects);
  const [prevInitialTracks, setPrevInitialTracks] =
    useState<TrackSummaryItem[]>(initialTracks);
  const [prevInitialSettings, setPrevInitialSettings] =
    useState<AppSettings>(initialSettings);

  if (prevInitialSubjects !== initialSubjects) {
    setPrevInitialSubjects(initialSubjects);
    setSubjects(initialSubjects);
  }
  if (prevInitialTracks !== initialTracks) {
    setPrevInitialTracks(initialTracks);
    setTracks(initialTracks);
  }
  if (prevInitialSettings !== initialSettings) {
    setPrevInitialSettings(initialSettings);
    setSettings(initialSettings);
  }

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [subjectModalOpen, setSubjectModalOpen] = useState(false);
  const [examWizardOpen, setExamWizardOpen] = useState(false);
  const refreshSeqRef = useRef(0);
  const refreshAbortRef = useRef<AbortController | null>(null);
  const needsRefreshOnResumeRef = useRef(false);
  const examTracks = tracks.filter((t) => t.track_type === "exam");

  const refreshSubjectsList = useCallback(async () => {
    refreshAbortRef.current?.abort();
    const controller = new AbortController();
    refreshAbortRef.current = controller;
    const seq = ++refreshSeqRef.current;

    try {
      const [subjRes, trackRes] = await Promise.all([
        fetch("/api/subjects", {
          cache: "no-store",
          signal: controller.signal,
        }),
        fetch("/api/tracks", {
          cache: "no-store",
          signal: controller.signal,
        }),
      ]);
      if (controller.signal.aborted || seq !== refreshSeqRef.current) {
        return;
      }

      const [subjData, trackData] = await Promise.all([
        subjRes.ok
          ? (subjRes.json() as Promise<{ subjects?: Subject[] }>)
          : Promise.resolve(null),
        trackRes.ok
          ? (trackRes.json() as Promise<{ tracks?: TrackSummaryItem[] }>)
          : Promise.resolve(null),
      ]);
      if (controller.signal.aborted || seq !== refreshSeqRef.current) {
        return;
      }

      if (subjData && Array.isArray(subjData.subjects)) {
        setSubjects(subjData.subjects);
      }
      if (trackData && Array.isArray(trackData.tracks)) {
        setTracks(trackData.tracks);
      }
      if (subjRes.ok && trackRes.ok) {
        needsRefreshOnResumeRef.current = false;
      }
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        return;
      }
    } finally {
      if (refreshAbortRef.current === controller) {
        refreshAbortRef.current = null;
      }
    }
  }, []);

  useEffect(() => {
    if (needsRefreshOnResumeRef.current) {
      void refreshSubjectsList();
    }
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted || needsRefreshOnResumeRef.current) {
        void refreshSubjectsList();
      }
    };
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.removeEventListener("pageshow", onPageShow);
      refreshAbortRef.current?.abort();
    };
  }, [refreshSubjectsList]);

  async function handleDeleteSubject(id: string, title: string) {
    if (!window.confirm(`Delete "${title}" and all its ingested chunks, notes, and anomalies?`)) {
      return;
    }
    const res = await fetch(`/api/subjects/${id}`, { method: "DELETE" });
    if (res.ok) {
      refreshSeqRef.current += 1;
      refreshAbortRef.current?.abort();
      setSubjects((prev) => prev.filter((s) => s.id !== id));
      router.refresh();
    }
  }

  async function handleDeleteTrack(id: string, title: string) {
    if (
      !window.confirm(
        `Delete track "${title}"? Linked study subjects will remain in your library.`
      )
    ) {
      return;
    }
    const res = await fetch(`/api/tracks/${id}`, { method: "DELETE" });
    if (res.ok) {
      refreshSeqRef.current += 1;
      refreshAbortRef.current?.abort();
      setTracks((prev) => prev.filter((t) => t.id !== id));
      router.refresh();
    }
  }

  return (
    <div className="flex min-h-screen flex-col bg-[#faf8f5]">
      <TopBar
        settings={settings}
        initialUser={initialUser}
        userCount={userCount}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenSearch={() => setSearchOpen(true)}
        onBulkLinksCommitted={() => {
          void refreshSubjectsList();
        }}
      />

      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:px-6 sm:py-12">
        <div className="flex flex-col justify-between gap-4 border-b border-[#e5dfd5] pb-6 lg:flex-row lg:items-end">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold uppercase tracking-widest text-[#9a3412]">
              Local-First Knowledge Engine
            </p>
            <h1
              className="mt-1 font-serif text-3xl font-medium tracking-tight text-[#1c1917] sm:text-4xl"
              style={{ textWrap: "balance" }}
            >
              Your Study Studio
            </h1>
            <p className="mt-2 max-w-2xl text-sm text-[#57534e]">
              Set a concrete study objective, ingest multi-format sources into
              bite-sized Markdown chunks, and interrogate every idea — separating
              what you&apos;ve merely skimmed from what you truly understand.
            </p>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2 sm:flex-nowrap">
            <button
              type="button"
              onClick={() => setExamWizardOpen(true)}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-amber-300 bg-[#fff7ed] px-3.5 py-2.5 text-sm font-medium text-[#9a3412] transition-colors hover:bg-[#ffedd5]"
            >
              <GraduationCap className="h-4 w-4 shrink-0" />
              New Exam Preparation
            </button>
            <button
              type="button"
              onClick={() => setSubjectModalOpen(true)}
              className="bg-ink-cta inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-4 py-2.5 text-sm font-medium transition-colors"
            >
              <Plus className="h-4 w-4 shrink-0" />
              New Study Subject
            </button>
          </div>
        </div>

        {!settings.hasApiKey && (
          <div className="mt-6 flex flex-col justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50/70 p-4 sm:flex-row sm:items-center">
            <div className="flex items-start gap-3">
              <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-amber-800" />
              <div className="text-xs leading-relaxed text-amber-950">
                <span className="font-semibold">BYOK Gemini API key not set.</span>{" "}
                Reading, PDF/DOCX/URL ingestion, manual notes, anomaly flagging,
                and SQLite FTS5 search work out of the box. Add your Gemini API
                key in Settings to enable Highlight-to-Explain, Doubt chat, AI
                notes, and Image OCR.
              </div>
            </div>
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="shrink-0 rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-medium text-amber-950 hover:bg-amber-100/60"
            >
              Configure Key
            </button>
          </div>
        )}

        {subjects.length > 0 && (
          <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl border border-[#e5dfd5] bg-white px-4 py-3">
              <div className="text-[11px] font-medium text-[#78716c]">
                Subjects
              </div>
              <div className="mt-0.5 text-xl font-bold text-[#1c1917]">
                {subjects.length}
              </div>
            </div>
            <div className="rounded-xl border border-[#e5dfd5] bg-white px-4 py-3">
              <div className="text-[11px] font-medium text-[#78716c]">
                Supposedly Consumed
              </div>
              <div className="mt-0.5 text-xl font-bold text-amber-800">
                {subjects.reduce((s, x) => s + (x.consumed_chunks || 0), 0)}
              </div>
            </div>
            <div className="rounded-xl border border-[#e5dfd5] bg-white px-4 py-3">
              <div className="text-[11px] font-medium text-[#78716c]">
                Verified Mastery
              </div>
              <div className="mt-0.5 text-xl font-bold text-[#0f766e]">
                {subjects.reduce((s, x) => s + (x.verified_chunks || 0), 0)}
              </div>
            </div>
            <div className="rounded-xl border border-[#e5dfd5] bg-white px-4 py-3">
              <div className="text-[11px] font-medium text-[#78716c]">
                Needs Review
              </div>
              <div className="mt-0.5 text-xl font-bold text-rose-700">
                {subjects.reduce((s, x) => s + (x.needs_review_chunks || 0), 0)}
              </div>
            </div>
          </div>
        )}

        {examTracks.length > 0 && (
          <section aria-labelledby="active-tracks-heading" className="mt-8 space-y-3">
            <div className="flex items-center justify-between">
              <h2
                id="active-tracks-heading"
                className="text-xs font-semibold uppercase tracking-widest text-[#57534e]"
              >
                Active Exam Tracks ({examTracks.length})
              </h2>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
              {examTracks.map((tr) => {
                const daysLeft = mounted ? daysUntilTarget(tr.target_date) : null;
                const badgeMeta = {
                  label: "Exam Prep",
                  cls: "border-amber-200 bg-[#fff7ed] text-[#9a3412]",
                  Icon: GraduationCap,
                };
                const TypeIcon = badgeMeta.Icon;

                return (
                  <article
                    key={tr.id}
                    className="group flex flex-col justify-between rounded-xl border border-[#e5dfd5] bg-white p-4 transition-colors hover:border-[#d6cbbd]"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${badgeMeta.cls}`}
                        >
                          <TypeIcon className="h-3 w-3" />
                          {badgeMeta.label}
                        </span>
                        <div className="flex items-center gap-1.5">
                          {daysLeft !== null && (
                            <span
                              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                                daysLeft <= 14
                                  ? "border-rose-200 bg-rose-50 text-rose-800"
                                  : "border-[#e5dfd5] bg-[#faf8f5] text-[#57534e]"
                              }`}
                            >
                              <Clock className="h-2.5 w-2.5" />
                              {daysLeft >= 0 ? `${daysLeft}d left` : "Past target"}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => handleDeleteTrack(tr.id, tr.title)}
                            aria-label={`Delete track ${tr.title}`}
                            className="rounded p-1 text-[#a8a29e] opacity-0 transition-opacity hover:bg-rose-50 hover:text-rose-700 group-hover:opacity-100 focus:opacity-100"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      <h3 className="mt-2.5 font-serif text-lg font-medium text-[#1c1917]">
                        {tr.title}
                      </h3>
                      {tr.objective_statement && (
                        <p className="mt-1 line-clamp-2 text-xs text-[#57534e]">
                          {tr.objective_statement}
                        </p>
                      )}
                    </div>

                    <div className="mt-4 space-y-2.5 border-t border-[#f3efe9] pt-3">
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#57534e]">
                        <span>
                          {tr.stagesCount} stages · {tr.sectionsCount} sections
                        </span>
                        {tr.attemptsCount > 0 && (
                          <span className="font-medium text-[#0f766e]">
                            · {tr.attemptsCount} mocks
                          </span>
                        )}
                        {tr.subjectLinks.length > 0 && (
                          <span className="text-[#78716c]">
                            · {tr.subjectLinks.length} linked subjects
                          </span>
                        )}
                      </div>

                      <Link
                        href={`/tracks/${tr.id}`}
                        className="inline-flex w-full items-center justify-between rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3 py-1.5 text-xs font-medium text-[#1c1917] transition-colors hover:bg-[#f3efe9]"
                      >
                        <span>Open Exam Command Center</span>
                        <ArrowRight className="h-3.5 w-3.5" />
                      </Link>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        )}

        {subjects.length === 0 ? (
          <div className="mt-10 rounded-2xl border border-dashed border-[#d6cbbd] bg-white/70 p-10 text-center">
            <BookOpen className="mx-auto h-9 w-9 text-[#a8a29e]" />
            <h2 className="mt-3 text-base font-semibold text-[#1c1917]">
              No study subjects yet
            </h2>
            <p className="mx-auto mt-1 max-w-md text-sm text-[#57534e]">
              Create your first study project by choosing a target subject, a
              concrete objective, and one of the 7 study domains.
            </p>
            <button
              type="button"
              onClick={() => setSubjectModalOpen(true)}
              className="bg-ink-cta mt-5 inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors"
            >
              <Plus className="h-4 w-4" />
              Create First Subject
            </button>
          </div>
        ) : (
          <div className="mt-8 grid grid-cols-1 gap-4 md:grid-cols-2">
            {subjects.map((subject) => {
              const domain =
                DOMAIN_MAP[subject.domain_category] || DOMAIN_MAP.other;
              const total = subject.total_chunks || 0;
              const verified = subject.verified_chunks || 0;
              const needsReview = subject.needs_review_chunks || 0;
              const openAnomalies = subject.open_anomalies || 0;
              const hasResumeContext = Boolean(
                subject.active_objective_title ||
                  subject.active_chunk_title ||
                  (subject.last_video_title &&
                    (subject.last_video_position_sec || 0) > 0)
              );
              let syllabusSummary: {
                partsCount: number;
                topicsCount: number;
                totalMarks: number | null;
                durationMinutes: number | null;
              } | null = null;
              if (subject.syllabus_meta_json) {
                try {
                  const bp = JSON.parse(
                    subject.syllabus_meta_json
                  ) as SyllabusBlueprint;
                  if (bp && Array.isArray(bp.parts) && bp.parts.length > 0) {
                    syllabusSummary = {
                      partsCount: bp.parts.length,
                      topicsCount: bp.parts.reduce(
                        (sum, p) => sum + (p.topics?.length || 0),
                        0
                      ),
                      totalMarks: bp.totalMarks ?? null,
                      durationMinutes: bp.durationMinutes ?? null,
                    };
                  }
                } catch {
                  // ignore invalid meta json
                }
              }

              return (
                <article
                  key={subject.id}
                  className="group flex flex-col justify-between rounded-xl border border-[#e5dfd5] bg-white p-5 transition-colors hover:border-[#d6cbbd]"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${domain.badgeClass}`}
                        >
                          {domain.group} · {domain.label}
                        </span>
                        {subject.subject_mode === "current_affairs" && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-orange-200 bg-[#fff7ed] px-2 py-0.5 text-[11px] font-medium text-[#9a3412]">
                            <CalendarDays className="h-3 w-3" />
                            Current Affairs · Calendar
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          handleDeleteSubject(subject.id, subject.title)
                        }
                        aria-label={`Delete ${subject.title}`}
                        className="rounded p-1 text-[#a8a29e] opacity-0 transition-opacity hover:bg-rose-50 hover:text-rose-700 group-hover:opacity-100 focus:opacity-100"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    <h2 className="mt-3 font-serif text-xl font-medium text-[#1c1917]">
                      {subject.title}
                    </h2>
                    <p className="mt-1.5 line-clamp-2 text-sm text-[#57534e]">
                      {subject.objective}
                    </p>
                    {syllabusSummary && (
                      <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px] text-[#57534e]">
                        <span className="inline-flex items-center gap-1 rounded-full border border-[#e5dfd5] bg-[#faf8f5] px-2 py-0.5 font-medium text-[#1c1917]">
                          <Layers className="h-3 w-3 text-[#9a3412]" />
                          {syllabusSummary.partsCount}{" "}
                          {syllabusSummary.partsCount === 1 ? "Part" : "Parts"} ·{" "}
                          {syllabusSummary.topicsCount} Topics
                        </span>
                        {syllabusSummary.totalMarks && (
                          <span className="rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 font-medium text-[#0f766e]">
                            {syllabusSummary.totalMarks} Marks
                          </span>
                        )}
                        {syllabusSummary.durationMinutes && (
                          <span className="rounded-full border border-[#e5dfd5] bg-white px-2 py-0.5">
                            {syllabusSummary.durationMinutes} min
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="mt-5 space-y-3 border-t border-[#f3efe9] pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#57534e]">
                      <span>
                        {total === 0
                          ? "No chunks ingested yet"
                          : `${verified} / ${total} units verified`}
                      </span>
                      <div className="flex items-center gap-2">
                        {typeof subject.video_count === "number" &&
                          subject.video_count > 0 && (
                            <span className="inline-flex items-center gap-1 font-medium text-[#9a3412]">
                              <Film className="h-3.5 w-3.5" aria-hidden="true" />
                              {subject.video_count}
                            </span>
                          )}
                        {typeof subject.latest_rating === "number" && (
                          <span className="inline-flex items-center gap-1 font-medium text-[#0f766e]">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            {subject.latest_rating}/100
                          </span>
                        )}
                        {needsReview > 0 && (
                          <span className="font-medium text-rose-700">
                            {needsReview} review
                          </span>
                        )}
                        {openAnomalies > 0 && (
                          <span className="inline-flex items-center gap-1 font-medium text-amber-800">
                            <AlertTriangle className="h-3.5 w-3.5" />
                            {openAnomalies}
                          </span>
                        )}
                      </div>
                    </div>

                    {hasResumeContext && (
                      <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-[#f3efe9] bg-[#faf8f5] px-2.5 py-1.5 text-[11px] text-[#57534e]">
                        <Compass
                          className="h-3 w-3 shrink-0 text-[#9a3412]"
                          aria-hidden="true"
                        />
                        <span className="font-medium text-[#1c1917]">
                          Continue:
                        </span>
                        {subject.active_objective_title && (
                          <span className="truncate font-medium text-[#0f766e]">
                            {subject.active_objective_title}
                          </span>
                        )}
                        {subject.active_chunk_title && (
                          <span className="truncate">
                            · {subject.active_chunk_title}
                          </span>
                        )}
                        {subject.last_video_title &&
                          (subject.last_video_position_sec || 0) > 0 && (
                            <span className="truncate text-[#9a3412]">
                              · Video @{" "}
                              {formatTimestamp(
                                subject.last_video_position_sec || 0
                              )}
                              {subject.last_video_duration_sec
                                ? `/${formatTimestamp(subject.last_video_duration_sec)}`
                                : ""}
                            </span>
                          )}
                      </div>
                    )}

                    <Link
                      href={`/subjects/${subject.id}`}
                      className="inline-flex w-full items-center justify-between rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-3.5 py-2 text-xs font-medium text-[#1c1917] transition-colors hover:bg-[#f3efe9]"
                    >
                      <span>
                        {total === 0
                          ? "Open & Ingest Material"
                          : "Resume Study Workspace"}
                      </span>
                      <ArrowRight className="h-3.5 w-3.5" />
                    </Link>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </main>

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        userRole={initialUser?.role}
        onSaved={(next) => setSettings(next)}
      />

      <SearchModal
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
      />

      <SubjectModal
        open={subjectModalOpen}
        onClose={() => setSubjectModalOpen(false)}
        onSaved={(created) => {
          refreshSeqRef.current += 1;
          refreshAbortRef.current?.abort();
          setSubjects((prev) => [created, ...prev]);
          router.refresh();
        }}
      />

      <ExamPrepWizardModal
        open={examWizardOpen}
        onClose={() => setExamWizardOpen(false)}
        existingSubjects={subjects}
        onCreated={(createdTrack) => {
          setExamWizardOpen(false);
          needsRefreshOnResumeRef.current = true;
          void refreshSubjectsList();
          router.refresh();
          router.push(`/tracks/${createdTrack.id}`);
        }}
      />
    </div>
  );
}
