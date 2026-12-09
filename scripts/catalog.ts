#!/usr/bin/env -S npx tsx
// The catalog CLI: what the catalog repo's CI and the hub's bots run.
//
//   catalog import --intentumdiff DIR --rs-rich DIR --out DIR
//   catalog validate DIR
//   catalog check BASE_DIR HEAD_DIR [--release-sync] [--json]
//   catalog feed FEED_ID DIR --into ECOSYSTEM_CHECKOUT [--check]
//   catalog sync DIR                        (release sync: appends vetted versions to lock files)
//   catalog index DIR --sha COMMIT          (writes the index; needs DATABASE_URL)
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { hubConfig } from "../hub.config";
import { checkChange, requiredApprovers } from "../lib/catalog/change";
import { getFormat } from "../lib/catalog/formats";
import { importCatalog } from "../lib/catalog/import";
import { type FileSource, loadCatalog, lockPath, lockToYaml } from "../lib/catalog/load";
import { selectTools, toolRef } from "../lib/catalog/model";
import { formatIssues, validate } from "../lib/catalog/validate";
import { defaultGithub } from "../lib/github";
import { mergeLock, syncTool } from "../lib/release-sync";

function dirSource(root: string): FileSource {
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => {
    const p = join(d, f);
    if (f.startsWith(".")) return [];
    return statSync(p).isDirectory() ? walk(p) : [relative(root, p)];
  });
  return { list: async () => (existsSync(root) ? walk(root) : []), read: async (p) => readFileSync(join(root, p), "utf8") };
}

function write(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function arg(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main(argv: string[]): Promise<number> {
  const [cmd, ...args] = argv;
  const load = (dir: string) => loadCatalog(dirSource(dir), hubConfig);

  switch (cmd) {
    case "import": {
      const out = arg(args, "--out");
      if (!out) throw new Error("--out DIR is required");
      const files = importCatalog({ intentumdiff: arg(args, "--intentumdiff"), rsRich: arg(args, "--rs-rich") });
      for (const [p, text] of files) write(join(out, p), text);
      console.log(`wrote ${files.size} files to ${out}`);
      return 0;
    }
    case "validate": {
      const issues = validate(await load(args[0]));
      if (issues.length) console.log(formatIssues(issues));
      const errors = issues.filter((i) => i.level === "error").length;
      console.log(`${errors} error(s), ${issues.length - errors} warning(s)`);
      return errors ? 1 : 0;
    }
    case "check": {
      const [base, head] = args;
      const after = await load(head);
      const report = checkChange(await load(base), after, {
        fromReleaseSync: args.includes("--release-sync"),
        reservedNamespaces: hubConfig.reservedNamespaces,
      });
      const issues = [...validate(after), ...report.issues];
      const result = { ...report, issues, needs: requiredApprovers(report.flags) };
      if (args.includes("--json")) console.log(JSON.stringify(result, null, 2));
      else {
        if (issues.length) console.log(formatIssues(issues));
        for (const f of report.flags) console.log(`needs ${f.needs}${f.needs === "moderator" ? "" : ` of ${f.namespace}`}: ${f.message}`);
      }
      return issues.some((i) => i.level === "error") ? 1 : 0;
    }
    case "feed": {
      const [feedId, dir] = args;
      const into = arg(args, "--into");
      const feed = hubConfig.feeds?.find((f) => f.id === feedId);
      if (!feed || !into) throw new Error("usage: feed FEED_ID DIR --into CHECKOUT [--check]");
      const content = await load(dir);
      const prev = (p: string) => (existsSync(join(into, p)) ? readFileSync(join(into, p), "utf8") : undefined);
      const out = getFormat(feed.format)!.export(content, feed, selectTools(content, feed.select), prev);
      let changed = 0;
      for (const [p, text] of out) {
        if (prev(p) === text) continue;
        changed++;
        if (args.includes("--check")) console.log(`differs: ${p}`);
        else write(join(into, p), text);
      }
      console.log(`${changed} of ${out.size} file(s) ${args.includes("--check") ? "differ" : "written"}`);
      return args.includes("--check") && changed ? 1 : 0;
    }
    case "sync": {
      const dir = args[0];
      const content = await load(dir);
      const gh = defaultGithub();
      let added = 0;
      let failed = false;
      for (const e of content.tools) {
        const r = await syncTool(gh, e.tool);
        for (const i of r.issues) console.log(`${i.level}: ${toolRef(e)}: ${i.message}`);
        if (r.issues.some((i) => i.level === "error")) failed = true;
        if (!r.added.length) continue;
        write(join(dir, lockPath(e.namespace, e.tool.id)), lockToYaml(mergeLock(e.tool.versions, r.added)));
        console.log(`${toolRef(e)}: + ${r.added.map((v) => v.version).join(", ")}`);
        added += r.added.length;
      }
      console.log(`${added} new version(s)`);
      return failed ? 1 : 0;
    }
    case "index": {
      const sha = arg(args, "--sha");
      if (!sha || !process.env.DATABASE_URL) throw new Error("needs --sha COMMIT and DATABASE_URL");
      const { indexCatalog } = await import("../lib/indexer");
      const pg = (await import("pg")).default;
      const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
      await db.connect();
      const content = await load(args[0]);
      const r = await indexCatalog(db, content, sha, validate(content));
      await db.end();
      console.log(r);
      return 0;
    }
    default:
      console.log(readFileSync(new URL(import.meta.url), "utf8").split("\n").filter((l) => l.startsWith("//")).join("\n"));
      return cmd ? 2 : 0;
  }
}

// exitCode, not exit(): exit() would cut off output still being written to a pipe.
main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(e.message ?? e); process.exitCode = 2; });
