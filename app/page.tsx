import { Suspense } from "react";
import { connection } from "next/server";
import {
  getPublicSettings,
  listSubjects,
  LOCAL_GUEST_USER_ID,
} from "@/lib/db";
import { requireUser, getDbUserScope } from "@/lib/auth/session";
import { listTrackSummariesForUser } from "@/lib/tracks/queries";
import { SubjectLibrary } from "@/components/SubjectLibrary";

async function HomeContent() {
  await connection();
  const user = await requireUser();
  const scope = getDbUserScope(user.id);
  const effectiveUserId = scope ?? LOCAL_GUEST_USER_ID;
  const subjects = listSubjects(scope);
  const tracks = listTrackSummariesForUser(effectiveUserId, scope);
  const settings = getPublicSettings(scope);
  return (
    <SubjectLibrary
      initialSubjects={subjects}
      initialTracks={tracks}
      initialSettings={settings}
      initialUser={user}
      userCount={1}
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
