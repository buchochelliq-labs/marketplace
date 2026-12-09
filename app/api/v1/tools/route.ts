import { NextResponse } from "next/server";
import { asAnon } from "@/lib/db";
import { searchTools, SORTS, type Sort } from "@/lib/queries";

export const dynamic = "force-dynamic";

// GET /api/v1/tools?q=&ns=&kind=&tier=&tag=&tag=&sort=&page=  — search, as JSON.
export async function GET(request: Request) {
  const p = new URL(request.url).searchParams;
  const sort = p.get("sort") as Sort | null;
  const result = await asAnon((db) => searchTools(db, {
    q: p.get("q") ?? undefined, ns: p.get("ns") ?? undefined, kind: p.get("kind") ?? undefined, tier: p.get("tier") ?? undefined,
    tags: p.getAll("tag"), sort: sort && sort in SORTS ? sort : undefined, page: Number(p.get("page") ?? 1) || 1,
    perPage: Math.min(100, Number(p.get("per_page") ?? 24) || 24),
  }));
  return NextResponse.json({
    total: result.total,
    tools: result.tools.map(({ id: _id, ...t }) => ({ ...t, ref: `${t.namespace_id}/${t.slug}` })),
  }, { headers: { "cache-control": "public, max-age=30" } });
}
