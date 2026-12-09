import type { Metadata } from "next";
import Link from "next/link";
import { asAnon } from "@/lib/db";
import { recommendations } from "@/lib/queries";
import { VerifiedMark } from "../_components/badges";
import { ToolCard } from "../_components/tool-card";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Recommended" };

export default async function Recommended() {
  const picks = await asAnon(recommendations);
  const by = new Map<string, typeof picks>();
  for (const p of picks) by.set(p.by_namespace_id, [...(by.get(p.by_namespace_id) ?? []), p]);
  return (
    <div className="space-y-10">
      <header className="max-w-2xl space-y-2">
        <h1 className="text-2xl font-bold">Recommended</h1>
        <p className="text-sm text-muted">
          Tools a publisher vouches for. Recommendations live in each publisher&apos;s catalog entry, so adding one is a reviewed change like any other.
        </p>
      </header>
      {by.size === 0 && <p className="card p-8 text-center text-sm text-muted">No recommendations yet.</p>}
      {[...by].map(([id, tools]) => (
        <section key={id}>
          <h2 className="mb-3 font-semibold">
            <Link href={`/n/${id}`} className="hover:underline">{tools[0].by_name}</Link> <VerifiedMark verified={tools[0].by_verified} />
          </h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {tools.map((t) => <div key={t.id} className="relative min-w-0"><ToolCard tool={t} note={t.note} /></div>)}
          </div>
        </section>
      ))}
    </div>
  );
}
