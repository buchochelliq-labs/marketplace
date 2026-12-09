import { NextResponse } from "next/server";
import { catalogRepo, verifyWebhook } from "@/lib/github-app";
import { advanceSubmission, indexCommit, processPullRequest } from "@/lib/pulls";
import { asService } from "@/lib/db";

// GitHub App webhooks from the catalog repo:
//   pull_request (opened, synchronize, reopened, edited)  -> check and record it
//   pull_request (closed)                                 -> merged or closed
//   pull_request_review (submitted)                       -> a maintainer reviewed on GitHub
//   check_suite (completed)                               -> retry a merge that waited for CI
//   push to main                                          -> reindex
export async function POST(request: Request) {
  const body = await request.text();
  if (!verifyWebhook(body, request.headers.get("x-hub-signature-256"))) return new NextResponse("bad signature", { status: 401 });
  const event = request.headers.get("x-github-event");
  const payload = JSON.parse(body);
  const { owner, repo, branch } = catalogRepo();
  if (payload.repository?.full_name?.toLowerCase() !== `${owner}/${repo}`.toLowerCase()) return NextResponse.json({ ignored: "other repository" });

  const sidOf = async (n: number) => asService(async (db) => (await db.query("select id from public.submissions where pr_number = $1", [n])).rows[0]?.id as string | undefined);

  if (event === "pull_request") {
    const pr = payload.pull_request;
    if (pr.base.ref !== branch) return NextResponse.json({ ignored: "not the catalog branch" });
    if (["opened", "reopened", "synchronize", "edited", "labeled"].includes(payload.action)) {
      await processPullRequest(pr.number, payload.action === "opened" ? "opened" : "updated");
    } else if (payload.action === "closed") {
      const sid = await sidOf(pr.number);
      if (sid) await asService((db) => db.query("select public.record_pr_event($1, $2, $3, $4)",
        [sid, pr.merged ? "merged" : "closed", pr.merged ? pr.merge_commit_sha : pr.head.sha, payload.sender?.login ?? null]));
    }
  } else if (event === "pull_request_review" && payload.action === "submitted") {
    // A GitHub review by someone who has signed in to the hub counts as their hub review.
    const state = payload.review.state as string;
    const act = state === "approved" ? "approve" : state === "changes_requested" ? "request_changes" : "comment";
    const sid = await sidOf(payload.pull_request.number);
    if (sid && payload.review.commit_id === payload.pull_request.head.sha) {
      await asService(async (db) => {
        const who = await db.query("select id from public.profiles where github_login = $1", [String(payload.review.user.login).toLowerCase()]);
        if (!who.rows[0]) return;
        await db.query(`select set_config('request.jwt.claim.sub', $1, true), set_config('role', 'authenticated', true)`, [who.rows[0].id]);
        await db.query("select public.review_submission($1, $2, $3)", [sid, act, payload.review.body || null]).catch(() => {});
      });
      await advanceSubmission(sid);
    }
  } else if (event === "check_suite" && payload.action === "completed") {
    for (const pr of payload.check_suite.pull_requests ?? []) {
      const sid = await sidOf(pr.number);
      if (sid) await advanceSubmission(sid);
    }
  } else if (event === "push" && payload.ref === `refs/heads/${branch}`) {
    await indexCommit(payload.after);
  }
  return NextResponse.json({ ok: true });
}
