create table public.student_bonus_points (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  period_id uuid not null references public.academic_periods(id) on delete cascade,
  points numeric(3,2) not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint student_bonus_points_unique unique (student_id, period_id),
  constraint student_bonus_points_range check (points >= 0 and points <= 5)
);

create index student_bonus_points_owner_id_idx
  on public.student_bonus_points (owner_id);

create trigger student_bonus_points_updated_at
before update on public.student_bonus_points
for each row execute function public.set_updated_at();

alter table public.student_bonus_points enable row level security;
grant select, insert, update, delete on public.student_bonus_points to authenticated;
grant all on public.student_bonus_points to service_role;

create policy student_bonus_points_owner_only
on public.student_bonus_points
for all to authenticated
using (owner_id = auth.uid())
with check (owner_id = auth.uid());
