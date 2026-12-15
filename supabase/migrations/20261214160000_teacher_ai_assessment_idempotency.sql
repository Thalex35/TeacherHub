alter table public.assessments
  add column ai_tool_call_id text;

alter table public.assessments
  add constraint assessments_ai_tool_call_id_length
  check (ai_tool_call_id is null or length(ai_tool_call_id) between 1 and 128),
  add constraint assessments_ai_tool_call_id_unique
  unique (ai_tool_call_id);
