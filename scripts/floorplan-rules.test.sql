-- Verifies the Floor Planning access rules in supabase/schema.sql against a REAL Postgres (run by scripts/test-access-rules.sh after the schema is applied).
\set ON_ERROR_STOP on
\set QUIET on
set client_min_messages = warning;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000fa01', 'fp@x'), ('00000000-0000-0000-0000-00000000fa02', 'design@x'), ('00000000-0000-0000-0000-00000000fa03', 'cm2@x'),
  ('00000000-0000-0000-0000-00000000fa04', 'admin2@x'), ('00000000-0000-0000-0000-00000000fa05', 'store1b@x'), ('00000000-0000-0000-0000-00000000fa06', 'store2b@x');
update profiles set role = 'floor_planner' where email = 'fp@x';
update profiles set role = 'store_design' where email = 'design@x';
update profiles set role = 'category_manager' where email = 'cm2@x';
update profiles set role = 'admin' where email = 'admin2@x';
update profiles set role = 'store_associate', store_id = 'fs1' where email = 'store1b@x';
update profiles set role = 'store_associate', store_id = 'fs2' where email = 'store2b@x';

-- rows made by the owner (no auth.uid(), like the service role)
insert into blueprints (id, store_id, name, data) values ('bp-1', 'fs1', 'Store 1 blueprint', '{}'), ('bp-2', 'fs2', 'Store 2 blueprint', '{}');
insert into floor_plans (id, store_id, name, status, event_date, blueprint_id, data, created_by) values
  ('fp-wip',    'fs1', 'Draft',            'wip',      null,                          'bp-1', '{"blocks":[]}', '00000000-0000-0000-0000-00000000fa01'),
  ('fp-soon',   'fs1', 'Approved, soon',   'approved', current_date + 10,             'bp-1', '{"blocks":[]}', '00000000-0000-0000-0000-00000000fa01'),
  ('fp-far',    'fs1', 'Approved, far',    'approved', current_date + 90,             'bp-1', '{"blocks":[]}', '00000000-0000-0000-0000-00000000fa01'),
  ('fp-other',  'fs2', 'Other store',      'approved', current_date + 10,             'bp-2', '{"blocks":[]}', '00000000-0000-0000-0000-00000000fa01'),
  ('fp-cmown',  'fs1', 'Made by the CM',   'wip',      null,                          null,   '{"blocks":[]}', '00000000-0000-0000-0000-00000000fa03'),
  ('fp-old',    'fs1', 'Historical',       'historical', current_date - 400,          null,   '{"blocks":[]}', '00000000-0000-0000-0000-00000000fa01');

insert into planograms (id, data) values ('fp-pg', '{"name":"Cereal 8ft","status":"live","storeIds":[],"sections":[]}');
insert into stores (id, data) values ('fs-x', '{"name":"Floor store","region":"East","tasks":[]}');

create or replace function t_count(q text) returns int language plpgsql as $$
declare n int; begin execute 'select count(*) from (' || q || ') s' into n; return n; end $$;
create or replace function t_expect(label text, q text, want int) returns void language plpgsql as $$
declare got int; begin got := t_count(q); if got <> want then raise exception 'FAIL %: expected % rows, got %', label, want, got; end if; end $$;
create or replace function t_denied(label text, stmt text) returns void language plpgsql as $$
begin
  begin execute stmt; exception when others then return; end;
  raise exception 'FAIL %: should have been refused', label;
end $$;
create or replace function t_zero(label text, stmt text) returns void language plpgsql as $$
declare n int; begin execute stmt; get diagnostics n = row_count; if n <> 0 then raise exception 'FAIL %: changed % rows, should be none', label, n; end if; end $$;
create or replace function t_ok(label text, stmt text) returns void language plpgsql as $$
begin
  begin execute stmt; exception when others then raise exception 'FAIL %: % (%)', label, stmt, sqlerrm; end;
end $$;
create or replace function t_status(label text, id_ text, want text) returns void language plpgsql as $$
declare got text; begin select status into got from floor_plans where id = id_; if got is distinct from want then raise exception 'FAIL %: status is %, wanted %', label, got, want; end if; end $$;
grant execute on all functions in schema public to authenticated;
create or replace function t_as(uid text) returns void language plpgsql as $$ begin perform set_config('request.jwt.claim.sub', uid, false); end $$;

-- ====================== store user (store fs1) ======================
set role authenticated;
select t_as('00000000-0000-0000-0000-00000000fa05');
select t_expect('store sees only its own plan inside the Pending window', 'select 1 from floor_plans', 1);
select t_expect('store sees the blueprint of a plan it can see', 'select 1 from blueprints', 1);
select t_denied('store cannot create a plan', $$insert into floor_plans (id, store_id, name, data) values ('x1', 'fs1', 'x', '{}')$$);
select t_denied('store cannot write a blueprint', $$insert into blueprints (id, name, data) values ('x1', 'x', '{}')$$);
select t_zero('store cannot change a plan', $$update floor_plans set name = 'hacked' where id = 'fp-soon'$$);

-- ====================== a longer Pending window shows more ======================
reset role; insert into app_settings (key, value) values ('settings:floorplan', '{"pendingLeadDays": 120}');
set role authenticated; select t_as('00000000-0000-0000-0000-00000000fa05');
select t_expect('store sees plans inside a longer window', 'select 1 from floor_plans', 2);
reset role; delete from app_settings where key = 'settings:floorplan'; set role authenticated;

-- ====================== second store ======================
select t_as('00000000-0000-0000-0000-00000000fa06');
select t_expect('other store sees only its plan', 'select 1 from floor_plans', 1);

-- ====================== store design team ======================
select t_as('00000000-0000-0000-0000-00000000fa02');
select t_expect('design team reads stores', $$select 1 from stores where id = 'fs-x'$$, 1);
select t_expect('design team does not read the planogram library', $$select 1 from planograms where id = 'fp-pg'$$, 0);
select t_expect('design team reads all plans', 'select 1 from floor_plans', 6);
select t_expect('design team reads blueprints', 'select 1 from blueprints', 2);
select t_ok('design team uploads a blueprint', $$insert into blueprints (id, store_id, name, data) values ('bp-new', 'fs3', 'New', '{}')$$);
select t_zero('design team cannot edit a plan', $$update floor_plans set name = 'x' where id = 'fp-wip'$$);
select t_denied('design team cannot create a plan', $$insert into floor_plans (id, name, data) values ('x2', 'x', '{}')$$);
select t_zero('design team cannot delete a blueprint', $$delete from blueprints where id = 'bp-new'$$);

-- ====================== Floor Planner ======================
select t_as('00000000-0000-0000-0000-00000000fa01');
select t_expect('planner reads the planogram library', $$select 1 from planograms where id = 'fp-pg'$$, 1);
select t_expect('planner reads stores', $$select 1 from stores where id = 'fs-x'$$, 1);
select t_denied('planner cannot write a planogram', $$insert into planograms (id, data) values ('fp-pg2', '{}')$$);
select t_ok('planner creates a plan', $$insert into floor_plans (id, store_id, name, data) values ('fp-new', 'fs1', 'New', '{"blocks":[]}')$$);
select t_denied('a new plan cannot start Approved', $$insert into floor_plans (id, store_id, name, status, data) values ('fp-new2', 'fs1', 'New', 'approved', '{}')$$);
select t_ok('planner edits a draft', $$update floor_plans set data = '{"blocks":[1]}' where id = 'fp-new'$$);
select t_denied('planner cannot approve', $$update floor_plans set status = 'approved' where id = 'fp-new'$$);
select t_ok('planner imports a blueprint', $$insert into blueprints (id, store_id, name, data) values ('bp-fp', 'fs1', 'x', '{}')$$);
select t_ok('planner deletes a draft', $$delete from floor_plans where id = 'fp-new'$$);
select t_zero('planner cannot delete an approved plan', $$delete from floor_plans where id = 'fp-soon'$$);
-- editing an approved plan sends it back to WIP
reset role; update floor_plans set status = 'approved', approved_by = '00000000-0000-0000-0000-00000000fa03' where id = 'fp-far'; set role authenticated; select t_as('00000000-0000-0000-0000-00000000fa01');
select t_ok('planner edits an approved plan', $$update floor_plans set data = '{"blocks":[2]}' where id = 'fp-far'$$);
select t_status('editing an approved plan returns it to WIP', 'fp-far', 'wip');

-- ====================== Category Manager ======================
select t_as('00000000-0000-0000-0000-00000000fa03');
select t_expect('category manager reads all plans', 'select 1 from floor_plans', 6);
select t_denied('category manager cannot change content', $$update floor_plans set data = '{"blocks":[3]}' where id = 'fp-wip'$$);
select t_denied('category manager cannot rename', $$update floor_plans set name = 'x' where id = 'fp-wip'$$);
select t_denied('category manager cannot create', $$insert into floor_plans (id, name, data) values ('x3', 'x', '{}')$$);
select t_ok('category manager approves', $$update floor_plans set status = 'approved' where id = 'fp-wip'$$);
select t_status('approved', 'fp-wip', 'approved');
select t_ok('category manager returns a plan', $$update floor_plans set status = 'wip' where id = 'fp-wip'$$);
select t_denied('category manager cannot approve a plan they created', $$update floor_plans set status = 'approved' where id = 'fp-cmown'$$);
select t_denied('category manager cannot write a blueprint', $$insert into blueprints (id, name, data) values ('x4', 'x', '{}')$$);

-- ====================== adjacency rules setting ======================
select t_as('00000000-0000-0000-0000-00000000fa01');
select t_ok('floor planner saves the adjacency rules', $$insert into app_settings (key, value) values ('settings:floorplan-adjacency', '{"rules":[]}')$$);
select t_ok('floor planner changes them', $$update app_settings set value = '{"rules":[1]}' where key = 'settings:floorplan-adjacency'$$);
select t_ok('floor planner saves the fixture library', $$insert into app_settings (key, value) values ('settings:floorplan-fixtures', '{"fixtures":[]}')$$);
select t_ok('floor planner changes the fixture library', $$update app_settings set value = '{"fixtures":[1]}' where key = 'settings:floorplan-fixtures'$$);
select t_denied('floor planner cannot write another setting', $$insert into app_settings (key, value) values ('settings:other', '{}')$$);
select t_zero('floor planner cannot change the floor plan settings', $$update app_settings set value = '{"pendingLeadDays": 1}' where key = 'settings:floorplan'$$);
select t_as('00000000-0000-0000-0000-00000000fa02');
select t_zero('store design team cannot write the rules', $$update app_settings set value = '{}' where key = 'settings:floorplan-adjacency'$$);
select t_zero('store design team cannot change the fixture library', $$update app_settings set value = '{}' where key = 'settings:floorplan-fixtures'$$);
select t_as('00000000-0000-0000-0000-00000000fa05');
select t_zero('a store user cannot change the fixture library', $$update app_settings set value = '{}' where key = 'settings:floorplan-fixtures'$$);
select t_expect('a store user can read them', $$select 1 from app_settings where key = 'settings:floorplan-adjacency'$$, 1);
select t_zero('a store user cannot change them', $$update app_settings set value = '{}' where key = 'settings:floorplan-adjacency'$$);
select t_as('00000000-0000-0000-0000-00000000fa03');
select t_ok('category manager can write them', $$update app_settings set value = '{"rules":[2]}' where key = 'settings:floorplan-adjacency'$$);

-- ====================== Admin ======================
select t_as('00000000-0000-0000-0000-00000000fa04');
select t_ok('admin creates a plan', $$insert into floor_plans (id, store_id, name, data) values ('fp-admin', 'fs1', 'Admin plan', '{}')$$);
select t_ok('admin may approve a plan they created (small teams)', $$update floor_plans set status = 'approved' where id = 'fp-admin'$$);
select t_status('admin approval', 'fp-admin', 'approved');
reset role;
select 'floorplan rules ok';
