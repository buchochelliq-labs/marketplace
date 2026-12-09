import YAML from "yaml";
import type { Content, HubConfig, Namespace, TagDef, Tool, ToolEntry, Version } from "./model";

/**
 * The catalog on GitHub is a tree of YAML files:
 *
 *   catalog/tags.yaml
 *   catalog/namespaces/<ns>/namespace.yaml
 *   catalog/namespaces/<ns>/tools/<id>.yaml   (or <id>.md: front matter + long description)
 *
 * A FileSource reads that tree from wherever it is: a local checkout (the
 * CLI, CI) or a commit on GitHub (the indexer). Paths are relative to the
 * catalog root.
 */
export interface FileSource {
  /** Every file path under the catalog root. */
  list(): Promise<string[]>;
  read(path: string): Promise<string>;
}

export const CATALOG_DIRS = { namespaces: "namespaces", tags: "tags.yaml" } as const;
export const namespacePath = (ns: string) => `namespaces/${ns}/namespace.yaml`;
export const toolPath = (ns: string, id: string) => `namespaces/${ns}/tools/${id}.yaml`;
/** The vetted, append-only record of a tool's versions. Only the release sync writes it. */
export const lockPath = (ns: string, id: string) => `namespaces/${ns}/tools/${id}.lock.yaml`;

export interface LockFile {
  versions: Version[];
}

const TOOL_FILE = /^namespaces\/([^/]+)\/tools\/([^/.][^/]*?)\.(ya?ml|md)$/;
const LOCK_FILE = /\.lock\.ya?ml$/;
const NS_FILE = /^namespaces\/([^/]+)\/namespace\.yaml$/;

export async function loadCatalog(source: FileSource, hub: HubConfig): Promise<Content> {
  const files = (await source.list()).sort();
  const tags = new Map<string, TagDef>();
  if (files.includes(CATALOG_DIRS.tags)) {
    const doc = (YAML.parse(await source.read(CATALOG_DIRS.tags)) ?? {}) as { tags?: TagDef[] };
    for (const t of doc.tags ?? []) tags.set(t.id, t);
  }

  const namespaces = new Map<string, Namespace>();
  const tools: ToolEntry[] = [];
  for (const f of files) {
    let m = NS_FILE.exec(f);
    if (m) {
      namespaces.set(m[1], YAML.parse(await source.read(f)) as Namespace);
      continue;
    }
    if (LOCK_FILE.test(f)) continue;
    m = TOOL_FILE.exec(f);
    if (!m) continue;
    const text = await source.read(f);
    let tool: Tool;
    if (m[3] === "md") {
      const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
      if (!fm) throw new Error(`${f}: a .md tool file must start with --- front matter ---`);
      tool = YAML.parse(fm[1]) as Tool;
      if (fm[2].trim()) tool.description = fm[2].trim();
    } else {
      tool = YAML.parse(text) as Tool;
    }
    tool.id ??= m[2];
    if ((tool as { versions?: unknown }).versions !== undefined) throw new Error(`${f}: versions belong in ${lockPath(m[1], m[2])}, which the release sync writes`);
    const lock = lockPath(m[1], m[2]);
    tool.versions = files.includes(lock) ? ((YAML.parse(await source.read(lock)) as LockFile | null)?.versions ?? []) : [];
    tools.push({ namespace: m[1], tool: normalizeTool(tool), file: f });
  }
  // A tool whose namespace has no namespace.yaml is reported by validate().
  return { root: "", hub, namespaces, tags, tools };
}

/** Fills the defaults a tool file may leave out, and expands shorthands. */
export function normalizeTool(tool: Tool): Tool {
  tool.tags ??= [];
  tool.versions ??= [];
  for (const v of tool.versions) {
    // `capabilities: [parser]` is shorthand for `[{kind: parser}]`.
    if (Array.isArray(v.capabilities)) {
      v.capabilities = v.capabilities.map((c) => (typeof c === "string" ? { kind: c } : c));
    }
    // YAML reads an unquoted date as a Date.
    if ((v.published as unknown) instanceof Date) v.published = (v.published as unknown as Date).toISOString().slice(0, 10);
  }
  return tool;
}

const TOOL_KEYS = ["id", "name", "kind", "summary", "tier", "tags", "license", "authors", "repository", "homepage", "documentation", "install", "recommended", "releases", "extensions"];
const VERSION_KEYS = ["version", "tag", "published", "source", "artifacts", "requires", "capabilities", "permissions", "yanked", "yank_reason", "legacy", "vetted_at", "extensions"];
const NS_KEYS = ["id", "kind", "name", "description", "parent", "homepage", "repository", "avatar_url", "owners", "maintainers", "review_policy", "install", "kinds", "recommends", "extensions"];

function ordered<T extends object>(obj: T, keys: string[]): T {
  const src = obj as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of [...keys, ...Object.keys(src).filter((k) => !keys.includes(k))]) {
    if (src[k] !== undefined) out[k] = src[k];
  }
  return out as T;
}

/** The listing file: fixed key order so diffs stay small. Versions go to the lock. */
export function toolToYaml(tool: Tool): string {
  const { description, versions: _versions, ...rest } = ordered(tool, TOOL_KEYS) as Tool & { description?: string };
  const doc: Record<string, unknown> = { ...rest, ...(description ? { description } : {}) };
  if (!tool.tags.length) delete doc.tags;
  return YAML.stringify(doc, { lineWidth: 0 });
}

const LOCK_HEADER =
  "# Written by the hub's release sync from this tool's git tags and GitHub Releases.\n" +
  "# Append-only: a recorded version is never edited or removed, only yanked.\n";

export function lockToYaml(versions: Version[]): string {
  return LOCK_HEADER + YAML.stringify({ versions: versions.map((v) => ordered(v, VERSION_KEYS)) }, { lineWidth: 0 });
}

export function namespaceToYaml(ns: Namespace): string {
  return YAML.stringify(ordered(ns, NS_KEYS), { lineWidth: 0 });
}
