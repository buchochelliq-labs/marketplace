import type { Metadata } from "next";
import Link from "next/link";
import { getViewer } from "@/lib/auth";
import { asViewer } from "@/lib/db";
import { timeAgo } from "@/lib/install";
import { listSubmissions, type SubmissionRow } from "@/lib/queries";
import { Pill, StatusPill } from "../_components/badges";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Reviews" };

const TABS = { needs: "Needs my review", open: "Open", mine: "Mine", done: "Merged & closed" } as const;
type Tab = keyof typeof TABS;

export default async function Reviews({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const viewer = await getViewer();
  const asked = (await searchParams).tab as Tab | undefined;
  const tab: Tab = asked && asked in TABS ? asked : viewer ? "needs" : "open";
  const rows = await asViewer(viewer?.id, (db) => listSubmissions(db, {
    status: tab === "done" ? ["merged", "closed"] : tab === "mine" ? undefined : ["open", "changes_requested", "approved"],
    mine: tab === "mine",
    needsMe: tab === "needs",
  }));
  return (
    <div className="space-y-6">
      <header className="max-w-2xl space-y-2">
        <h1 className="text-2xl font-bold">Reviews</h1>
        <p className="text-sm text-muted">
          Every change to the catalog is a pull request. Here is each one, what the checks found, and who still has to approve it.{" "}
          <Link href="/about" className="link">The rules</Link>.
        </p>
      </header>
      <nav className="flex flex-wrap gap-2 text-sm">
        {(Object.keys(TABS) as Tab[]).filter((t) => viewer || (t !== "needs" && t !== "mine")).map((t) => (
          <Link key={t} href={`/reviews?tab=${t}`} aria-current={t === tab ? "page" : undefined}
            className={`btn ${t === tab ? "border-accent bg-accent-soft text-accent" : ""}`}>{TABS[t]}</Link>
        ))}
      </nav>
      {rows.length === 0 ? (
        <p className="card p-8 text-center text-sm text-muted">{tab === "needs" ? "Nothing is waiting for you." : "Nothing here."}</p>
      ) : (
        <ul className="card divide-y divide-line">{rows.map((s) => <Row key={s.id} s={s} />)}</ul>
      )}
    </div>
  );
}

function Row({ s }: { s: SubmissionRow }) {
  const errors = s.issues.filter((i) => i.level === "error").length;
  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-3">
      <div className="min-w-0 flex-1">
        <Link href={`/reviews/${s.pr_number}`} className="font-medium hover:underline">{s.title}</Link>
        <p className="text-xs text-muted">
          #{s.pr_number} · {s.source === "release-sync" ? "release sync" : `@${s.author_login}`} · {timeAgo(s.updated_at)}
          {s.tools.length > 0 && <> · {s.tools.slice(0, 3).join(", ")}{s.tools.length > 3 && ` +${s.tools.length - 3}`}</>}
        </p>
      </div>
      {errors > 0 && <Pill tone="bad">{errors} error{errors > 1 ? "s" : ""}</Pill>}
      {s.status !== "merged" && s.status !== "closed" && s.blockers.length > 0 && <span className="text-xs text-muted">{s.blockers.length} to clear</span>}
      <StatusPill status={s.status} />
    </li>
  );
}
