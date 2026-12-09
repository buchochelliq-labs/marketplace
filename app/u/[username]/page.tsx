import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { asAnon } from "@/lib/db";
import { timeAgo } from "@/lib/install";
import { Stars } from "../../_components/badges";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ username: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: `@${(await params).username}` };
}

export default async function Profile({ params }: Props) {
  const { username } = await params;
  const data = await asAnon(async (db) => {
    const p = (await db.query("select id, username, github_login, display_name, avatar_url, bio, hub_role, created_at from public.profiles where username = $1", [username])).rows[0];
    if (!p) return null;
    const [stars, reviews, namespaces] = await Promise.all([
      db.query(`select t.namespace_id, t.slug, t.name, t.summary from public.tool_stars s join public.tools t on t.id = s.tool_id
        where s.user_id = $1 and t.status = 'published' order by s.created_at desc limit 30`, [p.id]),
      db.query(`select r.rating, r.title, r.created_at, t.namespace_id, t.slug, t.name from public.reviews r join public.tools t on t.id = r.tool_id
        where r.user_id = $1 and not r.hidden order by r.created_at desc limit 30`, [p.id]),
      db.query(`select n.id, n.name, np.role from public.namespace_people np join public.namespaces n on n.id = np.namespace_id where np.github_login = $1`, [p.github_login ?? ""]),
    ]);
    return { p, stars: stars.rows, reviews: reviews.rows, namespaces: namespaces.rows };
  });
  if (!data) notFound();
  const { p } = data;
  return (
    <div className="max-w-3xl space-y-8">
      <header className="flex items-center gap-4">
        {p.avatar_url && <img src={p.avatar_url} alt="" className="h-16 w-16 rounded-full" />}
        <div>
          <h1 className="text-2xl font-bold">{p.display_name ?? p.username}</h1>
          <p className="text-sm text-muted">
            @{p.username}{p.github_login && <> · <a className="link" href={`https://github.com/${p.github_login}`}>GitHub</a></>}
            {p.hub_role !== "member" && <> · hub {p.hub_role}</>} · joined {timeAgo(p.created_at)}
          </p>
          {p.bio && <p className="mt-1 text-sm">{p.bio}</p>}
        </div>
      </header>
      {data.namespaces.length > 0 && (
        <section><h2 className="mb-2 font-semibold">Maintains</h2>
          <ul className="flex flex-wrap gap-2">{data.namespaces.map((n) => <li key={n.id}><Link href={`/n/${n.id}`} className="btn">{n.name} <span className="text-muted">{n.role}</span></Link></li>)}</ul>
        </section>
      )}
      <section><h2 className="mb-2 font-semibold">Starred</h2>
        {data.stars.length ? <ul className="space-y-1 text-sm">{data.stars.map((t) => <li key={`${t.namespace_id}/${t.slug}`}><Link className="link" href={`/t/${t.namespace_id}/${t.slug}`}>{t.name}</Link> <span className="text-muted">— {t.summary}</span></li>)}</ul>
          : <p className="text-sm text-muted">Nothing starred yet.</p>}
      </section>
      <section><h2 className="mb-2 font-semibold">Reviews</h2>
        {data.reviews.length ? <ul className="space-y-2 text-sm">{data.reviews.map((r, i) => <li key={i} className="flex flex-wrap items-center gap-2"><Stars value={r.rating} /> <Link className="link" href={`/t/${r.namespace_id}/${r.slug}`}>{r.name}</Link> {r.title && <span>“{r.title}”</span>} <span className="text-xs text-muted">{timeAgo(r.created_at)}</span></li>)}</ul>
          : <p className="text-sm text-muted">No reviews yet.</p>}
      </section>
    </div>
  );
}
