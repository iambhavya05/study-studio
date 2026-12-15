"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { ArrowLeft, GraduationCap } from "lucide-react";
import { TopBar } from "./TopBar";
import { SettingsModal } from "./SettingsModal";
import { SearchModal } from "./SearchModal";
import { ExamDashboardView } from "./ExamDashboardView";
import { ExamMockRunner } from "./ExamMockRunner";
import type { HydratedTrackBundle } from "@/lib/tracks/queries";
import type { AppSettings } from "@/lib/types";
import type { UserProfile } from "@/types/study-studio-v5";

interface TrackWorkspaceClientProps {
  initialBundle: HydratedTrackBundle;
  initialSettings: AppSettings;
  initialUser?: UserProfile | null;
  userCount?: number;
}

const TRACK_TYPE_META = {
  exam: {
    label: "Exam Track",
    badgeClass: "border-orange-200 bg-[#fff7ed] text-[#9a3412]",
    Icon: GraduationCap,
  },
} as const;

export function TrackWorkspaceClient({
  initialBundle,
  initialSettings,
  initialUser,
  userCount,
}: TrackWorkspaceClientProps) {
  const [bundle, setBundle] = useState<HydratedTrackBundle>(initialBundle);
  const [settings, setSettings] = useState<AppSettings>(initialSettings);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [mockStageId, setMockStageId] = useState<string | null>(null);

  const refreshTrack = useCallback(async () => {
    const res = await fetch(`/api/tracks/${bundle.track.id}`, {
      cache: "no-store",
    });
    if (res.ok) {
      const data = (await res.json()) as HydratedTrackBundle;
      if (data?.track?.id) {
        setBundle(data);
      }
    }
  }, [bundle.track.id]);

  const meta = TRACK_TYPE_META.exam;
  const TrackIcon = meta.Icon;

  const activeMockStage =
    mockStageId !== null
      ? bundle.stages.find((s) => s.id === mockStageId) ?? bundle.stages[0] ?? null
      : null;

  return (
    <div className="flex min-h-screen flex-col bg-[#faf8f5]">
      <TopBar
        settings={settings}
        initialUser={initialUser}
        userCount={userCount}
        activeExamTitle={bundle.track.title}
        activeTargetDate={bundle.track.target_date}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenSearch={() => setSearchOpen(true)}
      />

      <div className="border-b border-[#e5dfd5] bg-white/80 px-4 py-3 sm:px-6">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#e5dfd5] bg-[#faf8f5] px-2.5 py-1.5 text-xs font-medium text-[#57534e] hover:bg-[#f3efe9] hover:text-[#1c1917]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              All Tracks &amp; Subjects
            </Link>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${meta.badgeClass}`}
            >
              <TrackIcon className="h-3 w-3" />
              {meta.label}
            </span>
          </div>
          <span className="text-xs text-[#78716c]">
            {bundle.track.daily_minutes} min/day budget
            {bundle.track.target_date ? ` · Target ${bundle.track.target_date}` : ""}
          </span>
        </div>
      </div>

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6">
        <ExamDashboardView
          track={bundle.track}
          stages={bundle.stages}
          sections={bundle.sections}
          milestones={bundle.milestones}
          subjectLinks={bundle.subjectLinks}
          subjects={bundle.subjects}
          attempts={bundle.attempts}
          onTrackUpdated={refreshTrack}
          onLaunchMock={(stageId) => {
            const chosenId = stageId ?? bundle.stages[0]?.id ?? null;
            if (chosenId) setMockStageId(chosenId);
          }}
        />
      </main>

      {activeMockStage && (
        <ExamMockRunner
          trackId={bundle.track.id}
          stage={activeMockStage}
          sections={(() => {
            const matched = bundle.sections.filter(
              (s) => s.stage_id === activeMockStage.id
            );
            return matched.length > 0 ? matched : bundle.sections;
          })()}
          open={Boolean(activeMockStage)}
          onClose={() => setMockStageId(null)}
          onAttemptSaved={async () => {
            await refreshTrack();
          }}
          onErrorLogsSaved={async () => {
            await refreshTrack();
          }}
        />
      )}

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        onSaved={(next) => setSettings(next)}
      />

      <SearchModal open={searchOpen} onClose={() => setSearchOpen(false)} />
    </div>
  );
}
