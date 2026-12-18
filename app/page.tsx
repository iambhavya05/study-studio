import { Suspense } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import {
  countUsers,
  getPublicSettings,
  listSubjects,
  LOCAL_GUEST_USER_ID,
} from "@/lib/db";
import { ReconsentRequiredError } from "@/lib/auth/google-tokens";
import {
  getDbUserScope,
  isLocalGuestAllowed,
  requireUser,
  UnauthorizedError,
} from "@/lib/auth/session";
import { listTrackSummariesForUser } from "@/lib/tracks/queries";
import { SubjectLibrary } from "@/components/SubjectLibrary";

async function HomeContent() {
  await connection();
  let user;
  try {
    user = await requireUser();
  } catch (err) {
    if (err instanceof ReconsentRequiredError) {
      redirect("/signin?reason=reconsent");
    }
    if (err instanceof UnauthorizedError && !isLocalGuestAllowed()) {
      redirect("/signin");
    }
    throw err;
  }
  const scope = getDbUserScope(user.id);
  const effectiveUserId = scope ?? LOCAL_GUEST_USER_ID;
  const [subjects, tracks, settings, totalUsers] = await Promise.all([
    listSubjects(scope),
    listTrackSummariesForUser(effectiveUserId, scope),
    getPublicSettings(scope),
    countUsers(),
  ]);
  return (
    <SubjectLibrary
      initialSubjects={subjects}
      initialTracks={tracks}
      initialSettings={settings}
      initialUser={user}
      userCount={Math.max(1, totalUsers)}
    />
  );
}

export default function HomePage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-[#faf8f5] text-sm text-[#57534e]">
          Loading Study Studio…
        </div>
      }
    >
      <HomeContent />
    </Suspense>
  );
}
