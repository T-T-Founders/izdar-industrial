import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = { title: "IZDAR Industrial — Analytics", description: "Industrial data quality prototype" };
export default function RootLayout({children}: Readonly<{children: React.ReactNode}>) { return <html lang="ru"><body>{children}</body></html>; }
