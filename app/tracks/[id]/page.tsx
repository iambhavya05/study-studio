import { Suspense } from "react";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import {
  getPublicSettings,
  LOCAL_GUEST_USER_ID,
  runWithUserScope,
} from "@/lib/db";
import { getDbUserScope, requireUser } from "@/lib/auth/session";
import { loadHydratedTrackBundle } from "@/lib/tracks/queries";
import { TrackWorkspaceClient } from "@/components/TrackWorkspaceClient";

async function TrackWorkspaceContent({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await connection();
  const user = await requireUser();
  const scope = getDbUserScope(user.id);
  const effectiveUserId = scope ?? LOCAL_GUEST_USER_ID;

  const { id } = await params;

  const data = runWithUserScope(scope, () => {
    const bundle = loadHydratedTrackBundle(id, effectiveUserId, scope);
    if (!bundle) return null;
    const settings = getPublicSettings(scope);
    return { bundle, settings };
  });

  if (!data) {
    notFound();
  }

  return (
    <TrackWorkspaceClient
      initialBundle={data.bundle}
      initialSettings={data.settings}
      initialUser={user}
      userCount={1}
    />
  );
}

export default function TrackPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-[#faf8f5] text-sm text-[#57534e]">
          Loading Track Workspace…
        </div>
      }
    >
      <TrackWorkspaceContent params={params} />
    </Suspense>
  );
}
