import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Content, FeedConfig, Tool, ToolEntry, Version } from "../model";
import type { Issue } from "../validate";
import { compact, isRecord, orderLike, toJson } from "../util";
import { ext, type Format, type ImportResult } from "./types";

/**
 * rs-rich's marketplace: one `packages/<id>.json` listing per package
 * (format: rs-rich-cli docs/design/marketplace.md). The signed `index.json`
 * is NOT written here: the marketplace repo's signing workflow keeps signing
 * whatever packages/ holds, so `rich` keeps its trust root.
 *
 * Fields the hub has no slot for are kept verbatim in
 * extensions.rs-rich-marketplace (listing level) and in each version's
 * extensions, so a listing survives a round trip unchanged.
 */

const ID = "rs-rich-marketplace";
const KINDS = ["wasm-plugin", "micro-pack", "theme", "crate"];
const LISTING_KEYS = ["schema_version", "id", "kind", "name", "description", "tier", "license", "authors", "repository", "homepage", "keywords", "recommended", "versions"];
const VERSION_KEYS = ["version", "published", "requires", "artifact", "source_revision", "capabilities", "permissions", "yanked", "yank_reason"];

type Listing = Record<string, unknown> & { id: string; versions: Record<string, unknown>[] };

function toListing(tool: Tool): Listing {
  const extra = ext(tool, ID);
  const listing: Record<string, unknown> = {
    schema_version: 1,
    id: tool.id,
    kind: tool.kind,
    name: tool.name,
    description: tool.summary,
    tier: tool.tier,
    license: tool.license,
    authors: tool.authors,
    repository: tool.repository,
    homepage: tool.homepage,
    keywords: tool.tags.length ? tool.tags : undefined,
    ...extra,
    recommended: tool.recommended,
    versions: tool.versions.map((v) => compact({
      version: v.version,
      published: v.published,
      requires: v.requires,
      artifact: v.artifacts?.[0] && compact({ url: v.artifacts[0].url, sha256: v.artifacts[0].sha256, size: v.artifacts[0].size }),
      source_revision: v.source?.type === "git" ? v.source.ref : undefined,
      capabilities: v.capabilities,
      permissions: v.permissions,
      yanked: v.yanked,
      yank_reason: v.yank_reason,
      ...(v.extensions?.[ID] as Record<string, unknown> | undefined),
    })),
  };
  return compact(listing) as Listing;
}

function fromListing(l: Listing): Tool {
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(l)) if (!LISTING_KEYS.includes(k)) extra[k] = v;
  const tool: Tool = {
    id: l.id,
    name: l.name as string,
    kind: l.kind as string,
    summary: l.description as string,
    tags: (l.keywords as string[] | undefined) ?? [],
    tier: l.tier as string,
    license: l.license as string | undefined,
    authors: l.authors as string[] | undefined,
    repository: l.repository as string | undefined,
    homepage: l.homepage as string | undefined,
    recommended: l.recommended as Tool["recommended"],
    versions: l.versions.map((v) => {
      const vExtra: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v)) if (!VERSION_KEYS.includes(k)) vExtra[k] = val;
      const a = v.artifact as { url: string; sha256: string; size: number } | undefined;
      const version: Version = {
        version: v.version as string,
        published: v.published as string | undefined,
        requires: v.requires as Version["requires"],
        artifacts: a ? [compact({ url: a.url, sha256: a.sha256, size: a.size })] : undefined,
        source: v.source_revision ? { type: "git", ref: v.source_revision as string } : undefined,
        capabilities: v.capabilities as Version["capabilities"],
        permissions: v.permissions as string[] | undefined,
        yanked: v.yanked as boolean | undefined,
        yank_reason: v.yank_reason as string | undefined,
        extensions: Object.keys(vExtra).length ? { [ID]: vExtra } : undefined,
      };
      return compact(version);
    }),
    extensions: Object.keys(extra).length ? { [ID]: extra } : undefined,
  };
  return compact(tool);
}

function validateFeed(_c: Content, feed: FeedConfig, tools: ToolEntry[]): Issue[] {
  const issues: Issue[] = [];
  const err = (where: string, m: string) => issues.push({ level: "error", where, message: `[${feed.id}] ${m}` });
  for (const { tool, file } of tools) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(tool.id)) err(file, `id ${tool.id} must be ASCII lowercase letters, digits and -`);
    if (!KINDS.includes(tool.kind)) err(file, `kind must be one of ${KINDS.join(", ")}`);
    if (!["official", "reviewed", "community"].includes(tool.tier)) err(file, "tier must be official, reviewed or community");
    if (!tool.versions.length) err(file, "a listing needs at least one version");
    for (const v of tool.versions) {
      const at = `version ${v.version ?? "?"}`;
      if (!v.version) err(file, `${at}: rs-rich versions need a version number`);
      const a = v.artifacts ?? [];
      if (a.length !== 1 || !a[0].url || a[0].size === undefined) err(file, `${at}: needs exactly one artifact with url, sha256 and size`);
      if (v.source?.type === "git" && v.source.repo && v.source.repo !== tool.repository) err(file, `${at}: source repo must be the listing's repository`);
      for (const c of v.capabilities ?? []) if (!c.name) err(file, `${at}: capability ${c.kind} needs a name`);
    }
  }
  return issues;
}

export const rsRichMarketplace: Format = {
  id: ID,
  description: "rs-rich marketplace listings (packages/<id>.json; the repo signs index.json)",
  validate: validateFeed,

  export(_content, _feed, tools, previous) {
    const files = new Map<string, string>();
    for (const { tool } of tools) {
      const path = `packages/${tool.id}.json`;
      let listing = toListing(tool);
      const old = previous(path);
      let like: unknown = { ...Object.fromEntries(LISTING_KEYS.map((k) => [k, null])), versions: [] };
      if (old) { try { like = JSON.parse(old); } catch { /* rewrite in canonical order */ } }
      listing = orderLike(listing, like);
      if (!old) listing.versions = listing.versions.map((v) => orderLike(v, Object.fromEntries(VERSION_KEYS.map((k) => [k, null]))));
      files.set(path, toJson(listing));
    }
    return files;
  },

  import(source): ImportResult {
    const dir = join(source, "packages");
    const tools = readdirSync(dir).filter((f) => f.endsWith(".json")).sort()
      .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")))
      .filter((l): l is Listing => isRecord(l))
      .map(fromListing);
    return { namespace: {}, tools, tags: [] };
  },
};

export { fromListing as rsRichFromListing, toListing as rsRichToListing };
