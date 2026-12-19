import { Suspense } from "react";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import {
  getPublicSettings,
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
import { loadHydratedTrackBundle } from "@/lib/tracks/queries";
import { TrackWorkspaceClient } from "@/components/TrackWorkspaceClient";

async function TrackWorkspaceContent({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await connection();
  const { id } = await params;

  let user;
  try {
    user = await requireUser();
  } catch (err) {
    const callbackUrl = encodeURIComponent(`/tracks/${id}`);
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
      const bundle = await loadHydratedTrackBundle(id, effectiveUserId, scope);
      if (!bundle) return null;
      const settings = await getPublicSettings(scope);
      return { bundle, settings };
    });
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
