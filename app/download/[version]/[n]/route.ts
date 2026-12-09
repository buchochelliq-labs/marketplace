import { NextResponse } from "next/server";
import { parseGithubArtifact } from "@/lib/catalog/hosting";
import type { Version } from "@/lib/catalog/model";
import { asService } from "@/lib/db";

// Counts a download, then sends the browser to the file on GitHub. The hub
// never serves bytes itself: the file is the GitHub release asset whose
// SHA-256 the listing pins.
export async function GET(_: Request, { params }: { params: Promise<{ version: string; n: string }> }) {
  const { version, n } = await params;
  if (!/^[0-9a-f-]{36}$/.test(version)) return new NextResponse("Not found", { status: 404 });
  const row = await asService(async (db) => {
    const r = await db.query("select v.data, v.yanked from public.tool_versions v join public.tools t on t.id = v.tool_id where v.id = $1 and t.status <> 'removed'", [version]);
    if (r.rows[0]) await db.query("select public.record_download($1)", [version]);
    return r.rows[0] as { data: Version; yanked: boolean } | undefined;
  });
  const artifact = row?.data.artifacts?.[Number(n)];
  if (!artifact?.url) return new NextResponse("Not found", { status: 404 });
  // Legacy versions may sit elsewhere; anything else must be a pinned GitHub file.
  if (!parseGithubArtifact(artifact.url) && !row!.data.legacy) return new NextResponse("This file is not hosted on GitHub", { status: 409 });
  return NextResponse.redirect(artifact.url, {
    status: 302,
    headers: { "x-checksum-sha256": artifact.sha256, "cache-control": "no-store" },
  });
}
