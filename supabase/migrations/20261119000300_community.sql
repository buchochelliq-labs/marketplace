-- Community signals on tools: votes, stars, watches, ratings and written
-- reviews (with maintainer replies and "helpful" votes), downloads, reports,
-- and the notifications that tie them together.

-- Votes, stars, watches -----------------------------------------------------

create table public.tool_votes (
  tool_id uuid not null references public.tools (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  value smallint not null check (value in (-1, 1)),
  created_at timestamptz not null default now(),
  primary key (tool_id, user_id)
);

create table public.tool_stars (
  tool_id uuid not null references public.tools (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  created_at timestamptz not null default now(),
  primary key (tool_id, user_id)
);

-- Watching a tool: new versions, reviews, removals. Watching a namespace:
-- the same for everything it lists, plus new tools.
create table public.watches (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  tool_id uuid references public.tools (id) on delete cascade,
  namespace_id text references public.namespaces (id) on delete cascade,
  created_at timestamptz not null default now(),
  check ((tool_id is null) <> (namespace_id is null)),
  unique (user_id, tool_id),
  unique (user_id, namespace_id)
);

-- Ratings and reviews -------------------------------------------------------

create table public.reviews (
  id uuid primary key default gen_random_uuid(),
  tool_id uuid not null references public.tools (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  rating smallint not null check (rating between 1 and 5),
  title text check (length(title) <= 120),
  body text check (length(body) <= 10000),
  -- The version the reviewer used, if they say.
  version text,
  helpful int not null default 0,
  -- A namespace maintainer's public answer.
  reply text check (length(reply) <= 5000),
  reply_by uuid references public.profiles (id) on delete set null,
  reply_at timestamptz,
  hidden boolean not null default false,
  hidden_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tool_id, user_id)
);

create table public.review_votes (
  review_id uuid not null references public.reviews (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  primary key (review_id, user_id)
);

-- Reports -------------------------------------------------------------------

create type public.report_status as enum ('open', 'resolved', 'dismissed');

create table public.reports (
  id bigint generated always as identity primary key,
  reporter_id uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  tool_id uuid references public.tools (id) on delete cascade,
  review_id uuid references public.reviews (id) on delete cascade,
  reason text not null check (reason in ('malware', 'impersonation', 'broken', 'spam', 'abuse', 'license', 'other')),
  details text,
  status public.report_status not null default 'open',
  resolved_by uuid references public.profiles (id) on delete set null,
  resolution text,
  created_at timestamptz not null default now(),
  check ((tool_id is null) <> (review_id is null))
);

-- Downloads -----------------------------------------------------------------

create table public.download_counts (
  version_id uuid not null references public.tool_versions (id) on delete cascade,
  day date not null default current_date,
  count bigint not null default 0,
  primary key (version_id, day)
);

-- Called by the app's /download route before it redirects to the artifact.
create function public.record_download(vid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  tid uuid;
begin
  update public.tool_versions set downloads = downloads + 1 where id = vid returning tool_id into tid;
  if tid is null then return; end if;
  insert into public.download_counts (version_id) values (vid)
  on conflict (version_id, day) do update set count = public.download_counts.count + 1;
  update public.tools set downloads = downloads + 1 where id = tid;
end $$;

revoke execute on function public.record_download(uuid) from public, anon, authenticated;

-- Counters ------------------------------------------------------------------

create function public.bump_tool_counters() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  tid uuid := coalesce(new.tool_id, old.tool_id);
begin
  if tg_table_name = 'tool_votes' then
    update public.tools set
      upvotes = (select count(*) from public.tool_votes where tool_id = tid and value = 1),
      downvotes = (select count(*) from public.tool_votes where tool_id = tid and value = -1)
    where id = tid;
  elsif tg_table_name = 'tool_stars' then
    update public.tools set stars = (select count(*) from public.tool_stars where tool_id = tid) where id = tid;
  elsif tg_table_name = 'watches' then
    if tid is not null then
      update public.tools set watchers = (select count(*) from public.watches where tool_id = tid) where id = tid;
    end if;
  elsif tg_table_name = 'reviews' then
    update public.tools set
      rating_count = (select count(*) from public.reviews where tool_id = tid and not hidden),
      rating_sum = (select coalesce(sum(rating), 0) from public.reviews where tool_id = tid and not hidden)
    where id = tid;
  end if;
  return null;
end $$;

create trigger tool_votes_count after insert or update or delete on public.tool_votes
  for each row execute function public.bump_tool_counters();
create trigger tool_stars_count after insert or delete on public.tool_stars
  for each row execute function public.bump_tool_counters();
create trigger watches_count after insert or delete on public.watches
  for each row execute function public.bump_tool_counters();
create trigger reviews_count after insert or update or delete on public.reviews
  for each row execute function public.bump_tool_counters();

create function public.bump_review_helpful() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  rid uuid := coalesce(new.review_id, old.review_id);
begin
  update public.reviews set helpful = (select count(*) from public.review_votes where review_id = rid) where id = rid;
  return null;
end $$;

create trigger review_votes_count after insert or delete on public.review_votes
  for each row execute function public.bump_review_helpful();

-- Reviewers edit their review's rating and text; only maintainers reply and
-- only moderators hide.
create function public.guard_review_update() returns trigger
language plpgsql set search_path = public as $$
declare
  uid uuid := auth.uid();
  ns text;
begin
  if uid is null then return new; end if; -- service role
  select namespace_id into ns from public.tools where id = new.tool_id;
  if (new.reply, new.reply_by) is distinct from (old.reply, old.reply_by) then
    if not public.is_maintainer(ns, uid) then raise exception 'only the tool''s maintainers can reply'; end if;
    new.reply_by := uid;
    new.reply_at := now();
  end if;
  if (new.hidden, new.hidden_reason) is distinct from (old.hidden, old.hidden_reason) and not public.is_moderator(uid) then
    raise exception 'only moderators can hide reviews';
  end if;
  if (new.rating, new.title, new.body, new.version) is distinct from (old.rating, old.title, old.body, old.version) then
    if uid <> old.user_id then raise exception 'only the reviewer can edit a review'; end if;
    new.updated_at := now();
  end if;
  if new.helpful <> old.helpful and pg_trigger_depth() <= 1 then new.helpful := old.helpful; end if;
  return new;
end $$;

create trigger guard_review_update before update on public.reviews
  for each row execute function public.guard_review_update();

-- Notifications -------------------------------------------------------------

create table public.notifications (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  -- new_version, new_tool, tool_removed, new_review, review_reply,
  -- submission_pending, submission_update
  type text not null,
  tool_id uuid references public.tools (id) on delete cascade,
  namespace_id text references public.namespaces (id) on delete cascade,
  submission_id uuid references public.submissions (id) on delete cascade,
  actor_id uuid references public.profiles (id) on delete set null,
  data jsonb not null default '{}',
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create index notifications_inbox on public.notifications (user_id, read_at, created_at desc);

-- Everyone watching the tool or its namespace, except `skip`.
create function public.notify_watchers(tid uuid, ntype text, payload jsonb, skip uuid default null) returns void
language sql security definer set search_path = public as $$
  insert into public.notifications (user_id, type, tool_id, namespace_id, actor_id, data)
  select distinct w.user_id, ntype, tid, t.namespace_id, skip, payload
  from public.tools t join public.watches w on w.tool_id = t.id or w.namespace_id = t.namespace_id
  where t.id = tid and w.user_id is distinct from skip
$$;

create function public.on_version_written() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform public.notify_watchers(new.tool_id, 'new_version', jsonb_build_object('version', new.version), auth.uid());
  elsif new.yanked and not old.yanked then
    perform public.notify_watchers(new.tool_id, 'version_yanked',
      jsonb_build_object('version', new.version, 'reason', new.yank_reason), auth.uid());
  end if;
  return null;
end $$;

create trigger version_notify after insert or update of yanked on public.tool_versions
  for each row execute function public.on_version_written();

create function public.on_tool_written() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    insert into public.notifications (user_id, type, tool_id, namespace_id, data)
    select w.user_id, 'new_tool', new.id, new.namespace_id, jsonb_build_object('slug', new.slug)
    from public.watches w where w.namespace_id = new.namespace_id;
  elsif new.status = 'removed' and old.status <> 'removed' then
    perform public.notify_watchers(new.id, 'tool_removed', '{}', auth.uid());
  end if;
  return null;
end $$;

create trigger tool_notify after insert or update of status on public.tools
  for each row execute function public.on_tool_written();

create function public.on_review_written() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  ns text;
begin
  select namespace_id into ns from public.tools where id = new.tool_id;
  if tg_op = 'INSERT' then
    -- The tool's maintainers hear about every new review.
    insert into public.notifications (user_id, type, tool_id, namespace_id, actor_id, data)
    select distinct p.id, 'new_review', new.tool_id, ns, new.user_id, jsonb_build_object('review_id', new.id, 'rating', new.rating)
    from public.namespace_people np join public.profiles p on p.github_login = np.github_login
    where np.namespace_id = ns and p.id <> new.user_id;
  elsif new.reply is distinct from old.reply and new.reply is not null then
    insert into public.notifications (user_id, type, tool_id, namespace_id, actor_id, data)
    values (new.user_id, 'review_reply', new.tool_id, ns, new.reply_by, jsonb_build_object('review_id', new.id));
  end if;
  return null;
end $$;

create trigger review_notify after insert or update of reply on public.reviews
  for each row execute function public.on_review_written();

create function public.on_submission_event() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  s public.submissions;
begin
  select * into s from public.submissions where id = new.submission_id;
  if new.action in ('opened', 'updated') then
    -- Ask the people who can clear what still blocks it.
    insert into public.notifications (user_id, type, submission_id, data)
    select distinct p.id, 'submission_pending', s.id, jsonb_build_object('title', s.title, 'pr', s.pr_number)
    from public.profiles p, jsonb_array_elements(s.flags) f
    where p.id is distinct from s.author_id
      and not public.self_cleared(s, f)
      and public.can_cover(p.id, f ->> 'namespace', f ->> 'needs')
      and (f ->> 'needs' = 'moderator' or not public.is_moderator(p.id) or public.is_maintainer(f ->> 'namespace', p.id));
  elsif s.author_id is not null and new.actor_id is distinct from s.author_id then
    -- Tell the author what happened to it.
    insert into public.notifications (user_id, type, submission_id, actor_id, data)
    values (s.author_id, 'submission_update', s.id, new.actor_id,
            jsonb_build_object('action', new.action, 'title', s.title, 'pr', s.pr_number));
  end if;
  return null;
end $$;

create trigger submission_event_notify after insert on public.submission_events
  for each row execute function public.on_submission_event();

-- RLS -----------------------------------------------------------------------

alter table public.tool_votes enable row level security;
alter table public.tool_stars enable row level security;
alter table public.watches enable row level security;
alter table public.reviews enable row level security;
alter table public.review_votes enable row level security;
alter table public.reports enable row level security;
alter table public.download_counts enable row level security;
alter table public.notifications enable row level security;

create policy "see own votes" on public.tool_votes for select using (user_id = auth.uid());
create policy "vote" on public.tool_votes for insert to authenticated with check (user_id = auth.uid());
create policy "change vote" on public.tool_votes for update using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "unvote" on public.tool_votes for delete using (user_id = auth.uid());

-- Stars are public: "starred by" lists and a profile's starred tools.
create policy "stars are public" on public.tool_stars for select using (true);
create policy "star" on public.tool_stars for insert to authenticated with check (user_id = auth.uid());
create policy "unstar" on public.tool_stars for delete using (user_id = auth.uid());

create policy "see own watches" on public.watches for select using (user_id = auth.uid());
create policy "watch" on public.watches for insert to authenticated with check (user_id = auth.uid());
create policy "unwatch" on public.watches for delete using (user_id = auth.uid());

create policy "reviews are public" on public.reviews for select
  using (not hidden or user_id = auth.uid() or public.is_moderator());
create policy "write a review" on public.reviews for insert to authenticated
  with check (user_id = auth.uid() and reply is null and not hidden
    and not public.is_maintainer((select namespace_id from public.tools where id = tool_id)));
create policy "edit, reply to or moderate a review" on public.reviews for update
  using (user_id = auth.uid() or public.is_moderator()
    or public.is_maintainer((select namespace_id from public.tools where id = tool_id)));
create policy "delete own review" on public.reviews for delete using (user_id = auth.uid() or public.is_moderator());

create policy "helpful votes are public" on public.review_votes for select using (true);
create policy "mark helpful" on public.review_votes for insert to authenticated
  with check (user_id = auth.uid() and not exists (select 1 from public.reviews r where r.id = review_id and r.user_id = auth.uid()));
create policy "unmark helpful" on public.review_votes for delete using (user_id = auth.uid());

create policy "see own reports" on public.reports for select using (reporter_id = auth.uid() or public.is_moderator());
create policy "report" on public.reports for insert to authenticated with check (reporter_id = auth.uid() and status = 'open');
create policy "moderators resolve reports" on public.reports for update using (public.is_moderator());

create policy "download counts are public" on public.download_counts for select using (true);

create policy "own notifications" on public.notifications for select using (user_id = auth.uid());
create policy "mark notifications read" on public.notifications for update using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "clear notifications" on public.notifications for delete using (user_id = auth.uid());

-- Read model for browse pages ------------------------------------------------

create view public.tool_cards with (security_invoker = true) as
select
  t.id, t.namespace_id, t.slug, t.name, t.kind, t.summary, t.tags, t.tier, t.status,
  t.upvotes, t.downvotes, t.upvotes - t.downvotes as score, t.stars, t.watchers,
  t.downloads + coalesce((select sum(external_downloads) from public.tool_versions v where v.tool_id = t.id), 0) as downloads,
  t.rating_count,
  case when t.rating_count > 0 then round(t.rating_sum::numeric / t.rating_count, 2) end as rating,
  t.created_at, t.updated_at, t.search,
  n.name as namespace_name, n.verified as namespace_verified,
  (select v.version from public.tool_versions v where v.tool_id = t.id and not v.yanked order by v.sort_key desc limit 1) as latest_version,
  coalesce((select array_agg(r.by_namespace_id order by r.since) from public.recommendations r where r.tool_id = t.id), '{}') as recommended_by
from public.tools t join public.namespaces n on n.id = t.namespace_id
where t.status <> 'removed';

-- Tag counts for the browse facets.
create view public.tag_counts with (security_invoker = true) as
select tag, count(*)::int as tools
from public.tools, unnest(tags) as tag
where status = 'published'
group by tag;
