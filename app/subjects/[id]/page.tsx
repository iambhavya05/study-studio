import { Suspense } from "react";
import { notFound, redirect } from "next/navigation";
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
import { getDbClient } from "@/lib/db/client";
import { ReconsentRequiredError } from "@/lib/auth/google-tokens";
import {
  getDbUserScope,
  isLocalGuestAllowed,
  requireUser,
  UnauthorizedError,
} from "@/lib/auth/session";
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
  const { id } = await params;
  const { chunk } = await searchParams;

  let user;
  try {
    user = await requireUser();
  } catch (err) {
    const callbackUrl = encodeURIComponent(
      chunk ? `/subjects/${id}?chunk=${encodeURIComponent(chunk)}` : `/subjects/${id}`
    );
    if (err instanceof ReconsentRequiredError) {
      redirect(`/signin?reason=reconsent&callbackUrl=${callbackUrl}`);
    }
    if (err instanceof UnauthorizedError && !isLocalGuestAllowed()) {
      redirect(`/signin?callbackUrl=${callbackUrl}`);
    }
    throw err;
  }
  const scope = getDbUserScope(user.id);
  const effectiveUserId = scope ?? LOCAL_GUEST_USER_ID;

  const data = await runWithUserScope(scope, async () => {
    const db = await getDbClient();
    return db.transaction(async () => {
      const subject = await getSubject(id, scope);
      if (!subject) {
        return null;
      }

      const sources = await listSourcesBySubject(id);
      const chunks = await listChunksBySubject(id);
      const anomalies = await listAnomaliesBySubject(id);
      const notes = await listNotesBySubject(id);
      const evaluations = await listEvaluationsBySubject(id);
      const dashboard = await getSubjectDashboardData(id);
      const settings = await getPublicSettings(scope);
      const materials = await listMaterialsBySubject(id);
      const highlights = await listHighlights({ subjectId: id });
      const videoStates = await listVideoWatchStatesBySubject(id);
      const videoBookmarks = await listVideoBookmarksBySubject(id);
      const objectives = await listObjectivesWithMetrics(id);
      const linkedTracks = await listLinkedTracksForSubject(
        id,
        effectiveUserId
      );

      return {
        subject,
        sources,
        chunks,
        anomalies,
        notes,
        evaluations,
        dashboard,
        settings,
        materials,
        highlights,
        videoStates,
        videoBookmarks,
        objectives,
        linkedTracks,
      };
    });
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
