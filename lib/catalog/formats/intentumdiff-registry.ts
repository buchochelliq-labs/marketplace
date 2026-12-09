import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import YAML, { Document, Pair, Scalar, YAMLMap, YAMLSeq } from "yaml";
import type { Content, FeedConfig, Namespace, TagDef, Tool, ToolEntry, Version } from "../model";
import type { Issue } from "../validate";
import { ext, type Format, type ImportResult } from "./types";

/**
 * IntentumDiff's plugin registry: one `registry.yaml` (schema in
 * buchochelliq-labs/intentumdiff-registry/registry.schema.json) that the
 * client fetches and verifies installs against. The registry repo stays the
 * root of trust — its vet gate still runs on every change — but the entries
 * are written from the hub.
 *
 * Mapping, per tool:
 *   registry key          <- name_prefix + tool.id
 *   description           <- tool.summary
 *   trust_tier            <- tool.tier (official | community; anything else -> community)
 *   source / ref          <- the newest non-yanked version's source
 *   repo                  <- tool.repository, unless it is the official repo the key implies
 *   wasm_checksums        <- that version's artifacts, by name
 *   capabilities          <- that version's capability kinds
 *   abi_target            <- that version's requires.abi
 *   provenance_manifest_ref, dep_hashes, allowed_dependencies <- extensions.intentumdiff-registry
 *
 * Per namespace (extensions.intentumdiff-registry): name_prefix, repo_base,
 * header (the file's leading comment), renderer_components and its comment.
 */

const ID = "intentumdiff-registry";
const NAME_RE = /^(?:intentumdiff-)?[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

interface NsExt {
  name_prefix?: string;
  repo_base?: string;
  header?: string;
  renderer_components?: Record<string, unknown>;
  renderer_components_comment?: string;
}

interface ToolExt {
  provenance_manifest_ref?: string;
  dep_hashes?: Record<string, string>;
  allowed_dependencies?: string[];
}

interface Entry {
  source?: "git" | "pypi";
  ref?: string;
  repo?: string;
  description?: string;
  wasm_checksums?: Record<string, string>;
  dep_hashes?: Record<string, string>;
  allowed_dependencies?: string[];
  trust_tier?: "official" | "community";
  capabilities?: string[];
  abi_target?: string;
  provenance_manifest_ref?: string;
}

function nsSettings(content: Content, feed: FeedConfig): NsExt & { name_prefix: string; repo_base: string } {
  // A feed draws from one namespace's settings: the first it selects.
  const nsId = feed.select?.namespaces?.[0];
  const e = ext<NsExt>(nsId ? content.namespaces.get(nsId) : undefined, ID);
  return { ...e, name_prefix: e.name_prefix ?? "", repo_base: e.repo_base ?? "" };
}

/** The version a registry entry pins: the newest one not yanked. */
const current = (tool: Tool): Version | undefined => tool.versions.find((v) => !v.yanked);

function toEntry(tool: Tool, key: string, repoBase: string): Entry {
  const v = current(tool)!;
  const e = ext<ToolExt>(tool, ID);
  const entry: Entry = {};
  if (v.source?.type === "git") {
    entry.source = "git";
    entry.ref = v.source.ref;
  } else if (v.source?.type === "pypi") {
    entry.source = "pypi";
    if (v.source.version !== undefined) entry.ref = v.source.version;
  }
  const officialRepo = repoBase ? repoBase + key : undefined;
  const repo = v.source?.type === "git" && v.source.repo ? v.source.repo : tool.repository;
  if (repo && repo !== officialRepo) entry.repo = repo;
  entry.description = tool.summary;
  const wasm = (v.artifacts ?? []).filter((a) => a.name);
  if (wasm.length) entry.wasm_checksums = Object.fromEntries(wasm.map((a) => [a.name!, a.sha256]));
  if (e.dep_hashes) entry.dep_hashes = e.dep_hashes;
  if (e.allowed_dependencies) entry.allowed_dependencies = e.allowed_dependencies;
  entry.trust_tier = tool.tier === "official" ? "official" : "community";
  if (v.capabilities?.length) entry.capabilities = v.capabilities.map((c) => c.kind);
  if (v.requires?.abi !== undefined) entry.abi_target = String(v.requires.abi);
  if (e.provenance_manifest_ref) entry.provenance_manifest_ref = e.provenance_manifest_ref;
  return entry;
}

function render(entries: [string, Entry][], s: NsExt): string {
  const doc = new Document();
  const root = new YAMLMap();
  const versionKey = new Scalar("version");
  if (s.header) versionKey.commentBefore = s.header;
  root.add(new Pair(versionKey, new Scalar(1)));
  const plugins = new YAMLMap();
  for (const [key, entry] of entries) {
    const node = doc.createNode(entry) as YAMLMap;
    for (const pair of node.items) {
      const k = (pair.key as Scalar).value;
      if (k === "capabilities") (pair.value as YAMLSeq).flow = true;
      if (k === "description" || k === "abi_target") (pair.value as Scalar).type = Scalar.QUOTE_DOUBLE;
    }
    plugins.add(new Pair(new Scalar(key), node));
  }
  root.add(new Pair(new Scalar("plugins"), plugins));
  if (s.renderer_components) {
    const key = new Scalar("renderer_components");
    if (s.renderer_components_comment) key.commentBefore = s.renderer_components_comment;
    key.spaceBefore = true;
    root.add(new Pair(key, doc.createNode(s.renderer_components)));
  }
  doc.contents = root;
  return doc.toString({ lineWidth: 0, flowCollectionPadding: false });
}

function validateFeed(content: Content, feed: FeedConfig, tools: ToolEntry[]): Issue[] {
  const issues: Issue[] = [];
  const err = (where: string, message: string) => issues.push({ level: "error", where, message: `[${feed.id}] ${message}` });
  const warn = (where: string, message: string) => issues.push({ level: "warning", where, message: `[${feed.id}] ${message}` });
  const s = nsSettings(content, feed);
  const keys = new Set<string>();
  for (const { tool, file } of tools) {
    const key = s.name_prefix + tool.id;
    if (!NAME_RE.test(key)) err(file, `registry name ${key} is not package-safe`);
    if (keys.has(key)) err(file, `registry name ${key} is used twice`);
    keys.add(key);
    if (tool.tier !== "official" && tool.tier !== "community") {
      warn(file, `tier ${tool.tier} has no registry equivalent; it is written as trust_tier: community`);
    }
    const v = current(tool);
    if (!v) { err(file, "has no version that is not yanked, so there is nothing to pin"); continue; }
    if (v.source?.type === "url") err(file, "a url source cannot be written to the registry (git or pypi)");
    if (v.source?.type === "git" && tool.tier === "official" && !/^[a-f0-9]{40}$/.test(v.source.ref)) {
      warn(file, `official entries should pin a full commit SHA, not ${v.source.ref}`);
    }
    for (const a of v.artifacts ?? []) {
      if (!a.name || !/^[A-Za-z0-9._-]+\.wasm$/.test(a.name)) err(file, `artifact ${a.name ?? a.url} must be named *.wasm for wasm_checksums`);
    }
    if (tool.tier === "official" && !(v.artifacts ?? []).length) warn(file, "official without wasm_checksums installs unverified");
    for (const c of v.capabilities ?? []) if (c.name) warn(file, `capability ${c.kind}:${c.name}: the registry keeps only the kind`);
    for (const k of Object.keys(v.requires ?? {})) if (k !== "abi") err(file, `requires.${k} has no registry field (only abi -> abi_target)`);
  }
  return issues;
}

export const intentumdiffRegistry: Format = {
  id: ID,
  description: "IntentumDiff plugin registry (registry.yaml)",

  validate: validateFeed,

  export(content, feed, tools) {
    const s = nsSettings(content, feed);
    const entries: [string, Entry][] = tools
      .filter(({ tool }) => current(tool))
      .map(({ tool }) => [s.name_prefix + tool.id, toEntry(tool, s.name_prefix + tool.id, s.repo_base)]);
    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return new Map([["registry.yaml", render(entries, s)]]);
  },

  import(source): ImportResult {
    const file = existsSync(source) && statSync(source).isDirectory() ? join(source, "registry.yaml") : source;
    const doc = YAML.parseDocument(readFileSync(file, "utf8"));
    const data = doc.toJS() as { version: number; plugins?: Record<string, Entry>; renderer_components?: Record<string, unknown> };
    const plugins = data.plugins ?? {};
    const names = Object.keys(plugins);
    const prefix = names.length && names.every((n) => n.startsWith("intentumdiff-")) ? "intentumdiff-" : "";
    const repoBase = "https://github.com/buchochelliq-labs/";

    const nsExt: NsExt = { name_prefix: prefix, repo_base: repoBase };
    const first = (doc.contents as YAMLMap).items[0]?.key as Scalar | undefined;
    const header = doc.commentBefore ?? first?.commentBefore;
    if (header) nsExt.header = header;
    if (data.renderer_components) {
      nsExt.renderer_components = data.renderer_components;
      const pair = (doc.contents as YAMLMap).items.find((p) => (p.key as Scalar).value === "renderer_components");
      const comment = (pair?.key as Scalar | undefined)?.commentBefore;
      if (comment) nsExt.renderer_components_comment = comment;
    }

    const tags = new Map<string, TagDef>();
    const tools: Tool[] = names.map((key) => {
      const e = plugins[key];
      const id = key.slice(prefix.length);
      const lang = describeLanguage(id, e.description);
      const mode = /\((full-parse|interpret-cst) mode\)/.exec(e.description ?? "")?.[1];
      const toolTags: string[] = [];
      if (lang) {
        toolTags.push(lang.tag);
        if (!tags.has(lang.tag)) tags.set(lang.tag, { id: lang.tag, label: lang.label, group: "language" });
      }
      if (mode) toolTags.push(mode);
      const version: Version = {};
      if (e.source === "pypi") version.source = { type: "pypi", ...(e.ref !== undefined ? { version: e.ref } : {}) };
      else if (e.ref !== undefined) version.source = { type: "git", ref: e.ref };
      if (e.wasm_checksums) version.artifacts = Object.entries(e.wasm_checksums).map(([name, sha256]) => ({ name, sha256 }));
      if (e.abi_target !== undefined) version.requires = { abi: e.abi_target };
      if (e.capabilities) version.capabilities = e.capabilities.map((kind) => ({ kind }));
      const toolExt: ToolExt = {};
      if (e.provenance_manifest_ref) toolExt.provenance_manifest_ref = e.provenance_manifest_ref;
      if (e.dep_hashes) toolExt.dep_hashes = e.dep_hashes;
      if (e.allowed_dependencies) toolExt.allowed_dependencies = e.allowed_dependencies;
      const tool: Tool = {
        id,
        name: lang ? `${lang.label} parser` : id,
        kind: e.capabilities?.[0] ?? "plugin",
        summary: e.description ?? "",
        tags: toolTags,
        tier: e.trust_tier ?? "official", // the schema's default
        repository: e.repo ?? repoBase + key,
        versions: [version],
      };
      if (Object.keys(toolExt).length) tool.extensions = { [ID]: toolExt };
      return tool;
    });
    const nsPatch: Partial<Namespace> = { extensions: { [ID]: nsExt } };
    return { namespace: nsPatch, tools, tags: [...tags.values()] };
  },
};

/** "ABAP (SAP) parser plugin for ..." -> {tag: "abap", label: "ABAP (SAP)"}. */
function describeLanguage(id: string, description = ""): { tag: string; label: string } | undefined {
  const m = /^(.*?-)?([a-z0-9]+)-parser$/.exec(id);
  if (!m) return undefined;
  const tag = m[2];
  const words = /^(?:Lightweight\s+)?(.+?)\s+(?:full-parse\s+)?parser plugin/i.exec(description)?.[1];
  const label = words?.replace(/\s*\(.*?grammar.*?\)/, "").trim() || tag;
  return { tag, label };
}
