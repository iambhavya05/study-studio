import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  allowedDevOrigins: ["*.trycloudflare.com", "192.168.1.14"],
  cacheComponents: true,
  partialPrefetching: true,
  serverExternalPackages: [
    "better-sqlite3",
    "pdf-parse",
    "jsdom",
    "@mozilla/readability",
    "pdfjs-dist",
    "@napi-rs/canvas",
    "tesseract.js",
  ],
  images: {
    unoptimized: true,
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
