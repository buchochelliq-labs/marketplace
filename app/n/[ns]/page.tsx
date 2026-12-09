import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getViewer } from "@/lib/auth";
import { asAnon, asViewer } from "@/lib/db";
import { catalogRepo } from "@/lib/github-app";
import { getNamespacePage, searchTools } from "@/lib/queries";
import { Pill, VerifiedMark } from "../../_components/badges";
import { WatchNamespace } from "../../_components/client";
import { ToolCard, ToolGrid } from "../../_components/tool-card";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ ns: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { ns } = await params;
  const page = await asAnon((db) => getNamespacePage(db, ns));
  return page ? { title: page.ns.name, description: page.ns.description ?? undefined } : { title: "Not found" };
}

export default async function NamespaceView({ params }: Props) {
  const { ns } = await params;
  const viewer = await getViewer();
  const data = await asViewer(viewer?.id, async (db) => {
    const page = await getNamespacePage(db, ns);
    return page && { page, tools: await searchTools(db, { ns, perPage: 60 }) };
  });
  if (!data) notFound();
  const { page, tools } = data;
  const { owner, repo } = catalogRepo();
  return (
    <div className="space-y-10">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-2xl space-y-2">
          {page.parents.length > 0 && (
            <p className="text-sm text-muted">{page.parents.map((p) => <span key={p.id}><Link href={`/n/${p.id}`} className="hover:underline">{p.name}</Link> / </span>)}</p>
          )}
          <h1 className="flex items-center gap-2 text-2xl font-bold">{page.ns.name} <VerifiedMark verified={page.ns.verified} /></h1>
          <p className="text-sm text-muted">
            {page.ns.kind} · <span className="code">{page.ns.id}</span>
            {page.ns.verified ? " · verified publisher" : " · not verified"}
            {" · "}{page.ns.review_policy === "review" ? "every change is reviewed by a second person" : "maintainers publish their own changes"}
          </p>
          {page.ns.description && <p>{page.ns.description}</p>}
          <p className="flex flex-wrap gap-3 text-sm">
            {page.ns.homepage && <a className="link" href={page.ns.homepage}>Homepage</a>}
            {page.ns.repository && <a className="link" href={page.ns.repository}>Repository</a>}
            {page.ns.catalog_path && <a className="link" href={`https://github.com/${owner}/${repo}/blob/main/${page.ns.catalog_path}`}>Catalog entry</a>}
          </p>
        </div>
        <WatchNamespace namespace={page.ns.id} watching={page.watching} signedIn={!!viewer} path={`/n/${ns}`} />
      </header>

      {page.children.length > 0 && (
        <section>
          <h2 className="mb-3 font-semibold">Projects</h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {page.children.map((c) => (
              <Link key={c.id} href={`/n/${c.id}`} className="card p-4 hover:border-accent">
                <p className="font-semibold">{c.name} <VerifiedMark verified={c.verified} /></p>
                <p className="text-xs text-muted">{c.kind} · {c.tools} tools</p>
                {c.description && <p className="mt-2 line-clamp-2 text-sm text-muted">{c.description}</p>}
              </Link>
            ))}
          </div>
        </section>
      )}

      {page.recommends.length > 0 && (
        <section>
          <h2 className="mb-3 font-semibold">Recommended by {page.ns.name}</h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {page.recommends.map((t) => <div key={t.id} className="relative min-w-0"><ToolCard tool={t} note={t.note} /></div>)}
          </div>
        </section>
      )}

      <section>
        <h2 className="mb-3 font-semibold">Tools <span className="text-sm font-normal text-muted">({tools.total})</span></h2>
        <ToolGrid tools={tools.tools} empty="Nothing is listed here yet." />
        {tools.total > tools.tools.length && <p className="mt-3 text-sm"><Link className="link" href={`/tools?ns=${ns}`}>All {tools.total} tools →</Link></p>}
      </section>

      <section>
        <h2 className="mb-3 font-semibold">People</h2>
        {page.people.length === 0 ? (
          <p className="text-sm text-muted">No owners or maintainers are named yet. They are listed by GitHub login in this namespace&apos;s catalog entry.</p>
        ) : (
          <ul className="flex flex-wrap gap-2">
            {page.people.map((p) => (
              <li key={p.github_login} className="card flex items-center gap-2 px-3 py-2 text-sm">
                {p.username ? <Link href={`/u/${p.username}`} className="font-medium hover:underline">@{p.github_login}</Link> : <a href={`https://github.com/${p.github_login}`} className="font-medium hover:underline">@{p.github_login}</a>}
                <Pill tone={p.role === "owner" ? "good" : "plain"}>{p.role}</Pill>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
