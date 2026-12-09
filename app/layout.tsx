import type { Metadata } from "next";
import Link from "next/link";
import { hubConfig } from "@/hub.config";
import { Header } from "./_components/header";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(hubConfig.base_url ?? "http://localhost:3000"),
  title: { default: hubConfig.name, template: `%s · ${hubConfig.name}` },
  description: hubConfig.description,
  openGraph: { siteName: hubConfig.name, type: "website" },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">
        <Header />
        <main className="mx-auto max-w-6xl px-4 py-6 sm:py-8">{children}</main>
        <footer className="mx-auto max-w-6xl px-4 pb-10 pt-4 text-xs text-muted">
          <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-line pt-4">
            <span>{hubConfig.name}</span>
            <Link href="/about" className="hover:underline">How listings are vetted</Link>
            <Link href="/namespaces" className="hover:underline">Publishers</Link>
            <Link href="/api/v1/tools" className="hover:underline">API</Link>
          </div>
        </footer>
      </body>
    </html>
  );
}
