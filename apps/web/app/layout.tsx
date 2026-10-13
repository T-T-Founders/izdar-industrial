import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "IZDAR Industrial — Pre-MVP",
  description: "Industrial data integrity and evidence intelligence — prototype",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
