import type { Metadata } from "next";
import Link from "next/link";
import { asAnon } from "@/lib/db";
import { listNamespaces } from "@/lib/queries";
import { VerifiedMark } from "../_components/badges";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Publishers" };

export default async function Namespaces() {
  const all = await asAnon(listNamespaces);
  const children = (id: string | null) => all.filter((n) => n.parent_id === id);
  const Tree = ({ parent, depth }: { parent: string | null; depth: number }) => (
    <ul className={depth ? "ml-5 mt-2 space-y-2 border-l border-line pl-4" : "space-y-3"}>
      {children(parent).map((n) => (
        <li key={n.id}>
          <Link href={`/n/${n.id}`} className="card block p-4 hover:border-accent">
            <p className="font-semibold">{n.name} <VerifiedMark verified={n.verified} /></p>
            <p className="text-xs text-muted">{n.kind} · {n.tools} tools</p>
            {n.description && <p className="mt-1 text-sm text-muted">{n.description}</p>}
          </Link>
          {children(n.id).length > 0 && <Tree parent={n.id} depth={depth + 1} />}
        </li>
      ))}
    </ul>
  );
  return (
    <div className="max-w-3xl space-y-4">
      <h1 className="text-2xl font-bold">Publishers</h1>
      <p className="text-sm text-muted">Organizations, projects, groups and people who list tools here. A ✔ marks a verified publisher.</p>
      <Tree parent={null} depth={0} />
    </div>
  );
}
