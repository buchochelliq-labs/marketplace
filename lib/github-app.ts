import { createHmac, createSign, timingSafeEqual } from "node:crypto";
import type { GithubClient } from "@/lib/github";

// The hub acts on GitHub as a GitHub App: it reads tool repos, opens and
// merges PRs on the catalog repo, sets the hub/review status, and receives
// webhooks. Settings:
//   GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY (PEM), GITHUB_WEBHOOK_SECRET
// With none set, HUB_GITHUB_TOKEN (a fine-grained token) is used instead.
// Nothing is written to GitHub unless CATALOG_REPO is set.

export const catalogRepo = () => {
  const [owner, repo] = (process.env.CATALOG_REPO ?? "buchochelliq-labs/hub-catalog").split("/");
  return { owner, repo, branch: process.env.CATALOG_BRANCH ?? "main" };
};

/**
 * Whether the hub may act on GitHub. It needs the catalog repo named
 * explicitly (CATALOG_REPO), not just credentials lying around in the
 * environment, so a development machine never writes to a real catalog.
 */
export const githubConfigured = () =>
  !!process.env.CATALOG_REPO && (!!(process.env.GITHUB_APP_ID && process.env.GITHUB_APP_PRIVATE_KEY) || !!process.env.HUB_GITHUB_TOKEN);

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");

export function appJwt(appId: string, privateKeyPem: string, now = Math.floor(Date.now() / 1000)): string {
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  // Back-dated a minute for clock drift; GitHub allows at most ten minutes.
  const payload = b64url(JSON.stringify({ iat: now - 60, exp: now + 540, iss: appId }));
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${payload}`);
  return `${header}.${payload}.${b64url(signer.sign(privateKeyPem.replace(/\\n/g, "\n")))}`;
}

let cached: { token: string; expires: number } | undefined;

/** A client for the catalog repo's installation (cached until near expiry). */
export async function catalogGithub(): Promise<GithubClient> {
  const appId = process.env.GITHUB_APP_ID;
  const key = process.env.GITHUB_APP_PRIVATE_KEY;
  if (!appId || !key) return { fetch, token: process.env.HUB_GITHUB_TOKEN };
  if (cached && cached.expires > Date.now() + 60_000) return { fetch, token: cached.token };
  const { owner, repo } = catalogRepo();
  const jwt = appJwt(appId, key);
  const h = { authorization: `Bearer ${jwt}`, accept: "application/vnd.github+json", "user-agent": "buchochelliq-marketplace" };
  const inst = await fetch(`https://api.github.com/repos/${owner}/${repo}/installation`, { headers: h });
  if (!inst.ok) throw new Error(`the GitHub App is not installed on ${owner}/${repo} (HTTP ${inst.status})`);
  const { id } = (await inst.json()) as { id: number };
  const tok = await fetch(`https://api.github.com/app/installations/${id}/access_tokens`, { method: "POST", headers: h });
  if (!tok.ok) throw new Error(`could not get an installation token (HTTP ${tok.status})`);
  const t = (await tok.json()) as { token: string; expires_at: string };
  cached = { token: t.token, expires: Date.parse(t.expires_at) };
  return { fetch, token: t.token };
}

/** Checks X-Hub-Signature-256 against the raw body. */
export function verifyWebhook(body: string, signature: string | null, secret = process.env.GITHUB_WEBHOOK_SECRET): boolean {
  if (!secret || !signature?.startsWith("sha256=")) return false;
  const want = Buffer.from(`sha256=${createHmac("sha256", secret).update(body).digest("hex")}`);
  const got = Buffer.from(signature);
  return want.length === got.length && timingSafeEqual(want, got);
}
