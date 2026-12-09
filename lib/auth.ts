import "server-only";
import { cookies } from "next/headers";
import { cache } from "react";
import { asService } from "@/lib/db";
import { authConfigured, supabaseAuth } from "@/lib/supabase/server";

export interface Viewer {
  id: string;
  username: string;
  github_login: string | null;
  display_name: string | null;
  avatar_url: string | null;
  hub_role: "member" | "moderator" | "admin";
}

/**
 * Local development without a Supabase project: HUB_DEV_LOGIN=1 enables
 * /dev/login?as=<username>, which signs in as an existing profile. Refused
 * in production builds.
 */
export const devLoginEnabled = () => process.env.HUB_DEV_LOGIN === "1" && process.env.NODE_ENV !== "production";
export const DEV_COOKIE = "hub_dev_user";

export const getViewer = cache(async (): Promise<Viewer | null> => {
  let id: string | undefined;
  if (devLoginEnabled()) {
    const name = (await cookies()).get(DEV_COOKIE)?.value;
    if (name) {
      const rows = await asService((db) => db.query("select id from public.profiles where username = $1", [name]));
      id = rows.rows[0]?.id;
    }
  }
  if (!id && authConfigured()) {
    const { data } = await (await supabaseAuth()).auth.getUser();
    id = data.user?.id;
  }
  if (!id) return null;
  const r = await asService((db) =>
    db.query("select id, username, github_login, display_name, avatar_url, hub_role from public.profiles where id = $1", [id]));
  return (r.rows[0] as Viewer | undefined) ?? null;
});

export async function requireViewer(): Promise<Viewer> {
  const v = await getViewer();
  if (!v) throw new Error("Sign in first.");
  return v;
}
