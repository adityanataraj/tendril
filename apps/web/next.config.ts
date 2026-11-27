import type { NextConfig } from "next";
import path from "node:path";

const config: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: path.join(import.meta.dirname, "../.."),
  transpilePackages: ["@tendril/core"],
  poweredByHeader: false,
  turbopack: { root: path.join(import.meta.dirname, "../..") },
};

export default config;
