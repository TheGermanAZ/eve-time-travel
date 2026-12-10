import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import type { Metadata, Viewport } from "next";
import { Inter_Tight, Source_Code_Pro } from "next/font/google";
import type { ReactNode } from "react";
import { Providers } from "./_components/providers";
import "./globals.css";

const interTight = Inter_Tight({
  variable: "--font-inter-tight",
  weight: ["300", "400"],
  subsets: ["latin"],
  display: "swap",
});

const sourceCodePro = Source_Code_Pro({
  variable: "--font-source-code-pro",
  weight: ["400", "500"],
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "eve Time-Travel DevTools",
  description:
    "Live eve agent session plus a time-travel inspector: step waterfall, token curve, counterfactual forks, trajectory diffs, and 1-click eve eval export.",
};

export const viewport: Viewport = {
  themeColor: "#ffffff",
  colorScheme: "light",
};

export default function RootLayout({ children }: { readonly children: ReactNode }) {
  return (
    <html lang="en" className={`${interTight.variable} ${sourceCodePro.variable}`}>
      {/* Browser extensions (Grammarly and the like) add attributes to <body> before React hydrates. */}
      <body suppressHydrationWarning>
        <Providers>{children}</Providers>
        <Analytics />
        <SpeedInsights />
      </body>
    </html>
  );
}
