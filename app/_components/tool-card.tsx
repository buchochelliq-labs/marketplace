import Link from "next/link";
import type { ToolCard as Card } from "@/lib/queries";
import { compact, Stars, TierBadge, VerifiedMark } from "./badges";

export function ToolCard({ tool, note }: { tool: Card; note?: string | null }) {
  return (
    <article className="card flex flex-col gap-3 p-4 transition hover:border-accent">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate font-semibold">
            <Link href={`/t/${tool.namespace_id}/${tool.slug}`} className="after:absolute after:inset-0 hover:underline">{tool.name}</Link>
          </h3>
          <p className="truncate text-xs text-muted">
            {tool.namespace_name} <VerifiedMark verified={tool.namespace_verified} /> · {tool.kind}
            {tool.latest_version && <> · v{tool.latest_version}</>}
          </p>
        </div>
        <TierBadge tier={tool.tier} />
      </div>
      <p className="line-clamp-2 text-sm text-muted">{tool.summary}</p>
      {note && <p className="rounded-md bg-accent-soft px-2 py-1 text-xs text-accent">★ {note}</p>}
      <div className="mt-auto flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
        <span title="Score (up votes minus down votes)">▲ {tool.score}</span>
        <span title="Stars">☆ {compact(tool.stars)}</span>
        <span title="Downloads">⇩ {compact(tool.downloads)}</span>
        <Stars value={tool.rating} count={tool.rating_count} />
        {tool.recommended_by.length > 0 && <span className="text-accent" title={`Recommended by ${tool.recommended_by.join(", ")}`}>★ Recommended</span>}
      </div>
    </article>
  );
}

export function ToolGrid({ tools, empty = "No tools match." }: { tools: Card[]; empty?: string }) {
  if (!tools.length) return <p className="card p-8 text-center text-sm text-muted">{empty}</p>;
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {tools.map((t) => <div key={t.id} className="relative min-w-0"><ToolCard tool={t} /></div>)}
    </div>
  );
}
