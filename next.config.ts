import type { NextConfig } from "next";
import path from "path";
const withPWA = require('next-pwa')({
  dest: 'public',
  disable: process.env.NODE_ENV === 'development',
  register: true,
  skipWaiting: true,
});

const nextConfig: NextConfig = {
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          {
            key: "Cross-Origin-Opener-Policy",
            value: "same-origin-allow-popups",
          },
          {
            key: "X-Content-Type-Options",
            value: "nosniff",
          },
          {
            key: "X-Frame-Options",
            value: "DENY",
          },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(self), geolocation=(self), microphone=()",
          },
        ],
      },
    ];
  },
  webpack: (config) => {
    // Work around upstream typo in @scure/bip39@2.0.1 package.json exports ("traditional-chinesejss")
    config.resolve.alias = {
      ...(config.resolve.alias || {}),
      "@scure/bip39/wordlists/traditional-chinese.js": path.join(
        path.dirname(require.resolve("@scure/bip39")),
        "wordlists/traditional-chinese.js"
      ),
    };
    return config;
  },
};

export default withPWA(nextConfig);
