import { NextResponse } from "next/server";
import { hubConfig } from "@/hub.config";
import { getFormat } from "@/lib/catalog/formats";
import { selectTools } from "@/lib/catalog/model";
import { asAnon } from "@/lib/db";
import { catalogFromIndex } from "@/lib/queries";

export const dynamic = "force-dynamic";

// An ecosystem's own registry files, from the index: /feeds/intentumdiff/registry.yaml,
// /feeds/rs-rich/packages/textcase.json. For preview and for clients that read the hub
// directly. The byte-exact copies each ecosystem repo serves are written from the catalog
// in git by `npm run catalog -- feed`.
export async function GET(_: Request, { params }: { params: Promise<{ feed: string; path: string[] }> }) {
  const { feed: id, path } = await params;
  const feed = hubConfig.feeds?.find((f) => f.id === id);
  const format = feed && getFormat(feed.format);
  if (!feed || !format) return new NextResponse("No such feed", { status: 404 });
  const content = await asAnon(catalogFromIndex);
  const files = format.export(content, feed, selectTools(content, feed.select), () => undefined);
  const file = files.get(path.join("/"));
  if (file === undefined) {
    if (path.join("/") === "index") return NextResponse.json({ feed: id, format: feed.format, files: [...files.keys()] });
    return new NextResponse("Not found", { status: 404 });
  }
  const type = path.at(-1)!.endsWith(".json") ? "application/json" : path.at(-1)!.endsWith(".yaml") ? "application/yaml" : "text/plain";
  return new NextResponse(file, { headers: { "content-type": `${type}; charset=utf-8`, "cache-control": "public, max-age=60" } });
}
