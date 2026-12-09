import type { Content, Version } from "@/lib/catalog/model";
import { namespacePath, toolPath } from "@/lib/catalog/load";
import { isCommitSha } from "@/lib/catalog/hosting";
import type { Issue } from "@/lib/catalog/validate";

// The indexer: a catalog commit in, the database's index tables out, in one
// transaction, so search never sees half a catalog. Tool ids are stable
// across reindexes (keyed on namespace/slug), so reviews, votes, stars and
// download counts stay attached. A tool that leaves the catalog is marked
// removed, never deleted; a version is never deleted.

/** The subset of a `pg` client the indexer needs. */
export interface Sql {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

export interface IndexResult {
  namespaces: number;
  tools: number;
  versions: number;
  removed: number;
}

const json = (v: unknown) => (v === undefined ? null : JSON.stringify(v));

export async function indexCatalog(sql: Sql, content: Content, commitSha: string, issues: Issue[] = []): Promise<IndexResult> {
  await sql.query("begin");
  try {
    const result = await apply(sql, content);
    await sql.query(
      `insert into public.catalog_state (id, commit_sha, indexed_at, issues) values (true, $1, now(), $2)
       on conflict (id) do update set commit_sha = excluded.commit_sha, indexed_at = now(), issues = excluded.issues`,
      [commitSha, JSON.stringify(issues)],
    );
    await sql.query("commit");
    return result;
  } catch (e) {
    await sql.query("rollback");
    throw e;
  }
}

async function apply(sql: Sql, content: Content): Promise<IndexResult> {
  // Namespaces: rows first, parents second (a parent may sort after its child).
  for (const [id, ns] of content.namespaces) {
    await sql.query(
      `insert into public.namespaces (id, kind, name, description, homepage, repository, avatar_url, install_template,
         review_policy, verified, extensions, catalog_path, indexed_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, now())
       on conflict (id) do update set kind = excluded.kind, name = excluded.name, description = excluded.description,
         homepage = excluded.homepage, repository = excluded.repository, avatar_url = excluded.avatar_url,
         install_template = excluded.install_template, review_policy = excluded.review_policy, verified = excluded.verified,
         extensions = excluded.extensions, catalog_path = excluded.catalog_path, indexed_at = now()`,
      [id, ns.kind, ns.name, ns.description ?? null, ns.homepage ?? null, ns.repository ?? null, ns.avatar_url ?? null,
        ns.install ?? null, ns.review_policy ?? "maintainers", ns.verified ?? false, JSON.stringify(ns.extensions ?? {}), namespacePath(id)],
    );
  }
  for (const [id, ns] of content.namespaces) {
    await sql.query("update public.namespaces set parent_id = $2 where id = $1", [id, ns.parent ?? null]);
    await sql.query("delete from public.namespace_kinds where namespace_id = $1", [id]);
    for (const k of ns.kinds ?? []) {
      await sql.query("insert into public.namespace_kinds (namespace_id, id, label, description, install_template) values ($1, $2, $3, $4, $5)",
        [id, k.id, k.label, k.description ?? null, k.install ?? null]);
    }
    await sql.query("delete from public.namespace_people where namespace_id = $1", [id]);
    const people = new Map<string, "owner" | "maintainer">();
    for (const login of ns.maintainers ?? []) people.set(login.toLowerCase(), "maintainer");
    for (const login of ns.owners ?? []) people.set(login.toLowerCase(), "owner");
    for (const [login, role] of people) {
      await sql.query("insert into public.namespace_people (namespace_id, github_login, role) values ($1, $2, $3)", [id, login, role]);
    }
  }

  // Tags.
  const tagIds = [...content.tags.keys()];
  for (const t of content.tags.values()) {
    await sql.query(
      `insert into public.tags (id, label, description, group_name, aliases) values ($1, $2, $3, $4, $5)
       on conflict (id) do update set label = excluded.label, description = excluded.description,
         group_name = excluded.group_name, aliases = excluded.aliases`,
      [t.id, t.label, t.description ?? null, t.group ?? null, t.aliases ?? []],
    );
  }
  await sql.query("delete from public.tags where not (id = any ($1))", [tagIds]);

  // Tools and versions.
  let versions = 0;
  const seen: string[] = [];
  for (const { namespace, tool } of content.tools) {
    const { rows } = await sql.query(
      `insert into public.tools (namespace_id, slug, name, kind, summary, description, tags, tier, license, authors,
         repository, homepage, documentation, install, releases, extensions, status, catalog_path, indexed_at, updated_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 'published', $17, now(), now())
       on conflict (namespace_id, slug) do update set name = excluded.name, kind = excluded.kind, summary = excluded.summary,
         description = excluded.description, tags = excluded.tags, tier = excluded.tier, license = excluded.license,
         authors = excluded.authors, repository = excluded.repository, homepage = excluded.homepage,
         documentation = excluded.documentation, install = excluded.install, releases = excluded.releases,
         extensions = excluded.extensions, status = 'published', catalog_path = excluded.catalog_path, indexed_at = now(),
         updated_at = case when (public.tools.name, public.tools.summary, public.tools.tags, public.tools.tier)
           is distinct from (excluded.name, excluded.summary, excluded.tags, excluded.tier) then now() else public.tools.updated_at end
       returning id`,
      [namespace, tool.id, tool.name, tool.kind, tool.summary, tool.description ?? null, tool.tags, tool.tier,
        tool.license ?? null, tool.authors ?? null, tool.repository ?? null, tool.homepage ?? null, tool.documentation ?? null,
        tool.install ?? null, json(tool.releases), JSON.stringify(tool.extensions ?? {}), toolPath(namespace, tool.id)],
    );
    const toolId = rows[0].id as string;
    seen.push(`${namespace}/${tool.id}`);
    const n = tool.versions.length;
    for (const [i, v] of tool.versions.entries()) {
      await upsertVersion(sql, toolId, v, n - i);
      versions++;
    }
  }
  const removed = await sql.query(
    `update public.tools set status = 'removed', updated_at = now()
     where status <> 'removed' and not (namespace_id || '/' || slug = any ($1)) returning id`, [seen]);

  // Recommendations come from each recommending namespace's list.
  await sql.query("delete from public.recommendations");
  for (const [id, ns] of content.namespaces) {
    for (const r of ns.recommends ?? []) {
      const [rns, slug] = r.tool.split("/");
      await sql.query(
        `insert into public.recommendations (tool_id, by_namespace_id, note, since)
         select t.id, $3, $4, $5 from public.tools t where t.namespace_id = $1 and t.slug = $2`,
        [rns, slug, id, r.note ?? null, r.since],
      );
    }
  }
  return { namespaces: content.namespaces.size, tools: content.tools.length, versions, removed: removed.rows.length };
}

async function upsertVersion(sql: Sql, toolId: string, v: Version, sortKey: number) {
  const commit = v.source?.type === "git" && isCommitSha(v.source.ref) ? v.source.ref : null;
  await sql.query(
    `insert into public.tool_versions (tool_id, version, tag, commit_sha, legacy, vetted_at, sort_key, published, data, yanked, yank_reason)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     on conflict (tool_id, version) do update set tag = excluded.tag, commit_sha = excluded.commit_sha,
       legacy = excluded.legacy, vetted_at = excluded.vetted_at, sort_key = excluded.sort_key, published = excluded.published,
       data = excluded.data, yanked = excluded.yanked, yank_reason = excluded.yank_reason`,
    [toolId, v.version ?? null, v.tag ?? null, commit, v.legacy ?? false, v.vetted_at ?? null, sortKey,
      v.published ?? null, JSON.stringify(v), v.yanked ?? false, v.yank_reason ?? null],
  );
}
