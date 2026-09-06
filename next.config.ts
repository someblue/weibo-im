import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  // Loopback needs no gzip, and compression would buffer the agent SSE stream (ADR-0003 D9).
  compress: false,
  // The ACP SDK is ESM and only ever runs in Node; keep it out of the server bundle.
  serverExternalPackages: ["@agentclientprotocol/sdk"],
  outputFileTracingExcludes: {
    "/*": ["./.local/**/*", "./.env*", "./.git/**/*", "./test-results/**/*", "./docs/**/*", "./tests/**/*", "./gemini-*.log", "./src-tauri/**/*", "./artifacts/**/*"],
  },
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
