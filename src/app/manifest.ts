import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "AccuLedger",
    short_name: "AccuLedger",
    description: "Beyond numbers. Built on trust.",
    start_url: "/",
    display: "standalone",
    background_color: "#01373C",
    theme_color: "#01373C",
    icons: [
      { src: "/brand/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/brand/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/brand/logo-tile.svg", sizes: "any", type: "image/svg+xml" },
    ],
  };
}
