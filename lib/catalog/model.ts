// The hub's content model. Everything here is plain data loaded from the
// content tree (see docs/CONTENT.md); nothing is ecosystem-specific. What a
// particular ecosystem needs beyond this lives under `extensions.<format>` and
// is read only by that format's adapter (src/formats/).

/** hub.yaml: the site, its trust tiers, tag policy and the feeds it writes. */
export interface HubConfig {
  schema_version: 1;
  name: string;
  description?: string;
  /** Public URL the built site is served from, used for absolute links. */
  base_url?: string;
  /** Trust tiers, lowest trust first. A tool's `tier` is one of these ids. */
  tiers: Tier[];
  tags?: { policy?: "open" | "curated" };
  /** Rules every published version must meet. Both default to on. */
  policy?: {
    /** Versions are SemVer 2.0.0, listed newest first by precedence. */
    semver?: boolean;
    /** Files are GitHub release assets or raw files at a commit; git sources are GitHub repos at a commit. */
    githubHosting?: boolean;
  };
  feeds?: FeedConfig[];
}

export interface Tier {
  id: string;
  label: string;
  description?: string;
}

/**
 * A feed writes part of the catalog in some ecosystem's own format, so an
 * existing client keeps reading what it reads today. `select` picks the tools.
 */
export interface FeedConfig {
  id: string;
  format: string;
  select?: Selector;
  /** Directory the feed is written to, relative to the build's output dir. */
  out?: string;
  options?: Record<string, unknown>;
}

export interface Selector {
  namespaces?: string[];
  kinds?: string[];
  tags?: string[];
  tiers?: string[];
}

/**
 * A namespace owns tools. It can be a publisher, an organization, a project, a
 * group, a person: `kind` is a free label. `parent` nests one namespace in
 * another (a project inside an organization) without nesting directories.
 */
export interface Namespace {
  id: string;
  kind: string;
  name: string;
  description?: string;
  parent?: string;
  homepage?: string;
  repository?: string;
  avatar_url?: string;
  /** GitHub logins. Owners manage people; maintainers review and publish. */
  owners?: string[];
  maintainers?: string[];
  /** Set by hub moderators: this namespace is who it says it is. */
  verified?: boolean;
  /**
   * 'maintainers': a maintainer's own unflagged change passes review without a
   * second person. 'review': every change needs someone other than its author.
   */
  review_policy?: "maintainers" | "review";
  /** Tools this namespace vouches for: "Recommended by <name>". */
  recommends?: Recommendation[];
  /** Tool kinds listed here. When present, every tool's kind must be one. */
  kinds?: KindDef[];
  /** Shown on a tool's page; `{id}` and `{name}` are replaced. */
  install?: string;
  extensions?: Record<string, unknown>;
}

export interface Recommendation {
  /** "namespace/tool". */
  tool: string;
  note?: string;
  since: string;
}

export interface KindDef {
  id: string;
  label: string;
  description?: string;
  /** Install instructions for this kind; overrides the namespace's. */
  install?: string;
}

/** A tag in the curated vocabulary (content/tags.yaml). */
export interface TagDef {
  id: string;
  label: string;
  description?: string;
  /** A facet the site groups tags under: "language", "kind", ... */
  group?: string;
  /** Other spellings that mean this tag; a tool using one gets a warning. */
  aliases?: string[];
}

export interface Tool {
  id: string;
  name: string;
  kind: string;
  /** One line, for cards and search results. */
  summary: string;
  /** Long form, Markdown. In a `.md` tool file, the body after front matter. */
  description?: string;
  tags: string[];
  tier: string;
  license?: string;
  authors?: string[];
  repository?: string;
  homepage?: string;
  documentation?: string;
  /** Install instructions; overrides the kind's and the namespace's. */
  install?: string;
  recommended?: { since: string; note?: string };
  /** Where versions come from: SemVer tags and GitHub Releases in a repo. */
  releases?: ReleaseConfig;
  /**
   * Newest first. Not written in the listing: the loader reads them from the
   * tool's lock file, which only the release sync appends to.
   */
  versions: Version[];
  extensions?: Record<string, unknown>;
}

/**
 * How the release sync finds a tool's versions. `{version}` in `tag` marks the
 * SemVer part ("v{version}", "textcase-v{version}"); `assets` are globs over
 * the release's files ("*.wasm", "{id}-{version}.ini").
 */
export interface ReleaseConfig {
  /** Defaults to the tool's repository. */
  repository?: string;
  tag: string;
  assets?: string[];
  /** Per-version metadata in the tool repo, read at the tagged commit. */
  manifest?: string;
}

export const DEFAULT_MANIFEST = ".hub/tool.yaml";

export interface Version {
  /** SemVer. Absent only on legacy versions imported from a registry that had none. */
  version?: string;
  /** The git tag this version was released as. */
  tag?: string;
  /**
   * Imported from a registry before the hub's policies applied: listed and
   * installable, but not vetted by the release sync. Policy findings on it
   * are warnings.
   */
  legacy?: boolean;
  /** When the release sync vetted it. */
  vetted_at?: string;
  published?: string;
  source?: Source;
  artifacts?: Artifact[];
  /** What the host must provide: `{abi: "1.0"}`, `{plugin_api: 1}`, ... */
  requires?: Record<string, string | number>;
  capabilities?: Capability[];
  permissions?: string[];
  yanked?: boolean;
  yank_reason?: string;
  extensions?: Record<string, unknown>;
}

export type Source =
  | { type: "git"; repo?: string; ref: string }
  | { type: "pypi"; package?: string; version?: string }
  | { type: "url"; url: string };

export interface Artifact {
  name?: string;
  url?: string;
  sha256: string;
  size?: number;
}

export interface Capability {
  kind: string;
  name?: string;
}

/** A tool as loaded, with where it came from and its namespace. */
export interface ToolEntry {
  namespace: string;
  tool: Tool;
  file: string;
}

export interface Content {
  root: string;
  hub: HubConfig;
  namespaces: Map<string, Namespace>;
  tags: Map<string, TagDef>;
  tools: ToolEntry[];
}

export const toolRef = (e: ToolEntry) => `${e.namespace}/${e.tool.id}`;

export function selectTools(content: Content, select: Selector = {}): ToolEntry[] {
  return content.tools.filter(({ namespace, tool }) =>
    (!select.namespaces || select.namespaces.includes(namespace)) &&
    (!select.kinds || select.kinds.includes(tool.kind)) &&
    (!select.tiers || select.tiers.includes(tool.tier)) &&
    (!select.tags || select.tags.some((t) => tool.tags.includes(t))));
}
