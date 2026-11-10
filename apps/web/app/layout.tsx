import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { headers } from "next/headers";
import { DemoBanner } from "@/components/DemoBanner";
import { I18nProvider } from "@/lib/i18n";
import { SessionProvider } from "@/lib/session";
import "./globals.css";

const inter = localFont({ src: "../public/fonts/InterVariable.woff2", variable: "--font-inter", display: "swap" });

export const metadata: Metadata = { title: "IZDAR Industrial" };
export const viewport: Viewport = {
  width: "device-width", initialScale: 1,
  themeColor: [{ media: "(prefers-color-scheme: light)", color: "#F7F6F2" }, { media: "(prefers-color-scheme: dark)", color: "#141B19" }],
};

// Applies the saved theme and language before first paint so there is no flash.
const preferencesScript = `try{var d=document.documentElement,t=localStorage.getItem("izdar.theme"),l=localStorage.getItem("izdar.lang");` +
  `if(t!=="light"&&t!=="dark")t=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";d.dataset.theme=t;` +
  `if(l==="kk"||l==="en")d.lang=l}catch(e){}`;

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // Set by middleware.ts; the Content-Security-Policy runs only scripts with this nonce.
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="ru" className={inter.variable} suppressHydrationWarning>
      <head><script nonce={nonce} dangerouslySetInnerHTML={{ __html: preferencesScript }} /></head>
      <body><I18nProvider><DemoBanner /><SessionProvider>{children}</SessionProvider></I18nProvider></body>
    </html>
  );
}
