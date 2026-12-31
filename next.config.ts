import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Lets a second instance (for example `npm run demo`) build into its own
  // folder so it can run next to the normal dev server.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  reactStrictMode: true,
  poweredByHeader: false,
  // Node-only mail libraries are loaded from node_modules at runtime rather than bundled.
  serverExternalPackages: ["pg", "imapflow", "mailparser", "nodemailer", "web-push"],
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
};

export default nextConfig;
