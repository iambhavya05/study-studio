"use client";

import { useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  KeyRound,
  Plus,
  Trash2,
} from "lucide-react";
import { TopBar } from "./TopBar";
import { SettingsModal } from "./SettingsModal";
import { SearchModal } from "./SearchModal";
import { SubjectModal } from "./SubjectModal";
import { DOMAIN_MAP } from "@/lib/domains";
import type { AppSettings, Subject } from "@/lib/types";

interface SubjectLibraryProps {
  initialSubjects: Subject[];
  initialSettings: AppSettings;
}

export function SubjectLibrary({
  initialSubjects,
  initialSettings,
}: SubjectLibraryProps) {
  const [subjects, setSubjects] = useState<Subject[]>(initialSubjects);
  const [settings, setSettings] = useState<AppSettings>(initialSettings);
  const [prevInitialSubjects, setPrevInitialSubjects] =
    useState<Subject[]>(initialSubjects);
  const [prevInitialSettings, setPrevInitialSettings] =
    useState<AppSettings>(initialSettings);

  if (prevInitialSubjects !== initialSubjects) {
    setPrevInitialSubjects(initialSubjects);
    setSubjects(initialSubjects);
  }
  if (prevInitialSettings !== initialSettings) {
    setPrevInitialSettings(initialSettings);
    setSettings(initialSettings);
  }

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [subjectModalOpen, setSubjectModalOpen] = useState(false);

  async function handleDeleteSubject(id: string, title: string) {
    if (!window.confirm(`Delete "${title}" and all its ingested chunks, notes, and anomalies?`)) {
      return;
    }
    const res = await fetch(`/api/subjects/${id}`, { method: "DELETE" });
    if (res.ok) {
      setSubjects((prev) => prev.filter((s) => s.id !== id));
    }
  }

  return (
    <div className="flex min-h-screen flex-col bg-[#faf8f5]">
      <TopBar
        settings={settings}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenSearch={() => setSearchOpen(true)}
      />

      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:px-6 sm:py-12">
        <div className="flex flex-col justify-between gap-4 border-b border-[#e5dfd5] pb-6 sm:flex-row sm:items-end">
          <div>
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

          <button
            type="button"
            onClick={() => setSubjectModalOpen(true)}
            className="inline-flex shrink-0 items-center gap-2 rounded-lg bg-[#1c1917] px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#292524]"
          >
            <Plus className="h-4 w-4" />
            New Study Subject
          </button>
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
              className="mt-5 inline-flex items-center gap-2 rounded-lg bg-[#1c1917] px-4 py-2 text-sm font-medium text-white hover:bg-[#292524]"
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
              const consumed = subject.consumed_chunks || 0;
              const verified = subject.verified_chunks || 0;
              const needsReview = subject.needs_review_chunks || 0;
              const pct = total > 0 ? Math.round((consumed / total) * 100) : 0;
              const verifiedPct =
                total > 0 ? Math.round((verified / total) * 100) : 0;
              const openAnomalies = subject.open_anomalies || 0;

              return (
                <article
                  key={subject.id}
                  className="group flex flex-col justify-between rounded-xl border border-[#e5dfd5] bg-white p-5 transition-colors hover:border-[#d6cbbd]"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <span
                        className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${domain.badgeClass}`}
                      >
                        {domain.group} · {domain.label}
                      </span>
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
                  </div>

                  <div className="mt-5 space-y-3 border-t border-[#f3efe9] pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#57534e]">
                      <span>
                        {total === 0
                          ? "No chunks ingested yet"
                          : `${verified} verified · ${consumed}/${total} consumed (${pct}%)`}
                      </span>
                      <div className="flex items-center gap-2">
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

                    <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-[#f3efe9]">
                      {verifiedPct > 0 && (
                        <div
                          className="h-full bg-[#0f766e]"
                          style={{ width: `${verifiedPct}%` }}
                        />
                      )}
                      {pct - verifiedPct > 0 && (
                        <div
                          className="h-full bg-amber-500"
                          style={{ width: `${pct - verifiedPct}%` }}
                        />
                      )}
                    </div>

                    <Link
                      href={`/subjects/${subject.id}`}
                      className="inline-flex w-full items-center justify-between rounded-lg bg-[#faf8f5] px-3.5 py-2 text-xs font-medium text-[#1c1917] transition-colors hover:bg-[#f3efe9]"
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
        onSaved={(next) => setSettings(next)}
      />

      <SearchModal
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
      />

      <SubjectModal
        open={subjectModalOpen}
        onClose={() => setSubjectModalOpen(false)}
        onSaved={(created) => setSubjects((prev) => [created, ...prev])}
      />
    </div>
  );
}
