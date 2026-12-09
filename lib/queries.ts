import "server-only";
import type { Db } from "@/lib/db";
import type { Content, Namespace, Tool, Version } from "@/lib/catalog/model";
import { hubConfig } from "@/hub.config";

export interface ToolCard {
  id: string;
  namespace_id: string;
  slug: string;
  name: string;
  kind: string;
  summary: string;
  tags: string[];
  tier: string;
  score: number;
  upvotes: number;
  downvotes: number;
  stars: number;
  watchers: number;
  downloads: number;
  rating: string | null;
  rating_count: number;
  namespace_name: string;
  namespace_verified: boolean;
  latest_version: string | null;
  recommended_by: string[];
  updated_at: string;
}

export const SORTS = {
  popular: "score desc, downloads desc, stars desc",
  downloads: "downloads desc, score desc",
  stars: "stars desc, score desc",
  rating: "rating desc nulls last, rating_count desc",
  new: "created_at desc",
  updated: "updated_at desc",
  name: "name asc",
} as const;
export type Sort = keyof typeof SORTS;

export interface ToolQuery {
  q?: string;
  ns?: string;
  kind?: string;
  tier?: string;
  tags?: string[];
  recommendedBy?: string;
  sort?: Sort;
  page?: number;
  perPage?: number;
}

const CARD_COLUMNS = `id, namespace_id, slug, name, kind, summary, tags, tier, score, upvotes, downvotes, stars, watchers,
  downloads::int, rating, rating_count, namespace_name, namespace_verified, latest_version, recommended_by, updated_at`;

function where(q: ToolQuery, params: unknown[]): string {
  const clauses = ["status = 'published'"];
  const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
  if (q.q?.trim()) {
    const term = p(q.q.trim());
    clauses.push(`(search @@ websearch_to_tsquery('simple', ${term}) or name ilike '%' || ${term} || '%' or slug ilike '%' || ${term} || '%')`);
  }
  if (q.ns) {
    // A namespace and everything under it.
    clauses.push(`namespace_id in (with recursive d(id) as (select ${p(q.ns)}::text union select n.id from public.namespaces n join d on n.parent_id = d.id) select id from d)`);
  }
  if (q.kind) clauses.push(`kind = ${p(q.kind)}`);
  if (q.tier) clauses.push(`tier = ${p(q.tier)}`);
  if (q.tags?.length) clauses.push(`tags @> ${p(q.tags)}::text[]`);
  if (q.recommendedBy) clauses.push(`${p(q.recommendedBy)} = any (recommended_by)`);
  return clauses.join(" and ");
}

export async function searchTools(db: Db, q: ToolQuery): Promise<{ tools: ToolCard[]; total: number }> {
  const params: unknown[] = [];
  const w = where(q, params);
  const per = q.perPage ?? 24;
  const page = Math.max(1, q.page ?? 1);
  const order = q.q?.trim() && !q.sort
    ? `ts_rank(search, websearch_to_tsquery('simple', $1)) desc, ${SORTS.popular}`
    : SORTS[q.sort ?? "popular"] ?? SORTS.popular;
  const rows = await db.query(`select ${CARD_COLUMNS}, count(*) over () as total from public.tool_cards where ${w}
    order by ${order} limit ${per} offset ${(page - 1) * per}`, params);
  return { tools: rows.rows as ToolCard[], total: Number(rows.rows[0]?.total ?? 0) };
}

export interface Facets {
  namespaces: { id: string; name: string; tools: number }[];
  kinds: { id: string; tools: number }[];
  tiers: { id: string; tools: number }[];
  tags: { id: string; label: string; group_name: string | null; tools: number }[];
}

/** Counts for the browse sidebar, over the tools the other filters leave. */
export async function facets(db: Db, q: ToolQuery): Promise<Facets> {
  const params: unknown[] = [];
  const w = where(q, params);
  const [ns, kinds, tiers, tags] = await Promise.all([
    db.query(`select namespace_id as id, min(namespace_name) as name, count(*)::int as tools from public.tool_cards where ${w} group by 1 order by 3 desc, 1`, params),
    db.query(`select kind as id, count(*)::int as tools from public.tool_cards where ${w} group by 1 order by 2 desc, 1`, params),
    db.query(`select tier as id, count(*)::int as tools from public.tool_cards where ${w} group by 1 order by 2 desc`, params),
    db.query(`select tag as id, coalesce(t.label, tag) as label, t.group_name, count(*)::int as tools
      from public.tool_cards c, unnest(c.tags) tag left join public.tags t on t.id = tag where ${w.replaceAll("status", "c.status")}
      group by tag, t.label, t.group_name order by 4 desc, 1 limit 60`, params),
  ]);
  return { namespaces: ns.rows as Facets["namespaces"], kinds: kinds.rows as Facets["kinds"], tiers: tiers.rows as Facets["tiers"], tags: tags.rows as Facets["tags"] };
}

export interface VersionRow {
  id: string;
  version: string | null;
  tag: string | null;
  commit_sha: string | null;
  legacy: boolean;
  vetted_at: string | null;
  published: string | null;
  data: Version;
  yanked: boolean;
  yank_reason: string | null;
  downloads: number;
}

export interface ReviewRow {
  id: string;
  user_id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  rating: number;
  title: string | null;
  body: string | null;
  version: string | null;
  helpful: number;
  reply: string | null;
  reply_username: string | null;
  reply_at: string | null;
  hidden: boolean;
  created_at: string;
  updated_at: string;
  marked_helpful: boolean;
}

export interface ToolPage {
  tool: ToolCard & {
    description: string | null; license: string | null; authors: string[] | null; repository: string | null;
    homepage: string | null; documentation: string | null; install: string | null; releases: Tool["releases"] | null;
    extensions: Record<string, unknown>; created_at: string; catalog_path: string | null; status: string;
  };
  namespace: { id: string; name: string; kind: string; verified: boolean; install_template: string | null; parent_id: string | null; extensions: Record<string, unknown> };
  kind: { label: string; install_template: string | null } | null;
  versions: VersionRow[];
  recommendations: { by_namespace_id: string; name: string; note: string | null; since: string }[];
  reviews: ReviewRow[];
  viewer: { vote: number; starred: boolean; watching: boolean; maintainer: boolean; reviewed: boolean };
}

export async function getToolPage(db: Db, ns: string, slug: string): Promise<ToolPage | null> {
  const t = await db.query(`select c.*, c.downloads::int as downloads, t.description, t.license, t.authors, t.repository, t.homepage,
      t.documentation, t.install, t.releases, t.extensions, t.catalog_path
    from public.tool_cards c join public.tools t on t.id = c.id where c.namespace_id = $1 and c.slug = $2`, [ns, slug]);
  const tool = t.rows[0] as ToolPage["tool"] | undefined;
  if (!tool) return null;
  const [n, k, v, rec, rev, me] = await Promise.all([
    db.query(`select id, name, kind, verified, install_template, parent_id, extensions from public.namespaces where id = $1`, [ns]),
    db.query(`select label, install_template from public.namespace_kinds where namespace_id = $1 and id = $2`, [ns, tool.kind]),
    db.query(`select id, version, tag, commit_sha, legacy, vetted_at, published::text, data, yanked, yank_reason,
        (downloads + external_downloads)::int as downloads
      from public.tool_versions where tool_id = $1 order by sort_key desc`, [tool.id]),
    db.query(`select r.by_namespace_id, n.name, r.note, r.since::text from public.recommendations r
      join public.namespaces n on n.id = r.by_namespace_id where r.tool_id = $1 order by r.since`, [tool.id]),
    db.query(`select r.id, r.user_id, p.username, p.display_name, p.avatar_url, r.rating, r.title, r.body, r.version, r.helpful,
        r.reply, rp.username as reply_username, r.reply_at, r.hidden, r.created_at, r.updated_at,
        exists (select 1 from public.review_votes rv where rv.review_id = r.id and rv.user_id = auth.uid()) as marked_helpful
      from public.reviews r join public.profiles p on p.id = r.user_id left join public.profiles rp on rp.id = r.reply_by
      where r.tool_id = $1 order by (r.user_id = auth.uid()) desc nulls last, r.helpful desc, r.created_at desc`, [tool.id]),
    db.query(`select
        coalesce((select value from public.tool_votes where tool_id = $1 and user_id = auth.uid()), 0)::int as vote,
        exists (select 1 from public.tool_stars where tool_id = $1 and user_id = auth.uid()) as starred,
        exists (select 1 from public.watches where tool_id = $1 and user_id = auth.uid()) as watching,
        public.is_maintainer($2) as maintainer,
        exists (select 1 from public.reviews where tool_id = $1 and user_id = auth.uid()) as reviewed`, [tool.id, ns]),
  ]);
  return {
    tool,
    namespace: n.rows[0] as ToolPage["namespace"],
    kind: (k.rows[0] as ToolPage["kind"]) ?? null,
    versions: v.rows as VersionRow[],
    recommendations: rec.rows as ToolPage["recommendations"],
    reviews: rev.rows as ReviewRow[],
    viewer: me.rows[0] as ToolPage["viewer"],
  };
}

export interface NamespaceRow {
  id: string; kind: string; name: string; description: string | null; parent_id: string | null; homepage: string | null;
  repository: string | null; avatar_url: string | null; verified: boolean; review_policy: string; catalog_path: string | null;
}

export async function getNamespacePage(db: Db, id: string) {
  const n = await db.query(`select id, kind, name, description, parent_id, homepage, repository, avatar_url, verified, review_policy, catalog_path
    from public.namespaces where id = $1`, [id]);
  const ns = n.rows[0] as NamespaceRow | undefined;
  if (!ns) return null;
  const [parents, children, people, recs, watching] = await Promise.all([
    db.query(`with recursive up(id, name, parent_id, depth) as (
        select id, name, parent_id, 0 from public.namespaces where id = $1
        union all select n.id, n.name, n.parent_id, up.depth + 1 from public.namespaces n join up on n.id = up.parent_id)
      select id, name from up where depth > 0 order by depth desc`, [id]),
    db.query(`select n.id, n.name, n.kind, n.description, n.verified,
        (select count(*)::int from public.tools t where t.namespace_id = n.id and t.status = 'published') as tools
      from public.namespaces n where n.parent_id = $1 order by n.name`, [id]),
    db.query(`select np.github_login, np.role, p.username, p.avatar_url from public.namespace_people np
      left join public.profiles p on p.github_login = np.github_login where np.namespace_id = $1 order by np.role desc, np.github_login`, [id]),
    db.query(`select ${CARD_COLUMNS.split(",").map((c) => "c." + c.trim()).join(", ")}, r.note, r.since::text
      from public.recommendations r join public.tool_cards c on c.id = r.tool_id where r.by_namespace_id = $1 order by r.since desc`, [id]),
    db.query(`select exists (select 1 from public.watches where namespace_id = $1 and user_id = auth.uid()) as watching`, [id]),
  ]);
  return {
    ns,
    parents: parents.rows as { id: string; name: string }[],
    children: children.rows as { id: string; name: string; kind: string; description: string | null; verified: boolean; tools: number }[],
    people: people.rows as { github_login: string; role: string; username: string | null; avatar_url: string | null }[],
    recommends: recs.rows as (ToolCard & { note: string | null; since: string })[],
    watching: watching.rows[0].watching as boolean,
  };
}

export async function listNamespaces(db: Db) {
  const r = await db.query(`select n.id, n.name, n.kind, n.description, n.verified, n.parent_id,
      (select count(*)::int from public.tools t where t.namespace_id = n.id and t.status = 'published') as tools
    from public.namespaces n order by n.parent_id nulls first, n.name`);
  return r.rows as { id: string; name: string; kind: string; description: string | null; verified: boolean; parent_id: string | null; tools: number }[];
}

export async function recommendations(db: Db) {
  const r = await db.query(`select r.by_namespace_id, n.name as by_name, n.verified as by_verified, r.note, r.since::text,
      ${CARD_COLUMNS.split(",").map((c) => "c." + c.trim()).join(", ")}
    from public.recommendations r join public.namespaces n on n.id = r.by_namespace_id join public.tool_cards c on c.id = r.tool_id
    order by n.name, r.since desc`);
  return r.rows as (ToolCard & { by_namespace_id: string; by_name: string; by_verified: boolean; note: string | null; since: string })[];
}

export interface SubmissionRow {
  id: string; pr_number: number; pr_url: string; head_sha: string; title: string; body: string | null; source: string;
  author_login: string; author_id: string | null; status: string; issues: { level: string; where: string; message: string }[];
  flags: { code: string; namespace: string; needs: string; message: string }[]; namespaces: string[]; tools: string[];
  created_at: string; updated_at: string; merged_at: string | null; blockers: string[]; can_review: boolean;
}

const SUBMISSION_COLUMNS = `s.*, public.review_blockers(s.id) as blockers,
  (auth.uid() is not null and auth.uid() is distinct from s.author_id and (public.is_moderator() or exists (
    select 1 from jsonb_array_elements(s.flags) f where public.can_cover(auth.uid(), f ->> 'namespace', f ->> 'needs')))) as can_review`;

export async function listSubmissions(db: Db, filter: { status?: string[]; mine?: boolean; needsMe?: boolean } = {}) {
  const params: unknown[] = [];
  const clauses: string[] = [];
  if (filter.status?.length) { params.push(filter.status); clauses.push(`s.status::text = any ($${params.length})`); }
  if (filter.mine) clauses.push("s.author_id = auth.uid()");
  const r = await db.query(`select ${SUBMISSION_COLUMNS} from public.submissions s ${clauses.length ? "where " + clauses.join(" and ") : ""}
    order by s.updated_at desc limit 100`, params);
  let rows = r.rows as SubmissionRow[];
  if (filter.needsMe) rows = rows.filter((s) => s.can_review && s.blockers.length > 0);
  return rows;
}

export async function getSubmission(db: Db, pr: number) {
  const s = await db.query(`select ${SUBMISSION_COLUMNS} from public.submissions s where s.pr_number = $1`, [pr]);
  const sub = s.rows[0] as SubmissionRow | undefined;
  if (!sub) return null;
  const e = await db.query(`select e.id, e.action, e.body, e.head_sha, e.created_at, coalesce(p.username, e.actor_login) as actor,
      p.avatar_url from public.submission_events e left join public.profiles p on p.id = e.actor_id
    where e.submission_id = $1 order by e.id`, [sub.id]);
  return { sub, events: e.rows as { id: number; action: string; body: string | null; head_sha: string; created_at: string; actor: string | null; avatar_url: string | null }[] };
}

export async function notifications(db: Db) {
  const r = await db.query(`select n.id, n.type, n.data, n.read_at, n.created_at, n.submission_id,
      t.namespace_id as tool_ns, t.slug as tool_slug, t.name as tool_name, s.pr_number, a.username as actor
    from public.notifications n left join public.tools t on t.id = n.tool_id
    left join public.submissions s on s.id = n.submission_id left join public.profiles a on a.id = n.actor_id
    where n.user_id = auth.uid() order by n.created_at desc limit 100`);
  return r.rows as { id: number; type: string; data: Record<string, unknown>; read_at: string | null; created_at: string;
    tool_ns: string | null; tool_slug: string | null; tool_name: string | null; pr_number: number | null; actor: string | null }[];
}

export async function unreadCount(db: Db): Promise<number> {
  const r = await db.query(`select count(*)::int as n from public.notifications where user_id = auth.uid() and read_at is null`);
  return r.rows[0].n;
}

/** The catalog as the index holds it, for feeds. */
export async function catalogFromIndex(db: Db): Promise<Content> {
  const [ns, kinds, people, tools, versions] = await Promise.all([
    db.query(`select * from public.namespaces`),
    db.query(`select * from public.namespace_kinds`),
    db.query(`select * from public.namespace_people`),
    db.query(`select * from public.tools where status = 'published' order by namespace_id, slug`),
    db.query(`select tool_id, data from public.tool_versions order by tool_id, sort_key desc`),
  ]);
  const namespaces = new Map<string, Namespace>();
  for (const r of ns.rows) {
    namespaces.set(r.id, {
      id: r.id, kind: r.kind, name: r.name, description: r.description ?? undefined, parent: r.parent_id ?? undefined,
      homepage: r.homepage ?? undefined, repository: r.repository ?? undefined, verified: r.verified, review_policy: r.review_policy,
      install: r.install_template ?? undefined, extensions: r.extensions,
      kinds: kinds.rows.filter((k) => k.namespace_id === r.id).map((k) => ({ id: k.id, label: k.label })),
      owners: people.rows.filter((p) => p.namespace_id === r.id && p.role === "owner").map((p) => p.github_login),
      maintainers: people.rows.filter((p) => p.namespace_id === r.id && p.role === "maintainer").map((p) => p.github_login),
    });
  }
  const byTool = new Map<string, Version[]>();
  for (const v of versions.rows) byTool.set(v.tool_id, [...(byTool.get(v.tool_id) ?? []), v.data as Version]);
  return {
    root: "",
    hub: hubConfig,
    namespaces,
    tags: new Map(),
    tools: tools.rows.map((r) => ({
      namespace: r.namespace_id,
      file: r.catalog_path ?? "",
      tool: Object.fromEntries(Object.entries({
        id: r.slug, name: r.name, kind: r.kind, summary: r.summary, description: r.description ?? undefined, tags: r.tags,
        tier: r.tier, license: r.license ?? undefined, authors: r.authors ?? undefined, repository: r.repository ?? undefined,
        homepage: r.homepage ?? undefined, documentation: r.documentation ?? undefined, install: r.install ?? undefined,
        releases: r.releases ?? undefined, extensions: Object.keys(r.extensions ?? {}).length ? r.extensions : undefined,
        versions: byTool.get(r.id) ?? [],
      }).filter(([, v]) => v !== undefined)) as unknown as Tool,
    })),
  };
}
