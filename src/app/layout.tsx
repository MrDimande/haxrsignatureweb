import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { buildSiteMetadata } from "@/lib/seo";
import "./globals.css";

const fraunces = localFont({
  src: "../lib/fonts/assets/fraunces-normal.woff2",
  weight: "400 600",
  variable: "--font-fraunces",
  display: "swap",
  adjustFontFallback: "Times New Roman",
});

const sourceSans = localFont({
  src: "../lib/fonts/assets/source-sans-3-normal.woff2",
  weight: "400 600",
  variable: "--font-source-sans",
  display: "swap",
});

export const metadata: Metadata = buildSiteMetadata();

export const viewport: Viewport = {
  themeColor: "#080706",
  width: "device-width",
  initialScale: 1,
  colorScheme: "light",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="pt-MZ"
      className={`${fraunces.variable} ${sourceSans.variable}`}
      suppressHydrationWarning
    >
      <body
        className="bg-brand-ivory text-brand-text-dark font-sans antialiased"
        suppressHydrationWarning
      >
        {children}
      </body>
    </html>
  );
}
