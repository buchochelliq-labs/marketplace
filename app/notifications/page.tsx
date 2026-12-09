import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getViewer } from "@/lib/auth";
import { asUser } from "@/lib/db";
import { timeAgo } from "@/lib/install";
import { notifications } from "@/lib/queries";
import { markAllRead } from "../actions";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Notifications" };

type N = Awaited<ReturnType<typeof notifications>>[number];

function describe(n: N): { text: string; href: string } {
  const tool = n.tool_name ?? "a tool";
  const toolHref = n.tool_ns ? `/t/${n.tool_ns}/${n.tool_slug}` : "/tools";
  const d = n.data as Record<string, string>;
  switch (n.type) {
    case "new_version": return { text: `${tool} ${d.version ? `v${d.version}` : "has a new version"} was released`, href: toolHref };
    case "version_yanked": return { text: `${tool} v${d.version} was yanked: ${d.reason ?? ""}`, href: toolHref };
    case "new_tool": return { text: `${tool} was listed`, href: toolHref };
    case "tool_removed": return { text: `${tool} was delisted`, href: toolHref };
    case "new_review": return { text: `${n.actor ? `@${n.actor}` : "Someone"} rated ${tool} ${d.rating}★`, href: `${toolHref}#reviews` };
    case "review_reply": return { text: `The maintainers of ${tool} replied to your review`, href: `${toolHref}#reviews` };
    case "submission_pending": return { text: `“${d.title}” is waiting for your review`, href: `/reviews/${n.pr_number}` };
    case "submission_update": {
      const verb = { approve: "approved", request_changes: "asked for changes on", reject: "rejected", comment: "commented on", merged: "merged", closed: "closed", publish: "published" }[d.action] ?? d.action;
      return { text: `${n.actor ? `@${n.actor}` : "GitHub"} ${verb} “${d.title}”`, href: `/reviews/${n.pr_number}` };
    }
    default: return { text: n.type, href: "/" };
  }
}

export default async function Notifications() {
  const viewer = await getViewer();
  if (!viewer) redirect("/login?next=/notifications");
  const list = await asUser(viewer.id, notifications);
  const unread = list.filter((n) => !n.read_at).length;
  return (
    <div className="max-w-2xl space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">Notifications</h1>
        {unread > 0 && <form action={markAllRead}><button className="btn">Mark all read</button></form>}
      </div>
      <p className="text-sm text-muted">From what you watch, your reviews and your submissions. Watch a tool or a publisher to hear about its new versions.</p>
      {list.length === 0 ? <p className="card p-8 text-center text-sm text-muted">Nothing yet.</p> : (
        <ul className="card divide-y divide-line">
          {list.map((n) => {
            const d = describe(n);
            return (
              <li key={n.id} className={`flex items-start gap-3 px-4 py-3 text-sm ${n.read_at ? "text-muted" : ""}`}>
                {!n.read_at && <span aria-label="unread" className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-accent" />}
                <Link href={d.href} className="flex-1 hover:underline">{d.text}</Link>
                <span className="shrink-0 text-xs text-muted">{timeAgo(n.created_at)}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
