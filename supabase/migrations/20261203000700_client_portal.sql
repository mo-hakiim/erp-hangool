-- ============================================================================
-- Hangool ERP · 0700 · Client portal. Safe to re-run.
--   * project_photos: site photos staff upload; clients see the shared ones of their own projects
--   * complaints become "client requests": kind + staff reply; clients may only create open,
--     unanswered requests; owner + general manager are notified of new requests
--   * receipts.document_id: the uploaded receipt file (a document shared with the client)
--   * profiles.must_change_password: set when staff create an account with a temporary password
-- ============================================================================

-- ---------------------------------------------------------------- site photos
create table if not exists public.project_photos (
  id                uuid primary key default gen_random_uuid(),
  project_id        uuid not null references public.projects(id) on delete cascade,
  storage_path      text not null unique,          -- path in the 'project-photos' bucket: <project_id>/<file>
  caption           text,
  taken_at          date not null default current_date,
  visible_to_client boolean not null default true,
  uploaded_by       uuid not null references public.profiles(id),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  check (split_part(storage_path, '/', 1) = project_id::text)
);
create index if not exists project_photos_project_idx on public.project_photos (project_id, taken_at desc);
select public._std_triggers('project_photos');
alter table public.project_photos enable row level security;

select public._policy('project_photos','photos_select','select',
  'public.can_project(''site'', project_id) or public.can_project(''projects'', project_id)
   or (visible_to_client and public.is_project_client(project_id))');
select public._policy('project_photos','photos_insert','insert', null,
  'uploaded_by = auth.uid() and (public.can_project(''site'', project_id, true) or public.can_project(''projects'', project_id, true))');
select public._policy('project_photos','photos_update','update',
  'public.can_project(''site'', project_id, true) or public.can_project(''projects'', project_id, true)',
  'public.can_project(''site'', project_id, true) or public.can_project(''projects'', project_id, true)');
select public._policy('project_photos','photos_delete','delete',
  'public.can_project(''site'', project_id, true) or public.can_project(''projects'', project_id, true)');
grant select, insert, update, delete on public.project_photos to authenticated;

-- Clients may read a photo file only if it is a shared photo of their own project.
select public._storage_policy('erp_photos_read', 'select',
  $p$bucket_id = 'project-photos' and (
     public.can_project('site', public.storage_first_folder(name))
     or public.can_project('projects', public.storage_first_folder(name))
     or exists (select 1 from public.project_photos ph
                where ph.storage_path = storage.objects.name and ph.visible_to_client
                  and public.is_project_client(ph.project_id))
     or exists (select 1 from public.daily_reports r
                where r.visible_to_client and storage.objects.name = any(r.photo_paths)
                  and public.is_project_client(r.project_id)))$p$, null);
select public._storage_policy('erp_photos_delete', 'delete',
  $p$bucket_id = 'project-photos' and (
     public.is_management()
     or public.can_project('site', public.storage_first_folder(name), true)
     or public.can_project('projects', public.storage_first_folder(name), true))$p$, null);

-- ---------------------------------------------------------------- client requests (complaints table)
select public._ensure_enum('request_kind', array['question','change_request','complaint']);
alter table public.complaints add column if not exists kind public.request_kind not null default 'question';
alter table public.complaints add column if not exists staff_reply text;
alter table public.complaints add column if not exists replied_at timestamptz;
alter table public.complaints add column if not exists replied_by uuid references public.profiles(id);
create index if not exists complaints_client_idx on public.complaints (client_id, created_at desc);

-- Clients create only open, unanswered, unassigned requests on their own projects; staff as before.
select public._policy('complaints','complaints_insert','insert', null,
  '(client_id in (select public.my_client_ids())
     and (project_id is null or public.is_project_client(project_id))
     and status = ''open'' and staff_reply is null and replied_at is null and replied_by is null and assigned_to is null)
   or public.can(''crm'', true)');

-- New request -> notify owner and general manager (not the person who created it).
create or replace function public.notify_new_client_request()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_client text;
begin
  select name into v_client from public.clients where id = new.client_id;
  perform public.notify_role(r, 'New client request: ' || new.subject,
            coalesce(v_client, '') || ' · ' || left(new.description, 140),
            '/owner/requests?id=' || new.id, 'request', 'complaints', new.id, auth.uid())
  from unnest(array['owner','general_manager']) r;
  return null;
end $$;
drop trigger if exists notify_new_client_request on public.complaints;
create trigger notify_new_client_request after insert on public.complaints
  for each row execute function public.notify_new_client_request();
revoke all on function public.notify_new_client_request() from public, anon, authenticated;

-- ---------------------------------------------------------------- receipt files
alter table public.receipts add column if not exists document_id uuid references public.documents(id) on delete set null;

-- ---------------------------------------------------------------- temporary passwords
alter table public.profiles add column if not exists must_change_password boolean not null default false;

-- Only the owner may activate / deactivate, nobody changes their email here, and only the owner may
-- turn "must change password" on (the person can turn it off after choosing a new password).
create or replace function public.guard_profile_update()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_owner() then
    if new.is_active is distinct from old.is_active then
      raise exception 'Only the owner can activate or deactivate staff';
    end if;
    if new.email is distinct from old.email then
      raise exception 'Email is changed through the login account, not the profile';
    end if;
    if new.must_change_password and not old.must_change_password then
      raise exception 'Only the owner can require a password change';
    end if;
  end if;
  return new;
end $$;
