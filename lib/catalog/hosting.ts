// Where the hub lets tools be hosted. The policy: every downloadable file is
// on GitHub under change control — a release asset, or a file at a full
// commit SHA — and every git source is a GitHub repository pinned to a commit.
// A branch name or a moving tag can change under the hub; a commit cannot,
// and the checksum pins the bytes.

export type GithubArtifact =
  | { kind: "release"; owner: string; repo: string; tag: string; asset: string }
  | { kind: "raw"; owner: string; repo: string; commit: string; path: string };

const SEG = "([A-Za-z0-9_.-]+)";
const RELEASE = new RegExp(`^https://github\\.com/${SEG}/${SEG}/releases/download/([^/]+)/([^/?#]+)$`);
const RAW = new RegExp(`^https://raw\\.githubusercontent\\.com/${SEG}/${SEG}/([a-f0-9]{40})/([^?#]+)$`);
const BLOB_RAW = new RegExp(`^https://github\\.com/${SEG}/${SEG}/raw/([a-f0-9]{40})/([^?#]+)$`);
const REPO = new RegExp(`^https://github\\.com/${SEG}/${SEG}/?$`);

export function parseGithubArtifact(url: string): GithubArtifact | undefined {
  let m = RELEASE.exec(url);
  if (m) return { kind: "release", owner: m[1], repo: m[2], tag: decodeURIComponent(m[3]), asset: decodeURIComponent(m[4]) };
  m = RAW.exec(url) ?? BLOB_RAW.exec(url);
  if (m) return { kind: "raw", owner: m[1], repo: m[2], commit: m[3], path: m[4] };
  return undefined;
}

export function parseGithubRepo(url: string): { owner: string; repo: string } | undefined {
  const m = REPO.exec(url);
  return m ? { owner: m[1], repo: m[2].replace(/\.git$/, "") } : undefined;
}

export const isCommitSha = (ref: string) => /^[a-f0-9]{40}$/.test(ref);

/** Why `url` breaks the hosting policy, or undefined when it is fine. */
export function artifactHostingProblem(url: string): string | undefined {
  if (parseGithubArtifact(url)) return undefined;
  if (/^https:\/\/raw\.githubusercontent\.com\//.test(url) || /^https:\/\/github\.com\/[^/]+\/[^/]+\/raw\//.test(url)) {
    return `${url} is on GitHub but not at a full commit SHA, so its bytes can change`;
  }
  return `${url} is not hosted on GitHub (use a release asset, or a raw file at a commit)`;
}
