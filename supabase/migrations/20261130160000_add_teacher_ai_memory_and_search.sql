create table public.teacher_ai_memories (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  category text not null check (category in ('preference', 'project')),
  title text not null check (char_length(title) between 1 and 120),
  content text not null check (char_length(content) between 1 and 2000),
  idempotency_key text not null check (idempotency_key ~ '^[a-f0-9]{64}$'),
  search_vector tsvector generated always as (
    to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(content, ''))
  ) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint teacher_ai_memories_owner_idempotency_unique unique (owner_id, idempotency_key)
);

create index teacher_ai_memories_search_idx
  on public.teacher_ai_memories using gin (search_vector);

create index teacher_ai_memories_owner_updated_idx
  on public.teacher_ai_memories (owner_id, updated_at desc);

alter table public.teacher_ai_memories enable row level security;

create policy teacher_ai_memories_owner_only
  on public.teacher_ai_memories
  for all to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

grant select, insert, update, delete on public.teacher_ai_memories to authenticated;

create table public.teacher_ai_operation_audit (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  idempotency_key text not null check (idempotency_key ~ '^[a-f0-9]{64}$'),
  tool_name text not null check (
    tool_name in ('create_calendar_event', 'manage_teacherhub_settings', 'manage_teacher_memory')
  ),
  operation text not null check (char_length(operation) between 1 and 64),
  payload_hash text not null check (payload_hash ~ '^[a-f0-9]{64}$'),
  target_id uuid,
  status text not null default 'succeeded' check (status in ('started', 'succeeded', 'failed')),
  created_at timestamptz not null default now(),
  constraint teacher_ai_operation_audit_owner_idempotency_unique unique (owner_id, idempotency_key)
);

alter table public.teacher_ai_operation_audit enable row level security;

create policy teacher_ai_operation_audit_owner_only
  on public.teacher_ai_operation_audit
  for select to authenticated
  using (owner_id = auth.uid());

create policy teacher_ai_operation_audit_owner_insert
  on public.teacher_ai_operation_audit
  for insert to authenticated
  with check (owner_id = auth.uid());

create policy teacher_ai_operation_audit_owner_update
  on public.teacher_ai_operation_audit
  for update to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

grant select, insert, update on public.teacher_ai_operation_audit to authenticated;

create table public.teacher_ai_conversation_search (
  app_name text not null,
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  session_id text not null,
  event_id text not null,
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  search_vector tsvector generated always as (
    to_tsvector('simple', coalesce(content, ''))
  ) stored,
  created_at timestamptz not null default now(),
  primary key (app_name, owner_id, session_id, event_id),
  constraint teacher_ai_conversation_search_session_fkey
    foreign key (app_name, owner_id, session_id)
    references public.teacher_ai_conversations (app_name, owner_id, id)
    on delete cascade
);

create index teacher_ai_conversation_search_vector_idx
  on public.teacher_ai_conversation_search using gin (search_vector);

create index teacher_ai_conversation_search_owner_created_idx
  on public.teacher_ai_conversation_search (owner_id, created_at desc);

alter table public.teacher_ai_conversation_search enable row level security;

create policy teacher_ai_conversation_search_owner_only
  on public.teacher_ai_conversation_search
  for all to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

grant select, insert, delete on public.teacher_ai_conversation_search to authenticated;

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
declare
  event_role text;
  event_text text;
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

  event_role := case
    when next_event->>'author' = 'user' then 'user'
    when next_event->>'author' = 'teacherhub_assistant' then 'assistant'
    else null
  end;
  if event_role is not null then
    select string_agg(part->>'text', E'\n' order by part_order)
    into event_text
    from jsonb_array_elements(coalesce(next_event #> '{content,parts}', '[]'::jsonb))
      with ordinality as event_parts(part, part_order)
    where jsonb_typeof(part->'text') = 'string';

    if nullif(btrim(event_text), '') is not null then
      insert into public.teacher_ai_conversation_search (
        app_name,
        owner_id,
        session_id,
        event_id,
        role,
        content
      )
      values (
        next_app_name,
        auth.uid(),
        next_session_id,
        next_event_id,
        event_role,
        event_text
      )
      on conflict (app_name, owner_id, session_id, event_id) do nothing;
    end if;
  end if;
end;
$$;

create or replace function public.search_teacher_ai_conversations(
  search_query text,
  result_limit integer default 8
)
returns table (
  session_id text,
  title text,
  role text,
  excerpt text,
  created_at timestamptz,
  rank real
)
language plpgsql
stable
security invoker
set search_path = public
as $$
begin
  if search_query is null or char_length(search_query) > 300 then
    raise exception 'Search query must be 300 characters or fewer';
  end if;

  return query
  select
    entries.session_id,
    conversations.title,
    entries.role,
    ts_headline(
      'simple',
      entries.content,
      websearch_to_tsquery('simple', search_query),
      'MaxWords=32, MinWords=8, ShortWord=3, HighlightAll=false'
    ) as excerpt,
    entries.created_at,
    (
      ts_rank_cd(entries.search_vector, websearch_to_tsquery('simple', search_query))
      + ts_rank_cd(to_tsvector('simple', conversations.title), websearch_to_tsquery('simple', search_query))
    )::real as rank
  from public.teacher_ai_conversation_search as entries
  join public.teacher_ai_conversations as conversations
    on conversations.app_name = entries.app_name
    and conversations.owner_id = entries.owner_id
    and conversations.id = entries.session_id
  where entries.owner_id = auth.uid()
    and (
      entries.search_vector @@ websearch_to_tsquery('simple', search_query)
      or to_tsvector('simple', conversations.title) @@ websearch_to_tsquery('simple', search_query)
    )
  order by 6 desc, entries.created_at desc
  limit least(greatest(coalesce(result_limit, 8), 1), 20);
end;
$$;

revoke all on function public.search_teacher_ai_conversations(text, integer) from public;
grant execute on function public.search_teacher_ai_conversations(text, integer) to authenticated;
