import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { hubConfig } from "@/hub.config";
import { getViewer } from "@/lib/auth";
import { parseGithubArtifact } from "@/lib/catalog/hosting";
import { asAnon, asViewer } from "@/lib/db";
import { catalogRepo } from "@/lib/github-app";
import { formatBytes, installInstructions, shortSha, timeAgo } from "@/lib/install";
import { getToolPage, type ToolPage, type VersionRow } from "@/lib/queries";
import { deleteReview, replyToReview, report, saveReview } from "../../../actions";
import { compact, Pill, Stars, TierBadge, VerifiedMark } from "../../../_components/badges";
import { ActionForm, CopyButton, Disclosure, HelpfulButton, RatingInput, ShareMenu, ToolActions } from "../../../_components/client";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ ns: string; slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { ns, slug } = await params;
  const page = await asAnon((db) => getToolPage(db, ns, slug));
  if (!page) return { title: "Not found" };
  const t = page.tool;
  return {
    title: `${t.name} (${ns})`,
    description: t.summary,
    alternates: { canonical: `/t/${ns}/${slug}` },
    openGraph: { title: `${t.name} · ${page.namespace.name}`, description: t.summary, url: `/t/${ns}/${slug}`, type: "website" },
    twitter: { card: "summary", title: t.name, description: t.summary },
  };
}

export default async function ToolPageView({ params }: Props) {
  const { ns, slug } = await params;
  const viewer = await getViewer();
  const page = await asViewer(viewer?.id, (db) => getToolPage(db, ns, slug));
  if (!page) notFound();
  const { tool, namespace, versions, viewer: me } = page;
  const path = `/t/${ns}/${slug}`;
  const url = `${hubConfig.base_url}${path}`;
  const install = installInstructions(page);
  const current = versions.find((v) => !v.yanked);
  const { owner, repo } = catalogRepo();
  const catalogUrl = tool.catalog_path ? `https://github.com/${owner}/${repo}/blob/main/${tool.catalog_path}` : null;
  const historyUrl = tool.catalog_path ? `https://github.com/${owner}/${repo}/commits/main/${tool.catalog_path.replace(/\.yaml$/, ".lock.yaml")}` : null;

  return (
    <article className="space-y-8">
      <nav className="text-sm text-muted" aria-label="Breadcrumb">
        <Link href="/tools" className="hover:underline">Tools</Link> /{" "}
        <Link href={`/n/${namespace.id}`} className="hover:underline">{namespace.name}</Link> / <span className="text-text">{tool.name}</span>
      </nav>

      <header className="flex flex-wrap items-start justify-between gap-6">
        <div className="min-w-0 max-w-2xl space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">{tool.name}</h1>
            <TierBadge tier={tool.tier} />
            {tool.status === "removed" && <Pill tone="bad">Delisted</Pill>}
          </div>
          <p className="text-sm text-muted">
            by <Link href={`/n/${namespace.id}`} className="font-medium text-text hover:underline">{namespace.name}</Link>{" "}
            <VerifiedMark verified={namespace.verified} /> · {page.kind?.label ?? tool.kind}
            {tool.latest_version && <> · v{tool.latest_version}</>}
            {tool.license && <> · {tool.license}</>}
          </p>
          <p className="text-base">{tool.summary}</p>
          {page.recommendations.map((r) => (
            <p key={r.by_namespace_id} className="w-fit rounded-md bg-accent-soft px-2.5 py-1 text-sm text-accent">
              ★ Recommended by <Link href={`/n/${r.by_namespace_id}`} className="font-medium hover:underline">{r.name}</Link>
              {r.note && <>: {r.note}</>}
            </p>
          ))}
          <div className="flex flex-wrap gap-1.5 pt-1">
            {tool.tags.map((t) => <Link key={t} href={`/tools?tag=${encodeURIComponent(t)}`} className="rounded-full border border-line px-2 py-0.5 text-xs hover:border-accent">#{t}</Link>)}
          </div>
        </div>
        <div className="flex flex-col items-start gap-3 sm:items-end">
          <div className="flex flex-wrap gap-2">
            <ToolActions toolId={tool.id} path={path} signedIn={!!viewer} vote={me.vote} starred={me.starred} watching={me.watching}
              score={tool.score} stars={tool.stars} watchers={tool.watchers} />
            <ShareMenu url={url} title={`${tool.name}: ${tool.summary}`} />
          </div>
          <dl className="flex gap-6 text-sm">
            <Stat label="Downloads" value={compact(tool.downloads)} />
            <Stat label="Rating" value={<Stars value={tool.rating} count={tool.rating_count} />} />
            <Stat label="Votes" value={`▲${tool.upvotes} ▼${tool.downvotes}`} />
          </dl>
        </div>
      </header>

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-8">
          <section aria-labelledby="install" className="card space-y-4 p-5">
            <h2 id="install" className="font-semibold">Install</h2>
            {install ? (
              <div className="flex items-start gap-2">
                <pre className="code flex-1 overflow-x-auto rounded-lg bg-surface-2 px-3 py-2.5">{install}</pre>
                <CopyButton text={install} />
              </div>
            ) : <p className="text-sm text-muted">No install command is listed; download a file below.</p>}
            {current ? <Downloads version={current} /> : <p className="text-sm text-muted">No version is available.</p>}
          </section>

          {tool.description && (
            <section aria-labelledby="about">
              <h2 id="about" className="mb-2 font-semibold">About</h2>
              <div className="space-y-3 text-sm leading-relaxed">{tool.description.split(/\n{2,}/).map((p, i) => <p key={i} className="whitespace-pre-wrap">{p}</p>)}</div>
            </section>
          )}

          <Versions versions={versions} repository={tool.repository} />
          <Reviews page={page} signedIn={!!viewer} path={path} />
        </div>

        <aside className="space-y-6 text-sm">
          <section className="card space-y-3 p-4">
            <h2 className="font-semibold">Links</h2>
            <ul className="space-y-1.5">
              {tool.repository && <li><a className="link" href={tool.repository}>Source repository</a></li>}
              {tool.homepage && <li><a className="link" href={tool.homepage}>Homepage</a></li>}
              {tool.documentation && <li><a className="link" href={tool.documentation}>Documentation</a></li>}
              {catalogUrl && <li><a className="link" href={catalogUrl}>Listing on GitHub</a></li>}
              {historyUrl && <li><a className="link" href={historyUrl}>Version history (git)</a></li>}
            </ul>
          </section>
          {current && (current.data.requires || current.data.capabilities?.length || current.data.permissions?.length) && (
            <section className="card space-y-3 p-4">
              <h2 className="font-semibold">v{current.version ?? shortSha(current.commit_sha)} needs and provides</h2>
              {current.data.requires && <KV label="Requires" items={Object.entries(current.data.requires).map(([k, v]) => `${k} ${v}`)} />}
              {current.data.capabilities?.length ? <KV label="Capabilities" items={current.data.capabilities.map((c) => (c.name ? `${c.kind}: ${c.name}` : c.kind))} /> : null}
              <KV label="Permissions" items={current.data.permissions?.length ? current.data.permissions : ["none"]} tone={current.data.permissions?.length ? "warn" : "plain"} />
            </section>
          )}
          <section className="card space-y-2 p-4">
            <h2 className="font-semibold">Embed</h2>
            <p className="text-muted">A badge for your README:</p>
            <div className="flex items-start gap-2">
              <code className="code flex-1 break-all rounded bg-surface-2 p-2 text-xs">{`[![${tool.name}](${hubConfig.base_url}/badge/${ns}/${slug})](${url})`}</code>
              <CopyButton text={`[![${tool.name}](${hubConfig.base_url}/badge/${ns}/${slug})](${url})`} />
            </div>
          </section>
          <section className="space-y-2 px-1">
            <Link href={`/submit?tool=${ns}/${slug}`} className="btn w-full justify-center">Suggest a change to this listing</Link>
            {viewer && (
              <details className="text-muted">
                <summary className="cursor-pointer hover:text-text">Report this tool</summary>
                <ReportForm toolId={tool.id} />
              </details>
            )}
          </section>
        </aside>
      </div>
    </article>
  );
}

function Stat({ label, value }: { label: string; value: React.ReactNode }) {
  return <div><dt className="text-xs text-muted">{label}</dt><dd className="font-semibold">{value}</dd></div>;
}

function KV({ label, items, tone = "plain" }: { label: string; items: string[]; tone?: "plain" | "warn" }) {
  return (
    <div>
      <p className="mb-1 text-xs text-muted">{label}</p>
      <div className="flex flex-wrap gap-1">{items.map((i) => <Pill key={i} tone={tone}>{i}</Pill>)}</div>
    </div>
  );
}

function Downloads({ version }: { version: VersionRow }) {
  const files = version.data.artifacts ?? [];
  if (!files.length) return null;
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">Files in v{version.version ?? shortSha(version.commit_sha)}</p>
      <ul className="divide-y divide-line rounded-lg border border-line">
        {files.map((a, i) => {
          const pinned = !!(a.url && parseGithubArtifact(a.url));
          return (
            <li key={i} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
              <div className="min-w-0 basis-full sm:basis-0 sm:flex-1">
                <p className="truncate font-medium">{a.name ?? a.url?.split("/").pop()}</p>
                <p className="code truncate text-xs text-muted" title={a.sha256}>sha256 {a.sha256}</p>
              </div>
              <span className="text-xs text-muted sm:ml-0">{formatBytes(a.size)}</span>
              <span className="flex-1 sm:hidden" />
              {!pinned && a.url && <Pill tone="warn" title="Not a GitHub release asset or a file at a commit">unpinned host</Pill>}
              {a.url ? <a href={`/download/${version.id}/${i}`} className="btn btn-primary">⇩ Download</a>
                : <Pill title="Built from the pinned source; checked at install">from source</Pill>}
            </li>
          );
        })}
      </ul>
      <p className="hint">
        {version.legacy
          ? "Listed before the hub's vetting; its checksum is the one the original registry recorded."
          : <>Vetted {version.vetted_at ? timeAgo(version.vetted_at) : ""}: downloaded from GitHub and checked against these SHA-256s.</>}
      </p>
    </div>
  );
}

function Versions({ versions, repository }: { versions: VersionRow[]; repository: string | null }) {
  return (
    <section aria-labelledby="versions">
      <h2 id="versions" className="mb-3 font-semibold">Versions <span className="text-sm font-normal text-muted">({versions.length})</span></h2>
      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-muted">
            <tr className="border-b border-line">
              <th className="px-4 py-2 font-medium">Version</th><th className="px-4 py-2 font-medium">Released</th>
              <th className="px-4 py-2 font-medium">Git</th><th className="px-4 py-2 text-right font-medium">Downloads</th>
            </tr>
          </thead>
          <tbody>
            {versions.map((v) => {
              // A version's own source repo, else the listing's (where legacy versions' commits live).
              const repo = v.data.source?.type === "git" ? (v.data.source.repo ?? repository?.replace(/\/$/, "")) : undefined;
              return (
                <tr key={v.id} className="border-b border-line last:border-0">
                  <td className="px-4 py-2.5">
                    <span className={`font-medium ${v.yanked ? "line-through opacity-60" : ""}`}>{v.version ?? "unversioned"}</span>{" "}
                    {v.yanked && <Pill tone="bad" title={v.yank_reason ?? ""}>yanked</Pill>}{" "}
                    {v.legacy && <Pill tone="warn" title="Listed before the hub's policies; not vetted by the release sync">legacy</Pill>}
                    {v.yanked && v.yank_reason && <p className="text-xs text-muted">{v.yank_reason}</p>}
                  </td>
                  <td className="px-4 py-2.5 text-muted">{v.published ?? "—"}</td>
                  <td className="code px-4 py-2.5 text-xs">
                    {v.tag && repo ? <a className="link" href={`${repo}/releases/tag/${encodeURIComponent(v.tag)}`}>{v.tag}</a> : v.tag}
                    {v.commit_sha && <> {repo ? <a className="link" href={`${repo}/commit/${v.commit_sha}`}>@{shortSha(v.commit_sha)}</a> : <>@{shortSha(v.commit_sha)}</>}</>}
                  </td>
                  <td className="px-4 py-2.5 text-right">{compact(v.downloads)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Reviews({ page, signedIn, path }: { page: ToolPage; signedIn: boolean; path: string }) {
  const { tool, reviews, viewer: me } = page;
  // The viewer's own review is listed first.
  const mine = me.reviewed ? reviews[0] : undefined;
  const histogram = [5, 4, 3, 2, 1].map((n) => ({ n, count: reviews.filter((r) => r.rating === n && !r.hidden).length }));
  const max = Math.max(1, ...histogram.map((h) => h.count));
  return (
    <section aria-labelledby="reviews" className="space-y-4">
      <h2 id="reviews" className="font-semibold">Reviews <span className="text-sm font-normal text-muted">({tool.rating_count})</span></h2>
      {tool.rating_count > 0 && (
        <div className="card flex flex-wrap items-center gap-6 p-4">
          <div className="text-center">
            <p className="text-3xl font-bold">{Number(tool.rating).toFixed(1)}</p>
            <Stars value={tool.rating} />
          </div>
          <div className="min-w-48 flex-1 space-y-1">
            {histogram.map((h) => (
              <div key={h.n} className="flex items-center gap-2 text-xs">
                <span className="w-3 text-muted">{h.n}</span>
                <div className="h-2 flex-1 overflow-hidden rounded-full bg-surface-2"><div className="h-full bg-star" style={{ width: `${(h.count / max) * 100}%` }} /></div>
                <span className="w-6 text-right text-muted">{h.count}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {!signedIn ? (
        <p className="card p-4 text-sm"><Link href={`/login?next=${encodeURIComponent(path)}`} className="link">Sign in</Link> to rate and review this tool.</p>
      ) : me.maintainer ? (
        <p className="text-sm text-muted">You maintain this tool, so you can reply to reviews but not review it.</p>
      ) : (
        <Disclosure className="card p-4" initiallyOpen={!me.reviewed} summary={me.reviewed ? "Edit your review" : "Write a review"}>
          <ActionForm action={saveReview} className="mt-4 space-y-3" success="Thanks. Your review is saved.">
            <input type="hidden" name="tool_id" value={tool.id} />
            <input type="hidden" name="ns" value={page.namespace.id} />
            <input type="hidden" name="slug" value={tool.slug} />
            <RatingInput initial={mine?.rating ?? 0} />
            <input name="title" placeholder="Title (optional)" defaultValue={mine?.title ?? ""} maxLength={120} className="input" aria-label="Title" />
            <textarea name="body" rows={4} placeholder="What worked, what didn't?" defaultValue={mine?.body ?? ""} maxLength={10000} className="input" aria-label="Review" />
            <div className="flex flex-wrap items-center gap-3">
              <select name="version" defaultValue={mine?.version ?? page.versions[0]?.version ?? ""} className="input w-auto" aria-label="Version used">
                <option value="">Version (optional)</option>
                {page.versions.filter((v) => v.version).map((v) => <option key={v.id} value={v.version!}>v{v.version}</option>)}
              </select>
              <button className="btn btn-primary">{me.reviewed ? "Update review" : "Post review"}</button>
            </div>
          </ActionForm>
        </Disclosure>
      )}

      {reviews.length === 0 ? <p className="text-sm text-muted">No reviews yet.</p> : (
        <ul className="space-y-3">
          {reviews.map((r) => (
            <li key={r.id} className={`card space-y-2 p-4 ${r.hidden ? "opacity-60" : ""}`}>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Stars value={r.rating} />
                {r.title && <span className="font-semibold">{r.title}</span>}
                {r.hidden && <Pill tone="bad">hidden by a moderator</Pill>}
              </div>
              <p className="text-xs text-muted">
                <Link href={`/u/${r.username}`} className="hover:underline">{r.display_name ?? r.username}</Link> · {timeAgo(r.created_at)}
                {r.version && <> · used v{r.version}</>}
                {new Date(r.updated_at).getTime() - new Date(r.created_at).getTime() > 1000 && <> · edited</>}
              </p>
              {r.body && <p className="whitespace-pre-wrap text-sm">{r.body}</p>}
              {r.reply && (
                <div className="ml-3 border-l-2 border-accent pl-3 text-sm">
                  <p className="text-xs font-medium text-accent">Reply from the maintainers{r.reply_username && <> (@{r.reply_username})</>}</p>
                  <p className="whitespace-pre-wrap">{r.reply}</p>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-3">
                {signedIn && <HelpfulButton reviewId={r.id} marked={r.marked_helpful} count={r.helpful} path={path} />}
                {!signedIn && r.helpful > 0 && <span className="text-xs text-muted">👍 {r.helpful} found this helpful</span>}
                {me.maintainer && (
                  <details className="text-xs">
                    <summary className="cursor-pointer text-muted hover:text-text">{r.reply ? "Edit reply" : "Reply"}</summary>
                    <ActionForm action={replyToReview} className="mt-2 space-y-2">
                      <input type="hidden" name="review_id" value={r.id} />
                      <input type="hidden" name="path" value={path} />
                      <textarea name="reply" rows={3} defaultValue={r.reply ?? ""} className="input" aria-label="Reply" />
                      <button className="btn">Save reply</button>
                    </ActionForm>
                  </details>
                )}
                {mine === r && (
                  <form action={async () => { "use server"; await deleteReview(r.id, path); }}>
                    <button className="text-xs text-bad hover:underline">Delete my review</button>
                  </form>
                )}
                {signedIn && mine !== r && (
                  <details className="text-xs text-muted">
                    <summary className="cursor-pointer hover:text-text">Report</summary>
                    <ReportForm reviewId={r.id} />
                  </details>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ReportForm({ toolId, reviewId }: { toolId?: string; reviewId?: string }) {
  return (
    <ActionForm action={report} className="mt-2 space-y-2" success="Reported. A moderator will look at it.">
      {toolId && <input type="hidden" name="tool_id" value={toolId} />}
      {reviewId && <input type="hidden" name="review_id" value={reviewId} />}
      <select name="reason" className="input" aria-label="Reason" defaultValue="other">
        {toolId && <option value="malware">Malware or unsafe</option>}
        {toolId && <option value="impersonation">Impersonation</option>}
        {toolId && <option value="broken">Broken</option>}
        {toolId && <option value="license">License problem</option>}
        <option value="spam">Spam</option>
        <option value="abuse">Abuse</option>
        <option value="other">Other</option>
      </select>
      <textarea name="details" rows={2} placeholder="Details" className="input" aria-label="Details" />
      <button className="btn btn-danger">Send report</button>
    </ActionForm>
  );
}
