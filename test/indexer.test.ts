import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hubConfig } from "@/hub.config";
import { importCatalog, memorySource } from "@/lib/catalog/import";
import { loadCatalog } from "@/lib/catalog/load";
import { indexCatalog } from "@/lib/indexer";

// Needs a Postgres (PGHOST, PGPORT, PGUSER), like scripts/test-db.sh.
const DB = "hub_indexer_test";
const ROOT = join(__dirname, "..");

describe.skipIf(!process.env.PGHOST)("indexer", () => {
  let db: pg.Client;
  const files = importCatalog({ intentumdiff: join(__dirname, "fixtures/intentumdiff-registry"), rsRich: join(__dirname, "fixtures/rs-rich-marketplace") });

  beforeAll(async () => {
    const admin = new pg.Client({ database: "postgres" });
    await admin.connect();
    await admin.query(`drop database if exists ${DB}`);
    await admin.query(`create database ${DB}`);
    await admin.end();
    db = new pg.Client({ database: DB });
    await db.connect();
    await db.query(readFileSync(join(ROOT, "supabase/tests/auth-stub.sql"), "utf8"));
    for (const f of readdirSync(join(ROOT, "supabase/migrations")).sort()) {
      await db.query(readFileSync(join(ROOT, "supabase/migrations", f), "utf8"));
    }
  });
  afterAll(async () => { await db?.end(); });

  it("indexes the whole catalog, searchable", async () => {
    const content = await loadCatalog(memorySource(files), hubConfig);
    const r = await indexCatalog(db, content, "a".repeat(40));
    expect(r).toMatchObject({ namespaces: 3, tools: 82, removed: 0 });
    const parsers = await db.query(`select slug from public.tools where search @@ websearch_to_tsquery('simple', 'abap')`);
    expect(parsers.rows.map((x) => x.slug)).toEqual(["abap-parser"]);
    const dark = await db.query(`select slug from public.tool_cards where 'dark' = any (tags) order by slug`);
    expect(dark.rows.map((x) => x.slug)).toEqual(["dusk", "high-contrast", "ocean"]);
    const tree = await db.query(`select id, parent_id from public.namespaces order by id`);
    expect(tree.rows).toEqual([
      { id: "buchochelliq-labs", parent_id: null }, { id: "intentumdiff", parent_id: "buchochelliq-labs" }, { id: "rs-rich", parent_id: "buchochelliq-labs" }]);
    const v = await db.query(`select version, tag, legacy from public.tool_versions v join public.tools t on t.id = v.tool_id where t.slug = 'textcase' order by sort_key desc`);
    expect(v.rows).toEqual([{ version: "0.2.0", tag: null, legacy: true }, { version: "0.1.0", tag: null, legacy: true }]);
  });

  it("keeps tool ids, and marks a delisted tool removed", async () => {
    const before = await db.query(`select id from public.tools where slug = 'dusk'`);
    const f = new Map(files);
    f.delete("namespaces/rs-rich/tools/mono.yaml");
    f.delete("namespaces/rs-rich/tools/mono.lock.yaml");
    const r = await indexCatalog(db, await loadCatalog(memorySource(f), hubConfig), "b".repeat(40));
    expect(r.removed).toBe(1);
    const after = await db.query(`select id from public.tools where slug = 'dusk'`);
    expect(after.rows[0].id).toBe(before.rows[0].id);
    const mono = await db.query(`select status from public.tools where slug = 'mono'`);
    expect(mono.rows[0].status).toBe("removed");
    expect((await db.query(`select commit_sha from public.catalog_state`)).rows[0].commit_sha).toBe("b".repeat(40));
  });
});
