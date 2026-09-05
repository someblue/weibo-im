import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingExcludes: {
    "/*": ["./.local/**/*", "./.env*", "./.git/**/*", "./test-results/**/*", "./docs/**/*", "./tests/**/*", "./gemini-*.log", "./src-tauri/**/*", "./artifacts/**/*"],
  },
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
