import type { Metadata } from "next";
import Link from "next/link";
import { hubConfig } from "@/hub.config";
import { asAnon } from "@/lib/db";
import { facets, searchTools, SORTS, type Sort, type ToolQuery } from "@/lib/queries";
import { ToolGrid } from "../_components/tool-card";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Tools" };

type Params = Record<string, string | string[] | undefined>;

const SORT_LABELS: Record<Sort, string> = {
  popular: "Most popular", downloads: "Most downloaded", stars: "Most starred", rating: "Highest rated",
  new: "Newest", updated: "Recently updated", name: "Name",
};

function parse(sp: Params): ToolQuery {
  const one = (k: string) => (Array.isArray(sp[k]) ? sp[k]![0] : (sp[k] as string | undefined)) || undefined;
  const tags = sp.tag === undefined ? [] : Array.isArray(sp.tag) ? sp.tag : [sp.tag];
  const sort = one("sort") as Sort | undefined;
  return {
    q: one("q"), ns: one("ns"), kind: one("kind"), tier: one("tier"), tags,
    sort: sort && sort in SORTS ? sort : undefined, page: Number(one("page") ?? 1) || 1,
  };
}

/** The current query with one parameter changed (undefined removes it). */
function href(q: ToolQuery, change: Partial<Record<"q" | "ns" | "kind" | "tier" | "sort" | "page", string | undefined>> & { toggleTag?: string }) {
  const p = new URLSearchParams();
  const next = { q: q.q, ns: q.ns, kind: q.kind, tier: q.tier, sort: q.sort, ...change };
  for (const k of ["q", "ns", "kind", "tier", "sort"] as const) if (next[k]) p.set(k, String(next[k]));
  let tags = q.tags ?? [];
  if (change.toggleTag) tags = tags.includes(change.toggleTag) ? tags.filter((t) => t !== change.toggleTag) : [...tags, change.toggleTag];
  for (const t of tags) p.append("tag", t);
  if (change.page) p.set("page", change.page);
  const s = p.toString();
  return `/tools${s ? `?${s}` : ""}`;
}

export default async function Tools({ searchParams }: { searchParams: Promise<Params> }) {
  const q = parse(await searchParams);
  const [{ tools, total }, f] = await asAnon((db) => Promise.all([searchTools(db, q), facets(db, q)]));
  const pages = Math.ceil(total / 24);
  const tagGroups = new Map<string, typeof f.tags>();
  for (const t of f.tags) tagGroups.set(t.group_name ?? "Tags", [...(tagGroups.get(t.group_name ?? "Tags") ?? []), t]);
  const tierLabel = (id: string) => hubConfig.tiers.find((t) => t.id === id)?.label ?? id;
  const filtered = !!(q.ns || q.kind || q.tier || q.tags?.length);

  return (
    <div className="grid grid-cols-1 gap-8 lg:grid-cols-[15rem_minmax(0,1fr)]">
      <aside className="order-last min-w-0 space-y-6 text-sm lg:order-none" aria-label="Filters">
        <Facet title="Publisher" items={f.namespaces.map((n) => ({ key: n.id, label: n.name, count: n.tools, active: q.ns === n.id, href: href(q, { ns: q.ns === n.id ? undefined : n.id, page: undefined }) }))} />
        <Facet title="Kind" items={f.kinds.map((k) => ({ key: k.id, label: k.id, count: k.tools, active: q.kind === k.id, href: href(q, { kind: q.kind === k.id ? undefined : k.id, page: undefined }) }))} />
        <Facet title="Trust" items={f.tiers.map((t) => ({ key: t.id, label: tierLabel(t.id), count: t.tools, active: q.tier === t.id, href: href(q, { tier: q.tier === t.id ? undefined : t.id, page: undefined }) }))} />
        {[...tagGroups].map(([group, tags]) => (
          <Facet key={group} title={group[0].toUpperCase() + group.slice(1)} collapsed={tags.length > 12}
            items={tags.map((t) => ({ key: t.id, label: t.label, count: t.tools, active: !!q.tags?.includes(t.id), href: href(q, { toggleTag: t.id, page: undefined }) }))} />
        ))}
      </aside>

      <section className="min-w-0">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold">{q.q ? <>Results for “{q.q}”</> : "All tools"}</h1>
            <p className="text-sm text-muted">
              {total} {total === 1 ? "tool" : "tools"}
              {filtered && <> · <Link href={href({ q: q.q, sort: q.sort }, {})} className="link">clear filters</Link></>}
            </p>
          </div>
          <form className="flex items-center gap-2 text-sm">
            {q.q && <input type="hidden" name="q" value={q.q} />}
            {q.ns && <input type="hidden" name="ns" value={q.ns} />}
            {q.kind && <input type="hidden" name="kind" value={q.kind} />}
            {q.tier && <input type="hidden" name="tier" value={q.tier} />}
            {q.tags?.map((t) => <input key={t} type="hidden" name="tag" value={t} />)}
            <label htmlFor="sort" className="text-muted">Sort</label>
            <select id="sort" name="sort" defaultValue={q.sort ?? (q.q ? "" : "popular")} className="input w-auto py-1.5">
              {q.q && <option value="">Best match</option>}
              {(Object.keys(SORT_LABELS) as Sort[]).map((s) => <option key={s} value={s}>{SORT_LABELS[s]}</option>)}
            </select>
            <button className="btn">Apply</button>
          </form>
        </div>
        <ToolGrid tools={tools} empty={q.q ? `Nothing matches “${q.q}”. Try fewer words or clear the filters.` : "No tools match these filters."} />
        {pages > 1 && (
          <nav className="mt-6 flex items-center justify-center gap-2 text-sm" aria-label="Pages">
            {q.page! > 1 && <Link className="btn" href={href(q, { page: String(q.page! - 1) })}>← Previous</Link>}
            <span className="text-muted">Page {q.page} of {pages}</span>
            {q.page! < pages && <Link className="btn" href={href(q, { page: String(q.page! + 1) })}>Next →</Link>}
          </nav>
        )}
      </section>
    </div>
  );
}

function Facet({ title, items, collapsed }: { title: string; collapsed?: boolean;
  items: { key: string; label: string; count: number; active: boolean; href: string }[] }) {
  if (!items.length) return null;
  const list = (xs: typeof items) => (
    <ul className="space-y-0.5">
      {xs.map((i) => (
        <li key={i.key}>
          <Link href={i.href} aria-current={i.active ? "true" : undefined}
            className={`flex items-center justify-between rounded-md px-2 py-1 hover:bg-surface-2 ${i.active ? "bg-accent-soft font-medium text-accent" : ""}`}>
            <span className="truncate">{i.label}</span>
            <span className="text-xs text-muted">{i.count}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
  const active = items.filter((i) => i.active);
  return (
    <div>
      <h2 className="mb-1 px-2 text-xs font-semibold uppercase tracking-wide text-muted">{title}</h2>
      {collapsed ? (
        <>
          {active.length > 0 && list(active)}
          <details>
            <summary className="cursor-pointer px-2 py-1 text-xs text-muted hover:text-text">{items.length} {title.toLowerCase()}…</summary>
            {list(items.filter((i) => !i.active))}
          </details>
        </>
      ) : list(items)}
    </div>
  );
}
