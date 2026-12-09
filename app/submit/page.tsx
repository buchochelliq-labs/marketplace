import type { Metadata } from "next";
import Link from "next/link";
import { hubConfig } from "@/hub.config";
import { getViewer } from "@/lib/auth";
import { asAnon } from "@/lib/db";
import { type FormDefaults, SubmitForm } from "./form";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Submit a tool" };

export default async function Submit({ searchParams }: { searchParams: Promise<{ tool?: string }> }) {
  const viewer = await getViewer();
  const editing = (await searchParams).tool;
  const { namespaces, kinds, current } = await asAnon(async (db) => {
    const ns = await db.query("select id, name from public.namespaces order by name");
    const k = await db.query("select namespace_id, id, label from public.namespace_kinds order by namespace_id, label");
    let cur = null;
    if (editing) {
      const [n, s] = editing.split("/");
      cur = (await db.query("select * from public.tools where namespace_id = $1 and slug = $2", [n, s])).rows[0] ?? null;
    }
    return { namespaces: ns.rows, kinds: k.rows, current: cur };
  });
  const byNs: Record<string, { id: string; label: string }[]> = {};
  for (const k of kinds) (byNs[k.namespace_id] ??= []).push({ id: k.id, label: k.label });
  const defaults: FormDefaults = current ? {
    editing, namespace: current.namespace_id, id: current.slug, name: current.name, kind: current.kind, summary: current.summary,
    tier: current.tier, tags: current.tags.join(", "), license: current.license ?? "", authors: (current.authors ?? []).join(", "),
    repository: current.repository ?? "", homepage: current.homepage ?? "", documentation: current.documentation ?? "",
    install: current.install ?? "", description: current.description ?? "",
    release_tag: current.releases?.tag ?? "", release_assets: (current.releases?.assets ?? []).join(", "),
    release_repository: current.releases?.repository ?? "",
  } : {};

  return (
    <div className="space-y-6">
      <header className="max-w-2xl space-y-2">
        <h1 className="text-2xl font-bold">{current ? `Change ${current.name}` : "Submit a tool"}</h1>
        <p className="text-sm text-muted">
          Listings live in the catalog on GitHub. This form writes the YAML for you and opens the pull request; reviewers approve it here or on GitHub.{" "}
          <Link className="link" href="/about">How review works</Link>.
        </p>
        {editing && !current && <p className="text-sm text-bad">There is no listing {editing}.</p>}
      </header>
      {!viewer ? (
        <p className="card p-6 text-sm"><Link className="link" href="/login?next=/submit">Sign in with GitHub</Link> to submit. Your GitHub login is how the catalog knows who you are.</p>
      ) : (
        <SubmitForm namespaces={namespaces} kinds={byNs} tiers={hubConfig.tiers} defaults={defaults} />
      )}
    </div>
  );
}
