"use server";

import { redirect } from "next/navigation";
import { toolPath, toolToYaml } from "@/lib/catalog/load";
import type { Tool } from "@/lib/catalog/model";
import { validateTool } from "@/lib/catalog/validate";
import { getViewer } from "@/lib/auth";
import { asAnon, dbMessage } from "@/lib/db";
import { githubConfigured } from "@/lib/github-app";
import { submitChange } from "@/lib/pulls";

export interface SubmitState {
  errors: string[];
  warnings: string[];
  yaml?: string;
  path?: string;
}

const list = (v: FormDataEntryValue | null) => String(v ?? "").split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
const opt = (v: FormDataEntryValue | null) => String(v ?? "").trim() || undefined;

export async function submitListing(_: SubmitState | null, form: FormData): Promise<SubmitState> {
  const viewer = await getViewer();
  if (!viewer) return { errors: ["Sign in with GitHub to submit."], warnings: [] };
  const ns = String(form.get("namespace") ?? "");
  const id = String(form.get("id") ?? "").trim();
  const editing = opt(form.get("editing"));
  if (editing && editing !== `${ns}/${id}`) return { errors: ["A listing's namespace and id cannot change; submit a new listing instead."], warnings: [] };

  const assets = list(form.get("release_assets"));
  const tool: Tool = {
    id,
    name: String(form.get("name") ?? "").trim(),
    kind: String(form.get("kind") ?? "").trim(),
    summary: String(form.get("summary") ?? "").trim(),
    tier: String(form.get("tier") ?? "community"),
    tags: list(form.get("tags")).map((t) => t.toLowerCase()),
    license: opt(form.get("license")),
    authors: list(form.get("authors")).length ? list(form.get("authors")) : undefined,
    repository: opt(form.get("repository")),
    homepage: opt(form.get("homepage")),
    documentation: opt(form.get("documentation")),
    install: opt(form.get("install")),
    releases: opt(form.get("release_tag"))
      ? { tag: String(form.get("release_tag")).trim(), ...(assets.length ? { assets } : {}), ...(opt(form.get("release_repository")) ? { repository: opt(form.get("release_repository")) } : {}) }
      : undefined,
    description: opt(form.get("description")),
    versions: [],
  };
  // Keep what the form does not edit (format extensions) from the current listing.
  const existing = editing ? await asAnon((db) => db.query("select extensions from public.tools where namespace_id = $1 and slug = $2", [ns, id])) : null;
  if (existing?.rows[0]?.extensions && Object.keys(existing.rows[0].extensions).length) tool.extensions = existing.rows[0].extensions;

  const errors: string[] = [];
  const warnings: string[] = [];
  const nsRow = await asAnon((db) => db.query("select id from public.namespaces where id = $1", [ns]));
  if (!nsRow.rows.length) errors.push(`There is no namespace ${ns}.`);
  const kinds = await asAnon((db) => db.query("select id from public.namespace_kinds where namespace_id = $1", [ns]));
  if (kinds.rows.length && !kinds.rows.some((k) => k.id === tool.kind)) errors.push(`${ns} lists these kinds: ${kinds.rows.map((k) => k.id).join(", ")}.`);
  if (!editing) {
    const taken = await asAnon((db) => db.query("select 1 from public.tools where namespace_id = $1 and slug = $2", [ns, id]));
    if (taken.rows.length) errors.push(`${ns}/${id} is already listed: edit it instead.`);
  }
  const path = toolPath(ns, id);
  validateTool({ namespace: ns, tool, file: path }, { err: (m) => errors.push(m), warn: (m) => warnings.push(m) });
  const yaml = toolToYaml(tool);
  if (errors.length || form.get("intent") === "preview") return { errors, warnings, yaml, path };

  if (!githubConfigured()) {
    return { errors: ["This hub is not connected to its catalog repository on GitHub yet, so nothing can be submitted. Here is the file that would be proposed."], warnings, yaml, path };
  }
  let pr: number;
  try {
    pr = await submitChange({
      author: { login: viewer.github_login ?? viewer.username, name: viewer.display_name ?? viewer.username },
      title: editing ? `Update ${ns}/${id}` : `List ${ns}/${id}`,
      body: String(form.get("message") ?? "").trim() || (editing ? `Updates the listing for ${ns}/${id}.` : `Adds ${tool.name}: ${tool.summary}`),
      files: new Map([[path, yaml]]),
    });
  } catch (e) {
    return { errors: [`GitHub refused the change: ${dbMessage(e)}`], warnings, yaml, path };
  }
  redirect(`/reviews/${pr}`);
}
