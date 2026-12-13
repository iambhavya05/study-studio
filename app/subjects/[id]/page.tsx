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
} from "@/lib/db";
import { listMaterialsBySubject } from "@/lib/materials/store";
import { listHighlights } from "@/lib/highlights/store";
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

  const subject = getSubject(id);
  if (!subject) {
    notFound();
  }

  const sources = listSourcesBySubject(id);
  const chunks = listChunksBySubject(id);
  const anomalies = listAnomaliesBySubject(id);
  const notes = listNotesBySubject(id);
  const evaluations = listEvaluationsBySubject(id);
  const dashboard = getSubjectDashboardData(id);
  const settings = getPublicSettings();
  const materials = listMaterialsBySubject(id);
  const highlights = listHighlights({ subjectId: id });

  return (
    <StudyWorkspace
      initialSubject={subject}
      initialSources={sources}
      initialChunks={chunks}
      initialAnomalies={anomalies}
      initialNotes={notes}
      initialEvaluations={evaluations}
      initialDashboard={dashboard}
      initialSettings={settings}
      initialMaterials={materials}
      initialHighlights={highlights}
      requestedChunkId={chunk}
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
