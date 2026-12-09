import { NextResponse } from "next/server";
import { asAnon } from "@/lib/db";

export const dynamic = "force-dynamic";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

// An SVG badge for READMEs: name | latest version · rating.
export async function GET(_: Request, { params }: { params: Promise<{ ns: string; slug: string }> }) {
  const { ns, slug } = await params;
  const r = await asAnon((db) => db.query("select name, latest_version, rating from public.tool_cards where namespace_id = $1 and slug = $2", [ns, slug]));
  const t = r.rows[0];
  const left = "hub";
  const right = t ? [t.latest_version ? `v${t.latest_version}` : null, t.rating ? `★ ${Number(t.rating).toFixed(1)}` : null].filter(Boolean).join(" · ") || t.name : "not found";
  const w = (s: string) => 10 + s.length * 6.5;
  const lw = w(left), rw = w(right);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${lw + rw}" height="20" role="img" aria-label="${esc(`${left}: ${right}`)}">
<rect width="${lw}" height="20" fill="#555"/><rect x="${lw}" width="${rw}" height="20" fill="${t ? "#3b5bdb" : "#9f9f9f"}"/>
<g fill="#fff" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11"><text x="${lw / 2}" y="14" text-anchor="middle">${left}</text>
<text x="${lw + rw / 2}" y="14" text-anchor="middle">${esc(right)}</text></g></svg>`;
  return new NextResponse(svg, { headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=300" } });
}
