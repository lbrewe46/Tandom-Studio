-- Deactivate users: run once in the Supabase SQL Editor (safe to run again).

alter table profiles add column if not exists deactivated_at timestamptz;

create or replace function current_user_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select role from profiles where id = auth.uid() and deactivated_at is null
$$;

create or replace function is_store_scoped_user()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select role in ('store_associate', 'regional_manager') from profiles where id = auth.uid() and deactivated_at is null), false)
$$;

create or replace function current_user_store_ids()
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  select case p.role
    when 'store_associate' then case when p.store_id is null then '{}'::text[] else array[p.store_id] end
    when 'regional_manager' then coalesce((select array_agg(s.id) from stores s where s.data->>'region' = any(p.regions)), '{}'::text[])
    else null
  end
  from profiles p where p.id = auth.uid() and p.deactivated_at is null
$$;

create or replace function prevent_unauthorized_role_change()
returns trigger as $$
begin
  if auth.uid() is null then return new; end if;
  if (new.role is distinct from old.role or new.store_id is distinct from old.store_id or new.regions is distinct from old.regions or new.deactivated_at is distinct from old.deactivated_at)
     and coalesce(current_user_role(), '') <> 'admin' then
    raise exception 'Only an Admin can change a user''s role, store or regions';
  end if;
  return new;
end;
$$ language plpgsql security definer set search_path = public;
