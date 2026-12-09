import Link from "next/link";
import { hubConfig } from "@/hub.config";
import { asAnon } from "@/lib/db";
import { listNamespaces, recommendations, searchTools } from "@/lib/queries";
import { ToolCard, ToolGrid } from "./_components/tool-card";
import { VerifiedMark } from "./_components/badges";

export const dynamic = "force-dynamic";

export default async function Home() {
  const [picks, popular, fresh, namespaces] = await asAnon((db) => Promise.all([
    recommendations(db),
    searchTools(db, { sort: "popular", perPage: 6 }),
    searchTools(db, { sort: "updated", perPage: 6 }),
    listNamespaces(db),
  ]));
  const featured = picks.filter((p) => !hubConfig.featuredBy || p.by_namespace_id === hubConfig.featuredBy).slice(0, 6);
  const featuredBy = picks.find((p) => p.by_namespace_id === hubConfig.featuredBy)?.by_name;
  const tools = namespaces.reduce((n, x) => n + x.tools, 0);

  return (
    <div className="space-y-12">
      <section className="py-6 sm:py-10">
        <h1 className="max-w-2xl text-3xl font-bold tracking-tight sm:text-4xl">{hubConfig.tagline}</h1>
        <p className="mt-3 max-w-2xl text-muted">
          {tools} tools from {namespaces.length} publishers. Every version is a tagged GitHub release, and the hub
          checks every file&apos;s checksum before it is listed.
        </p>
        <form action="/tools" className="mt-6 flex max-w-xl gap-2">
          <input name="q" type="search" placeholder="Search parsers, themes, plugins…" aria-label="Search tools" className="input py-2.5 text-base" />
          <button className="btn btn-primary px-5">Search</button>
        </form>
      </section>

      {featured.length > 0 && (
        <section>
          <SectionHead title={`Recommended by ${featuredBy ?? "the hub"}`} href="/recommended" />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {featured.map((t) => <div key={t.id} className="relative min-w-0"><ToolCard tool={t} note={t.note} /></div>)}
          </div>
        </section>
      )}

      <section>
        <SectionHead title="Popular" href="/tools?sort=popular" />
        <ToolGrid tools={popular.tools} />
      </section>

      <section>
        <SectionHead title="Recently updated" href="/tools?sort=updated" />
        <ToolGrid tools={fresh.tools} />
      </section>

      <section>
        <SectionHead title="Publishers" href="/namespaces" />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {namespaces.filter((n) => n.tools > 0 || !n.parent_id).slice(0, 6).map((n) => (
            <Link key={n.id} href={`/n/${n.id}`} className="card p-4 hover:border-accent">
              <p className="font-semibold">{n.name} <VerifiedMark verified={n.verified} /></p>
              <p className="text-xs text-muted">{n.kind} · {n.tools} tools</p>
              {n.description && <p className="mt-2 line-clamp-2 text-sm text-muted">{n.description}</p>}
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}

function SectionHead({ title, href }: { title: string; href: string }) {
  return (
    <div className="mb-4 flex items-baseline justify-between">
      <h2 className="text-lg font-semibold">{title}</h2>
      <Link href={href} className="link text-sm">See all →</Link>
    </div>
  );
}
