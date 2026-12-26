import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Next.js starter for the Leap API",
  description:
    "A one-page demo of @leap-ai/sdk. It makes images, video and speech with a server-side API key, a quote before each run and Upstash Redis spend caps.",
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
