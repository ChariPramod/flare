import type { NextConfig } from 'next';
const config: NextConfig = {
  poweredByHeader: false,
  devIndicators: false,
  experimental: { staleTimes: { dynamic: 300 } },
};
export default config;
