# Setting up the marketplace

You need four things, in this order:

1. a catalog repository on GitHub;
2. a Supabase project;
3. a GitHub App;
4. a Vercel project.

Every value below goes into the environment, listed in `.env.example`.

## 1. The catalog repository

Create an empty repository, e.g. `buchochelliq-labs/hub-catalog`. Fill it
from the registries the hub takes over, and add its CI:

```bash
npm run catalog -- import --intentumdiff ../intentumdiff-registry --rs-rich ../rs-rich-marketplace --out ../hub-catalog
```

```bash
cp -r catalog-template/. ../hub-catalog/
```

Before the first commit, name each namespace's people. In every
`namespaces/<ns>/namespace.yaml`, set `owners` and `maintainers` to GitHub
logins. Owners decide who maintains a namespace; maintainers review its
changes.

```bash
npm run catalog -- validate ../hub-catalog
```

Commit and push.

The catalog's workflows check out this repository (`marketplace`) to run
the validator. Because this repository is private, add a `HUB_REPO_TOKEN`
secret: a fine-grained token with read access to `marketplace` only.

**Branch protection on `main`:**

- Require a pull request.
- Require the status checks `check` (the `catalog` workflow) and `hub/review`
  (set by the hub).
- Do not allow bypassing.
- Allow the hub's GitHub App to merge.

## 2. Supabase

1. Create a project.
2. Apply the schema, either with the Supabase CLI (`supabase db push` with
   this repository's `supabase/migrations`) or by running each migration in
   order in the SQL editor.
3. Under **Authentication → Providers**, enable **GitHub**. It needs a GitHub
   OAuth App whose callback URL is the one Supabase shows. Ask for the
   `read:user` scope only.
4. Under **Authentication → URL configuration**:
   - Set the site URL to your site's address.
   - Add `https://YOUR-SITE/auth/callback` as a redirect URL.
5. From **Settings**, copy:
   - `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` (from API);
   - `DATABASE_URL`, the transaction pooler string (from Database).

After you first sign in, make yourself an admin in the SQL editor:

```sql
update public.profiles set hub_role = 'admin' where github_login = 'your-login';
```

## 3. The GitHub App

Create a GitHub App (Settings → Developer settings → GitHub Apps) and install
it on the catalog repository only.

- **Repository permissions:**
  - Contents: read & write
  - Pull requests: read & write
  - Commit statuses: read & write
  - Issues: read & write (for review comments)
  - Metadata: read
- **Events:** Pull request, Pull request review, Check suite, Push.
- **Webhook URL:** `https://YOUR-SITE/api/github/webhook`, with a secret →
  `GITHUB_WEBHOOK_SECRET`.
- Copy the App ID → `GITHUB_APP_ID`, and its URL name → `GITHUB_APP_SLUG`.
- Generate a private key → `GITHUB_APP_PRIVATE_KEY`.

The release sync reads tool repositories. For public ones it needs no
access. For private tool repositories, install the App on them with
Contents: read.

## 4. Vercel

Import this repository and set every variable in `.env.example`. Do not set
`HUB_DEV_LOGIN` in production. Set `CRON_SECRET`, which `vercel.json`'s
nightly reindex uses.

Deploy, then index the catalog once:

```bash
npm run catalog -- index ../hub-catalog --sha "$(git -C ../hub-catalog rev-parse HEAD)"
```

From then on, every merge to the catalog reindexes through the webhook.

## Running it locally

You need Postgres 15 or newer; no Supabase project is required.

```bash
createdb hub_dev
```

```bash
DATABASE_URL=postgresql://localhost/hub_dev npm run dev:seed
```

```bash
echo 'DATABASE_URL=postgresql://localhost/hub_dev
HUB_DEV_LOGIN=1' > .env.local
```

```bash
npm run dev
```

Open http://localhost:3000/dev/login to sign in as a seeded demo user. The
seed indexes the real catalog imported from `test/fixtures`. It adds demo
people, reviews, a recommendation list and one open review, and none of that
reaches any repository. With `CATALOG_REPO` unset, Submit shows the YAML it
would propose instead of opening a pull request.
