import type { Metadata, Viewport } from "next";
import { IBM_Plex_Mono, Inter, Inter_Tight, Newsreader, Noto_Sans_Devanagari, Noto_Sans_Gujarati } from "next/font/google";
import "./globals.css";
import { INTRO_HEAD_SCRIPT, IntroSplash } from "@/components/intro-splash";
import { SHELL_HEAD_SCRIPT } from "@/components/theme";

// Swiss editorial type (docs/ui-theme.md). All four are free (SIL Open Font License) and self-hosted by Next.js at build
// time, so nothing is fetched from Google when the app runs. Inter Tight stands in for Neue Haas Grotesk / Helvetica Now
// (paid fonts that cannot be bundled without a licence); Newsreader is for a few editorial headlines; IBM Plex Mono for
// money and references; Inter for small metadata.
const ui = Inter_Tight({ subsets: ["latin"], display: "swap", variable: "--font-ui" });
const editorial = Newsreader({ subsets: ["latin"], display: "swap", variable: "--font-editorial", style: ["normal", "italic"] });
const figures = IBM_Plex_Mono({ subsets: ["latin"], display: "swap", variable: "--font-figures", weight: ["400", "500", "600"] });
const inter = Inter({ subsets: ["latin"], display: "swap", variable: "--font-inter", preload: false });
// Indian scripts (design spec): declared here, but each font file carries a unicode-range, so a browser downloads it
// only when Devanagari or Gujarati text is on the screen, which is when Hindi or Gujarati is chosen.
const deva = Noto_Sans_Devanagari({ subsets: ["devanagari"], display: "swap", variable: "--font-deva", preload: false });
const guj = Noto_Sans_Gujarati({ subsets: ["gujarati"], display: "swap", variable: "--font-guj", preload: false });

export const metadata: Metadata = {
  title: { default: "AccuLedger", template: "%s · AccuLedger" },
  description: "Beyond numbers. Built on trust. GST, ledger and verification for Indian businesses.",
  applicationName: "AccuLedger",
  // icon.svg, apple-icon.png and favicon.ico in this folder are picked up by Next.js automatically.
  manifest: "/manifest.webmanifest",
};
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f6f3ec" },
    { media: "(prefers-color-scheme: dark)", color: "#121413" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // data-theme, data-intro and al-intro-lock are set by the head scripts before React hydrates.
    <html lang="en-IN" className={`${ui.variable} ${editorial.variable} ${figures.variable} ${inter.variable} ${deva.variable} ${guj.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: SHELL_HEAD_SCRIPT + INTRO_HEAD_SCRIPT }} />
      </head>
      <body>
        <IntroSplash />
        {children}
      </body>
    </html>
  );
}
