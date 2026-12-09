import { NextResponse } from "next/server";
import { api } from "@/lib/github";
import { catalogGithub, catalogRepo } from "@/lib/github-app";
import { indexCommit } from "@/lib/pulls";

// Nightly safety net (vercel.json cron): reindex from the catalog's main branch.
export async function GET(request: Request) {
  if (request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}` || !process.env.CRON_SECRET) {
    return new NextResponse("unauthorized", { status: 401 });
  }
  const { owner, repo, branch } = catalogRepo();
  const ref = await api<{ object: { sha: string } }>(await catalogGithub(), `/repos/${owner}/${repo}/git/ref/heads/${branch}`);
  await indexCommit(ref.object.sha);
  return NextResponse.json({ indexed: ref.object.sha });
}
