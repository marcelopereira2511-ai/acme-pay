import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { StyleNonce } from "../components/StyleNonce";
import "./globals.css";

export const metadata: Metadata = {
  title: "Acme Pay",
  description: "Test-mode payments dashboard. No real money, no card data.",
};

interface RootLayoutProps {
  children: ReactNode;
}

export default function RootLayout({ children }: RootLayoutProps) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body>
        <StyleNonce />
        {children}
      </body>
    </html>
  );
}
