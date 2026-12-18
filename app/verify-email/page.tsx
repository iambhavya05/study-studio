import { Suspense } from "react";
import { connection } from "next/server";
import { VerifyEmailClient } from "@/components/VerifyEmailClient";

interface VerifyEmailSearchParams {
  token?: string;
  error?: string;
}

async function VerifyEmailContent({
  searchParams,
}: {
  searchParams: Promise<VerifyEmailSearchParams>;
}) {
  await connection();
  const params = await searchParams;

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-[#faf8f5] px-4 py-12 text-[#1c1917]">
      <VerifyEmailClient token={params.token} initialError={params.error} />
    </main>
  );
}

export default function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<VerifyEmailSearchParams>;
}) {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-[#faf8f5] text-sm text-[#57534e]">
          Loading verification…
        </div>
      }
    >
      <VerifyEmailContent searchParams={searchParams} />
    </Suspense>
  );
}
