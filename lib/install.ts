/** The install instructions shown on a tool page: the tool's own, else its kind's, else its namespace's. */
export function installInstructions(t: {
  tool: { slug: string; name: string; install: string | null; latest_version: string | null };
  namespace: { id: string; install_template: string | null };
  kind: { install_template: string | null } | null;
}): string | null {
  const template = t.tool.install ?? t.kind?.install_template ?? t.namespace.install_template;
  if (!template) return null;
  return template
    .replaceAll("{id}", t.tool.slug)
    .replaceAll("{name}", t.tool.name)
    .replaceAll("{namespace}", t.namespace.id)
    .replaceAll("{version}", t.tool.latest_version ?? "");
}

export const shortSha = (sha: string | null | undefined) => (sha ? sha.slice(0, 12) : "");

export function formatBytes(n: number | undefined): string {
  if (n === undefined) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function timeAgo(iso: string | Date): string {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  const units: [number, string][] = [[31536000, "year"], [2592000, "month"], [86400, "day"], [3600, "hour"], [60, "minute"]];
  for (const [sec, name] of units) {
    const n = Math.floor(s / sec);
    if (n >= 1) return `${n} ${name}${n > 1 ? "s" : ""} ago`;
  }
  return "just now";
}
