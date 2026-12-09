"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { DEV_COOKIE, devLoginEnabled, requireViewer } from "@/lib/auth";
import { asUser, dbMessage } from "@/lib/db";
import { authConfigured, supabaseAuth } from "@/lib/supabase/server";
import { advanceSubmission } from "@/lib/pulls";

// Every write a person makes goes through here, as that person: the
// database's row-level security and functions decide whether it is allowed.

export type ActionResult = { ok: true } | { ok: false; error: string };

async function attempt(fn: () => Promise<unknown>, paths: string[]): Promise<ActionResult> {
  try {
    await fn();
    for (const p of paths) revalidatePath(p);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: dbMessage(e) };
  }
}

const toolPath = (ns: string, slug: string) => `/t/${ns}/${slug}`;

export async function vote(toolId: string, value: -1 | 0 | 1, path: string): Promise<ActionResult> {
  const me = await requireViewer();
  return attempt(() => asUser(me.id, (db) => value === 0
    ? db.query("delete from public.tool_votes where tool_id = $1 and user_id = auth.uid()", [toolId])
    : db.query(`insert into public.tool_votes (tool_id, value) values ($1, $2)
        on conflict (tool_id, user_id) do update set value = excluded.value`, [toolId, value])), [path]);
}

export async function star(toolId: string, on: boolean, path: string): Promise<ActionResult> {
  const me = await requireViewer();
  return attempt(() => asUser(me.id, (db) => on
    ? db.query("insert into public.tool_stars (tool_id) values ($1) on conflict do nothing", [toolId])
    : db.query("delete from public.tool_stars where tool_id = $1 and user_id = auth.uid()", [toolId])), [path]);
}

export async function watch(target: { toolId?: string; namespace?: string }, on: boolean, path: string): Promise<ActionResult> {
  const me = await requireViewer();
  const col = target.toolId ? "tool_id" : "namespace_id";
  const val = target.toolId ?? target.namespace;
  return attempt(() => asUser(me.id, (db) => on
    ? db.query(`insert into public.watches (${col}) values ($1) on conflict do nothing`, [val])
    : db.query(`delete from public.watches where ${col} = $1 and user_id = auth.uid()`, [val])), [path]);
}

export async function saveReview(_: ActionResult | null, form: FormData): Promise<ActionResult> {
  const me = await requireViewer();
  const toolId = String(form.get("tool_id"));
  const rating = Number(form.get("rating"));
  const path = toolPath(String(form.get("ns")), String(form.get("slug")));
  if (!(rating >= 1 && rating <= 5)) return { ok: false, error: "Choose a rating from 1 to 5 stars." };
  const title = String(form.get("title") ?? "").trim() || null;
  const body = String(form.get("body") ?? "").trim() || null;
  const version = String(form.get("version") ?? "").trim() || null;
  return attempt(() => asUser(me.id, async (db) => {
    const updated = await db.query(
      `update public.reviews set rating = $2, title = $3, body = $4, version = $5 where tool_id = $1 and user_id = auth.uid()`,
      [toolId, rating, title, body, version]);
    if (!updated.rowCount) {
      await db.query(`insert into public.reviews (tool_id, rating, title, body, version) values ($1, $2, $3, $4, $5)`,
        [toolId, rating, title, body, version]);
    }
  }), [path]);
}

export async function deleteReview(reviewId: string, path: string): Promise<ActionResult> {
  const me = await requireViewer();
  return attempt(() => asUser(me.id, (db) => db.query("delete from public.reviews where id = $1", [reviewId])), [path]);
}

export async function markHelpful(reviewId: string, on: boolean, path: string): Promise<ActionResult> {
  const me = await requireViewer();
  return attempt(() => asUser(me.id, (db) => on
    ? db.query("insert into public.review_votes (review_id) values ($1) on conflict do nothing", [reviewId])
    : db.query("delete from public.review_votes where review_id = $1 and user_id = auth.uid()", [reviewId])), [path]);
}

export async function replyToReview(_: ActionResult | null, form: FormData): Promise<ActionResult> {
  const me = await requireViewer();
  const reply = String(form.get("reply") ?? "").trim() || null;
  return attempt(async () => {
    const r = await asUser(me.id, (db) => db.query("update public.reviews set reply = $2 where id = $1", [String(form.get("review_id")), reply]));
    if (!r.rowCount) throw new Error("Only the tool's maintainers can reply.");
  }, [String(form.get("path"))]);
}

export async function report(_: ActionResult | null, form: FormData): Promise<ActionResult> {
  const me = await requireViewer();
  const reviewId = String(form.get("review_id") ?? "") || null;
  const toolId = reviewId ? null : String(form.get("tool_id"));
  return attempt(() => asUser(me.id, (db) => db.query(
    "insert into public.reports (tool_id, review_id, reason, details) values ($1, $2, $3, $4)",
    [toolId, reviewId, String(form.get("reason")), String(form.get("details") ?? "").trim() || null])), []);
}

export async function reviewSubmission(_: ActionResult | null, form: FormData): Promise<ActionResult> {
  const me = await requireViewer();
  const id = String(form.get("submission_id"));
  const act = String(form.get("action"));
  const note = String(form.get("note") ?? "").trim() || null;
  const pr = String(form.get("pr"));
  const result = await attempt(() => asUser(me.id, (db) => db.query("select public.review_submission($1, $2, $3)", [id, act, note])), [`/reviews/${pr}`, "/reviews"]);
  if (result.ok) {
    // Mirror the decision onto the PR, set hub/review, and merge if it is ready.
    try {
      await advanceSubmission(id, { actor: me.github_login ?? me.username, action: act, note });
    } catch (e) {
      return { ok: false, error: `Recorded, but GitHub could not be updated: ${dbMessage(e)}` };
    }
    revalidatePath(`/reviews/${pr}`);
  }
  return result;
}

export async function markAllRead(): Promise<void> {
  const me = await requireViewer();
  await asUser(me.id, (db) => db.query("update public.notifications set read_at = now() where user_id = auth.uid() and read_at is null"));
  revalidatePath("/notifications");
}

export async function signInWithGithub(form: FormData): Promise<void> {
  const next = String(form.get("next") ?? "/");
  if (!authConfigured()) redirect(devLoginEnabled() ? `/dev/login?next=${encodeURIComponent(next)}` : "/login?error=not-configured");
  const origin = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
  const { data, error } = await (await supabaseAuth()).auth.signInWithOAuth({
    provider: "github",
    options: { redirectTo: `${origin}/auth/callback?next=${encodeURIComponent(next)}`, scopes: "read:user" },
  });
  if (error || !data.url) redirect(`/login?error=${encodeURIComponent(error?.message ?? "sign-in failed")}`);
  redirect(data.url);
}

export async function signOut(): Promise<void> {
  if (devLoginEnabled()) (await cookies()).delete(DEV_COOKIE);
  if (authConfigured()) await (await supabaseAuth()).auth.signOut();
  redirect("/");
}
