import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Tool } from "@/lib/catalog/model";
import { assetRegex, mergeLock, syncTool, tagRegex } from "@/lib/release-sync";
import type { GithubClient } from "@/lib/github";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const C1 = "1".repeat(40), C2 = "2".repeat(40), C3 = "3".repeat(40);

/** A fake GitHub: tags, releases, raw files and downloads. */
function fakeGithub(opts: { tags: [string, string][]; releases: Record<string, { assets: { name: string; body: string; digest?: string }[]; prerelease?: boolean }>; raw?: Record<string, string> }): GithubClient {
  const fetchFn = (async (input: string | URL) => {
    const url = String(input);
    const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
    let m = /\/repos\/o\/r\/tags\?per_page=100&page=(\d+)$/.exec(url);
    if (m) return json(m[1] === "1" ? opts.tags.map(([name, s]) => ({ name, commit: { sha: s } })) : []);
    m = /\/repos\/o\/r\/releases\/tags\/(.+)$/.exec(url);
    if (m) {
      const r = opts.releases[decodeURIComponent(m[1])];
      if (!r) return new Response("", { status: 404 });
      return json({ tag_name: m[1], draft: false, prerelease: !!r.prerelease, published_at: "2026-11-10T00:00:00Z", html_url: "",
        assets: r.assets.map((a) => ({ name: a.name, size: a.body.length, digest: a.digest ?? `sha256:${sha(a.body)}`,
          browser_download_url: `https://github.com/o/r/releases/download/${m![1]}/${a.name}` })) });
    }
    m = /^https:\/\/github\.com\/o\/r\/releases\/download\/([^/]+)\/(.+)$/.exec(url);
    if (m) return new Response(opts.releases[m[1]].assets.find((a) => a.name === m![2])!.body, { status: 200 });
    m = /^https:\/\/raw\.githubusercontent\.com\/o\/r\/([a-f0-9]{40})\/(.+)$/.exec(url);
    if (m) { const t = opts.raw?.[`${m[1]}/${m[2]}`]; return t === undefined ? new Response("", { status: 404 }) : new Response(t, { status: 200 }); }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
  return { fetch: fetchFn };
}

const tool = (versions: Tool["versions"] = []): Tool => ({
  id: "widget", name: "Widget", kind: "wasm-plugin", summary: "s", tags: [], tier: "community",
  repository: "https://github.com/o/r", releases: { tag: "v{version}", assets: ["*.wasm"] }, versions,
});

describe("release sync", () => {
  it("lists SemVer-tagged releases, vetted, with metadata read at the tagged commit", async () => {
    const gh = fakeGithub({
      tags: [["v1.0.0", C1], ["v1.1.0-rc.1", C2], ["nightly", C3], ["v1.1", C3]],
      releases: {
        "v1.0.0": { assets: [{ name: "widget.wasm", body: "one" }, { name: "notes.txt", body: "x" }] },
        "v1.1.0-rc.1": { assets: [{ name: "widget.wasm", body: "two" }], prerelease: true },
      },
      raw: { [`${C1}/.hub/tool.yaml`]: "requires: {abi: '1.0'}\ncapabilities: [transform]\npermissions: [ansi-output]\n" },
    });
    const r = await syncTool(gh, tool(), new Date("2026-11-19T00:00:00Z"));
    expect(r.added.map((v) => v.version)).toEqual(["1.1.0-rc.1", "1.0.0"]);
    const v1 = r.added[1];
    expect(v1).toMatchObject({
      tag: "v1.0.0", published: "2026-11-10",
      source: { type: "git", repo: "https://github.com/o/r", ref: C1 },
      artifacts: [{ name: "widget.wasm", sha256: sha("one"), size: 3 }],
      requires: { abi: "1.0" }, capabilities: [{ kind: "transform" }], permissions: ["ansi-output"],
      vetted_at: "2026-11-19T00:00:00.000Z",
    });
    expect(r.issues.map((i) => i.message).join("\n")).toMatch(/v1\.1: 1\.1 is not SemVer/);
    expect(r.issues.map((i) => i.message).join("\n")).toMatch(/v1\.1\.0-rc\.1: no \.hub\/tool\.yaml/);
  });

  it("refuses an asset whose bytes do not match GitHub's digest", async () => {
    const gh = fakeGithub({ tags: [["v1.0.0", C1]], releases: { "v1.0.0": { assets: [{ name: "widget.wasm", body: "one", digest: `sha256:${sha("other")}` }] } } });
    const r = await syncTool(gh, tool());
    expect(r.added).toEqual([]);
    expect(r.issues.some((i) => i.level === "error" && /GitHub says/.test(i.message))).toBe(true);
  });

  it("reports a recorded version whose tag moved, and skips versions already locked", async () => {
    const gh = fakeGithub({ tags: [["v1.0.0", C2]], releases: {} });
    const r = await syncTool(gh, tool([{ version: "1.0.0", tag: "v1.0.0", source: { type: "git", ref: C1 } }]));
    expect(r.added).toEqual([]);
    expect(r.issues[0]).toMatchObject({ level: "error" });
    expect(r.issues[0].message).toMatch(/moved from 1{40} to 2{40}/);
  });

  it("matches tag and asset patterns", () => {
    expect(tagRegex("textcase-v{version}", "textcase").exec("textcase-v0.2.0")?.[1]).toBe("0.2.0");
    expect(tagRegex("v{version}", "x").test("textcase-v0.2.0")).toBe(false);
    expect(assetRegex("{id}-{version}.*", "dusk", "1.0.0").test("dusk-1.0.0.ini")).toBe(true);
    expect(assetRegex("{id}-{version}.*", "dusk", "1.0.0").test("dusk-1.0.1.ini")).toBe(false);
  });

  it("merges new versions into the lock in SemVer order, keeping legacy ones", () => {
    const merged = mergeLock([{ version: "1.0.0" }, { legacy: true, source: { type: "git", ref: C1 } }], [{ version: "2.0.0" }, { version: "1.5.0" }]);
    expect(merged.map((v) => v.version ?? "legacy")).toEqual(["2.0.0", "1.5.0", "1.0.0", "legacy"]);
  });
});
