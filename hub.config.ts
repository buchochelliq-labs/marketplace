import type { HubConfig } from "@/lib/catalog/model";

/**
 * This hub's settings. Everything specific to one deployment lives here (and
 * in the database); fork the repo, change this file, and the same app runs
 * a different community.
 */
export const hubConfig: HubConfig & {
  tagline: string;
  /** The namespace whose recommendations headline the home page. */
  featuredBy?: string;
  /** Namespace ids nobody may create, beyond any that already exist. */
  reservedNamespaces: string[];
} = {
  schema_version: 1,
  name: "Buchochelliq Labs Marketplace",
  tagline: "Tools, plugins and ideas from the Buchochelliq Labs community.",
  description:
    "A marketplace for tools and plugins across Buchochelliq Labs projects, with reviews, ratings and downloads.",
  base_url: process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000",
  featuredBy: "buchochelliq-labs",
  reservedNamespaces: ["admin", "api", "hub", "official", "staff", "support", "new", "settings", "feeds"],
  // Must match public.tiers (supabase/migrations), lowest trust first.
  tiers: [
    { id: "community", label: "Community", description: "Listed after review; not rebuilt or audited by the hub." },
    { id: "reviewed", label: "Approved", description: "A reviewer rebuilt it from source and got the same bytes." },
    { id: "official", label: "Official", description: "Built and published by the namespace's own organization." },
  ],
  tags: { policy: "open" },
  // Feeds serve part of the catalog in an existing ecosystem's own format, at
  // /feeds/<id>/<path>. The ecosystems' own repos stay their clients' roots of
  // trust: they sync from these feeds and keep their vet gates and signing.
  feeds: [
    { id: "intentumdiff", format: "intentumdiff-registry", select: { namespaces: ["intentumdiff"] } },
    { id: "rs-rich", format: "rs-rich-marketplace", select: { namespaces: ["rs-rich"] } },
  ],
};
