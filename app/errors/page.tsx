import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { ErrorInboxClient } from "@/components/errors/ErrorInboxClient";

export const metadata: Metadata = {
  title: "Error Inbox — Study Studio",
  description:
    "Auto-captured API errors, AI provider fallbacks, and client runtime exceptions across Study Studio.",
};

async function ErrorInboxContent() {
  await connection();
  return <ErrorInboxClient />;
}

export default function ErrorsPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-[#faf8f5] text-sm text-[#57534e]">
          Loading Error Inbox…
        </div>
      }
    >
      <ErrorInboxContent />
    </Suspense>
  );
}
