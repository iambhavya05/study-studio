import { Suspense } from "react";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import {
  getPublicSettings,
  getSubject,
  getSubjectDashboardData,
  listAnomaliesBySubject,
  listChunksBySubject,
  listEvaluationsBySubject,
  listNotesBySubject,
  listSourcesBySubject,
  LOCAL_GUEST_USER_ID,
  runWithUserScope,
} from "@/lib/db";
import { getDbUserScope, requireUser } from "@/lib/auth/session";
import { listMaterialsBySubject } from "@/lib/materials/store";
import { listHighlights } from "@/lib/highlights/store";
import {
  listVideoBookmarksBySubject,
  listVideoWatchStatesBySubject,
} from "@/lib/youtube-store";
import { listObjectivesWithMetrics } from "@/lib/objectives-store";
import { listLinkedTracksForSubject } from "@/lib/tracks/queries";
import { StudyWorkspace } from "@/components/StudyWorkspace";

async function SubjectWorkspaceContent({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ chunk?: string }>;
}) {
  await connection();
  const user = await requireUser();
  const scope = getDbUserScope(user.id);
  const effectiveUserId = scope ?? LOCAL_GUEST_USER_ID;

  const { id } = await params;
  const { chunk } = await searchParams;

  const data = runWithUserScope(scope, () => {
    const subject = getSubject(id, scope);
    if (!subject) {
      return null;
    }

    return {
      subject,
      sources: listSourcesBySubject(id),
      chunks: listChunksBySubject(id),
      anomalies: listAnomaliesBySubject(id),
      notes: listNotesBySubject(id),
      evaluations: listEvaluationsBySubject(id),
      dashboard: getSubjectDashboardData(id),
      settings: getPublicSettings(scope),
      materials: listMaterialsBySubject(id),
      highlights: listHighlights({ subjectId: id }),
      videoStates: listVideoWatchStatesBySubject(id),
      videoBookmarks: listVideoBookmarksBySubject(id),
      objectives: listObjectivesWithMetrics(id),
      linkedTracks: listLinkedTracksForSubject(id, effectiveUserId),
    };
  });

  if (!data) {
    notFound();
  }

  return (
    <StudyWorkspace
      initialSubject={data.subject}
      initialSources={data.sources}
      initialChunks={data.chunks}
      initialAnomalies={data.anomalies}
      initialNotes={data.notes}
      initialEvaluations={data.evaluations}
      initialDashboard={data.dashboard}
      initialSettings={data.settings}
      initialMaterials={data.materials}
      initialHighlights={data.highlights}
      initialVideoStates={data.videoStates}
      initialVideoBookmarks={data.videoBookmarks}
      initialObjectives={data.objectives}
      initialLinkedTracks={data.linkedTracks}
      requestedChunkId={chunk}
      initialUser={user}
      userCount={1}
    />
  );
}

export default function SubjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ chunk?: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-[#faf8f5] text-sm text-[#57534e]">
          Loading study workspace…
        </div>
      }
    >
      <SubjectWorkspaceContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}
