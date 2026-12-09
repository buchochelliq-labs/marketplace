import type { Metadata } from "next";
import { devLoginEnabled } from "@/lib/auth";
import { authConfigured } from "@/lib/supabase/server";
import { signInWithGithub } from "../actions";

export const metadata: Metadata = { title: "Sign in" };

export default async function Login({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const { next = "/", error } = await searchParams;
  return (
    <div className="mx-auto max-w-sm space-y-4 py-10 text-center">
      <h1 className="text-2xl font-bold">Sign in</h1>
      <p className="text-sm text-muted">The hub knows you by your GitHub account: it is how catalog owners and maintainers are named.</p>
      {error && <p role="alert" className="text-sm text-bad">{error === "not-configured" ? "Sign-in is not set up on this hub yet." : error}</p>}
      <form action={signInWithGithub}>
        <input type="hidden" name="next" value={next} />
        <button className="btn btn-primary w-full justify-center py-2.5" disabled={!authConfigured() && !devLoginEnabled()}>Continue with GitHub</button>
      </form>
      {devLoginEnabled() && <p className="text-xs text-muted">Development: <a className="link" href={`/dev/login?next=${encodeURIComponent(next)}`}>sign in as a test user</a>.</p>}
    </div>
  );
}
