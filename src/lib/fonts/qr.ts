import localFont from "next/font/local";

const allura = localFont({
  src: "./assets/allura-normal.woff2",
  weight: "400",
  variable: "--font-allura",
  display: "swap",
});

const greatVibes = localFont({
  src: "./assets/great-vibes-normal.woff2",
  weight: "400",
  variable: "--font-great-vibes",
  display: "swap",
});

const playfair = localFont({
  src: [
    { path: "./assets/playfair-display-normal.woff2", weight: "400 500", style: "normal" },
    { path: "./assets/playfair-display-italic.woff2", weight: "400 500", style: "italic" },
  ],
  variable: "--font-playfair",
  display: "swap",
  adjustFontFallback: "Times New Roman",
});

/** Fontes decorativas — apenas admin (QR / PDF), não no site público */
export const qrFontClassName = `${allura.variable} ${greatVibes.variable} ${playfair.variable}`;
