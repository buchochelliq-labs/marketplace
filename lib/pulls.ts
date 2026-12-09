import "server-only";
import { hubConfig } from "@/hub.config";
import { checkChange } from "@/lib/catalog/change";
import { type FileSource, loadCatalog } from "@/lib/catalog/load";
import type { Content } from "@/lib/catalog/model";
import { validate, type Issue } from "@/lib/catalog/validate";
import { asService, withConnection } from "@/lib/db";
import { api, type GithubClient, openPullRequest, setReviewStatus } from "@/lib/github";
import { catalogGithub, catalogRepo, githubConfigured } from "@/lib/github-app";
import { indexCatalog } from "@/lib/indexer";
import { syncTool } from "@/lib/release-sync";

// The pipeline between catalog pull requests and the hub. Webhooks and the
// website both come through here:
//   processPullRequest  a PR opened or pushed to: check it, record it, set hub/review
//   advanceSubmission   after a review decision: mirror it to the PR, merge when ready
//   indexCommit         after a merge to main: rebuild the index from that commit
//   submitChange        the website's Submit form: open the PR, then process it

const RELEASE_SYNC_LOGINS = new Set(["hub-release-sync", "hub-release-sync[bot]", "github-actions[bot]"]);
/** The login the hub's own GitHub App opens PRs as, e.g. "community-hub[bot]". */
const hubAppLogin = () => (process.env.GITHUB_APP_SLUG ? `${process.env.GITHUB_APP_SLUG}[bot]` : undefined);
const SUBMITTER = /<!-- hub-submission author=([A-Za-z0-9-]{1,39}) -->/;

/**
 * Who authored a PR. For a PR the hub's App opened on someone's behalf, the
 * person named in its marker; the marker is ignored on anyone else's PR, so
 * nobody can claim to be someone else.
 */
export function prAuthor(pr: { user: { login: string }; body: string | null }, appLogin = hubAppLogin()): { login: string; web: boolean } {
  const m = SUBMITTER.exec(pr.body ?? "");
  if (appLogin && pr.user.login === appLogin && m) return { login: m[1], web: true };
  return { login: pr.user.login, web: false };
}

const stableJson = (v: unknown) => JSON.stringify(v, (_k, x) =>
  x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).filter(([k]) => k !== "vetted_at").sort()) : x);

/**
 * Versions a PR adds to lock files must be exactly what the hub's own
 * release sync computes from GitHub now: same tag, commit, files and hashes.
 * So a lock entry is trusted because it re-verifies, not because of who wrote it.
 */
async function revetAddedVersions(gh: GithubClient, before: Content, after: Content): Promise<Issue[]> {
  const issues: Issue[] = [];
  for (const e of after.tools) {
    const b = before.tools.find((x) => x.namespace === e.namespace && x.tool.id === e.tool.id);
    const known = new Set((b?.tool.versions ?? []).map((v) => v.version ?? v.tag));
    const added = e.tool.versions.filter((v) => !known.has(v.version ?? v.tag));
    if (!added.length) continue;
    const where = `release-sync: ${e.namespace}/${e.tool.id}`;
    try {
      const computed = await syncTool(gh, { ...e.tool, versions: b?.tool.versions ?? [] });
      for (const v of added) {
        const c = computed.added.find((x) => x.version === v.version);
        if (!c) issues.push({ level: "error", where, message: `${v.version}: no vetted GitHub release produces this version` });
        else if (stableJson(c) !== stableJson(v)) issues.push({ level: "error", where, message: `${v.version}: does not match what the hub computes from its tag and release` });
      }
    } catch (err) {
      issues.push({ level: "error", where, message: `could not re-vet: ${(err as Error).message}` });
    }
  }
  return issues;
}
const siteUrl = () => process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";

/** The catalog files at a commit, read through GitHub's tree and raw endpoints. */
export function githubSource(gh: GithubClient, owner: string, repo: string, sha: string): FileSource {
  return {
    async list() {
      const t = await api<{ tree: { path: string; type: string }[]; truncated: boolean }>(gh, `/repos/${owner}/${repo}/git/trees/${sha}?recursive=1`);
      if (t.truncated) throw new Error("the catalog tree is too large to list in one call");
      return t.tree.filter((e) => e.type === "blob").map((e) => e.path);
    },
    async read(path) {
      const res = await gh.fetch(`https://raw.githubusercontent.com/${owner}/${repo}/${sha}/${path}`, {
        headers: gh.token ? { authorization: `Bearer ${gh.token}` } : {},
      });
      if (!res.ok) throw new Error(`reading ${path} at ${sha}: HTTP ${res.status}`);
      return res.text();
    },
  };
}

const loaded = new Map<string, Promise<Content>>();
function catalogAt(gh: GithubClient, sha: string): Promise<Content> {
  const { owner, repo } = catalogRepo();
  if (!loaded.has(sha)) {
    if (loaded.size > 20) loaded.clear();
    loaded.set(sha, loadCatalog(githubSource(gh, owner, repo, sha), hubConfig));
  }
  return loaded.get(sha)!;
}

interface PullRequest {
  number: number; html_url: string; title: string; body: string | null; state: string; merged: boolean;
  user: { login: string }; head: { sha: string; ref: string }; base: { sha: string; ref: string }; labels: { name: string }[];
}

/** What changed in a PR, who must approve, and what the checks found, recorded as a submission. */
export async function processPullRequest(number: number, event: "opened" | "updated" = "updated"): Promise<string> {
  const gh = await catalogGithub();
  const { owner, repo } = catalogRepo();
  const pr = await api<PullRequest>(gh, `/repos/${owner}/${repo}/pulls/${number}`);
  const author = prAuthor(pr);
  const fromSync = RELEASE_SYNC_LOGINS.has(pr.user.login) && pr.labels.some((l) => l.name === "release-sync");
  // Compare with the merge base, so changes merged to main since do not count as this PR's.
  const cmp = await api<{ merge_base_commit: { sha: string } }>(gh, `/repos/${owner}/${repo}/compare/${pr.base.sha}...${pr.head.sha}`);
  let issues: Issue[];
  let report: ReturnType<typeof checkChange> = { issues: [], flags: [], namespaces: [] };
  let tools: string[] = [];
  try {
    const [before, after] = await Promise.all([catalogAt(gh, cmp.merge_base_commit.sha), catalogAt(gh, pr.head.sha)]);
    report = checkChange(before, after, { fromReleaseSync: fromSync, reservedNamespaces: hubConfig.reservedNamespaces });
    const touched = new Set(report.namespaces);
    // Only report validation findings for what this PR touches (and every error).
    issues = [
      ...validate(after).filter((i) => i.level === "error" || [...touched].some((n) => i.where.includes(`namespaces/${n}/`))),
      ...report.issues,
      ...(report.flags.some((f) => f.code === "versions-added") ? await revetAddedVersions(gh, before, after) : []),
    ];
    tools = after.tools.filter((e) => {
      const b = before.tools.find((x) => x.namespace === e.namespace && x.tool.id === e.tool.id);
      return !b || JSON.stringify(b.tool) !== JSON.stringify(e.tool);
    }).map((e) => `${e.namespace}/${e.tool.id}`);
  } catch (e) {
    issues = [{ level: "error", where: "catalog", message: `could not read the catalog at this PR: ${(e as Error).message}` }];
  }

  const sid = await asService(async (db) => {
    const profile = await db.query("select id from public.profiles where github_login = $1", [author.login.toLowerCase()]);
    const source = fromSync ? "release-sync" : author.web ? "web" : "github";
    const r = await db.query(
      `insert into public.submissions (pr_number, pr_url, head_sha, title, body, source, author_login, author_id, issues, flags, namespaces, tools)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       on conflict (pr_number) do update set title = excluded.title, body = excluded.body, issues = excluded.issues,
         flags = excluded.flags, namespaces = excluded.namespaces, tools = excluded.tools, updated_at = now()
       returning id, (xmax = 0) as inserted, head_sha`,
      [pr.number, pr.html_url, pr.head.sha, pr.title, pr.body, source, author.login, profile.rows[0]?.id ?? null,
        JSON.stringify(issues), JSON.stringify(report.flags), report.namespaces, tools]);
    const row = r.rows[0];
    if (row.inserted || row.head_sha !== pr.head.sha || event === "opened") {
      await db.query("select public.record_pr_event($1, $2, $3, $4)", [row.id, row.inserted ? "opened" : "updated", pr.head.sha, author.login]);
    }
    return row.id as string;
  });
  await advanceSubmission(sid);
  return sid;
}

/** Sets hub/review from the database's verdict, mirrors a decision to the PR, and merges when ready. */
export async function advanceSubmission(sid: string, decision?: { actor: string; action: string; note: string | null }): Promise<void> {
  if (!githubConfigured()) return;
  const gh = await catalogGithub();
  const { owner, repo } = catalogRepo();
  const s = await asService(async (db) =>
    (await db.query("select pr_number, head_sha, status, public.review_blockers(id) as blockers from public.submissions where id = $1", [sid])).rows[0]);
  if (!s) return;
  const target = `${siteUrl()}/reviews/${s.pr_number}`;
  if (decision && decision.action !== "withdraw") {
    const verb = { approve: "approved", request_changes: "asked for changes", reject: "rejected", comment: "commented" }[decision.action] ?? decision.action;
    await api(gh, `/repos/${owner}/${repo}/issues/${s.pr_number}/comments`, {
      method: "POST",
      body: JSON.stringify({ body: `**@${decision.actor}** ${verb} in the hub review.${decision.note ? `\n\n> ${decision.note.replace(/\n/g, "\n> ")}` : ""}\n\n[Review in the hub](${target})` }),
    });
  }
  if (s.status === "closed" && decision && ["reject", "withdraw"].includes(decision.action)) {
    await api(gh, `/repos/${owner}/${repo}/pulls/${s.pr_number}`, { method: "PATCH", body: JSON.stringify({ state: "closed" }) });
    return;
  }
  const blockers: string[] = s.blockers;
  if (blockers.length) {
    await setReviewStatus(gh, owner, repo, s.head_sha, blockers.some((b) => b.startsWith("fix the errors")) ? "failure" : "pending", blockers[0], target);
    return;
  }
  await setReviewStatus(gh, owner, repo, s.head_sha, "success", "Approved under the hub's review rules", target);
  // Merge commits keep each change's commits and review in history.
  await api(gh, `/repos/${owner}/${repo}/pulls/${s.pr_number}/merge`, {
    method: "PUT",
    body: JSON.stringify({ sha: s.head_sha, merge_method: "merge", commit_title: `Merge catalog change #${s.pr_number}` }),
  }).catch((e: Error) => {
    // Branch protection may still be waiting on CI; the webhook for the next check run retries.
    console.warn(`merge of #${s.pr_number} deferred: ${e.message}`);
  });
}

/** Rebuilds the index from a commit on the catalog's main branch. */
export async function indexCommit(sha: string): Promise<void> {
  const gh = await catalogGithub();
  const content = await catalogAt(gh, sha);
  const issues = validate(content);
  await withConnection((db) => indexCatalog(db, content, sha, issues));
}

/** Opens a catalog PR for a change made on the website, then processes it at once. */
export async function submitChange(input: {
  author: { login: string; name: string };
  title: string;
  body: string;
  files: Map<string, string | null>;
}): Promise<number> {
  const gh = await catalogGithub();
  const { owner, repo, branch } = catalogRepo();
  const slug = input.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
  const pr = await openPullRequest(gh, {
    owner, repo, base: branch,
    branch: `hub/${input.author.login}/${slug}-${Date.now().toString(36)}`,
    title: input.title,
    body: `${input.body}\n\nSubmitted by @${input.author.login} through the hub.\n<!-- hub-submission author=${input.author.login} -->`,
    message: `${input.title}\n\nSubmitted-by: ${input.author.name} (@${input.author.login}) via the hub`,
    files: input.files,
  });
  await processPullRequest(pr.number, "opened");
  return pr.number;
}
