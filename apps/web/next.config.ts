import path from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Strict Mode double-invokes effects in dev, which would abort the in-flight
  // chat stream on mount. Streaming correctness matters more here.
  reactStrictMode: false,
  poweredByHeader: false,
  // `npm start` builds into its own folder so it never clashes with `npm run dev`.
  distDir: process.env.NEXT_DIST_DIR || '.next',
  outputFileTracingRoot: path.join(__dirname, '../..'),
  eslint: { ignoreDuringBuilds: true },
};

export default nextConfig;
