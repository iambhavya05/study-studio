import { Suspense } from "react";
import { connection } from "next/server";
import { getPublicSettings, listSubjects } from "@/lib/db";
import { SubjectLibrary } from "@/components/SubjectLibrary";

async function HomeContent() {
  await connection();
  const subjects = listSubjects();
  const settings = getPublicSettings();
  return (
    <SubjectLibrary initialSubjects={subjects} initialSettings={settings} />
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
