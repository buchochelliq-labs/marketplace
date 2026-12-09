import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import YAML from "yaml";

export const SLUG = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const SHA256 = /^[a-f0-9]{64}$/;

export const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

export function readYaml<T = unknown>(path: string): T {
  return YAML.parse(readFileSync(path, "utf8")) as T;
}

/** Splits `---\nfront matter\n---\nbody` into its data and its Markdown body. */
export function readFrontMatter<T = Record<string, unknown>>(path: string): { data: T; body: string } {
  const text = readFileSync(path, "utf8");
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) throw new Error(`${path}: a .md content file must start with --- front matter ---`);
  return { data: (YAML.parse(m[1]) ?? {}) as T, body: m[2].trim() };
}

export function writeFile(path: string, data: string | Buffer) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
}

export function toYaml(value: unknown): string {
  return YAML.stringify(value, { lineWidth: 0 });
}

/** Two-space JSON with a trailing newline, the format both ecosystems use. */
export const toJson = (value: unknown) => JSON.stringify(value, null, 2) + "\n";

/** Drops `undefined` members so they never reach an output file. */
export function compact<T>(value: T): T {
  if (Array.isArray(value)) return value.map(compact) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) if (v !== undefined) out[k] = compact(v);
    return out as T;
  }
  return value;
}

/**
 * Orders `value`'s keys the way `like` has them (recursively; arrays by index),
 * keys `like` lacks going last in their own order. Writing a file in the order
 * its current copy already uses keeps unchanged files byte-identical, which
 * matters where a signed index pins every file's hash.
 */
export function orderLike<T>(value: T, like: unknown): T {
  if (Array.isArray(value)) {
    const refs = Array.isArray(like) ? like : [];
    // Match list items by their `version` (or `id`) when they have one, so a
    // newly prepended version does not shift every other item's reference.
    const keyOf = (x: unknown) => (isRecord(x) ? (x.version ?? x.id) : undefined);
    return value.map((v, i) => {
      const k = keyOf(v);
      const match = k !== undefined ? refs.find((r) => keyOf(r) === k) : undefined;
      return orderLike(v, match ?? refs[i]);
    }) as T;
  }
  if (!value || typeof value !== "object") return value;
  const src = value as Record<string, unknown>;
  const ref = like && typeof like === "object" && !Array.isArray(like) ? (like as Record<string, unknown>) : {};
  const keys = [...Object.keys(ref).filter((k) => k in src), ...Object.keys(src).filter((k) => !(k in ref))];
  const out: Record<string, unknown> = {};
  for (const k of keys) out[k] = orderLike(src[k], ref[k]);
  return out as T;
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

export function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (isRecord(v)) return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
  return v;
}
