import { basename, extname, join } from "node:path";
import type { Content, Tool, ToolEntry } from "./model";
import { selectTools, toolRef } from "./model";
import { getFormat } from "./formats/index";
import { isRecord, SHA256, SLUG } from "./util";
import { compareSemver, isSemver } from "./semver";
import { artifactHostingProblem, isCommitSha, parseGithubArtifact, parseGithubRepo } from "./hosting";

export interface Issue {
  level: "error" | "warning";
  where: string;
  message: string;
}

/**
 * Checks the whole content tree: the hub's own rules, then each feed's format
 * rules for the tools that feed selects (a tool in an IntentumDiff feed must
 * be something registry.yaml can say, and so on).
 */
export interface ValidateOptions {
  /**
   * Versions already published, per tool ref ("ns/id"). Published versions
   * never change, so a policy adopted after they were listed (SemVer, GitHub
   * hosting) reports them as warnings; new and changed versions must comply.
   */
  published?: (ref: string) => Set<string | undefined> | undefined;
}

export function validate(content: Content, options: ValidateOptions = {}): Issue[] {
  const issues: Issue[] = [];
  const err = (where: string, message: string) => issues.push({ level: "error", where, message });
  const warn = (where: string, message: string) => issues.push({ level: "warning", where, message });
  const { hub } = content;

  if (hub.schema_version !== 1) err("hub.yaml", "schema_version must be 1");
  if (!hub.name) err("hub.yaml", "name is required");
  if (!Array.isArray(hub.tiers) || hub.tiers.length === 0) err("hub.yaml", "tiers must list at least one tier");
  const tierIds = new Set((hub.tiers ?? []).map((t) => t.id));
  const policy = hub.tags?.policy ?? "open";
  if (policy !== "open" && policy !== "curated") err("hub.yaml", "tags.policy must be open or curated");

  // Tags: ids, and aliases that point at exactly one tag.
  const alias = new Map<string, string>();
  for (const [id, t] of content.tags) {
    if (!SLUG.test(id)) err("content/tags.yaml", `tag ${JSON.stringify(id)} is not a lowercase slug`);
    if (!t.label) err("content/tags.yaml", `tag ${id} has no label`);
    for (const a of t.aliases ?? []) {
      if (content.tags.has(a)) err("content/tags.yaml", `alias ${a} of ${id} is itself a tag`);
      else if (alias.has(a)) err("content/tags.yaml", `alias ${a} belongs to both ${alias.get(a)} and ${id}`);
      else alias.set(a, id);
    }
  }

  // Namespaces: ids, parents, no cycles.
  for (const [dir, ns] of content.namespaces) {
    const where = `content/namespaces/${dir}/namespace.yaml`;
    if (ns.id !== dir) err(where, `id is ${JSON.stringify(ns.id)}, but the directory is ${dir}`);
    if (!SLUG.test(dir)) err(where, `namespace id ${dir} is not a lowercase slug`);
    if (!ns.name) err(where, "name is required");
    if (!ns.kind) err(where, "kind is required (publisher, organization, project, group, ...)");
    if (ns.parent !== undefined && !content.namespaces.has(ns.parent)) err(where, `parent ${ns.parent} does not exist`);
    const seen = new Set([dir]);
    for (let p = ns.parent; p; p = content.namespaces.get(p)?.parent) {
      if (seen.has(p)) { err(where, `parent chain loops through ${p}`); break; }
      seen.add(p);
    }
    const login = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
    for (const who of [...(ns.owners ?? []), ...(ns.maintainers ?? [])]) {
      if (!login.test(who)) err(where, `${JSON.stringify(who)} is not a GitHub login`);
    }
    if (ns.review_policy !== undefined && ns.review_policy !== "maintainers" && ns.review_policy !== "review") {
      err(where, "review_policy must be maintainers or review");
    }
    for (const r of ns.recommends ?? []) {
      if (!content.tools.some((t) => toolRef(t) === r.tool)) err(where, `recommends ${r.tool}, which is not listed`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(r.since ?? ""))) err(where, `recommendation of ${r.tool}: since must be YYYY-MM-DD`);
    }
    const kindIds = new Set<string>();
    for (const k of ns.kinds ?? []) {
      if (!SLUG.test(k.id)) err(where, `kind ${JSON.stringify(k.id)} is not a lowercase slug`);
      if (kindIds.has(k.id)) err(where, `kind ${k.id} is declared twice`);
      kindIds.add(k.id);
    }
  }

  // Tools.
  const refs = new Set<string>();
  for (const entry of content.tools) {
    const { tool, file } = entry;
    const ref = toolRef(entry);
    if (refs.has(ref)) err(file, `${ref} is listed twice`);
    refs.add(ref);
    validateTool(entry, { err: (m) => err(file, m), warn: (m) => warn(file, m) }, {
      semver: hub.policy?.semver ?? true,
      githubHosting: hub.policy?.githubHosting ?? true,
      published: options.published?.(ref),
    });
    if (!tierIds.has(tool.tier)) err(file, `tier ${JSON.stringify(tool.tier)} is not one of hub.yaml's tiers (${[...tierIds].join(", ")})`);
    const ns = content.namespaces.get(entry.namespace);
    if (ns?.kinds && !ns.kinds.some((k) => k.id === tool.kind)) {
      err(file, `kind ${JSON.stringify(tool.kind)} is not one ${entry.namespace} declares (${ns.kinds.map((k) => k.id).join(", ")})`);
    }
    for (const t of tool.tags) {
      if (content.tags.has(t)) continue;
      if (alias.has(t)) warn(file, `tag ${t} is an alias: use ${alias.get(t)}`);
      else if (policy === "curated") err(file, `tag ${t} is not in content/tags.yaml (tags.policy is curated)`);
    }
  }

  // Feeds, and each format's own rules for what the feed selects.
  const feedIds = new Set<string>();
  for (const feed of hub.feeds ?? []) {
    const where = `hub.yaml feed ${feed.id}`;
    if (feedIds.has(feed.id)) err(where, "feed id used twice");
    feedIds.add(feed.id);
    const format = getFormat(feed.format);
    if (!format) { err(where, `unknown format ${JSON.stringify(feed.format)}`); continue; }
    for (const n of feed.select?.namespaces ?? []) if (!content.namespaces.has(n)) err(where, `namespace ${n} does not exist`);
    for (const issue of format.validate?.(content, feed, selectTools(content, feed.select)) ?? []) issues.push(issue);
  }
  return issues;
}

export interface ToolPolicy {
  semver: boolean;
  githubHosting: boolean;
  /** Versions already published: policy findings on them are warnings. */
  published?: Set<string | undefined>;
}

export function validateTool(
  entry: ToolEntry,
  r: { err: (m: string) => void; warn: (m: string) => void },
  policy: ToolPolicy = { semver: true, githubHosting: true },
) {
  const tool: Tool = entry.tool;
  const stem = basename(entry.file, extname(entry.file));
  if (tool.id !== stem) r.err(`id is ${JSON.stringify(tool.id)}, but the file is named ${stem}`);
  if (!SLUG.test(String(tool.id))) r.err(`id ${JSON.stringify(tool.id)} is not a lowercase slug`);
  for (const f of ["name", "kind", "summary", "tier"] as const) {
    if (typeof tool[f] !== "string" || !tool[f]) r.err(`${f} is required`);
  }
  if (!Array.isArray(tool.tags)) r.err("tags must be a list");
  else {
    if (new Set(tool.tags).size !== tool.tags.length) r.err("a tag is listed twice");
    for (const t of tool.tags) if (!SLUG.test(String(t))) r.err(`tag ${JSON.stringify(t)} is not a lowercase slug`);
  }
  for (const f of ["repository", "homepage", "documentation"] as const) {
    if (tool[f] !== undefined && !/^https:\/\//.test(tool[f]!)) r.err(`${f} must be an https:// URL`);
  }
  if (tool.releases) {
    const rel = tool.releases;
    if (typeof rel.tag !== "string" || !rel.tag.includes("{version}")) r.err("releases.tag must contain {version}, e.g. v{version}");
    const repo = rel.repository ?? tool.repository;
    if (policy.githubHosting && (!repo || !parseGithubRepo(repo))) r.err("releases come from a GitHub repository: set repository or releases.repository");
  } else if (policy.githubHosting) {
    r.warn("no releases config: the release sync cannot find new versions");
  }
  if (tool.recommended && !/^\d{4}-\d{2}-\d{2}$/.test(tool.recommended.since ?? "")) r.err("recommended.since must be YYYY-MM-DD");
  if (tool.extensions !== undefined && !isRecord(tool.extensions)) r.err("extensions must be a mapping of format id to data");

  const versions = new Set<string>();
  tool.versions.forEach((v, i) => {
    const at = `versions[${i}]${v.version ? ` (${v.version})` : ""}`;
    if (v.version !== undefined) {
      if (typeof v.version !== "string") r.err(`${at}: version must be a string (quote it in YAML)`);
      if (versions.has(v.version)) r.err(`${at}: version listed twice`);
      versions.add(v.version);
    }
    if (v.published !== undefined && !/^\d{4}-\d{2}-\d{2}/.test(String(v.published))) r.err(`${at}: published must be a YYYY-MM-DD date`);
    if (v.source) {
      const s = v.source;
      if (s.type === "git") { if (!s.ref) r.err(`${at}: a git source needs a ref`); }
      else if (s.type === "url") { if (!/^https:\/\//.test(s.url ?? "")) r.err(`${at}: a url source needs an https:// url`); }
      else if (s.type !== "pypi") r.err(`${at}: source type must be git, pypi or url`);
    }
    for (const a of v.artifacts ?? []) {
      if (!SHA256.test(a.sha256 ?? "")) r.err(`${at}: artifact ${a.name ?? a.url ?? ""} needs a lowercase hex sha256`);
      if (a.url !== undefined && !/^https:\/\//.test(a.url)) r.err(`${at}: artifact url must be https://`);
      if (a.size !== undefined && !(Number.isInteger(a.size) && a.size >= 0)) r.err(`${at}: artifact size must be a byte count`);
      if (a.name === undefined && a.url === undefined) r.err(`${at}: an artifact needs a name or a url`);
    }
    for (const c of v.capabilities ?? []) if (!c?.kind) r.err(`${at}: a capability needs a kind`);
    if (v.yanked && !v.yank_reason) r.err(`${at}: a yanked version needs a yank_reason`);

    // Policy findings on an already-published version are warnings.
    const grandfathered = v.legacy === true || (policy.published?.has(v.version) ?? false);
    const p = grandfathered ? { err: (m: string) => r.warn(`${m} (published before this policy; new versions must comply)`), warn: r.warn } : r;
    if (policy.semver) {
      if (v.version === undefined) p.err(`${at}: every version needs a SemVer version number`);
      else if (!isSemver(v.version)) p.err(`${at}: ${JSON.stringify(v.version)} is not SemVer 2.0.0 (MAJOR.MINOR.PATCH[-pre][+build])`);
    }
    if (policy.githubHosting) checkHosting(tool, v, at, p);
  });

  if (policy.semver) {
    // Newest first, by SemVer precedence; equal precedence is a duplicate.
    const vs = tool.versions.map((v) => v.version).filter((v): v is string => typeof v === "string" && isSemver(v));
    for (let i = 1; i < vs.length; i++) {
      const c = compareSemver(vs[i - 1], vs[i]);
      if (c === 0) r.err(`versions ${vs[i - 1]} and ${vs[i]} have the same precedence`);
      else if (c < 0) r.err(`versions must be listed newest first: ${vs[i]} is listed after ${vs[i - 1]}`);
    }
  }
}

function checkHosting(tool: Tool, v: Tool["versions"][number], at: string, r: { err: (m: string) => void; warn: (m: string) => void }) {
  const src = v.source;
  let pinnedGithubSource = false;
  if (src?.type === "git") {
    const repo = src.repo ?? tool.repository;
    if (!repo || !parseGithubRepo(repo)) r.err(`${at}: the git source must be a GitHub repository (repository: https://github.com/OWNER/REPO)`);
    else if (!isCommitSha(src.ref)) r.err(`${at}: the git source must pin a full 40-character commit SHA, not ${JSON.stringify(src.ref)}`);
    else pinnedGithubSource = true;
  } else if (src) {
    r.err(`${at}: a ${src.type} source is not hosted on GitHub; use a git source pinned to a commit`);
  }
  for (const a of v.artifacts ?? []) {
    if (a.url !== undefined) {
      const problem = artifactHostingProblem(a.url);
      if (problem) { r.err(`${at}: ${problem}`); continue; }
      const gh = parseGithubArtifact(a.url)!;
      if (gh.kind === "release" && v.version && !gh.tag.includes(v.version.split("+")[0])) {
        r.err(`${at}: release tag ${gh.tag} does not name version ${v.version}`);
      }
    } else if (!pinnedGithubSource) {
      r.err(`${at}: artifact ${a.name} has no url, so it must come from a git source on GitHub pinned to a commit`);
    }
  }
  if (!(v.artifacts ?? []).length && !pinnedGithubSource) r.err(`${at}: needs a GitHub-hosted artifact or a pinned GitHub source`);
}

export function formatIssues(issues: Issue[]): string {
  return issues.map((i) => `${i.level === "error" ? "error" : "warning"}: ${i.where}: ${i.message}`).join("\n");
}

export const toolPath = (root: string, ns: string, id: string) => join(root, "content", "namespaces", ns, "tools", `${id}.yaml`);
