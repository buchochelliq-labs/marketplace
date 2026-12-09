import type { Content, Namespace, Tool, Version } from "./model";
import { toolRef } from "./model";
import type { Issue } from "./validate";
import { lockPath, namespacePath } from "./load";

// What a catalog pull request changes, and who has to approve it. The
// validator says whether the catalog *after* the change is valid; this says
// whether the change itself is allowed, and flags what needs more than a
// namespace maintainer's approval. The hub review check (a required status on
// the catalog repo) passes only when every flag's approver has approved.

export type Approver = "maintainer" | "owner" | "moderator";

export interface Flag {
  code:
    | "new-listing" | "listing-change" | "delist" | "tier-raise" | "official-unverified"
    | "new-namespace" | "namespace-change" | "membership" | "verify-namespace" | "lookalike-name"
    | "recommendation" | "versions-added" | "yank" | "tags-vocabulary" | "legacy-import";
  /** The namespace whose people may approve (for maintainer/owner flags). */
  namespace: string;
  needs: Approver;
  message: string;
}

export interface ChangeReport {
  issues: Issue[];
  flags: Flag[];
  /** Namespaces the change touches. */
  namespaces: string[];
}

export interface ChangeOptions {
  /** True when the release sync wrote this change: only it may append versions. */
  fromReleaseSync?: boolean;
  reservedNamespaces?: string[];
}

const versionKey = (v: Version) => v.version ?? v.tag ?? (v.source?.type === "git" ? v.source.ref : JSON.stringify(v.artifacts));
const stable = (v: unknown) => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort()) : x));
const squash = (id: string) => id.replace(/[-_.]/g, "");

/** One edit apart (insert, delete or substitute), the usual look-alike test. */
function oneEditApart(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

export function checkChange(before: Content, after: Content, opts: ChangeOptions = {}): ChangeReport {
  const issues: Issue[] = [];
  const flags: Flag[] = [];
  const touched = new Set<string>();
  const err = (where: string, message: string) => issues.push({ level: "error", where, message });
  const flag = (f: Flag) => { flags.push(f); touched.add(f.namespace); };

  // Namespaces.
  for (const [id, ns] of after.namespaces) {
    const old = before.namespaces.get(id);
    const where = namespacePath(id);
    if (!old) {
      if (opts.reservedNamespaces?.includes(id)) err(where, `${id} is reserved`);
      const twin = [...before.namespaces.keys()].find((o) => squash(o) === squash(id) || (o.length >= 4 && oneEditApart(squash(o), squash(id))));
      if (twin) flag({ code: "lookalike-name", namespace: id, needs: "moderator", message: `${id} looks like the existing namespace ${twin}` });
      flag({ code: "new-namespace", namespace: id, needs: "moderator", message: `new namespace ${id}` });
      if ((ns as Namespace & { verified?: boolean }).verified) flag({ code: "verify-namespace", namespace: id, needs: "moderator", message: `${id} claims to be verified` });
      continue;
    }
    if (stable(old) === stable(ns)) continue;
    const people = (n: Namespace & { owners?: string[] }) => stable({ o: [...(n.owners ?? [])].sort(), m: [...(n.maintainers ?? [])].sort() });
    if (people(old) !== people(ns)) flag({ code: "membership", namespace: id, needs: "owner", message: `owners or maintainers of ${id} change` });
    if (!!(old as { verified?: boolean }).verified !== !!(ns as { verified?: boolean }).verified) {
      flag({ code: "verify-namespace", namespace: id, needs: "moderator", message: `${id}'s verified status changes` });
    }
    if (stable(old.recommends ?? []) !== stable(ns.recommends ?? [])) {
      flag({ code: "recommendation", namespace: id, needs: "maintainer", message: `${id}'s recommendations change` });
    }
    flag({ code: "namespace-change", namespace: id, needs: "maintainer", message: `${id}'s details change` });
  }
  for (const id of before.namespaces.keys()) {
    if (!after.namespaces.has(id)) err(namespacePath(id), `namespace ${id} cannot be deleted (delist its tools instead)`);
  }

  // Tools and their locks.
  const rank = (tier: string) => after.hub.tiers.findIndex((t) => t.id === tier);
  const beforeTools = new Map(before.tools.map((e) => [toolRef(e), e]));
  const afterTools = new Map(after.tools.map((e) => [toolRef(e), e]));
  for (const [ref, e] of afterTools) {
    const old = beforeTools.get(ref);
    const ns = e.namespace;
    const verified = !!(after.namespaces.get(ns) as { verified?: boolean } | undefined)?.verified;
    if (e.tool.tier === "official" && !verified && (!old || old.tool.tier !== "official")) {
      flag({ code: "official-unverified", namespace: ns, needs: "moderator", message: `${ref} claims official in a namespace that is not verified` });
    }
    if (!old) {
      flag({ code: "new-listing", namespace: ns, needs: "maintainer", message: `new listing ${ref}` });
      if (rank(e.tool.tier) > 0) flag({ code: "tier-raise", namespace: ns, needs: "moderator", message: `${ref} is listed as ${e.tool.tier}` });
      if (e.tool.versions.length && !opts.fromReleaseSync) {
        // Taking over an existing registry: its versions come in as `legacy`,
        // only in a namespace this same change creates (which a moderator
        // approves anyway), and only with a moderator's approval.
        const newNamespace = !before.namespaces.has(ns);
        if (newNamespace && e.tool.versions.every((v) => v.legacy === true)) {
          flag({ code: "legacy-import", namespace: ns, needs: "moderator", message: `${ref}: ${e.tool.versions.length} version(s) imported from an existing registry, unvetted` });
        } else {
          err(lockPath(ns, e.tool.id), "only the release sync writes lock files (imported legacy versions are allowed only in a new namespace)");
        }
      }
      continue;
    }
    if (rank(e.tool.tier) > rank(old.tool.tier)) {
      flag({ code: "tier-raise", namespace: ns, needs: "moderator", message: `${ref}: tier ${old.tool.tier} -> ${e.tool.tier}` });
    }
    const { versions: va, ...listingA } = old.tool;
    const { versions: vb, ...listingB } = e.tool;
    if (stable(listingA) !== stable(listingB)) flag({ code: "listing-change", namespace: ns, needs: "maintainer", message: `${ref}'s listing changes` });

    // The lock is append-only: every recorded version stays, unchanged but
    // for being yanked (never un-yanked).
    const lock = lockPath(ns, e.tool.id);
    const now = new Map(vb.map((v) => [versionKey(v), v]));
    for (const v of va) {
      const k = versionKey(v);
      const n = now.get(k);
      if (!n) { err(lock, `version ${k} was removed; recorded versions are never removed (yank it)`); continue; }
      const { yanked: y1, yank_reason: r1, ...rest1 } = v;
      const { yanked: y2, yank_reason: r2, ...rest2 } = n;
      if (stable(rest1) !== stable(rest2)) err(lock, `version ${k} was edited; recorded versions never change`);
      if (y1 && !y2) err(lock, `version ${k} was un-yanked`);
      if (!y1 && y2) flag({ code: "yank", namespace: ns, needs: "maintainer", message: `${ref} ${k} is yanked: ${r2 ?? ""}` });
      else if (y1 && r1 !== r2) err(lock, `version ${k}: a yank reason does not change`);
    }
    const added = vb.filter((v) => !va.some((o) => versionKey(o) === versionKey(v)));
    if (added.length) {
      if (!opts.fromReleaseSync) err(lock, "only the release sync adds versions (push a tag and publish a GitHub Release)");
      flag({ code: "versions-added", namespace: ns, needs: "maintainer", message: `${ref}: ${added.map(versionKey).join(", ")}` });
    }
  }
  for (const [ref, e] of beforeTools) {
    if (!afterTools.has(ref)) flag({ code: "delist", namespace: e.namespace, needs: "moderator", message: `${ref} is delisted` });
  }

  if (stable([...before.tags.values()]) !== stable([...after.tags.values()])) {
    flag({ code: "tags-vocabulary", namespace: "*", needs: "moderator", message: "the tag vocabulary changes" });
  }
  return { issues, flags, namespaces: [...touched].sort() };
}

/** What a reviewer must be for each flag, strongest first. */
export function requiredApprovers(flags: Flag[]): Approver {
  if (flags.some((f) => f.needs === "moderator")) return "moderator";
  if (flags.some((f) => f.needs === "owner")) return "owner";
  return "maintainer";
}

/** Tools a change does not touch can be skipped when validating. */
export const sameTool = (a: Tool, b: Tool) => stable(a) === stable(b);
