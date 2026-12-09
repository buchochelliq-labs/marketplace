# Marketplace

The Buchochelliq Labs marketplace: tools and plugins from every project,
with versions, reviews, ratings and downloads. Announcements, articles, blogs
and developer diaries live on the separate
[community hub](https://github.com/buchochelliq-labs/community-hub). It is
built to be generic: fork
it, change `hub.config.ts`, and point it at your own catalog. It replaces the
catalogs of the buchochelliq-labs marketplaces
([intentumdiff-registry](https://github.com/buchochelliq-labs/intentumdiff-registry),
[rs-rich-marketplace](https://github.com/buchochelliq-labs/rs-rich-marketplace))
while their clients keep fetching exactly what they fetch today.

**Design: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).** In short:

- Git is the source of truth. Versions are SemVer tags in each tool's GitHub
  repo, and listings are YAML in a catalog repo. Every change is a reviewed
  commit.
- Every download is a GitHub release asset (or a raw file at a commit), and
  the hub verifies each checksum itself.
- Postgres (Supabase) indexes the catalog for search. It also holds the
  community data: votes, stars, watches, ratings and reviews, downloads and
  notifications.
- Format adapters write each ecosystem's own registry files from the
  catalog, byte for byte.

Stack: Next.js (Vercel) and Supabase (Postgres, GitHub sign-in, row-level
security).

## Status

| Piece | State |
|---|---|
| Catalog model, YAML layout (listings and append-only lock files), validator (SemVer, GitHub-pinned hosting) | done — `lib/catalog/` |
| IntentumDiff and rs-rich adapters | done; registry → catalog → feed is byte-identical |
| Change checker (who must approve a catalog PR) | done — `lib/catalog/change.ts` |
| Release sync (SemVer tags + GitHub Releases → vetted versions); added versions re-vetted on every PR | done — `lib/release-sync.ts`, `lib/pulls.ts` |
| Indexer (catalog commit → database, in one transaction) | done — `lib/indexer.ts` |
| Database: index, PR-backed review rules, community data, RLS | done; tested on Postgres |
| Website: home, browse and search with facets, tool pages (install, download, versions, votes, stars, watch, share, badge, reviews with replies), publishers, recommended, submit, review queue, notifications, profiles | done; tested in a browser — `app/` |
| GitHub App: webhooks → submissions, `hub/review` status, merge, reindex; GitHub reviews count as hub reviews | done; not yet run against GitHub |
| JSON API (`/api/v1/tools`), ecosystem feeds (`/feeds/<id>/…`), README badges (`/badge/<ns>/<id>`) | done |
| Deployment: catalog repo, Supabase, GitHub App, Vercel | waiting on you — [docs/SETUP.md](docs/SETUP.md) |

## Hosting

Not deployed yet; `docs/SETUP.md` describes Vercel. The app renders pages per
request from Postgres, so moving it to Cloudflare Workers is not a
configuration change: it needs the OpenNext Cloudflare adapter, Hyperdrive
to reach Postgres, and likely the paid Workers plan for CPU time. Netlify
and Docker setups were drafted in community-hub PR #1
(`claude/nice-dirac-6ypyw2`) if you want them.

## Development

```bash
npm install
npm test               # catalog, adapters, policy, release sync (and the indexer, with PGHOST set)
npm run test:db        # migrations + review/RLS scenario on a local Postgres
npm run catalog        # the catalog CLI: import, validate, check, feed, sync, index
npm run dev:seed       # a local database with the real catalog and demo activity
npm run dev
```

Local development without Supabase: [docs/SETUP.md](docs/SETUP.md#running-it-locally).

`npm run test:db` needs `psql`, `createdb` and `dropdb` on the PATH, with
`PGHOST`, `PGPORT` and `PGUSER` set for a Postgres 15 or newer server. It
loads `supabase/tests/auth-stub.sql`, which stands in for Supabase's `auth`
schema and roles.

## Layout

| Path | What |
|---|---|
| `hub.config.ts` | This deployment: name, tiers, policies, feeds |
| `app/` | The website (Next.js app router), its server actions and route handlers |
| `lib/db.ts`, `lib/queries.ts` | Database access as the viewer's role (so RLS applies), and the read models |
| `lib/pulls.ts`, `lib/github-app.ts` | Catalog PRs ↔ the hub: checks, review status, merge, reindex |
| `lib/catalog/` | Model, YAML loader and writer, validator, SemVer, hosting rules, format adapters |
| `lib/release-sync.ts`, `lib/github.ts` | Versions from tags and releases, vetted; GitHub calls |
| `lib/indexer.ts` | Catalog → database |
| `scripts/catalog.ts` | The catalog CLI |
| `catalog-template/` | README and CI for the catalog repo |
| `supabase/migrations/` | Schema and row-level security |
| `supabase/tests/` | Database scenario tests |
| `test/` | Unit tests; `test/fixtures/` holds copies of both registries |
| `docs/` | Architecture |
