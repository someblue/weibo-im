import type { NextConfig } from "next";

const isExport = process.env.NEXT_EXPORT === "true";

const nextConfig: NextConfig = {
  ...(isExport ? { output: "export" } : {}),
  outputFileTracingExcludes: {
    "/*": ["./.local/**/*", "./.env*", "./.git/**/*", "./test-results/**/*", "./docs/**/*", "./tests/**/*", "./gemini-*.log"],
  },
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
