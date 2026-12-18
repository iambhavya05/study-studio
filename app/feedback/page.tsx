import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { FeedbackInboxClient } from "@/components/feedback/FeedbackInboxClient";

export const metadata: Metadata = {
  title: "Beta Feedback Inbox — Study Studio",
  description:
    "Review beta tester element pins, session timelines, and synthesize Antigravity engineering prompts with Gemini Helium.",
};

async function FeedbackInboxContent() {
  await connection();
  return <FeedbackInboxClient />;
}

export default function FeedbackPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-[#faf8f5] text-sm text-[#57534e]">
          Loading Beta Feedback Inbox…
        </div>
      }
    >
      <FeedbackInboxContent />
    </Suspense>
  );
}
