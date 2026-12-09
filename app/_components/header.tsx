import Link from "next/link";
import { hubConfig } from "@/hub.config";
import { getViewer } from "@/lib/auth";
import { asUser } from "@/lib/db";
import { unreadCount } from "@/lib/queries";
import { signOut } from "../actions";

export async function Header() {
  const viewer = await getViewer().catch(() => null);
  const unread = viewer ? await asUser(viewer.id, unreadCount).catch(() => 0) : 0;
  return (
    <header className="border-b border-line bg-surface">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3">
        <Link href="/" className="flex items-center gap-2 font-semibold">
          <span aria-hidden className="grid h-7 w-7 place-items-center rounded-md bg-accent text-sm text-accent-fg">◆</span>
          <span>{hubConfig.name}</span>
        </Link>
        <nav className="flex items-center gap-4 text-sm text-muted">
          <Link href="/tools" className="hover:text-text">Tools</Link>
          <Link href="/recommended" className="hover:text-text">Recommended</Link>
          <Link href="/reviews" className="hover:text-text">Reviews</Link>
          <Link href="/submit" className="hover:text-text">Submit</Link>
        </nav>
        <form action="/tools" className="order-last w-full sm:order-none sm:ml-auto sm:w-64">
          <input name="q" type="search" placeholder="Search tools…" aria-label="Search tools" className="input" />
        </form>
        <div className="ml-auto flex items-center gap-3 text-sm sm:ml-0">
          {viewer ? (
            <>
              <Link href="/notifications" className="relative" aria-label={`Notifications${unread ? `, ${unread} unread` : ""}`}>
                <span aria-hidden>🔔</span>
                {unread > 0 && (
                  <span className="absolute -right-2 -top-1 rounded-full bg-accent px-1.5 text-[10px] font-semibold text-accent-fg">{unread}</span>
                )}
              </Link>
              <Link href={`/u/${viewer.username}`} className="font-medium hover:underline">{viewer.username}</Link>
              <form action={signOut}><button className="text-muted hover:text-text">Sign out</button></form>
            </>
          ) : (
            <Link href="/login" className="btn btn-primary">Sign in with GitHub</Link>
          )}
        </div>
      </div>
    </header>
  );
}
