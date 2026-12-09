import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getViewer } from "@/lib/auth";
import { asViewer } from "@/lib/db";
import { shortSha, timeAgo } from "@/lib/install";
import { getSubmission } from "@/lib/queries";
import { reviewSubmission } from "../../actions";
import { Pill, StatusPill } from "../../_components/badges";
import { ActionForm } from "../../_components/client";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ pr: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: `Review #${(await params).pr}` };
}

const VERB: Record<string, string> = {
  opened: "opened it", updated: "pushed new commits", comment: "commented", approve: "approved", request_changes: "asked for changes",
  reject: "rejected it", withdraw: "withdrew it", merged: "merged it", closed: "closed it",
};

export default async function Review({ params }: Props) {
  const pr = Number((await params).pr);
  const viewer = await getViewer();
  const data = Number.isInteger(pr) ? await asViewer(viewer?.id, (db) => getSubmission(db, pr)) : null;
  if (!data) notFound();
  const { sub: s, events } = data;
  const open = s.status !== "merged" && s.status !== "closed";
  const isAuthor = !!viewer && viewer.id === s.author_id;
  const errors = s.issues.filter((i) => i.level === "error");
  const warnings = s.issues.filter((i) => i.level !== "error");

  return (
    <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="min-w-0 space-y-6">
        <header className="space-y-2">
          <p className="text-sm text-muted"><Link href="/reviews" className="hover:underline">Reviews</Link> / #{s.pr_number}</p>
          <h1 className="flex flex-wrap items-center gap-2 text-2xl font-bold">{s.title} <StatusPill status={s.status} /></h1>
          <p className="text-sm text-muted">
            {s.source === "release-sync" ? "From the release sync" : <>By @{s.author_login}{s.source === "web" ? " on the hub" : " on GitHub"}</>}
            {" · "}<a className="link" href={s.pr_url}>pull request #{s.pr_number} on GitHub</a>
            {" · "}head <span className="code">{shortSha(s.head_sha)}</span>
          </p>
        </header>

        {s.body && <section className="card whitespace-pre-wrap p-4 text-sm">{s.body.replace(/<!--[\s\S]*?-->/g, "").trim()}</section>}

        <section className="space-y-3" aria-labelledby="checks">
          <h2 id="checks" className="font-semibold">Checks</h2>
          {errors.length === 0 ? (
            <p className="rounded-lg bg-good-soft px-3 py-2 text-sm text-good">✓ Validation, change rules and vetting passed.</p>
          ) : (
            <ul className="space-y-1.5">
              {errors.map((i, n) => <li key={n} className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad"><span className="code text-xs">{i.where}</span><br />{i.message}</li>)}
            </ul>
          )}
          {warnings.length > 0 && (
            <details className="text-sm">
              <summary className="cursor-pointer text-muted">{warnings.length} warning{warnings.length > 1 ? "s" : ""}</summary>
              <ul className="mt-2 space-y-1">{warnings.map((i, n) => <li key={n} className="rounded bg-warn-soft px-3 py-1.5 text-warn"><span className="code text-xs">{i.where}</span>: {i.message}</li>)}</ul>
            </details>
          )}
        </section>

        <section className="space-y-3" aria-labelledby="changes">
          <h2 id="changes" className="font-semibold">What changes, and who approves</h2>
          {s.flags.length === 0 ? <p className="text-sm text-muted">Nothing that needs approval.</p> : (
            <ul className="card divide-y divide-line text-sm">
              {s.flags.map((f, n) => (
                <li key={n} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
                  <span>{f.message}</span>
                  <Pill tone={f.needs === "moderator" ? "warn" : "plain"}>needs a {f.needs}{f.needs !== "moderator" && f.namespace !== "*" ? ` of ${f.namespace}` : ""}</Pill>
                </li>
              ))}
            </ul>
          )}
          <p className="text-sm"><a className="link" href={`${s.pr_url}/files`}>See the full diff on GitHub →</a></p>
        </section>

        <section className="space-y-3" aria-labelledby="timeline">
          <h2 id="timeline" className="font-semibold">Timeline</h2>
          <ol className="space-y-3 border-l border-line pl-4">
            {events.map((e) => (
              <li key={e.id} className="text-sm">
                <p><span className="font-medium">{e.actor ? `@${e.actor}` : "GitHub"}</span> {VERB[e.action] ?? e.action}
                  <span className="text-xs text-muted"> · {timeAgo(e.created_at)} · at {shortSha(e.head_sha)}</span></p>
                {e.body && <p className="mt-1 whitespace-pre-wrap rounded-lg bg-surface-2 px-3 py-2">{e.body}</p>}
              </li>
            ))}
          </ol>
        </section>
      </div>

      <aside className="space-y-4">
        <section className="card space-y-3 p-4 text-sm">
          <h2 className="font-semibold">{open ? (s.blockers.length ? "Still needed" : "Ready to merge") : "Done"}</h2>
          {open && s.blockers.length > 0 && <ul className="list-disc space-y-1 pl-4">{s.blockers.map((b, i) => <li key={i}>{b}</li>)}</ul>}
          {open && s.blockers.length === 0 && <p className="text-good">Every rule is met. The hub merges it once GitHub&apos;s checks pass.</p>}
          {!open && <p className="text-muted">{s.status === "merged" ? "Merged into the catalog, and indexed." : "Closed without merging."}</p>}
        </section>

        {viewer && open && (s.can_review || isAuthor) && (
          <section className="card space-y-3 p-4">
            <h2 className="font-semibold">{s.can_review ? "Your review" : "Your submission"}</h2>
            <ActionForm action={reviewSubmission} className="space-y-3" success="Recorded.">
              <input type="hidden" name="submission_id" value={s.id} />
              <input type="hidden" name="pr" value={s.pr_number} />
              <textarea name="note" rows={4} placeholder={s.can_review ? "Notes for the author (optional)" : "A comment"} className="input" aria-label="Note" />
              <div className="flex flex-wrap gap-2">
                {s.can_review && <>
                  <button name="action" value="approve" className="btn btn-primary" disabled={errors.length > 0}>Approve</button>
                  <button name="action" value="request_changes" className="btn">Request changes</button>
                  <button name="action" value="reject" className="btn btn-danger">Reject</button>
                </>}
                <button name="action" value="comment" className="btn">Comment</button>
                {isAuthor && <button name="action" value="withdraw" className="btn btn-danger">Withdraw</button>}
              </div>
              {s.can_review && <p className="hint">Your approval applies to commit {shortSha(s.head_sha)}. New commits need approving again.</p>}
            </ActionForm>
          </section>
        )}
        {!viewer && open && <p className="text-sm"><Link className="link" href={`/login?next=/reviews/${s.pr_number}`}>Sign in</Link> to review.</p>}
      </aside>
    </div>
  );
}
