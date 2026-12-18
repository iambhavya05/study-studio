import type { Metadata } from "next";
import { Suspense } from "react";
import { Geist, Geist_Mono, Newsreader, Noto_Sans_Devanagari } from "next/font/google";
import { FeedbackWidget } from "@/components/feedback/FeedbackWidget";
import { ThemeSyncBootstrap } from "@/components/ThemeSyncBootstrap";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const newsreader = Newsreader({
  variable: "--font-newsreader",
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  style: ["normal", "italic"],
});

const notoDevanagari = Noto_Sans_Devanagari({
  variable: "--font-devanagari",
  subsets: ["devanagari"],
  weight: ["400", "500", "600", "700"],
});

export const metadata: Metadata = {
  title: "Study Studio — Local-First Bite-Sized Study & Knowledge Engine",
  description:
    "Ingest multi-format study material, study one bite-sized chunk at a time with BYOK Gemini comprehension, flag anomalies, and search everything locally with SQLite FTS5.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} ${newsreader.variable} ${notoDevanagari.variable} h-full antialiased`}
    >
      <head>
        <meta name="color-scheme" content="light dark" />
        <script
          dangerouslySetInnerHTML={{
            __html:
              '(function(){try{var v=localStorage.getItem("color-scheme");var m=document.querySelector(\'meta[name="color-scheme"]\');if(m&&(v==="light"||v==="dark")){m.setAttribute("content",v);}}catch(e){}})();',
          }}
        />
      </head>
      <body className="min-h-full flex flex-col bg-[#faf8f5] text-[#1c1917]">
        {children}
        <Suspense fallback={null}>
          <ThemeSyncBootstrap />
          <FeedbackWidget />
        </Suspense>
      </body>
    </html>
  );
}
