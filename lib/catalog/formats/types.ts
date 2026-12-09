import type { Content, FeedConfig, Namespace, TagDef, Tool, ToolEntry } from "../model";
import type { Issue } from "../validate";

/**
 * A format adapter translates between the hub's catalog and one ecosystem's
 * registry files. Export is what lets an existing client keep working
 * unchanged: the hub owns the catalog, the adapter writes the exact files the
 * client already fetches. Import seeds the hub from those files.
 */
export interface Format {
  id: string;
  description: string;
  /** Rules this format adds for the tools a feed selects. */
  validate?(content: Content, feed: FeedConfig, tools: ToolEntry[]): Issue[];
  /**
   * Returns the feed's files, path (relative to the feed's directory) to
   * contents. `previous` reads a file's current copy, if any, so an export
   * can keep unchanged files byte-identical.
   */
  export(content: Content, feed: FeedConfig, tools: ToolEntry[], previous: (path: string) => string | undefined): Map<string, string>;
  /** Reads a registry checkout (or file) into hub content. */
  import?(source: string, options: { namespace: string }): ImportResult;
}

export interface ImportResult {
  /** Fields to merge into the namespace's namespace.yaml. */
  namespace: Partial<Namespace>;
  tools: Tool[];
  /** Tags the import introduces, for content/tags.yaml. */
  tags: TagDef[];
}

/** The extension block a tool or namespace carries for format `id`. */
export function ext<T = Record<string, unknown>>(holder: { extensions?: Record<string, unknown> } | undefined, id: string): T {
  return ((holder?.extensions?.[id] as T | undefined) ?? ({} as T));
}
