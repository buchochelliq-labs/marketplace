-- End-to-end checks of the review rules, RLS and counters, as real roles.
-- Run by scripts/test-db.sh against a fresh database.
\set QUIET on
\set ON_ERROR_STOP on
\o /dev/null

create function pg_temp.uid(name text) returns uuid language sql security definer as $$
  select id from auth.users where email = name || '@test'
$$;
-- Act as a signed-in user, or as the app server.
create function pg_temp.as_user(name text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', pg_temp.uid(name)::text, false);
  perform set_config('role', 'authenticated', false);
end $$;
create function pg_temp.as_server() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', '', false);
  perform set_config('role', 'service_role', false);
end $$;
-- Asserts that `stmt` fails with a message containing `expect`.
create function pg_temp.fails(stmt text, expect text) returns void language plpgsql as $$
begin
  execute stmt;
  raise exception 'expected failure (%), but it succeeded: %', expect, stmt;
exception when others then
  if sqlerrm like 'expected failure%' then raise; end if;
  if position(expect in sqlerrm) = 0 then raise exception 'expected "%", got "%" from %', expect, sqlerrm, stmt; end if;
end $$;
create function pg_temp.ok(cond boolean, what text) returns void language plpgsql as $$
begin
  if not coalesce(cond, false) then raise exception 'FAILED: %', what; end if;
end $$;
create function pg_temp.notified(who text, kind text) returns boolean language sql security definer as $$
  select exists (select 1 from public.notifications where user_id = pg_temp.uid(who) and type = kind)
$$;
create function pg_temp.status(n int) returns text language sql security definer as $$
  select status::text from public.submissions where pr_number = n
$$;
create function pg_temp.sid(n int) returns uuid language sql security definer as $$
  select id from public.submissions where pr_number = n
$$;
-- A submission as the webhook handler records it.
create function pg_temp.pr(n int, author text, src public.submission_source, flags jsonb, issues jsonb default '[]')
returns void language plpgsql security definer as $$
begin
  insert into public.submissions (pr_number, pr_url, head_sha, title, source, author_login, author_id, flags, issues, namespaces)
  values (n, 'https://github.com/x/catalog/pull/' || n, repeat('a', 40), 'PR ' || n, src, author, pg_temp.uid(author), flags, issues,
          array(select distinct f ->> 'namespace' from jsonb_array_elements(flags) f));
  perform public.record_pr_event(pg_temp.sid(n), 'opened', repeat('a', 40), author);
end $$;
grant execute on all functions in schema pg_temp to authenticated, service_role;

insert into auth.users (email, raw_user_meta_data) values
  ('alice@test', '{"user_name": "alice"}'),
  ('bob@test', '{"user_name": "bob"}'),
  ('carol@test', '{"user_name": "Carol"}'),
  ('mod@test', '{"user_name": "mod"}'),
  -- Not a GitHub sign-in: a name but no GitHub login.
  ('eve@test', '{"preferred_username": "alice"}');
update public.profiles set hub_role = 'moderator' where username = 'mod';
select pg_temp.ok((select username from public.profiles where id = pg_temp.uid('eve')) = 'alice-1', 'usernames are made unique');
select pg_temp.ok((select github_login from public.profiles where id = pg_temp.uid('carol')) = 'carol', 'GitHub login recorded');

-- The indexer writes the catalog index (as the table owner here).
insert into public.namespaces (id, kind, name, verified, review_policy) values ('labs', 'organization', 'Labs', true, 'maintainers');
insert into public.namespaces (id, kind, name, parent_id, review_policy) values ('proj', 'project', 'Proj', 'labs', 'maintainers');
insert into public.namespaces (id, kind, name, review_policy) values ('strict', 'publisher', 'Strict', 'review');
insert into public.namespace_people values ('labs', 'alice', 'owner'), ('proj', 'carol', 'maintainer'), ('strict', 'carol', 'owner');
insert into public.tools (namespace_id, slug, name, kind, summary) values ('proj', 'widget', 'Widget', 'plugin', 'Does widget things');
insert into public.tool_versions (tool_id, version, tag, commit_sha, sort_key, data)
select id, v, 'v' || v, repeat(k::text, 40), k, '{}' from public.tools, (values ('1.0.0', 1), ('1.1.0', 2)) as x(v, k);

select pg_temp.as_user('alice');
select pg_temp.ok(public.is_maintainer('proj') and public.is_owner('proj'), 'an organization owner maintains its projects');
select pg_temp.as_user('carol');
select pg_temp.ok(public.is_maintainer('proj') and not public.is_owner('proj'), 'a project maintainer is not its owner');

-- Nobody but the indexer writes the index, or fakes review state.
select pg_temp.as_user('bob');
select pg_temp.fails($$insert into public.tools (namespace_id, slug, name, kind, summary) values ('proj', 'x', 'x', 'x', 'x')$$, 'row-level security');
select pg_temp.fails($$insert into public.namespaces (id, name) values ('mine', 'Mine')$$, 'row-level security');
select pg_temp.fails($$insert into public.submissions (pr_number, pr_url, head_sha, title, source, author_login) values (99, 'u', repeat('a', 40), 't', 'web', 'bob')$$, 'row-level security');
select pg_temp.fails($$select public.record_pr_event(gen_random_uuid(), 'merged', repeat('a', 40))$$, 'permission denied');
select pg_temp.fails($$update public.profiles set github_login = 'alice' where id = auth.uid()$$, 'row-level security');
update public.namespaces set name = 'pwned';
reset role;
select pg_temp.ok((select name from public.namespaces where id = 'labs') = 'Labs', 'the index is read-only to users');

select pg_temp.as_user('bob');
insert into public.watches (namespace_id) values ('proj');

-- 1. An outsider's change needs a maintainer who is not the author, on the current head.
select pg_temp.as_server();
select pg_temp.pr(1, 'bob', 'web', '[{"code": "listing-change", "namespace": "proj", "needs": "maintainer", "message": "widget changes"}]');
select pg_temp.ok(pg_temp.status(1) = 'open', 'outsider change waits');
select pg_temp.ok(pg_temp.notified('carol', 'submission_pending') and pg_temp.notified('alice', 'submission_pending'), 'maintainers asked to review');
select pg_temp.ok(not pg_temp.notified('mod', 'submission_pending'), 'moderators are not asked about maintainer-level changes');
select pg_temp.as_user('bob');
select pg_temp.fails($$select public.review_submission(pg_temp.sid(1), 'approve')$$, 'your own submission');
select pg_temp.as_user('eve');
select pg_temp.fails($$select public.review_submission(pg_temp.sid(1), 'approve')$$, 'not one of the people');
select pg_temp.as_user('carol');
select public.review_submission(pg_temp.sid(1), 'request_changes', 'Add a changelog');
select pg_temp.ok(pg_temp.status(1) = 'changes_requested', 'changes requested');
select pg_temp.ok(pg_temp.notified('bob', 'submission_update'), 'author told of the review');
-- Bob pushes a fix: review starts again on the new head.
select pg_temp.as_server();
select public.record_pr_event(pg_temp.sid(1), 'updated', repeat('b', 40), 'bob');
select pg_temp.ok(pg_temp.status(1) = 'open', 'new commits re-open review');
select pg_temp.as_user('alice');
select public.review_submission(pg_temp.sid(1), 'approve', 'Thanks!');
select pg_temp.ok(pg_temp.status(1) = 'approved', 'a maintainer approved the current head');
select pg_temp.ok(cardinality(public.review_blockers(pg_temp.sid(1))) = 0, 'nothing blocks it');
-- ...and another push needs approving again.
select pg_temp.as_server();
select public.record_pr_event(pg_temp.sid(1), 'updated', repeat('c', 40), 'bob');
select pg_temp.ok(pg_temp.status(1) = 'open' and not public.review_satisfied(pg_temp.sid(1)), 'an approval is for the commit it was given on');
select pg_temp.as_user('carol');
select public.review_submission(pg_temp.sid(1), 'approve');
select pg_temp.as_server();
select public.record_pr_event(pg_temp.sid(1), 'merged', repeat('d', 40));
select pg_temp.ok(pg_temp.status(1) = 'merged', 'merged');

-- 2. A trusted namespace's maintainer self-publishes an unflagged change.
select pg_temp.pr(2, 'carol', 'web', '[{"code": "listing-change", "namespace": "proj", "needs": "maintainer", "message": "m"}]');
select pg_temp.ok(pg_temp.status(2) = 'approved', 'maintainer change passes on its own under review_policy maintainers');
-- ...but not where every change needs a second person.
select pg_temp.pr(3, 'carol', 'web', '[{"code": "listing-change", "namespace": "strict", "needs": "maintainer", "message": "m"}]');
select pg_temp.ok(pg_temp.status(3) = 'open', 'review_policy review needs another person');

-- 3. A tier raise needs a moderator, whoever asks.
select pg_temp.pr(4, 'alice', 'web', '[{"code": "listing-change", "namespace": "proj", "needs": "maintainer", "message": "m"},
  {"code": "tier-raise", "namespace": "proj", "needs": "moderator", "message": "widget: community -> reviewed"}]');
select pg_temp.ok(pg_temp.status(4) = 'open', 'tier raise waits');
select pg_temp.ok(pg_temp.notified('mod', 'submission_pending'), 'moderator asked');
select pg_temp.as_user('carol');
select public.review_submission(pg_temp.sid(4), 'approve');
select pg_temp.ok(pg_temp.status(4) = 'open', 'a maintainer alone cannot clear a tier raise');
select pg_temp.ok(public.review_blockers(pg_temp.sid(4))::text like '%needs a moderator%', 'blocker names the moderator');
select pg_temp.as_user('mod');
select public.review_submission(pg_temp.sid(4), 'approve');
select pg_temp.ok(pg_temp.status(4) = 'approved', 'moderator cleared it');

-- 4. New versions from the release sync.
select pg_temp.as_server();
select pg_temp.pr(5, 'hub-release-sync', 'release-sync', '[{"code": "versions-added", "namespace": "proj", "needs": "maintainer", "message": "widget: 1.2.0"}]');
select pg_temp.ok(pg_temp.status(5) = 'approved', 'release sync versions pass in a trusted namespace');
select pg_temp.pr(6, 'hub-release-sync', 'release-sync', '[{"code": "versions-added", "namespace": "strict", "needs": "maintainer", "message": "x: 1.0.0"}]');
select pg_temp.ok(pg_temp.status(6) = 'open', '...and wait for a maintainer elsewhere');

-- 5. Nothing with errors passes.
select pg_temp.pr(7, 'carol', 'web', '[{"code": "listing-change", "namespace": "proj", "needs": "maintainer", "message": "m"}]',
  '[{"level": "error", "where": "vet", "message": "SHA-256 mismatch"}]');
select pg_temp.ok(pg_temp.status(7) = 'open', 'errors block self-publish');
select pg_temp.as_user('alice');
select pg_temp.fails($$select public.review_submission(pg_temp.sid(7), 'approve')$$, 'fix the errors');

-- 6. Community signals and their counters.
select pg_temp.as_user('bob');
insert into public.tool_votes (tool_id, value) select id, 1 from public.tools where slug = 'widget';
insert into public.tool_stars (tool_id) select id from public.tools where slug = 'widget';
insert into public.watches (tool_id) select id from public.tools where slug = 'widget';
insert into public.reviews (tool_id, rating, title, body) select id, 4, 'Good', 'Works well' from public.tools where slug = 'widget';
select pg_temp.as_user('eve');
insert into public.tool_votes (tool_id, value) select id, -1 from public.tools where slug = 'widget';
insert into public.review_votes (review_id) select id from public.reviews;
update public.reviews set helpful = 100; -- not hers: RLS matches no rows
update public.reviews set reply = 'hi'; -- not a maintainer: no rows
select pg_temp.as_user('carol');
select pg_temp.fails($$insert into public.reviews (tool_id, rating) select id, 5 from public.tools where slug = 'widget'$$, 'row-level security');
update public.reviews set reply = 'Thanks for the review!';
select pg_temp.as_user('bob');
update public.reviews set helpful = 100;
select pg_temp.fails($$update public.reviews set reply = 'self-reply'$$, 'only the tool''s maintainers can reply');
reset role;
select pg_temp.ok((select (upvotes, downvotes, stars, watchers, rating_count, rating_sum) = (1, 1, 1, 1, 1, 4) from public.tools where slug = 'widget'), 'counters kept');
select pg_temp.ok((select helpful from public.reviews) = 1, 'helpful is counted, not set');
select pg_temp.ok((select reply from public.reviews) = 'Thanks for the review!', 'only the maintainer replied');
select pg_temp.ok(pg_temp.notified('carol', 'new_review'), 'maintainer told of the review');
select pg_temp.ok(pg_temp.notified('bob', 'review_reply'), 'reviewer told of the reply');

-- New versions reach watchers (the indexer inserting a version).
select pg_temp.as_server();
insert into public.tool_versions (tool_id, version, sort_key, data) select id, '1.2.0', 3, '{}' from public.tools where slug = 'widget';
select pg_temp.ok(pg_temp.notified('bob', 'new_version'), 'watcher told of the new version');

select pg_temp.as_server();
select public.record_download((select id from public.tool_versions where version = '1.1.0'));
select public.record_download((select id from public.tool_versions where version = '1.1.0'));
reset role;
select pg_temp.ok((select downloads from public.tools where slug = 'widget') = 2, 'downloads counted');
select pg_temp.as_user('bob');
select pg_temp.fails($$select public.record_download((select id from public.tool_versions limit 1))$$, 'permission denied');
select pg_temp.ok((select score from public.tool_cards where slug = 'widget') = 0 and (select latest_version from public.tool_cards where slug = 'widget') = '1.2.0', 'tool_cards view');
select pg_temp.ok((select count(*) from public.notifications) = (select count(*) from public.notifications where user_id = auth.uid()), 'only own notifications visible');

reset role;
insert into public.recommendations (tool_id, by_namespace_id, note) select id, 'labs', 'Our pick' from public.tools where slug = 'widget';
select pg_temp.ok((select recommended_by from public.tool_cards where slug = 'widget') = array['labs'], 'recommended by labs');

\o
\echo review_flow: all checks passed
