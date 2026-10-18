import type { Metadata, Viewport } from "next";
import { DemoBanner } from "@/components/DemoBanner";
import { I18nProvider } from "@/lib/i18n";
import { SessionProvider } from "@/lib/session";
import "./globals.css";

export const metadata: Metadata = { title: "IZDAR Industrial" };
export const viewport: Viewport = {
  width: "device-width", initialScale: 1,
  themeColor: [{ media: "(prefers-color-scheme: light)", color: "#f5f7fb" }, { media: "(prefers-color-scheme: dark)", color: "#14181f" }],
};

// Applies the saved theme and language before first paint so there is no flash.
const preferencesScript = `try{var d=document.documentElement,t=localStorage.getItem("izdar.theme"),l=localStorage.getItem("izdar.lang");` +
  `if(t!=="light"&&t!=="dark")t=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";d.dataset.theme=t;` +
  `if(l==="kk"||l==="en")d.lang=l}catch(e){}`;

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ru" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: preferencesScript }} /></head>
      <body><I18nProvider><DemoBanner /><SessionProvider>{children}</SessionProvider></I18nProvider></body>
    </html>
  );
}
