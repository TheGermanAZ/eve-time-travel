import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "eve Time-Travel DevTools",
  description:
    "Live eve agent session plus a time-travel inspector: step waterfall, token curve, counterfactual forks, trajectory diffs, and 1-click eve eval export.",
};

export const viewport: Viewport = {
  themeColor: "#000000",
  colorScheme: "dark",
};

export default function RootLayout({ children }: { readonly children: ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-full bg-canvas text-ink antialiased">{children}</body>
    </html>
  );
}
