-- ============================================================================
-- Hangool ERP · 1200 · Marketing portal: leads, website content, real estate listings, public lead form.
-- Safe to re-run.
--   * Marketing: full access to leads (crm), website content and listings (marketing). No money: the
--     real_estate area (rent / sale agreements, rent payments) is taken away and contracts are closed to it.
--   * General manager: writes marketing and CRM again (0800 made them read-only). Owner: everything.
--   * Finance keeps clients (for invoices) but no longer reads leads or follow-ups.
--   * Website content: web_projects, web_gallery, web_videos, web_news with a "published" switch.
--   * Public (anon, the website): read-only views pub_projects, pub_gallery, pub_videos, pub_news, pub_listings
--     with published rows and safe columns only. No access to any table.
--   * Public lead form: submit_public_lead(), callable only by the public-lead Edge Function (service_role),
--     with a per-visitor and a daily rate limit. Photos go to the public "website" bucket.
-- ============================================================================

select public._ensure_enum('lead_source', array['whatsapp','website','walk_in','referral','facebook','phone','other','tiktok']);
-- New enum values can only be used once committed.
commit;

-- ---------------------------------------------------------------- permissions
insert into public.role_permissions (role_code, area, can_write, scope)
select r, a, w, s::public.perm_scope from (values
  ('marketing','marketing',true,'all'),('marketing','crm',true,'all'),
  ('general_manager','marketing',true,'all'),('general_manager','crm',true,'all')
) v(r, a, w, s)
on conflict (role_code, area) do update set can_write = excluded.can_write, scope = excluded.scope;

delete from public.role_permissions where role_code = 'marketing' and area = 'real_estate';

-- Leads and follow-ups: people who work leads (CRM writers: marketing, real estate officer, general manager,
-- owner) and whoever a lead is assigned to. Finance's read-only CRM access (for clients) no longer shows leads.
select public._policy('leads','leads_select','select','public.can(''crm'', true) or assigned_to = auth.uid()');
select public._policy('follow_ups','follow_ups_select','select','public.can(''crm'', true) or assigned_to = auth.uid()');

-- Contracts carry contract values (money): Finance, management and the client only.
select public._policy('contracts','contracts_select','select',
  'public.can_project(''finance'', project_id) or public.is_management() or public.is_project_client(project_id)');
select public._policy('contracts','contracts_insert','insert', null, 'public.can_all(''finance'', true) or public.is_management()');
select public._policy('contracts','contracts_update','update',
  'public.can_all(''finance'', true) or public.is_management()', 'public.can_all(''finance'', true) or public.is_management()');

-- ---------------------------------------------------------------- leads and listings
alter table public.leads add column if not exists notes text;

alter table public.properties add column if not exists bedrooms  int check (bedrooms is null or bedrooms between 0 and 100);
alter table public.properties add column if not exists bathrooms int check (bathrooms is null or bathrooms between 0 and 100);
alter table public.properties add column if not exists size_sqm  numeric(10,2) check (size_sqm is null or size_sqm >= 0);
alter table public.properties add column if not exists published boolean not null default false;
create index if not exists leads_property_idx on public.leads (property_id);
create index if not exists leads_source_idx on public.leads (source);

-- Marketing manages listings (properties and their units) next to the real estate officer.
do $$
declare t text;
begin
  foreach t in array array['properties','property_units'] loop
    perform public._policy(t, t||'_select','select','public.can(''real_estate'') or public.can(''marketing'') or public.can(''crm'')');
    perform public._policy(t, t||'_write','all',
      'public.can_all(''real_estate'', true) or public.can_all(''marketing'', true)',
      'public.can_all(''real_estate'', true) or public.can_all(''marketing'', true)');
  end loop;
end $$;

-- ---------------------------------------------------------------- website content
create table if not exists public.web_projects (
  id           uuid primary key default gen_random_uuid(),
  title        text not null check (length(title) between 1 and 160),
  slug         text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  location     text,
  category     text,                       -- villa, apartments, commercial, school ...
  summary      text,
  body         text,
  cover_url    text,
  year         int check (year is null or year between 1990 and 2100),
  sort_order   int not null default 0,
  published    boolean not null default false,
  published_at timestamptz,
  created_by   uuid references public.profiles(id) default auth.uid(),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create table if not exists public.web_gallery (
  id             uuid primary key default gen_random_uuid(),
  web_project_id uuid references public.web_projects(id) on delete set null,
  title          text,
  photo_url      text not null,
  sort_order     int not null default 0,
  published      boolean not null default false,
  created_by     uuid references public.profiles(id) default auth.uid(),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create table if not exists public.web_videos (
  id          uuid primary key default gen_random_uuid(),
  title       text not null check (length(title) between 1 and 160),
  youtube_url text not null check (youtube_url ~* '^https://(www\.|m\.)?(youtube\.com/(watch\?v=|shorts/|embed/)|youtu\.be/)[A-Za-z0-9_-]{11}'),
  description text,
  sort_order  int not null default 0,
  published   boolean not null default false,
  created_by  uuid references public.profiles(id) default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists public.web_news (
  id           uuid primary key default gen_random_uuid(),
  title        text not null check (length(title) between 1 and 200),
  slug         text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  summary      text,
  body         text,
  cover_url    text,
  published    boolean not null default false,
  published_at timestamptz,
  created_by   uuid references public.profiles(id) default auth.uid(),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- First time a row is published, stamp the date (kept if it is hidden and shown again).
create or replace function public.stamp_published_at()
returns trigger language plpgsql as $$
begin
  if new.published and new.published_at is null then new.published_at := now(); end if;
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['web_projects','web_gallery','web_videos','web_news'] loop
    execute format('alter table public.%I enable row level security', t);
    perform public._std_triggers(t);
    perform public._policy(t, t||'_select', 'select', 'public.can(''marketing'')');
    perform public._policy(t, t||'_insert', 'insert', null, 'public.can_all(''marketing'', true)');
    perform public._policy(t, t||'_update', 'update', 'public.can_all(''marketing'', true)', 'public.can_all(''marketing'', true)');
    perform public._policy(t, t||'_delete', 'delete', 'public.can_all(''marketing'', true)');
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
  end loop;
  foreach t in array array['web_projects','web_news'] loop
    execute format('drop trigger if exists stamp_published_at on public.%I', t);
    execute format('create trigger stamp_published_at before insert or update on public.%I
                    for each row execute function public.stamp_published_at()', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- public read-only views (the website)
-- Owner-run (definer) views: published rows and safe columns only. The website reads these with the
-- anon key; it has no access to any table.
create or replace view public.pub_projects as
select id, slug, title, location, category, summary, body, cover_url, year, sort_order, published_at
from public.web_projects where published;

create or replace view public.pub_gallery as
select g.id, g.title, g.photo_url, g.sort_order, g.created_at,
       case when p.published then p.slug end as project_slug
from public.web_gallery g left join public.web_projects p on p.id = g.web_project_id
where g.published;

create or replace view public.pub_videos as
select id, title, description, youtube_url,
       substring(youtube_url from '(?:v=|youtu\.be/|shorts/|embed/)([A-Za-z0-9_-]{11})') as youtube_id,
       sort_order, created_at
from public.web_videos where published;

create or replace view public.pub_news as
select id, slug, title, summary, body, cover_url, published_at
from public.web_news where published;

create or replace view public.pub_listings as
select id, title, property_type, listing_type, location, description, price, rent_amount,
       bedrooms, bathrooms, size_sqm, photo_urls, status, updated_at
from public.properties
where published and status in ('available','reserved','sold');

revoke all on public.pub_projects, public.pub_gallery, public.pub_videos, public.pub_news, public.pub_listings from public, anon, authenticated;
grant select on public.pub_projects, public.pub_gallery, public.pub_videos, public.pub_news, public.pub_listings to anon, authenticated;

-- ---------------------------------------------------------------- public lead form
-- One row per accepted submission (hashed visitor address, no personal data) for rate limiting.
create table if not exists public.public_lead_log (
  id         bigint generated always as identity primary key,
  ip_hash    text not null,
  lead_id    uuid references public.leads(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists public_lead_log_ip_idx on public.public_lead_log (ip_hash, created_at desc);
alter table public.public_lead_log enable row level security;
revoke all on public.public_lead_log from anon, authenticated;
-- No policies: only submit_public_lead (definer) reads and writes it.

-- Called only by the public-lead Edge Function (service_role). Validates, rate-limits
-- (3 per visitor per 10 minutes, 10 per visitor per day, 300 a day overall) and saves the lead.
create or replace function public.submit_public_lead(
  p_name text, p_phone text, p_email text, p_message text, p_interest text, p_source text,
  p_listing uuid, p_ip_hash text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_phone text := nullif(btrim(coalesce(p_phone, '')), '');
  v_email text := nullif(lower(btrim(coalesce(p_email, ''))), '');
  v_source public.lead_source := 'website';
  v_interest public.lead_interest := 'other';
  v_listing uuid;
begin
  if coalesce(length(p_ip_hash), 0) < 16 then raise exception 'Missing visitor key'; end if;
  if v_name is null or length(v_name) > 120 then raise exception 'Please give your name'; end if;
  if v_phone is null and v_email is null then raise exception 'Please give a phone number or an email'; end if;
  if v_phone is not null and v_phone !~ '^[+0-9 ()-]{6,25}$' then raise exception 'Phone number is not valid'; end if;
  if v_email is not null and (length(v_email) > 160 or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') then raise exception 'Email is not valid'; end if;
  if length(coalesce(p_message, '')) > 2000 then raise exception 'Message is too long'; end if;

  if (select count(*) from public.public_lead_log where ip_hash = p_ip_hash and created_at > now() - interval '10 minutes') >= 3
     or (select count(*) from public.public_lead_log where ip_hash = p_ip_hash and created_at > now() - interval '1 day') >= 10
     or (select count(*) from public.public_lead_log where created_at > now() - interval '1 day') >= 300 then
    raise exception 'rate_limited';
  end if;

  if p_source in ('website','facebook','tiktok','whatsapp') then v_source := p_source::public.lead_source; end if;
  if p_interest in ('construction','property_buy','property_rent','other') then v_interest := p_interest::public.lead_interest; end if;
  -- Only a published listing can be linked.
  select id into v_listing from public.properties where id = p_listing and published;
  if v_listing is not null and p_interest is null then v_interest := 'property_buy'; end if;

  insert into public.leads (name, phone, email, source, status, interest, message, property_id)
  values (v_name, v_phone, v_email, v_source, 'new', v_interest, nullif(btrim(coalesce(p_message, '')), ''), v_listing)
  returning id into v_id;
  insert into public.public_lead_log (ip_hash, lead_id) values (p_ip_hash, v_id);
  delete from public.public_lead_log where created_at < now() - interval '30 days';

  perform public.notify_role(r, 'New website lead: ' || v_name, coalesce(left(p_message, 140), v_phone, v_email),
                             '/marketing/leads', 'info', 'leads', v_id)
  from unnest(array['marketing','general_manager']) r;
  return v_id;
end $$;
revoke all on function public.submit_public_lead(text, text, text, text, text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.submit_public_lead(text, text, text, text, text, text, uuid, text) to service_role;

-- ---------------------------------------------------------------- lead -> client
-- A signed (won) lead becomes a client record (once). The owner then creates the client's login in
-- Staff & roles by linking this client, as for any other client.
create or replace function public.convert_lead_to_client(p_lead uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare l public.leads; v_client uuid;
begin
  if public.can('crm', true) is not true then raise exception 'You cannot convert leads'; end if;
  select * into l from public.leads where id = p_lead for update;
  if l.id is null then raise exception 'Lead not found'; end if;
  if l.status <> 'signed' then raise exception 'Only a signed (won) lead can become a client'; end if;
  select id into v_client from public.clients where lead_id = l.id;
  if v_client is not null then return v_client; end if;
  insert into public.clients (lead_id, name, phone, email, notes)
  values (l.id, l.name, l.phone, l.email, nullif(concat_ws(E'\n', l.message, l.notes), ''))
  returning id into v_client;
  perform public.notify_role(r, 'New client from a lead: ' || l.name, 'Create the client''s login in Staff & roles.',
                             '/owner/staff', 'info', 'clients', v_client, auth.uid())
  from unnest(array['owner','general_manager']) r;
  return v_client;
end $$;
revoke all on function public.convert_lead_to_client(uuid) from public, anon;
grant execute on function public.convert_lead_to_client(uuid) to authenticated;

-- ---------------------------------------------------------------- website photos (public bucket)
-- Anyone can open a file by its address (the website shows them); only marketing, the general manager and
-- the owner upload or delete. There is no public listing of the bucket (no select policy for anon).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('website', 'website', true, 10485760, array['image/jpeg','image/png','image/webp','image/gif'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

select public._storage_policy('erp_website_read', 'select', $p$bucket_id = 'website' and public.can('marketing')$p$, null);
select public._storage_policy('erp_website_insert', 'insert', null, $p$bucket_id = 'website' and public.can_all('marketing', true)$p$);
select public._storage_policy('erp_website_update', 'update',
  $p$bucket_id = 'website' and public.can_all('marketing', true)$p$, $p$bucket_id = 'website' and public.can_all('marketing', true)$p$);
select public._storage_policy('erp_website_delete', 'delete', $p$bucket_id = 'website' and public.can_all('marketing', true)$p$, null);
