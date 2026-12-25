import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Leap Studio Starter — Next.js Multi-Modal AI Template",
  description:
    "Production-ready Next.js starter built on @leap-ai/sdk with server-side API key isolation, quote-first confirmation, Upstash Redis spend caps, and flagship image, video, and voice models.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-neutral-50 text-neutral-950 antialiased dark:bg-neutral-950 dark:text-neutral-50">
        {children}
      </body>
    </html>
  );
}
