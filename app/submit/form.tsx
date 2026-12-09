"use client";

import { useActionState, useState } from "react";
import { submitListing, type SubmitState } from "./actions";

export interface FormDefaults {
  editing?: string;
  namespace?: string; id?: string; name?: string; kind?: string; summary?: string; tier?: string; tags?: string;
  license?: string; authors?: string; repository?: string; homepage?: string; documentation?: string; install?: string;
  release_tag?: string; release_assets?: string; release_repository?: string; description?: string;
}

export function SubmitForm({ namespaces, kinds, tiers, defaults }: {
  namespaces: { id: string; name: string }[];
  kinds: Record<string, { id: string; label: string }[]>;
  tiers: { id: string; label: string; description?: string }[];
  defaults: FormDefaults;
}) {
  const [state, action, pending] = useActionState<SubmitState | null, FormData>(submitListing, null);
  const [ns, setNs] = useState(defaults.namespace ?? namespaces[0]?.id ?? "");
  const nsKinds = kinds[ns] ?? [];
  const field = (name: keyof FormDefaults, label: string, props: React.InputHTMLAttributes<HTMLInputElement> & { hint?: string } = {}) => {
    const { hint, ...rest } = props;
    return (
      <div>
        <label className="label" htmlFor={name}>{label}</label>
        <input id={name} name={name} defaultValue={defaults[name]} className="input" {...rest} />
        {hint && <p className="hint">{hint}</p>}
      </div>
    );
  };
  return (
    <form action={action} className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <fieldset disabled={pending} className="space-y-6">
        {defaults.editing && <input type="hidden" name="editing" value={defaults.editing} />}
        <section className="card space-y-4 p-5">
          <h2 className="font-semibold">The tool</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="namespace">Publisher</label>
              <select id="namespace" name="namespace" value={ns} onChange={(e) => setNs(e.target.value)} className="input" disabled={!!defaults.editing}>
                {namespaces.map((n) => <option key={n.id} value={n.id}>{n.name} ({n.id})</option>)}
              </select>
              {defaults.editing && <input type="hidden" name="namespace" value={ns} />}
            </div>
            {field("id", "Id", { required: true, pattern: "[a-z0-9][a-z0-9._-]{0,63}", readOnly: !!defaults.editing, hint: "Lowercase; part of its address, so it never changes." })}
            {field("name", "Name", { required: true })}
            <div>
              <label className="label" htmlFor="kind">Kind</label>
              {nsKinds.length ? (
                <select id="kind" name="kind" defaultValue={defaults.kind} className="input">{nsKinds.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}</select>
              ) : <input id="kind" name="kind" defaultValue={defaults.kind} required className="input" />}
            </div>
          </div>
          {field("summary", "Summary", { required: true, maxLength: 200, hint: "One line, shown on cards and in search." })}
          {field("tags", "Tags", { hint: "Comma separated: language, purpose, … (lowercase)." })}
          <div>
            <label className="label" htmlFor="description">Description</label>
            <textarea id="description" name="description" rows={5} defaultValue={defaults.description} className="input" />
          </div>
        </section>

        <section className="card space-y-4 p-5">
          <h2 className="font-semibold">Where versions come from</h2>
          <p className="text-sm text-muted">
            Versions are never typed in. The hub lists each SemVer tag in your repository that has a published GitHub Release, after checking
            its files. Put what a version requires, provides and may do in <code className="code">.hub/tool.yaml</code> in your repo.
          </p>
          {field("repository", "Source repository", { type: "url", placeholder: "https://github.com/owner/repo", required: true })}
          <div className="grid gap-4 sm:grid-cols-2">
            {field("release_tag", "Tag pattern", { placeholder: "v{version}", required: true, hint: "{version} marks the SemVer part." })}
            {field("release_assets", "Release files", { placeholder: "*.wasm", hint: "Globs; {id} and {version} work too." })}
          </div>
          {field("release_repository", "Releases repository (if not the source repository)", { type: "url" })}
        </section>

        <section className="card space-y-4 p-5">
          <h2 className="font-semibold">Details</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            {field("license", "License", { placeholder: "MIT" })}
            {field("authors", "Authors", { hint: "Comma separated." })}
            {field("homepage", "Homepage", { type: "url" })}
            {field("documentation", "Documentation", { type: "url" })}
          </div>
          {field("install", "Install command", { placeholder: "Leave empty to use the publisher's", hint: "{id} and {version} are filled in." })}
          <div>
            <label className="label" htmlFor="tier">Trust tier</label>
            <select id="tier" name="tier" defaultValue={defaults.tier ?? "community"} className="input">
              {tiers.map((t) => <option key={t.id} value={t.id}>{t.label}{t.description ? ` — ${t.description}` : ""}</option>)}
            </select>
            <p className="hint">Anything above Community needs a hub moderator&apos;s approval.</p>
          </div>
        </section>

        <section className="card space-y-3 p-5">
          <label className="label" htmlFor="message">Message to reviewers</label>
          <textarea id="message" name="message" rows={3} className="input" />
          <div className="flex flex-wrap gap-2">
            <button name="intent" value="submit" className="btn btn-primary">{defaults.editing ? "Propose this change" : "Submit for review"}</button>
            <button name="intent" value="preview" className="btn">Preview the file</button>
          </div>
        </section>
      </fieldset>

      <aside className="space-y-4">
        {pending && <p className="card p-4 text-sm text-muted">Checking…</p>}
        {state && state.errors.length > 0 && (
          <div role="alert" className="card space-y-1 border-bad p-4 text-sm text-bad">
            {state.errors.map((e, i) => <p key={i}>{e}</p>)}
          </div>
        )}
        {state && state.warnings.length > 0 && (
          <div className="card space-y-1 p-4 text-sm text-warn">{state.warnings.map((w, i) => <p key={i}>{w}</p>)}</div>
        )}
        {state?.yaml && (
          <div className="card p-4">
            <p className="code mb-2 text-xs text-muted">{state.path}</p>
            <pre className="code max-h-[32rem] overflow-auto whitespace-pre text-xs">{state.yaml}</pre>
          </div>
        )}
        {!state && (
          <div className="card space-y-2 p-4 text-sm text-muted">
            <p className="font-medium text-text">What happens next</p>
            <p>This opens a pull request on the catalog repository. The checks run, and the people who must approve are asked.</p>
            <p>Once they have, it merges, and the listing appears here within a minute.</p>
          </div>
        )}
      </aside>
    </form>
  );
}
