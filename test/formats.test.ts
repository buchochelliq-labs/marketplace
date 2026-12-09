import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { intentumdiffRegistry } from "@/lib/catalog/formats/intentumdiff-registry";
import { rsRichMarketplace } from "@/lib/catalog/formats/rs-rich-marketplace";
import type { Content, FeedConfig, Namespace } from "@/lib/catalog/model";
import { validate, validateTool } from "@/lib/catalog/validate";
import { hubConfig } from "@/hub.config";

const FIX = join(__dirname, "fixtures");

function contentWith(ns: Namespace, tools: ReturnType<NonNullable<typeof rsRichMarketplace.import>>["tools"]): Content {
  return {
    root: "",
    hub: hubConfig,
    namespaces: new Map([[ns.id, ns]]),
    tags: new Map(),
    tools: tools.map((tool) => ({ namespace: ns.id, tool, file: `${ns.id}/${tool.id}` })),
  };
}

describe("intentumdiff-registry", () => {
  const imported = intentumdiffRegistry.import!(join(FIX, "intentumdiff-registry"), { namespace: "intentumdiff" });
  const ns: Namespace = { id: "intentumdiff", kind: "project", name: "IntentumDiff", ...imported.namespace };
  const content = contentWith(ns, imported.tools);
  const feed: FeedConfig = { id: "intentumdiff", format: "intentumdiff-registry", select: { namespaces: ["intentumdiff"] } };

  it("imports every plugin, with language tags", () => {
    expect(imported.tools).toHaveLength(69);
    const abap = imported.tools.find((t) => t.id === "abap-parser")!;
    expect(abap.tags).toEqual(["abap", "full-parse"]);
    expect(abap.tier).toBe("official");
    expect(abap.versions[0].artifacts?.[0].name).toBe("abap_parser.wasm");
  });

  it("writes registry.yaml back byte for byte", () => {
    const out = intentumdiffRegistry.export(content, feed, content.tools, () => undefined);
    expect(out.get("registry.yaml")).toBe(readFileSync(join(FIX, "intentumdiff-registry/registry.yaml"), "utf8"));
  });

  it("pins the newest version that is not yanked", () => {
    const tool = structuredClone(content.tools[0].tool);
    tool.versions = [{ ...tool.versions[0], yanked: true, yank_reason: "bad", source: { type: "git", ref: "f".repeat(40) } }, ...tool.versions];
    const out = intentumdiffRegistry.export(content, feed, [{ ...content.tools[0], tool }], () => undefined).get("registry.yaml")!;
    expect(out).not.toContain("f".repeat(40));
  });

  it("never writes a tier above official as official", () => {
    const tool = { ...structuredClone(content.tools[0].tool), tier: "reviewed" };
    const out = intentumdiffRegistry.export(content, feed, [{ ...content.tools[0], tool }], () => undefined).get("registry.yaml")!;
    expect(out).toContain("trust_tier: community");
  });

  it("passes validation once its listed versions are grandfathered", () => {
    const published = (ref: string) => new Set(content.tools.find((t) => `${t.namespace}/${t.tool.id}` === ref)!.tool.versions.map((v) => v.version));
    const issues = validate({ ...content, hub: { ...hubConfig, feeds: [feed] } }, { published });
    expect(issues.filter((i) => i.level === "error")).toEqual([]);
    // ...but every plugin is told it needs SemVer versions from now on.
    expect(issues.filter((i) => i.message.includes("SemVer"))).toHaveLength(69);
  });

  it("requires SemVer and a pinned GitHub source for a new version", () => {
    const errors: string[] = [];
    const tool = structuredClone(content.tools[0].tool);
    tool.versions = [{ ...tool.versions[0] }];
    validateTool({ namespace: "intentumdiff", tool, file: "abap-parser.yaml" }, { err: (m) => errors.push(m), warn: () => {} });
    expect(errors).toEqual([expect.stringContaining("SemVer")]);
    tool.versions[0] = { ...tool.versions[0], version: "1.0.0", source: { type: "git", ref: "main" } };
    errors.length = 0;
    validateTool({ namespace: "intentumdiff", tool, file: "abap-parser.yaml" }, { err: (m) => errors.push(m), warn: () => {} });
    expect(errors.join("\n")).toMatch(/full 40-character commit SHA/);
  });
});

describe("rs-rich-marketplace", () => {
  const dir = join(FIX, "rs-rich-marketplace");
  const imported = rsRichMarketplace.import!(dir, { namespace: "rs-rich" });
  const ns: Namespace = { id: "rs-rich", kind: "project", name: "rs-rich" };
  const content = contentWith(ns, imported.tools);
  const feed: FeedConfig = { id: "rs-rich", format: "rs-rich-marketplace", select: { namespaces: ["rs-rich"] } };
  const previous = (p: string) => (existsSync(join(dir, p)) ? readFileSync(join(dir, p), "utf8") : undefined);

  it("writes every listing back byte for byte, so the signed index's hashes hold", () => {
    const out = rsRichMarketplace.export(content, feed, content.tools, previous);
    const files = readdirSync(join(dir, "packages"));
    expect(out.size).toBe(files.length);
    for (const f of files) expect(out.get(`packages/${f}`), f).toBe(readFileSync(join(dir, "packages", f), "utf8"));
  });

  it("keeps the file's own key order when a version is added", () => {
    const tool = structuredClone(content.tools.find((t) => t.tool.id === "dusk")!.tool);
    tool.versions.unshift({ ...structuredClone(tool.versions[0]), version: "1.1.0" });
    const out = JSON.parse(rsRichMarketplace.export(content, feed, [{ namespace: "rs-rich", tool, file: "" }], previous).get("packages/dusk.json")!);
    expect(Object.keys(out)).toEqual(Object.keys(JSON.parse(previous("packages/dusk.json")!)));
    expect(out.versions.map((v: { version: string }) => v.version)).toEqual(["1.1.0", "1.0.0"]);
  });

  it("flags the versions hosted off GitHub or on a branch, and passes once they are grandfathered", () => {
    const strict = validate({ ...content, hub: { ...hubConfig, feeds: [feed] } }).filter((i) => i.level === "error");
    const flagged = new Set(strict.map((i) => i.where.split("/")[1]));
    expect([...flagged].sort()).toEqual(["dev", "dot", "fun", "lumis", "mermaid", "status", "textcase"]);
    const published = (ref: string) => new Set(content.tools.find((t) => `${t.namespace}/${t.tool.id}` === ref)!.tool.versions.map((v) => v.version));
    expect(validate({ ...content, hub: { ...hubConfig, feeds: [feed] } }, { published }).filter((i) => i.level === "error")).toEqual([]);
  });

  it("checks release tags name their version, and SemVer order", () => {
    const tool = structuredClone(content.tools.find((t) => t.tool.id === "dusk")!.tool);
    const errors: string[] = [];
    tool.versions.unshift({ ...structuredClone(tool.versions[0]), version: "0.9.0" });
    validateTool({ namespace: "rs-rich", tool, file: "dusk.json" }, { err: (m) => errors.push(m), warn: () => {} });
    expect(errors.join("\n")).toMatch(/release tag dusk-v1.0.0 does not name version 0.9.0/);
    expect(errors.join("\n")).toMatch(/newest first/);
  });
});

describe("semver", () => {
  it("orders by SemVer 2.0.0 precedence", async () => {
    const { compareSemver, isSemver } = await import("@/lib/catalog/semver");
    const order = ["1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta", "1.0.0-beta.2", "1.0.0-beta.11", "1.0.0-rc.1", "1.0.0", "1.0.1", "1.1.0", "2.0.0"];
    for (let i = 1; i < order.length; i++) expect(compareSemver(order[i - 1], order[i])).toBeLessThan(0);
    expect(compareSemver("1.0.0+a", "1.0.0+b")).toBe(0);
    for (const bad of ["1.0", "v1.0.0", "01.0.0", "1.0.0-01", "1.0.0-"]) expect(isSemver(bad), bad).toBe(false);
  });
});
