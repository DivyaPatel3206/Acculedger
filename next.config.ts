import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  // Native/WASM OCR + PDF engines must not be bundled.
  serverExternalPackages: ["tesseract.js", "pdfjs-dist", "@napi-rs/canvas", "@aws-sdk/client-s3", "@aws-sdk/s3-request-presigner"],
  partialPrefetching: true,
  // Server actions default to a 1 MB body; invoice uploads are validated up to 15 MB (src/server/files/validate.ts).
  experimental: { serverActions: { bodySizeLimit: "16mb" } },
  async headers() {
    const security = [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(self)" },
      // Conservative CSP that does not restrict Next.js inline scripts; a nonce-based script-src is a follow-up.
      { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'" },
      ...(process.env.NODE_ENV === "production" ? [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }] : []),
    ];
    return [
      { source: "/:path*", headers: security },
      // Buyer bill links (Phase 3): the token is in the address, so never send it on as a referrer, never cache, never index.
      { source: "/b/:path*", headers: [{ key: "Referrer-Policy", value: "no-referrer" }, { key: "Cache-Control", value: "private, no-store" }, { key: "X-Robots-Tag", value: "noindex, nofollow" }] },
      // The intro files carry a version in their name (intro-v1-…): cache them for a year.
      { source: "/intro/:file*", headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }] },
      // On-device bill reader engine files (scripts/copy-ocr-assets.mjs): cache for a day.
      { source: "/ocr/:file*", headers: [{ key: "Cache-Control", value: "public, max-age=86400" }] },
      { source: "/brand/:file*", headers: [{ key: "Cache-Control", value: "public, max-age=86400" }] },
    ];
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
