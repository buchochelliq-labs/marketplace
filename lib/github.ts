import { createHash } from "node:crypto";

// The GitHub calls the hub makes. `fetch` is injectable so tests can stand in
// for GitHub. A token (GitHub App installation token or fine-grained PAT) is
// optional for reads of public repos and required for writes.

export type Fetch = typeof fetch;

export interface GithubClient {
  fetch: Fetch;
  token?: string;
  api?: string;
}

export const defaultGithub = (): GithubClient => ({ fetch, token: process.env.GITHUB_TOKEN });

const MAX_BYTES = 256 * 1024 * 1024;
const TIMEOUT_MS = 60_000;

function headers(gh: GithubClient, extra: Record<string, string> = {}): Record<string, string> {
  const h: Record<string, string> = { "user-agent": "buchochelliq-marketplace", accept: "application/vnd.github+json", ...extra };
  if (gh.token) h.authorization = `Bearer ${gh.token}`;
  return h;
}

export class GithubError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export async function api<T>(gh: GithubClient, path: string, init: RequestInit = {}): Promise<T> {
  const res = await gh.fetch(`${gh.api ?? "https://api.github.com"}${path}`, {
    ...init,
    headers: headers(gh, (init.headers as Record<string, string>) ?? {}),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new GithubError(`GitHub ${init.method ?? "GET"} ${path}: HTTP ${res.status}`, res.status);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export interface Tag { name: string; commit: { sha: string } }

export async function listTags(gh: GithubClient, owner: string, repo: string): Promise<Tag[]> {
  const out: Tag[] = [];
  for (let page = 1; page <= 20; page++) {
    const batch = await api<Tag[]>(gh, `/repos/${owner}/${repo}/tags?per_page=100&page=${page}`);
    out.push(...batch);
    if (batch.length < 100) break;
  }
  return out;
}

export interface ReleaseAsset {
  name: string;
  size: number;
  browser_download_url: string;
  /** "sha256:<hex>", where GitHub has computed it. */
  digest?: string | null;
}

export interface Release {
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
  published_at: string | null;
  html_url: string;
  assets: ReleaseAsset[];
}

export async function releaseByTag(gh: GithubClient, owner: string, repo: string, tag: string): Promise<Release | undefined> {
  try {
    return await api<Release>(gh, `/repos/${owner}/${repo}/releases/tags/${encodeURIComponent(tag)}`);
  } catch (e) {
    if (e instanceof GithubError && e.status === 404) return undefined;
    throw e;
  }
}

/** A file at a commit, or undefined if it is not there. */
export async function readAtCommit(gh: GithubClient, owner: string, repo: string, sha: string, path: string): Promise<string | undefined> {
  const res = await gh.fetch(`https://raw.githubusercontent.com/${owner}/${repo}/${sha}/${path}`, {
    headers: gh.token ? { authorization: `Bearer ${gh.token}` } : {},
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (res.status === 404) return undefined;
  if (!res.ok) throw new GithubError(`reading ${path} at ${sha}: HTTP ${res.status}`, res.status);
  return res.text();
}

/** Downloads a file and hashes it, refusing anything over the size cap. */
export async function digestUrl(gh: GithubClient, url: string): Promise<{ sha256: string; size: number }> {
  const res = await gh.fetch(url, { redirect: "follow", signal: AbortSignal.timeout(TIMEOUT_MS), headers: { "user-agent": "buchochelliq-marketplace" } });
  if (!res.ok || !res.body) throw new GithubError(`download ${url}: HTTP ${res.status}`, res.status);
  const hash = createHash("sha256");
  let size = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) { await reader.cancel(); throw new Error(`${url} is larger than ${MAX_BYTES} bytes`); }
    hash.update(value);
  }
  return { sha256: hash.digest("hex"), size };
}

// Writing: one commit on a new branch, and a pull request for it. ----------

export interface PullRequestInput {
  owner: string;
  repo: string;
  base: string;
  branch: string;
  title: string;
  body: string;
  /** Path -> new contents; null deletes. */
  files: Map<string, string | null>;
  message: string;
  labels?: string[];
}

export async function openPullRequest(gh: GithubClient, pr: PullRequestInput): Promise<{ number: number; url: string; head: string }> {
  const r = `/repos/${pr.owner}/${pr.repo}`;
  const baseRef = await api<{ object: { sha: string } }>(gh, `${r}/git/ref/heads/${pr.base}`);
  const baseCommit = await api<{ tree: { sha: string } }>(gh, `${r}/git/commits/${baseRef.object.sha}`);
  const tree = await api<{ sha: string }>(gh, `${r}/git/trees`, {
    method: "POST",
    body: JSON.stringify({
      base_tree: baseCommit.tree.sha,
      tree: [...pr.files].map(([path, content]) =>
        content === null ? { path, mode: "100644", type: "blob", sha: null } : { path, mode: "100644", type: "blob", content }),
    }),
  });
  const commit = await api<{ sha: string }>(gh, `${r}/git/commits`, {
    method: "POST",
    body: JSON.stringify({ message: pr.message, tree: tree.sha, parents: [baseRef.object.sha] }),
  });
  await api(gh, `${r}/git/refs`, { method: "POST", body: JSON.stringify({ ref: `refs/heads/${pr.branch}`, sha: commit.sha }) });
  const opened = await api<{ number: number; html_url: string }>(gh, `${r}/pulls`, {
    method: "POST",
    body: JSON.stringify({ title: pr.title, body: pr.body, head: pr.branch, base: pr.base }),
  });
  if (pr.labels?.length) {
    await api(gh, `${r}/issues/${opened.number}/labels`, { method: "POST", body: JSON.stringify({ labels: pr.labels }) });
  }
  return { number: opened.number, url: opened.html_url, head: commit.sha };
}

/** The hub review check: a required commit status on the catalog repo. */
export async function setReviewStatus(gh: GithubClient, owner: string, repo: string, sha: string,
  state: "pending" | "success" | "failure", description: string, targetUrl?: string) {
  await api(gh, `/repos/${owner}/${repo}/statuses/${sha}`, {
    method: "POST",
    body: JSON.stringify({ state, context: "hub/review", description: description.slice(0, 140), target_url: targetUrl }),
  });
}
