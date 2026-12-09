-- Listing review. Every change to the catalog is a pull request on the
-- catalog repo, whether it came from the hub's submit form, from someone's
-- own PR, or from the release sync. This table is the hub's view of those
-- PRs: what the change checker found, who has to approve, and the review
-- events. The app server (service role) writes submissions from GitHub
-- webhooks; people act on them only through review_submission().
--
--   open ──approve──> approved ──(hub sets hub/review = success, merges)──> merged ──> indexed
--    │   ▲
--  request_changes / new commits
--    ▼   │
--   changes_requested            reject / withdraw ──> closed
--
-- Approvals count only for the commit they were given on: pushing new
-- commits to the PR asks for review again.
--
-- Who must approve (lib/catalog/change.ts computes the flags):
--   * every flag needs an approval, by someone other than the author, from a
--     maintainer of the flag's namespace (or a namespace above it), an owner
--     (for changes to who maintains a namespace), or a hub moderator (tier
--     raises, 'official' claims, new or verified namespaces, delisting,
--     look-alike names, the tag vocabulary); a moderator can approve anything;
--   * in a namespace whose review_policy is 'maintainers', a maintainer's own
--     change needs no second approval for maintainer-level flags, and nor do
--     the release sync's new versions;
--   * nothing with errors (validator, change checker, vetting) passes.

create type public.submission_source as enum ('web', 'github', 'release-sync');
create type public.submission_status as enum ('open', 'changes_requested', 'approved', 'merged', 'closed');
create type public.review_action as enum
  ('opened', 'updated', 'comment', 'approve', 'request_changes', 'reject', 'withdraw', 'merged', 'closed');

create table public.submissions (
  id uuid primary key default gen_random_uuid(),
  pr_number int not null unique,
  pr_url text not null,
  head_sha text not null check (head_sha ~ '^[a-f0-9]{40}$'),
  title text not null,
  body text,
  source public.submission_source not null,
  author_login text not null,
  -- Null when the author has not signed in to the hub (a GitHub-only PR, the release sync).
  author_id uuid references public.profiles (id) on delete set null,
  status public.submission_status not null default 'open',
  -- Validator, change-checker and vetting findings at head: [{level, where, message}].
  issues jsonb not null default '[]',
  -- lib/catalog/change.ts Flags at head: [{code, namespace, needs, message}].
  flags jsonb not null default '[]',
  namespaces text[] not null default '{}',
  tools text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  merged_at timestamptz,
  merge_sha text
);

create index submissions_queue on public.submissions (status, created_at);
create index submissions_namespaces on public.submissions using gin (namespaces);

create table public.submission_events (
  id bigint generated always as identity primary key,
  submission_id uuid not null references public.submissions (id) on delete cascade,
  actor_id uuid references public.profiles (id) on delete set null,
  actor_login text,
  action public.review_action not null,
  -- The PR head the action was taken on.
  head_sha text not null,
  body text,
  created_at timestamptz not null default now()
);

create index submission_events_by_submission on public.submission_events (submission_id, id);

create function public.has_errors(issues jsonb) returns boolean
language sql immutable as $$
  select exists (select 1 from jsonb_array_elements(issues) i where i ->> 'level' = 'error')
$$;

-- Can `uid` satisfy a flag that needs `needs` in namespace `ns`?
create function public.can_cover(uid uuid, ns text, needs text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_moderator(uid) or (ns <> '*' and case needs
    when 'maintainer' then public.is_maintainer(ns, uid)
    when 'owner' then public.is_owner(ns, uid)
    else false end)
$$;

-- People whose latest decision on the current head is an approval.
create function public.current_approvers(s public.submissions) returns setof uuid
language sql stable security definer set search_path = public as $$
  select actor_id from (
    select distinct on (actor_id) actor_id, action
    from public.submission_events
    where submission_id = s.id and head_sha = s.head_sha and actor_id is not null
      and action in ('approve', 'request_changes', 'reject')
    order by actor_id, id desc
  ) d
  where action = 'approve' and actor_id is distinct from s.author_id
$$;

-- A flag a trusted namespace clears by itself: its own maintainer's change,
-- or new versions found by the release sync.
create function public.self_cleared(s public.submissions, f jsonb) returns boolean
language sql stable security definer set search_path = public as $$
  select f ->> 'needs' = 'maintainer'
    and (select review_policy from public.namespaces where id = f ->> 'namespace') = 'maintainers'
    and ((s.author_id is not null and public.is_maintainer(f ->> 'namespace', s.author_id))
         or (s.source = 'release-sync' and f ->> 'code' = 'versions-added'))
$$;

-- What still blocks a submission (empty when it may merge).
create function public.review_blockers(sid uuid) returns text[]
language plpgsql stable security definer set search_path = public as $$
declare
  s public.submissions;
  f jsonb;
  out text[] := '{}';
begin
  select * into s from public.submissions where id = sid;
  if not found then return array['no such submission']; end if;
  if s.status not in ('open', 'approved', 'changes_requested') then return array['submission is ' || s.status]; end if;
  if public.has_errors(s.issues) then out := array_append(out, 'fix the errors the checks found'); end if;
  if s.status = 'changes_requested' then out := array_append(out, 'a reviewer asked for changes'); end if;
  for f in select * from jsonb_array_elements(s.flags) loop
    if exists (select 1 from public.current_approvers(s) a where public.can_cover(a, f ->> 'namespace', f ->> 'needs')) then continue; end if;
    if public.self_cleared(s, f) then continue; end if;
    out := array_append(out, format('%s: needs a %s%s', f ->> 'message', f ->> 'needs',
      case when f ->> 'needs' = 'moderator' then '' else ' of ' || (f ->> 'namespace') end));
  end loop;
  return out;
end $$;

-- Whether the review rules are met at the current head. The hub sets the
-- required `hub/review` status from this, and merges only when it is true.
create function public.review_satisfied(sid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select cardinality(public.review_blockers(sid)) = 0
$$;

-- The one entry point for people acting on a submission.
create function public.review_submission(sid uuid, act public.review_action, note text default null)
returns public.submission_status
language plpgsql security definer set search_path = public as $$
declare
  s public.submissions;
  uid uuid := auth.uid();
  can_review boolean;
begin
  if uid is null then raise exception 'sign in to review'; end if;
  select * into s from public.submissions where id = sid for update;
  if not found then raise exception 'no submission %', sid; end if;
  if s.status in ('merged', 'closed') and act <> 'comment' then
    raise exception 'submission is already %', s.status;
  end if;
  -- A reviewer is someone who can clear at least one of the flags.
  can_review := uid is distinct from s.author_id and (public.is_moderator(uid) or exists (
    select 1 from jsonb_array_elements(s.flags) f where public.can_cover(uid, f ->> 'namespace', f ->> 'needs')));

  if act = 'comment' then
    if not (uid = s.author_id or can_review or exists (select 1 from unnest(s.namespaces) n where public.is_maintainer(n, uid))) then
      raise exception 'only the author, the namespaces'' maintainers and moderators can comment';
    end if;
  elsif act = 'withdraw' then
    if uid is distinct from s.author_id then raise exception 'only the author can withdraw'; end if;
  elsif act in ('approve', 'request_changes', 'reject') then
    if uid = s.author_id then raise exception 'you cannot review your own submission'; end if;
    if not can_review then
      raise exception 'you are not one of the people who can approve this (%)',
        (select string_agg(distinct (f ->> 'needs') || coalesce(' of ' || nullif(f ->> 'namespace', '*'), ''), ', ')
         from jsonb_array_elements(s.flags) f);
    end if;
    if act = 'approve' and public.has_errors(s.issues) then raise exception 'fix the errors before approving'; end if;
  else
    raise exception '% is recorded from GitHub, not by people', act;
  end if;

  insert into public.submission_events (submission_id, actor_id, actor_login, action, head_sha, body)
  values (sid, uid, (select github_login from public.profiles where id = uid), act, s.head_sha, note);

  update public.submissions set
    status = (case
      when act in ('reject', 'withdraw') then 'closed'
      when act = 'request_changes' then 'changes_requested'
      when act = 'approve' then 'open'
      else status::text end)::public.submission_status,
    updated_at = now()
  where id = sid;
  -- An approval clears an earlier request for changes only if it was the
  -- same reviewer's; anyone's request still stands until they approve.
  if act = 'approve' and exists (
    select 1 from (
      select distinct on (actor_id) action from public.submission_events
      where submission_id = sid and head_sha = s.head_sha and actor_id is not null
        and action in ('approve', 'request_changes') order by actor_id, id desc) d
    where action = 'request_changes') then
    update public.submissions set status = 'changes_requested' where id = sid;
  end if;
  update public.submissions set status = 'approved' where id = sid and status = 'open' and public.review_satisfied(sid);
  return (select status from public.submissions where id = sid);
end $$;

-- The app server records GitHub's side: a PR opened, new commits (which
-- re-open review), merged, closed.
create function public.record_pr_event(sid uuid, act public.review_action, new_head text, login text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if act not in ('opened', 'updated', 'merged', 'closed') then raise exception 'not a GitHub event: %', act; end if;
  update public.submissions set
    head_sha = new_head,
    status = (case act when 'merged' then 'merged' when 'closed' then 'closed'
              when 'updated' then case when status = 'closed' then 'closed' else 'open' end
              else status::text end)::public.submission_status,
    merged_at = case when act = 'merged' then now() else merged_at end,
    merge_sha = case when act = 'merged' then new_head else merge_sha end,
    updated_at = now()
  where id = sid;
  insert into public.submission_events (submission_id, actor_login, action, head_sha)
  values (sid, login, act, new_head);
  if act in ('opened', 'updated') then
    update public.submissions set status = 'approved' where id = sid and status = 'open' and public.review_satisfied(sid);
  end if;
end $$;

grant execute on function public.review_submission(uuid, public.review_action, text) to authenticated;
grant execute on function public.review_blockers(uuid) to anon, authenticated;
revoke execute on function public.record_pr_event(uuid, public.review_action, text, text) from public, anon, authenticated;

alter table public.submissions enable row level security;
alter table public.submission_events enable row level security;

-- Reviews happen in the open, as the PRs do.
create policy "submissions are public" on public.submissions for select using (true);
create policy "submission events are public" on public.submission_events for select using (true);
