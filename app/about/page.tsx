import type { Metadata } from "next";
import Link from "next/link";
import { hubConfig } from "@/hub.config";
import { catalogRepo } from "@/lib/github-app";

export const metadata: Metadata = { title: "How listings are vetted" };

export default function About() {
  const { owner, repo } = catalogRepo();
  const catalog = `https://github.com/${owner}/${repo}`;
  return (
    <div className="max-w-2xl space-y-6 text-sm leading-relaxed">
      <h1 className="text-2xl font-bold">How listings are vetted</h1>
      <section className="space-y-2">
        <h2 className="text-base font-semibold">Git is the record</h2>
        <p>
          Every listing is a YAML file in <a className="link" href={catalog}>{owner}/{repo}</a>, so every change has a commit, an
          author and a review. This site indexes that repository for search; it never holds a listing git does not.
        </p>
      </section>
      <section className="space-y-2">
        <h2 className="text-base font-semibold">Versions are git tags</h2>
        <p>
          A version exists when its publisher pushes a <a className="link" href="https://semver.org">SemVer</a> tag and publishes a GitHub Release.
          The hub then downloads every file, checks it against GitHub&apos;s SHA-256, and reads the tool&apos;s <code className="code">.hub/tool.yaml</code>{" "}
          at the tagged commit. Only then is the version added, in an append-only lock file. A recorded version never changes; it can only
          be yanked. If a tag is moved or a file replaced afterwards, the hub reports it rather than accepting it.
        </p>
      </section>
      <section className="space-y-2">
        <h2 className="text-base font-semibold">Every change is reviewed</h2>
        <p>Changes are pull requests on the catalog, from the <Link className="link" href="/submit">Submit</Link> page or from GitHub. Who must approve depends on what changes:</p>
        <ul className="list-disc space-y-1 pl-5">
          <li>a listing or new versions: a maintainer of its publisher, other than the author;</li>
          <li>who maintains a publisher: one of its owners;</li>
          <li>trust tiers, &ldquo;official&rdquo; claims, new or verified publishers, delisting and look-alike names: a hub moderator.</li>
        </ul>
        <p>An approval counts for the commit it was given on. Nothing with a failed check is merged, by anyone.</p>
      </section>
      <section className="space-y-2">
        <h2 className="text-base font-semibold">Trust tiers</h2>
        <ul className="space-y-1">{hubConfig.tiers.slice().reverse().map((t) => <li key={t.id}><strong>{t.label}</strong>: {t.description}</li>)}</ul>
      </section>
      <section className="space-y-2">
        <h2 className="text-base font-semibold">Legacy versions</h2>
        <p>Versions listed in the registries this hub took over, before these rules, are marked <em>legacy</em>. They stay installable with the checksums those registries recorded; new versions must meet every rule.</p>
      </section>
    </div>
  );
}
