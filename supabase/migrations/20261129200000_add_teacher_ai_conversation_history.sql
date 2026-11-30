create table public.teacher_ai_conversations (
  app_name text not null,
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id text not null,
  title text not null default 'New conversation' check (char_length(title) <= 120),
  state jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (app_name, owner_id, id)
);

create index teacher_ai_conversations_owner_updated_idx
  on public.teacher_ai_conversations (owner_id, updated_at desc);

alter table public.teacher_ai_conversations enable row level security;

create policy teacher_ai_conversations_owner_only
  on public.teacher_ai_conversations
  for all to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

grant select, insert, update, delete on public.teacher_ai_conversations to authenticated;

create table public.teacher_ai_conversation_events (
  sequence bigint generated always as identity primary key,
  app_name text not null,
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  session_id text not null,
  event_id text not null,
  event jsonb not null,
  created_at timestamptz not null default now(),
  constraint teacher_ai_conversation_events_session_fkey
    foreign key (app_name, owner_id, session_id)
    references public.teacher_ai_conversations (app_name, owner_id, id)
    on delete cascade,
  constraint teacher_ai_conversation_events_unique
    unique (app_name, owner_id, session_id, event_id)
);

create index teacher_ai_conversation_events_session_sequence_idx
  on public.teacher_ai_conversation_events (app_name, owner_id, session_id, sequence);

alter table public.teacher_ai_conversation_events enable row level security;

create policy teacher_ai_conversation_events_owner_only
  on public.teacher_ai_conversation_events
  for all to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

grant select, insert, update, delete on public.teacher_ai_conversation_events to authenticated;
grant usage, select on sequence public.teacher_ai_conversation_events_sequence_seq to authenticated;

create or replace function public.append_teacher_ai_event(
  next_app_name text,
  next_session_id text,
  next_event_id text,
  next_event jsonb,
  next_state jsonb,
  next_title text,
  next_updated_at timestamptz
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
begin
  if next_event_id is distinct from next_event->>'id' then
    raise exception 'Conversation event identifier does not match its payload';
  end if;

  update public.teacher_ai_conversations
  set state = coalesce(next_state, '{}'::jsonb),
      title = coalesce(nullif(next_title, ''), title),
      updated_at = next_updated_at
  where app_name = next_app_name
    and id = next_session_id
    and owner_id = auth.uid();

  if not found then
    raise exception 'Conversation was not found';
  end if;

  insert into public.teacher_ai_conversation_events (
    app_name,
    owner_id,
    session_id,
    event_id,
    event
  )
  values (
    next_app_name,
    auth.uid(),
    next_session_id,
    next_event_id,
    next_event
  )
  on conflict (app_name, owner_id, session_id, event_id) do nothing;
end;
$$;

revoke all on function public.append_teacher_ai_event(text, text, text, jsonb, jsonb, text, timestamptz)
  from public;
grant execute on function public.append_teacher_ai_event(text, text, text, jsonb, jsonb, text, timestamptz)
  to authenticated;
