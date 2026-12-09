import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { DEV_COOKIE, devLoginEnabled } from "@/lib/auth";
import { asService } from "@/lib/db";

export const dynamic = "force-dynamic";

// Development only (HUB_DEV_LOGIN=1, never in production): sign in as a test profile.
export default async function DevLogin({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  if (!devLoginEnabled()) notFound();
  const { next = "/" } = await searchParams;
  const users = await asService((db) => db.query("select username, github_login, hub_role from public.profiles order by username"));
  async function signIn(form: FormData) {
    "use server";
    if (!devLoginEnabled()) return;
    (await cookies()).set(DEV_COOKIE, String(form.get("username")), { httpOnly: true, sameSite: "lax", path: "/" });
    redirect(String(form.get("next") ?? "/"));
  }
  return (
    <div className="mx-auto max-w-sm space-y-4 py-10">
      <h1 className="text-xl font-bold">Development sign-in</h1>
      <p className="text-sm text-muted">Signs in as an existing profile, without GitHub. Disabled in production.</p>
      {users.rows.length === 0 && <p className="text-sm">No profiles yet: run <code className="code">npm run dev:seed</code>.</p>}
      <ul className="space-y-2">
        {users.rows.map((u) => (
          <li key={u.username}>
            <form action={signIn}>
              <input type="hidden" name="username" value={u.username} />
              <input type="hidden" name="next" value={next} />
              <button className="btn w-full justify-between">@{u.username} <span className="text-muted">{u.hub_role}{u.github_login ? "" : " · no GitHub"}</span></button>
            </form>
          </li>
        ))}
      </ul>
    </div>
  );
}
