import { createHmac, createVerify, generateKeyPairSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

describe("who authored a catalog PR", async () => {
  const { prAuthor } = await import("@/lib/pulls");
  const marker = (login: string) => `Adds a tool.\n<!-- hub-submission author=${login} -->`;

  it("trusts the hub's marker only on a PR the hub's own App opened", () => {
    expect(prAuthor({ user: { login: "community-hub[bot]" }, body: marker("alice") }, "community-hub[bot]")).toEqual({ login: "alice", web: true });
  });
  it("ignores a marker someone wrote into their own PR", () => {
    expect(prAuthor({ user: { login: "mallory" }, body: marker("alice") }, "community-hub[bot]")).toEqual({ login: "mallory", web: false });
  });
  it("ignores the marker when no App is configured", () => {
    expect(prAuthor({ user: { login: "community-hub[bot]" }, body: marker("alice") }, undefined)).toEqual({ login: "community-hub[bot]", web: false });
  });
});

describe("GitHub App plumbing", async () => {
  const { appJwt, githubConfigured, verifyWebhook } = await import("@/lib/github-app");

  it("verifies webhook signatures, and rejects everything else", () => {
    const body = JSON.stringify({ action: "opened" });
    const sig = `sha256=${createHmac("sha256", "s3cret").update(body).digest("hex")}`;
    expect(verifyWebhook(body, sig, "s3cret")).toBe(true);
    expect(verifyWebhook(body + " ", sig, "s3cret")).toBe(false);
    expect(verifyWebhook(body, sig, "other")).toBe(false);
    expect(verifyWebhook(body, null, "s3cret")).toBe(false);
    expect(verifyWebhook(body, sig, undefined)).toBe(false);
  });

  it("signs an App JWT GitHub accepts (RS256, issued in the past, under 10 minutes)", () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwt = appJwt("12345", privateKey.export({ type: "pkcs1", format: "pem" }).toString(), 1_000_000);
    const [h, p, sig] = jwt.split(".");
    expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT" });
    expect(JSON.parse(Buffer.from(p, "base64url").toString())).toEqual({ iat: 999_940, exp: 1_000_540, iss: "12345" });
    const v = createVerify("RSA-SHA256");
    v.update(`${h}.${p}`);
    expect(v.verify(publicKey, Buffer.from(sig, "base64url"))).toBe(true);
  });

  it("never acts on GitHub without CATALOG_REPO, whatever tokens are around", () => {
    vi.stubEnv("GITHUB_TOKEN", "x");
    vi.stubEnv("HUB_GITHUB_TOKEN", "x");
    vi.stubEnv("CATALOG_REPO", "");
    expect(githubConfigured()).toBe(false);
    vi.stubEnv("CATALOG_REPO", "o/catalog");
    expect(githubConfigured()).toBe(true);
    vi.unstubAllEnvs();
  });
});
