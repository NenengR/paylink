import type { Metadata } from "next";
import { IBM_Plex_Mono, Public_Sans, Source_Serif_4 } from "next/font/google";
import Link from "next/link";
import type { ReactNode } from "react";
import { Header } from "@/components/Header";
import { repoUrl } from "@/lib/env";
import { Providers } from "./providers";
import "./globals.css";

// Display: Source Serif 4, the printed-statement voice. Body: Public Sans,
// a workhorse UI face that is deliberately not the default Inter. Mono is
// reserved for on-chain data: addresses, amounts, hashes.
const sourceSerif = Source_Serif_4({ subsets: ["latin"], weight: ["600", "700"], variable: "--font-source-serif", display: "swap" });
const publicSans = Public_Sans({ subsets: ["latin"], weight: ["400", "500", "600", "700"], variable: "--font-public-sans", display: "swap" });
const plexMono = IBM_Plex_Mono({ subsets: ["latin"], weight: ["400", "500", "600"], variable: "--font-plex-mono", display: "swap" });

export const metadata: Metadata = {
  title: { default: "PayLink", template: "%s · PayLink" },
  description: "Accept stablecoin payments with a link. Exact amounts in tUSD8, on-chain receipts, gasless for your customers.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${sourceSerif.variable} ${publicSans.variable} ${plexMono.variable}`}>
      <body>
        <Providers>
          <Header />
          {children}
          <footer className="site-footer">
            <div className="shell">
              <Link href="/docs">Docs</Link>
              <a href={repoUrl} target="_blank" rel="noreferrer">
                GitHub
              </a>
            </div>
          </footer>
        </Providers>
      </body>
    </html>
  );
}
