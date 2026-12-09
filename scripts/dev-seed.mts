#!/usr/bin/env -S npx tsx
// Local development only: a database you can click around in.
//   1. applies supabase/tests/auth-stub.sql and the migrations to DATABASE_URL
//      (a scratch Postgres, never a Supabase project: it refuses one)
//   2. indexes the catalog imported from test/fixtures (the real registries)
//   3. adds demo people, votes, stars, reviews, a recommendation list and an
//      open review, all clearly demo data, none of it in the real catalog
// Then: HUB_DEV_LOGIN=1 npm run dev, and sign in at /dev/login.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import YAML from "yaml";
import { hubConfig } from "../hub.config";
import { importCatalog, memorySource } from "../lib/catalog/import";
import { loadCatalog, namespacePath } from "../lib/catalog/load";
import { indexCatalog } from "../lib/indexer";

const ROOT = join(import.meta.dirname, "..");
const url = process.env.DATABASE_URL;
if (!url) throw new Error("set DATABASE_URL to a scratch Postgres database");
if (/supabase\.(co|com)/.test(url)) throw new Error("dev-seed only runs against a local scratch database");

const db = new pg.Client({ connectionString: url });
await db.connect();
const exists = (await db.query("select to_regclass('public.tools') as t")).rows[0].t;
if (!exists) {
  await db.query(readFileSync(join(ROOT, "supabase/tests/auth-stub.sql"), "utf8"));
  for (const f of readdirSync(join(ROOT, "supabase/migrations")).sort()) await db.query(readFileSync(join(ROOT, "supabase/migrations", f), "utf8"));
  console.log("schema applied");
}

// Demo people, by GitHub login.
const people = [
  ["demo-owner", "Demo Owner", "admin"], ["demo-maintainer", "Demo Maintainer", "member"],
  ["demo-user", "Demo User", "member"], ["demo-reviewer", "Demo Reviewer", "member"], ["demo-moderator", "Demo Moderator", "moderator"],
] as const;
for (const [login, name, role] of people) {
  await db.query(`insert into auth.users (email, raw_user_meta_data) select $1, $2 where not exists (select 1 from auth.users where email = $1)`,
    [`${login}@example.invalid`, JSON.stringify({ user_name: login, full_name: name })]);
  await db.query("update public.profiles set hub_role = $2 where github_login = $1", [login, role]);
}

// The real catalog, with demo owners and recommendations layered on for local use.
const files = importCatalog({ intentumdiff: join(ROOT, "test/fixtures/intentumdiff-registry"), rsRich: join(ROOT, "test/fixtures/rs-rich-marketplace") });
const patch = (ns: string, fn: (n: Record<string, unknown>) => void) => {
  const doc = YAML.parse(files.get(namespacePath(ns))!);
  fn(doc);
  files.set(namespacePath(ns), YAML.stringify(doc));
};
patch("buchochelliq-labs", (n) => {
  n.owners = ["demo-owner"];
  n.recommends = [
    { tool: "rs-rich/mermaid", note: "Diagrams in the terminal", since: "2026-11-01" },
    { tool: "intentumdiff/python-parser", note: "The reference parser plugin", since: "2026-11-01" },
    { tool: "rs-rich/dusk", note: "Our favourite dark theme", since: "2026-11-05" },
  ];
});
patch("rs-rich", (n) => { n.maintainers = ["demo-maintainer"]; });
const content = await loadCatalog(memorySource(files), hubConfig);
console.log(await indexCatalog(db, content, "0".repeat(40)));

// Community activity.
const uid = async (login: string) => (await db.query("select id from public.profiles where github_login = $1", [login])).rows[0].id as string;
const tool = async (ref: string) => {
  const [ns, slug] = ref.split("/");
  return (await db.query("select id from public.tools where namespace_id = $1 and slug = $2", [ns, slug])).rows[0].id as string;
};
const as = async (login: string, fn: () => Promise<unknown>) => {
  await db.query("begin");
  await db.query(`select set_config('request.jwt.claim.sub', $1, true), set_config('role', 'authenticated', true)`, [await uid(login)]);
  try { await fn(); await db.query("commit"); } catch (e) { await db.query("rollback"); console.warn(`${login}: ${(e as Error).message}`); }
};
const votes: [string, string, number][] = [
  ["demo-user", "rs-rich/mermaid", 1], ["demo-reviewer", "rs-rich/mermaid", 1], ["demo-owner", "rs-rich/mermaid", 1],
  ["demo-user", "rs-rich/dusk", 1], ["demo-reviewer", "rs-rich/textcase", 1], ["demo-user", "intentumdiff/python-parser", 1],
  ["demo-reviewer", "intentumdiff/rust-parser", 1], ["demo-user", "rs-rich/wordplay", -1],
];
for (const [who, ref, v] of votes) {
  const t = await tool(ref);
  await as(who, () => db.query("insert into public.tool_votes (tool_id, value) values ($1, $2) on conflict (tool_id, user_id) do update set value = excluded.value", [t, v]));
}
for (const [who, ref] of [["demo-user", "rs-rich/mermaid"], ["demo-user", "rs-rich/dusk"], ["demo-reviewer", "rs-rich/mermaid"], ["demo-reviewer", "intentumdiff/python-parser"]]) {
  const t = await tool(ref);
  await as(who, () => db.query("insert into public.tool_stars (tool_id) values ($1) on conflict do nothing", [t]));
}
const reviews: [string, string, number, string, string][] = [
  ["demo-user", "rs-rich/mermaid", 5, "Flowcharts in my terminal", "Renders our architecture diagrams straight from the Markdown docs. Sequence diagrams too."],
  ["demo-reviewer", "rs-rich/mermaid", 4, "Great, a few gaps", "Works well for flowcharts and state diagrams; gantt charts are not supported yet."],
  ["demo-user", "rs-rich/dusk", 5, "Easy on the eyes", "Readable at night, good contrast for code fences."],
  ["demo-reviewer", "intentumdiff/python-parser", 4, "Solid", "Handles decorators and match statements correctly in diffs."],
];
for (const [who, ref, rating, title, body] of reviews) {
  const t = await tool(ref);
  await as(who, () => db.query("insert into public.reviews (tool_id, rating, title, body) values ($1, $2, $3, $4) on conflict (tool_id, user_id) do nothing", [t, rating, title, body]));
}
await as("demo-maintainer", async () => {
  await db.query(`update public.reviews set reply = 'Thanks! Gantt support is planned for 0.1.' where title = 'Great, a few gaps'`);
});
await as("demo-user", () => db.query("insert into public.watches (namespace_id) values ('rs-rich') on conflict do nothing"));
await as("demo-reviewer", async () => {
  await db.query("insert into public.review_votes (review_id) select id from public.reviews where title = 'Flowcharts in my terminal' on conflict do nothing");
});

// Downloads counted on a few versions.
await db.query(`update public.tool_versions v set downloads = x.n from (values ('rs-rich', 'mermaid', 412), ('rs-rich', 'dusk', 230),
  ('rs-rich', 'textcase', 155), ('intentumdiff', 'python-parser', 980), ('intentumdiff', 'rust-parser', 640)) as x(ns, slug, n), public.tools t
  where v.tool_id = t.id and t.namespace_id = x.ns and t.slug = x.slug and v.sort_key = (select max(sort_key) from public.tool_versions where tool_id = t.id)`);
await db.query(`update public.tools t set downloads = (select coalesce(sum(downloads), 0) from public.tool_versions where tool_id = t.id)`);

// An open review: a demo user proposes a change to rs-rich/dusk.
await db.query(`insert into public.submissions (pr_number, pr_url, head_sha, title, body, source, author_login, author_id, flags, issues, namespaces, tools)
  values (1, 'https://github.com/buchochelliq-labs/hub-catalog/pull/1', repeat('a', 40), 'Update rs-rich/dusk', 'Adds the accessibility tag.', 'web',
    'demo-user', $1, $2, '[]', '{rs-rich}', '{rs-rich/dusk}') on conflict (pr_number) do nothing`,
  [await uid("demo-user"), JSON.stringify([{ code: "listing-change", namespace: "rs-rich", needs: "maintainer", message: "rs-rich/dusk's listing changes" }])]);
const sid = (await db.query("select id from public.submissions where pr_number = 1")).rows[0].id;
if ((await db.query("select count(*)::int as n from public.submission_events where submission_id = $1", [sid])).rows[0].n === 0) {
  await db.query("select public.record_pr_event($1, 'opened', repeat('a', 40), 'demo-user')", [sid]);
}
await db.end();
console.log("seeded. HUB_DEV_LOGIN=1 npm run dev, then /dev/login");
