-- Biblioteca Noctix · Etapa 2
-- Pegar completo en Supabase > SQL Editor y tocar Run. Se puede correr más de una vez.

-- 1) Tablas -------------------------------------------------------------

create table if not exists public.apps (
  id             uuid primary key default gen_random_uuid(),
  nombre         text not null check (char_length(nombre) between 1 and 60),
  categoria      text not null check (categoria in ('pc', 'celular')),
  version        text not null check (char_length(version) between 1 and 20),
  peso           text not null check (char_length(peso) between 1 and 20),
  descripcion    text not null check (char_length(descripcion) between 1 and 160),
  caratula_url   text not null check (caratula_url ~ '^(https://|img/)'),
  archivo_url    text check (archivo_url ~ '^https://'),
  actualizado_en timestamptz not null default now(),
  orden          integer not null default 0,
  activa         boolean not null default true
);

-- Quién es admin. No tiene reglas de escritura: solo se carga desde el SQL Editor.
create table if not exists public.admins (
  user_id uuid primary key references auth.users (id) on delete cascade
);

-- 2) Fecha de actualización automática ----------------------------------

create or replace function public.marcar_actualizacion()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.actualizado_en := now();
  return new;
end;
$$;

drop trigger if exists apps_actualizado_en on public.apps;
create trigger apps_actualizado_en
  before update on public.apps
  for each row execute function public.marcar_actualizacion();

-- 3) Permisos y RLS -----------------------------------------------------

alter table public.apps   enable row level security;
alter table public.admins enable row level security;

revoke all on public.apps, public.admins from anon, authenticated;
grant select on public.apps to anon, authenticated;
grant insert, update, delete on public.apps to authenticated;
grant select on public.admins to authenticated;

drop policy if exists "cada usuario ve si es admin" on public.admins;
create policy "cada usuario ve si es admin" on public.admins
  for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "todos leen apps activas" on public.apps;
create policy "todos leen apps activas" on public.apps
  for select to anon, authenticated
  using (activa);

drop policy if exists "admin lee todas las apps" on public.apps;
create policy "admin lee todas las apps" on public.apps
  for select to authenticated
  using (exists (select 1 from public.admins where user_id = (select auth.uid())));

drop policy if exists "admin crea apps" on public.apps;
create policy "admin crea apps" on public.apps
  for insert to authenticated
  with check (exists (select 1 from public.admins where user_id = (select auth.uid())));

drop policy if exists "admin edita apps" on public.apps;
create policy "admin edita apps" on public.apps
  for update to authenticated
  using (exists (select 1 from public.admins where user_id = (select auth.uid())))
  with check (exists (select 1 from public.admins where user_id = (select auth.uid())));

drop policy if exists "admin borra apps" on public.apps;
create policy "admin borra apps" on public.apps
  for delete to authenticated
  using (exists (select 1 from public.admins where user_id = (select auth.uid())));

-- 4) Storage ------------------------------------------------------------
-- Los buckets son públicos: cualquiera con el link puede descargar.
-- Listar, subir y borrar archivos queda solo para el admin.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('caratulas', 'caratulas', true, 5242880, array['image/jpeg', 'image/png', 'image/webp']),
  ('descargas', 'descargas', true, null, null)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "noctix admin lista archivos" on storage.objects;
create policy "noctix admin lista archivos" on storage.objects
  for select to authenticated
  using (
    bucket_id in ('caratulas', 'descargas')
    and exists (select 1 from public.admins where user_id = (select auth.uid()))
  );

drop policy if exists "noctix admin sube archivos" on storage.objects;
create policy "noctix admin sube archivos" on storage.objects
  for insert to authenticated
  with check (
    bucket_id in ('caratulas', 'descargas')
    and exists (select 1 from public.admins where user_id = (select auth.uid()))
  );

drop policy if exists "noctix admin borra archivos" on storage.objects;
create policy "noctix admin borra archivos" on storage.objects
  for delete to authenticated
  using (
    bucket_id in ('caratulas', 'descargas')
    and exists (select 1 from public.admins where user_id = (select auth.uid()))
  );

-- 5) Las 6 aplicaciones iniciales (solo si la tabla está vacía) ----------
-- Quedan sin archivo: se sube después desde "Editar" en el modo admin.

insert into public.apps (nombre, categoria, version, peso, descripcion, caratula_url, actualizado_en, orden)
select * from (values
  ('LYCANOR Monitor', 'pc', '1.4.0', '18 MB', 'Mirá CPU, RAM, GPU, disco y red en tiempo real desde tu PC.', 'img/lycanor-monitor.jpg', '2026-12-20 12:00-03'::timestamptz, 1),
  ('Curso de PC desde Cero', 'pc', '2.0.0', '45 MB', 'Módulos paso a paso para aprender computación desde cero.', 'img/curso-pc.jpg', '2026-12-15 12:00-03'::timestamptz, 2),
  ('Mi Negocio', 'pc', '1.2.1', '22 MB', 'Ventas, clientes, pedidos y proveedores en un solo lugar.', 'img/mi-negocio.jpg', '2026-12-10 12:00-03'::timestamptz, 3),
  ('Noctix Lycan', 'celular', '1.3.0', '12 MB', 'Reproductor MP3 para escuchar la música guardada en tu celular, sin internet.', 'img/noctix-lycan.jpg', '2026-12-18 12:00-03'::timestamptz, 1),
  ('Mi Turno', 'celular', '1.1.0', '9 MB', 'Calendario de turnos y recordatorios para organizar tu trabajo.', 'img/mi-turno.jpg', '2026-12-21 12:00-03'::timestamptz, 2),
  ('Mi Feria', 'celular', '1.0.5', '11 MB', 'Controlá ventas, clientes y pedidos de tu puesto o emprendimiento.', 'img/mi-feria.jpg', '2026-12-08 12:00-03'::timestamptz, 3)
) as iniciales
where not exists (select 1 from public.apps);
