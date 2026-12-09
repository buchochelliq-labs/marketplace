import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { hubConfig } from "@/hub.config";
import { checkChange, requiredApprovers } from "@/lib/catalog/change";
import { getFormat } from "@/lib/catalog/formats";
import { importCatalog, memorySource } from "@/lib/catalog/import";
import { loadCatalog, lockPath, lockToYaml } from "@/lib/catalog/load";
import type { Content } from "@/lib/catalog/model";
import { selectTools } from "@/lib/catalog/model";
import { validate } from "@/lib/catalog/validate";
import YAML from "yaml";

const FIX = join(__dirname, "fixtures");
const files = importCatalog({ intentumdiff: join(FIX, "intentumdiff-registry"), rsRich: join(FIX, "rs-rich-marketplace") });
let content: Content;
beforeAll(async () => { content = await loadCatalog(memorySource(files), hubConfig); });

const clone = (f: Map<string, string>) => new Map(f);
const load = (f: Map<string, string>) => loadCatalog(memorySource(f), hubConfig);

describe("the imported catalog", () => {
  it("has the org, both projects and every tool", () => {
    expect([...content.namespaces.keys()].sort()).toEqual(["buchochelliq-labs", "intentumdiff", "rs-rich"]);
    expect(content.tools).toHaveLength(69 + 13);
    expect(files.has("namespaces/intentumdiff/tools/abap-parser.lock.yaml")).toBe(true);
  });

  it("is valid, with only warnings for the legacy versions", () => {
    const issues = validate(content);
    expect(issues.filter((i) => i.level === "error")).toEqual([]);
    expect(issues.some((i) => /published before this policy/.test(i.message))).toBe(true);
  });

  it("feeds each ecosystem exactly the files it has today", () => {
    for (const feed of hubConfig.feeds!) {
      const format = getFormat(feed.format)!;
      const dir = join(FIX, feed.format);
      const prev = (p: string) => { try { return readFileSync(join(dir, p), "utf8"); } catch { return undefined; } };
      const out = format.export(content, feed, selectTools(content, feed.select), prev);
      for (const [p, text] of out) expect(text, `${feed.id}: ${p}`).toBe(readFileSync(join(dir, p), "utf8"));
      if (feed.format === "rs-rich-marketplace") expect(out.size).toBe(readdirSync(join(dir, "packages")).length);
    }
  });
});

describe("checkChange", () => {
  const lock = lockPath("rs-rich", "dusk");
  const versions = () => YAML.parse(files.get(lock)!).versions;

  it("lets the release sync append a version, which a maintainer approves", async () => {
    const f = clone(files);
    const v = { ...versions()[0], version: "1.1.0", tag: "dusk-v1.1.0", legacy: undefined };
    f.set(lock, lockToYaml([v, ...versions()]));
    const r = checkChange(content, await load(f), { fromReleaseSync: true });
    expect(r.issues).toEqual([]);
    expect(r.flags.map((x) => x.code)).toEqual(["versions-added"]);
    expect(requiredApprovers(r.flags)).toBe("maintainer");
    expect(checkChange(content, await load(f)).issues[0].message).toMatch(/only the release sync/);
  });

  it("refuses to edit or remove a recorded version, and allows a yank", async () => {
    const f = clone(files);
    f.set(lock, lockToYaml([{ ...versions()[0], artifacts: [{ ...versions()[0].artifacts[0], sha256: "0".repeat(64) }] }]));
    expect(checkChange(content, await load(f)).issues[0].message).toMatch(/edited/);
    f.set(lock, lockToYaml([]));
    expect(checkChange(content, await load(f)).issues[0].message).toMatch(/never removed/);
    f.set(lock, lockToYaml([{ ...versions()[0], yanked: true, yank_reason: "broken colors" }]));
    const r = checkChange(content, await load(f));
    expect(r.issues).toEqual([]);
    expect(r.flags.map((x) => x.code)).toEqual(["yank"]);
  });

  it("needs a moderator for a tier raise, a delisting or a look-alike namespace", async () => {
    const f = clone(files);
    f.set("namespaces/rs-rich/tools/dusk.yaml", files.get("namespaces/rs-rich/tools/dusk.yaml")!.replace("tier: official", "tier: community"));
    const demoted = await load(f);
    const back = checkChange(demoted, content);
    expect(back.flags.map((x) => x.code)).toContain("tier-raise");
    expect(requiredApprovers(back.flags)).toBe("moderator");

    f.delete("namespaces/rs-rich/tools/dusk.yaml");
    f.delete(lock);
    expect(checkChange(content, await load(f)).flags.map((x) => x.code)).toContain("delist");

    const g = clone(files);
    g.set("namespaces/rs_rich/namespace.yaml", "id: rs_rich\nkind: publisher\nname: rs rich\n");
    const r = checkChange(content, await load(g));
    expect(r.flags.map((x) => x.code).sort()).toEqual(["lookalike-name", "new-namespace"]);
  });

  it("imports a registry's versions as legacy only into a new namespace, with a moderator", async () => {
    const empty = await load(new Map());
    const r = checkChange(empty, content);
    expect(r.issues).toEqual([]);
    expect(r.flags.filter((f) => f.code === "legacy-import")).toHaveLength(82);
    expect(requiredApprovers(r.flags)).toBe("moderator");

    // ...but not into a namespace that already exists.
    const f = clone(files);
    f.delete("namespaces/rs-rich/tools/dusk.yaml");
    f.delete(lock);
    const r2 = checkChange(await load(f), content);
    expect(r2.issues.map((i) => i.message)).toEqual([expect.stringMatching(/only in a new namespace/)]);
  });

  it("needs an owner to change who maintains a namespace", async () => {
    const f = clone(files);
    f.set("namespaces/rs-rich/namespace.yaml", files.get("namespaces/rs-rich/namespace.yaml")! + "maintainers:\n  - someone\n");
    const r = checkChange(content, await load(f));
    expect(requiredApprovers(r.flags)).toBe("owner");
  });
});
