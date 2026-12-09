import { NextResponse } from "next/server";
import { asAnon } from "@/lib/db";
import { getToolPage } from "@/lib/queries";

export const dynamic = "force-dynamic";

// GET /api/v1/tools/<ns>/<slug> — a listing with its versions and files.
export async function GET(_: Request, { params }: { params: Promise<{ ns: string; slug: string }> }) {
  const { ns, slug } = await params;
  const page = await asAnon((db) => getToolPage(db, ns, slug));
  if (!page) return NextResponse.json({ error: "not found" }, { status: 404 });
  const { tool } = page;
  return NextResponse.json({
    ref: `${ns}/${slug}`, name: tool.name, kind: tool.kind, summary: tool.summary, tier: tool.tier, tags: tool.tags,
    license: tool.license, repository: tool.repository, homepage: tool.homepage,
    stats: { score: tool.score, upvotes: tool.upvotes, downvotes: tool.downvotes, stars: tool.stars, watchers: tool.watchers,
      downloads: tool.downloads, rating: tool.rating === null ? null : Number(tool.rating), ratings: tool.rating_count },
    recommended_by: page.recommendations.map((r) => r.by_namespace_id),
    versions: page.versions.map((v) => ({ ...v.data, id: undefined, downloads: v.downloads })),
  }, { headers: { "cache-control": "public, max-age=30" } });
}
