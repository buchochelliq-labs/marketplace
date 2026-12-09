import YAML from "yaml";
import type { Capability, Tool, Version } from "@/lib/catalog/model";
import { DEFAULT_MANIFEST } from "@/lib/catalog/model";
import type { Issue } from "@/lib/catalog/validate";
import { parseGithubRepo } from "@/lib/catalog/hosting";
import { compareSemver, isPrerelease, isSemver } from "@/lib/catalog/semver";
import { digestUrl, type GithubClient, listTags, readAtCommit, releaseByTag } from "@/lib/github";

// The release sync: git is the master history of versions. For each tool it
// reads the SemVer tags in the tool's repo, and for each tag not yet in the
// lock file it vets the GitHub Release (assets downloaded and hashed, checked
// against GitHub's digests) and the per-version manifest at the tagged
// commit. What it returns is appended to the lock file by a pull request on
// the catalog repo. It also re-checks recorded versions: a tag that moved, or
// a release asset whose bytes changed, is reported, never silently accepted.

export interface ToolManifest {
  requires?: Record<string, string | number>;
  capabilities?: (Capability | string)[];
  permissions?: string[];
}

export interface SyncResult {
  added: Version[];
  issues: Issue[];
}

export const tagRegex = (pattern: string, id: string) =>
  new RegExp(`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace("\\{version\\}", "(.+)").replace("\\{id\\}", id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))}$`);

/** Glob ("*.wasm", "{id}-{version}.*") to RegExp, with {id} and {version} filled in. */
export function assetRegex(glob: string, id: string, version: string): RegExp {
  const filled = glob.replaceAll("{id}", id).replaceAll("{version}", version);
  return new RegExp(`^${filled.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")}$`);
}

export async function syncTool(gh: GithubClient, tool: Tool, now = new Date()): Promise<SyncResult> {
  const issues: Issue[] = [];
  const where = `release-sync: ${tool.id}`;
  const problem = (level: Issue["level"], message: string) => issues.push({ level, where, message });
  const rel = tool.releases;
  if (!rel) return { added: [], issues };
  const repoUrl = rel.repository ?? tool.repository;
  const repo = repoUrl ? parseGithubRepo(repoUrl) : undefined;
  if (!repo) { problem("error", `releases come from a GitHub repository, not ${repoUrl}`); return { added: [], issues }; }

  const re = tagRegex(rel.tag, tool.id);
  const tags = await listTags(gh, repo.owner, repo.repo);
  const known = new Map(tool.versions.filter((v) => v.version).map((v) => [v.version!, v]));

  // Recorded versions must still be what was vetted.
  for (const v of tool.versions) {
    if (v.legacy || !v.tag || v.source?.type !== "git") continue;
    const t = tags.find((x) => x.name === v.tag);
    if (!t) problem("error", `tag ${v.tag} of recorded version ${v.version} is gone from ${repo.owner}/${repo.repo}`);
    else if (t.commit.sha !== v.source.ref) {
      problem("error", `tag ${v.tag} moved from ${v.source.ref} to ${t.commit.sha}: recorded versions are immutable; investigate before trusting this repo`);
    }
  }

  const candidates: { version: string; tag: string; sha: string }[] = [];
  for (const t of tags) {
    const m = re.exec(t.name);
    if (!m) continue;
    if (!isSemver(m[1])) { problem("warning", `tag ${t.name}: ${m[1]} is not SemVer, so it is not a version`); continue; }
    if (known.has(m[1])) continue;
    candidates.push({ version: m[1], tag: t.name, sha: t.commit.sha });
  }

  const added: Version[] = [];
  for (const c of candidates) {
    const release = await releaseByTag(gh, repo.owner, repo.repo, c.tag);
    if (!release || release.draft) { problem("warning", `${c.tag}: no published GitHub Release yet, so not listed`); continue; }
    if (release.prerelease !== isPrerelease(c.version)) {
      problem("warning", `${c.tag}: GitHub marks it ${release.prerelease ? "" : "not "}a pre-release, but SemVer ${c.version} says otherwise`);
    }
    const patterns = rel.assets ?? ["*"];
    const assets = release.assets.filter((a) => patterns.some((g) => assetRegex(g, tool.id, c.version).test(a.name)));
    if (!assets.length) { problem("error", `${c.tag}: the release has no asset matching ${patterns.join(", ")}`); continue; }

    let ok = true;
    const artifacts = [];
    for (const a of assets) {
      try {
        const got = await digestUrl(gh, a.browser_download_url);
        const claimed = a.digest?.startsWith("sha256:") ? a.digest.slice(7) : undefined;
        if (claimed && claimed !== got.sha256) { problem("error", `${c.tag}/${a.name}: downloaded SHA-256 ${got.sha256}, GitHub says ${claimed}`); ok = false; }
        if (got.size !== a.size) { problem("error", `${c.tag}/${a.name}: downloaded ${got.size} bytes, GitHub says ${a.size}`); ok = false; }
        artifacts.push({ name: a.name, url: a.browser_download_url, sha256: got.sha256, size: got.size });
      } catch (e) {
        problem("error", `${c.tag}/${a.name}: ${(e as Error).message}`);
        ok = false;
      }
    }

    let manifest: ToolManifest = {};
    const manifestPath = rel.manifest ?? DEFAULT_MANIFEST;
    const text = await readAtCommit(gh, repo.owner, repo.repo, c.sha, manifestPath);
    if (text === undefined) problem("warning", `${c.tag}: no ${manifestPath} at ${c.sha.slice(0, 12)}; listed without requires/capabilities/permissions`);
    else {
      try { manifest = (YAML.parse(text) ?? {}) as ToolManifest; } catch (e) { problem("error", `${c.tag}: ${manifestPath} is not YAML: ${(e as Error).message}`); ok = false; }
    }
    if (!ok) continue;

    added.push(compactVersion({
      version: c.version,
      tag: c.tag,
      published: release.published_at?.slice(0, 10),
      source: { type: "git", repo: `https://github.com/${repo.owner}/${repo.repo}`, ref: c.sha },
      artifacts,
      requires: manifest.requires,
      capabilities: manifest.capabilities?.map((x) => (typeof x === "string" ? { kind: x } : x)),
      permissions: manifest.permissions,
      vetted_at: now.toISOString(),
    }));
  }
  added.sort((a, b) => compareSemver(b.version!, a.version!));
  return { added, issues };
}

function compactVersion(v: Version): Version {
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)) as Version;
}

/**
 * The lock after the sync: every recorded version kept, new ones merged in
 * SemVer order, newest first. Legacy versions without a number stay last.
 */
export function mergeLock(existing: Version[], added: Version[]): Version[] {
  const numbered = [...existing.filter((v) => v.version && isSemver(v.version)), ...added];
  numbered.sort((a, b) => compareSemver(b.version!, a.version!));
  const rest = existing.filter((v) => !(v.version && isSemver(v.version)));
  return [...numbered, ...rest];
}
