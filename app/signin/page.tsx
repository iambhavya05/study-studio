import { Suspense } from "react";
import { connection } from "next/server";
import {
  BookMarked,
  FileText,
  Layers3,
  MailCheck,
  ShieldCheck,
} from "lucide-react";
import { isLocalGuestAllowed } from "@/lib/auth/session";
import { SignInCard } from "@/components/SignInCard";

interface SignInSearchParams {
  callbackUrl?: string;
  reason?: string;
  error?: string;
  verified?: string;
  tab?: string;
}

const HIGHLIGHTS = [
  {
    icon: Layers3,
    title: "Isolated Workspaces",
    description:
      "Every account holds its own subjects, exam tracks, syllabi, annotations, and mock attempts.",
    tint: "text-[#9a3412]",
  },
  {
    icon: FileText,
    title: "Scoped Drive PDF Sync",
    description:
      "Requests only Google’s drive.file scope so Study Studio accesses only PDFs it creates or uploads.",
    tint: "text-[#0f766e]",
  },
  {
    icon: MailCheck,
    title: "Verified Email & Google Sign-On",
    description:
      "Create an account with single-use email verification or sign in directly with Google OAuth.",
    tint: "text-[#9a3412]",
  },
  {
    icon: ShieldCheck,
    title: "Focused, Private Reading",
    description:
      "Bite-sized chunks, full-text knowledge search, and exam review structured for calm daily progress.",
    tint: "text-[#0f766e]",
  },
] as const;

async function SignInContent({
  searchParams,
}: {
  searchParams: Promise<SignInSearchParams>;
}) {
  await connection();
  const params = await searchParams;
  const allowLocalGuest = isLocalGuestAllowed();
  const initialTab = params.tab === "signup" ? "signup" : "signin";

  return (
    <main className="min-h-screen bg-[#faf8f5] text-[#1c1917]">
      <div className="mx-auto grid min-h-screen max-w-6xl items-center gap-10 px-4 py-8 sm:px-6 lg:grid-cols-[minmax(0,1.08fr)_minmax(0,0.92fr)] lg:gap-14 lg:px-10 lg:py-12">
        {/* Left editorial Warm Scholarly overview panel (desktop) */}
        <section
          aria-label="Study Studio overview"
          className="hidden lg:flex lg:flex-col lg:justify-between lg:pr-4"
        >
          <div>
            <div className="inline-flex items-center gap-2 rounded-full border border-[#e5dfd5] bg-white px-3 py-1 text-xs font-medium text-[#57534e]">
              <BookMarked
                className="h-3.5 w-3.5 text-[#9a3412]"
                aria-hidden="true"
              />
              <span>Study Studio</span>
              <span className="text-[#d6cbbd]" aria-hidden="true">
                ·
              </span>
              <span className="text-[#1c1917]">Private Workspace</span>
            </div>

            <h2 className="mt-7 max-w-xl font-serif text-4xl font-medium leading-[1.14] tracking-tight text-[#1c1917] xl:text-[2.75rem]">
              Quiet depth for serious reading, exam tracks, and research.
            </h2>

            <p className="mt-4 max-w-lg text-[15px] leading-relaxed text-[#57534e]">
              Bring syllabi, PDFs, notes, and revision queues into a single calm
              workspace — built with isolated per-user storage and scoped Google
              Drive sync.
            </p>

            <ul className="mt-9 divide-y divide-[#e5dfd5] border-y border-[#e5dfd5]">
              {HIGHLIGHTS.map(({ icon: Icon, title, description, tint }) => (
                <li key={title} className="flex items-start gap-3.5 py-4">
                  <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#e5dfd5] bg-white">
                    <Icon className={`h-4 w-4 ${tint}`} aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-[#1c1917]">
                      {title}
                    </p>
                    <p className="mt-0.5 text-xs leading-relaxed text-[#57534e]">
                      {description}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </div>

          <p className="mt-8 text-xs text-[#57534e]">
            Warm Scholarly Edition · Isolated workspaces with explicit
            verification
          </p>
        </section>

        {/* Right sign-in / create-account dashboard card */}
        <div className="flex w-full items-center justify-center lg:justify-end">
          <SignInCard
            callbackUrl={params.callbackUrl}
            reason={params.reason}
            error={params.error}
            verified={params.verified}
            initialTab={initialTab}
            allowLocalGuest={allowLocalGuest}
          />
        </div>
      </div>
    </main>
  );
}

export default function SignInPage({
  searchParams,
}: {
  searchParams: Promise<SignInSearchParams>;
}) {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-[#faf8f5] text-sm text-[#57534e]">
          Loading sign-in…
        </div>
      }
    >
      <SignInContent searchParams={searchParams} />
    </Suspense>
  );
}
