# Community Hub — architecture

A generic community hub: a marketplace for tools first, then pages, developer
diaries and discussion. It replaces the *catalogs* of the per-project
marketplaces in buchochelliq-labs (intentumdiff-registry, rs-rich-marketplace)
without changing what their clients fetch.

## Principles

1. **Git is the source of truth.** Every version is a SemVer tag in the tool's
   own GitHub repo. All listing metadata is YAML in a catalog repo on GitHub.
   Every change is a reviewed commit.
2. **Every file is on GitHub, pinned, and vetted.** Downloads are GitHub
   release assets (or raw files at a full commit SHA), never a branch. The hub
   checks every checksum itself before anything is listed.
3. **The database is an index.** Postgres (Supabase) holds a searchable copy
   of the catalog, rebuilt from git at any time. It is the *only* home of
   community data that is not tool metadata: votes, stars, watches, ratings
   and reviews, download counts, notifications.
4. **Ecosystems keep their clients.** Format adapters write each ecosystem's
   own registry files from the catalog, byte for byte. Each ecosystem's repo
   stays its client's root of trust, with its own vet gate and signing.
5. **Generic.** Namespaces, kinds, tiers, tags and feeds are data or config
   (`hub.config.ts`). Another community can fork the hub and point it at its
   own catalog.

## The three layers of git

```
 tool repo (e.g. intentumdiff-abap-parser)       catalog repo                     ecosystem repo
 ─────────────────────────────────────────       ────────────────────────         ─────────────────────────
 tag v1.2.0 ─► commit abc123…                    namespaces/intentumdiff/         intentumdiff-registry/
   .hub/tool.yaml at that commit  ──release──►     tools/abap-parser.yaml  ──feed──►  registry.yaml   (vet gate)
 GitHub Release v1.2.0                             tools/abap-parser.lock.yaml    rs-rich-marketplace/
   abap_parser.wasm (sha256 …)      sync           (vetted, append-only)            packages/*.json (signed)
```

### 1. The tool's repo: versions

The tool's own repository holds a version.

- **Version number:** a git tag matching the listing's tag pattern, such as
  `v{version}` or `textcase-v{version}`. Its `{version}` must be SemVer 2.0.0.
  A tag that is not SemVer is ignored, and the sync reports it.
- **Source:** the commit the tag points at, a full SHA.
- **Files:** the GitHub Release for that tag holds the files. Release assets
  matching the listing's asset patterns become the version's artifacts.
  Their SHA-256 comes from GitHub's asset `digest` where GitHub provides it.
  The hub also downloads every file and computes the hash itself.
- **Per-version metadata:** `.hub/tool.yaml` *in the tool repo at that
  commit* holds what changes from release to release: what it requires
  (`abi`, `plugin_api`, …), its capabilities and its permissions. Because it
  is read at the tagged commit, it is versioned with the code, by git.

Nobody types a version number into the hub. Cutting a release is pushing a
tag.

### 2. The catalog repo: listings

One YAML file per thing, all under change control:

```
catalog/
  tags.yaml                                # the curated tag vocabulary
  namespaces/<ns>/namespace.yaml           # publisher/org/project/group: name, parent,
                                           #   owners + maintainers (GitHub logins),
                                           #   review policy, install templates, recommends
  namespaces/<ns>/tools/<id>.yaml          # listing: name, summary, kind, tags, tier,
                                           #   repository, tag pattern, asset patterns
  namespaces/<ns>/tools/<id>.lock.yaml     # the vetted version record (below)
```

`<id>.yaml` is written by people. That happens through the website's submit
form, which commits on approval, or through a pull request.

`<id>.lock.yaml` is written only by the release sync. It records, per version:
the tag, the commit, every artifact's URL, SHA-256 and size, the
`.hub/tool.yaml` it read, and when it was vetted. It is **append-only**. CI
refuses to change or remove a recorded version. The one exception is marking
it `yanked` with a reason. A listed version never changes, so installs that
name it can always be verified, which is the property both existing
registries already rely on.

If a tag is later moved or deleted, or an asset is replaced, the sync's
recomputed hashes stop matching the lock. The hub then raises an alert and
marks the version compromised. It never silently "updates" a version.

### 3. The ecosystem repos: feeds

`lib/catalog/formats/` turns the catalog into each ecosystem's files:

| Feed | Writes | Tested |
|---|---|---|
| `intentumdiff-registry` | `registry.yaml`; its pin is each tool's newest non-yanked locked version | round-trips today's file byte for byte |
| `rs-rich-marketplace` | `packages/<id>.json`; the repo keeps signing `index.json` | round-trips all 13 listings byte for byte, so the signed hashes hold |

When the catalog changes, a sync job opens a pull request on the ecosystem
repo with the new files. Its existing vet gate and signing workflow run
unchanged. IntentumDiff keeps serving `registry.yaml`; rs-rich keeps
verifying its signed index.

## Flows

**A new version.** The maintainer pushes `v1.3.0` and publishes a GitHub
Release. A GitHub webhook (or an hourly poll) reaches the release sync. The
sync:

1. resolves the tag to its commit;
2. reads `.hub/tool.yaml` at that commit;
3. downloads the assets and checks them against GitHub's digests;
4. validates against policy: SemVer, GitHub hosting, artifact names, and the
   format rules of every feed the tool is in;
5. opens a pull request adding the version to `<id>.lock.yaml`.

Under the namespace's review policy, the PR auto-merges (a trusted namespace,
nothing flagged) or waits for review. On merge, the indexer updates the
database, the feeds update, and watchers are notified.

**A new or changed listing.** This can come from the website's submit form
or from a direct PR on the catalog repo. Either way it is a pull request on
the catalog repo, so it gets one review trail and one gate:

- CI runs the validator and the vetter, and diffs the change against `main`.
  The diff check refuses removed versions and edited lock entries. It flags
  tier raises, "official" claims by unverified namespaces, and look-alike
  names.
- The **hub review check** (a required commit status) passes only when the
  approval rules are met:
  - one approval from a namespace maintainer who is not the author;
  - a hub moderator for anything flagged;
  - authors who maintain the namespace may self-publish unflagged changes
    when the namespace allows it.
- Reviewers approve, request changes or reject **in the hub's review UI**.
  Maintainers can also do this in GitHub's PR review, matched by GitHub
  login. Either way the decision is recorded on the PR.
- Merging publishes. The merge commit is the change record.

**Indexing.** A push to the catalog's default branch sends a webhook. The
indexer then reads that commit's tree (`lib/catalog/load.ts`), validates it,
and upserts namespaces, tools, versions, tags, maintainers and
recommendations. A tool's database id is keyed on `namespace/slug`, so
reviews and counters survive a reindex. A tool deleted from git is marked
removed, never dropped. A nightly full reindex corrects any drift.

## What the database does

- **Index (written only by the indexer):** namespaces, namespace members
  (from `owners`/`maintainers`), tags, tiers, tools, tool versions,
  recommendations, plus full-text and trigram search and tag facets.
- **Review state:** the hub's view of catalog PRs, holding their status, flags,
  validator and vetter findings, and review events. Notifications hang off it.
- **Community (the database is the source):** up/down votes, stars, watches,
  ratings and written reviews, maintainer replies, "helpful" votes, reports,
  download counts (via the `/download/<version>` redirect, merged with
  GitHub's own release download counts), and notifications.

Row-level security makes the index read-only to everyone but the indexer.
It also restricts community data to its owners, and keeps moderation powers
(hiding a review, verifying a namespace) with moderators.

## Product surface (website)

- **Marketplace:** search (full text and fuzzy), facets by namespace, kind,
  tier and tag, and sorting by popularity, downloads, stars, rating, newest
  and recently updated.
- **Tool page:** tier and verified-publisher badges, "★ Recommended by …",
  install instructions (from namespace and kind templates, or a per-tool
  override), a download button with checksums, versions with their tags and
  commits linked to GitHub, reviews and ratings, vote, star, watch and share
  (link, social preview, embed badge), and report.
- **Namespace pages,** with a hierarchy (an organization's projects) and
  Watch.
- **Recommended:** curated picks, recommended by a namespace such as
  `buchochelliq-labs`.
- **Submit, review queue, notifications.**
- **Later, on the same catalog/index split:** pages, developer diaries and
  discussions.

## Trust in the pipeline

- A lock entry is trusted because it re-verifies, not because of who wrote
  it. On every catalog PR that adds versions, the hub re-runs the release
  sync. Each added entry must match exactly what the hub computes from GitHub
  now: the same tag, commit, files and hashes.
- A web submission's PR is opened by the hub's App on someone's behalf. The
  submitter named in the PR is believed only when the App opened the PR
  itself, so nobody can pose as a maintainer to self-publish.
- The hub never writes to GitHub unless `CATALOG_REPO` is set explicitly.

## Stack

Next.js on Vercel. Supabase provides Postgres, GitHub sign-in and row-level
security. The server queries Postgres through Supabase's connection pooler.
Each request runs in a transaction under the viewer's role and JWT claims,
the way Supabase's own API does, so the same row-level security applies. A GitHub App holds the access the hub needs: it reads tool repos,
opens and merges PRs on the catalog repo, sets the hub review status, and
receives webhooks. Library code in `lib/catalog` has no framework
dependencies, so the CLI, CI and the app share one validator.

## Migration

1. Import both registries into `catalog/` (the adapters already do this).
2. **Close the gaps the policy finds** (`test/formats.test.ts`):
   - IntentumDiff's 69 plugins are pinned by commit but have **no version
     numbers**. Each plugin repo needs a SemVer tag at its pinned commit and
     a GitHub Release carrying its `.wasm`.
   - rs-rich: `dev`, `fun`, `status` and `textcase` have versions served from
     `raw.githubusercontent.com/…/main/…`, a moving branch. `dot`, `lumis` and
     `mermaid` point at `static.crates.io`. Both break the GitHub-pinned rule.
     Existing versions are grandfathered (shown with a warning, still
     installable); new versions must comply. Mirroring each `.crate` as a
     release asset fixes the crates.
3. Point each ecosystem repo's catalog at the hub: their files are now
   written by feed PRs instead of by hand.
