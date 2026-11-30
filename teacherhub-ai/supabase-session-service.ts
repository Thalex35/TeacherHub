import {
  BaseSessionService,
  createSession,
  type Event,
  type ListSessionsRequest,
  type ListSessionsResponse,
  type Session,
} from "@google/adk";

import type { AuthenticatedCalendarRequest } from "../src/lib/server/calendar-event-endpoint.ts";
import type { Json } from "../src/integrations/supabase/types.ts";

type SessionClient = AuthenticatedCalendarRequest["supabase"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function serializeJson(value: unknown): Json {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch {
    throw new Error("The assistant conversation contains data that cannot be saved.");
  }
  if (serialized === undefined) {
    throw new Error("The assistant conversation contains data that cannot be saved.");
  }
  return JSON.parse(serialized) as Json;
}

function parseStoredEvent(value: Json): Event {
  if (
    !isRecord(value) ||
    typeof value["id"] !== "string" ||
    typeof value["invocationId"] !== "string" ||
    typeof value["timestamp"] !== "number" ||
    !isRecord(value["actions"])
  ) {
    throw new Error("A saved assistant conversation contains an invalid event.");
  }
  return value as unknown as Event;
}

function parseStoredState(value: Json): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error("A saved assistant conversation contains invalid state.");
  }
  return value;
}

function makeSession(
  row: {
    id: string;
    app_name: string;
    owner_id: string;
    state: Json;
    updated_at: string;
  },
  events: Event[],
): Session {
  const lastUpdateTime = Date.parse(row.updated_at);
  if (!Number.isFinite(lastUpdateTime)) {
    throw new Error("A saved assistant conversation has an invalid update time.");
  }
  return createSession({
    id: row.id,
    appName: row.app_name,
    userId: row.owner_id,
    state: parseStoredState(row.state),
    events,
    lastUpdateTime,
  });
}

function getConversationTitle(events: Event[]): string {
  const firstUserMessage = events.find(
    (event) =>
      event.author === "user" &&
      (event.content?.parts ?? []).some(
        (part) => typeof part.text === "string" && part.text.trim(),
      ),
  );
  const text = (firstUserMessage?.content?.parts ?? [])
    .map((part) => part.text)
    .filter((part): part is string => typeof part === "string")
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return text ? text.slice(0, 120) : "New conversation";
}

export class SupabaseAssistantSessionService extends BaseSessionService {
  private readonly supabase: SessionClient;
  private readonly ownerId: string;

  constructor(supabase: SessionClient, ownerId: string) {
    super();
    this.supabase = supabase;
    this.ownerId = ownerId;
  }

  async createSession({
    appName,
    userId,
    state,
    sessionId,
  }: Parameters<BaseSessionService["createSession"]>[0]): Promise<Session> {
    this.assertOwner(userId);
    const session = createSession({
      id: sessionId?.trim() || crypto.randomUUID(),
      appName,
      userId,
      state: state ?? {},
      events: [],
      lastUpdateTime: Date.now(),
    });
    const { error } = await this.supabase.from("teacher_ai_conversations").insert({
      app_name: appName,
      owner_id: userId,
      id: session.id,
      title: "New conversation",
      state: serializeJson(session.state),
    });
    if (error) throw new Error("The assistant conversation could not be saved.");
    return session;
  }

  async getSession({
    appName,
    userId,
    sessionId,
    config,
  }: Parameters<BaseSessionService["getSession"]>[0]): Promise<Session | undefined> {
    this.assertOwner(userId);
    const { data: row, error: sessionError } = await this.supabase
      .from("teacher_ai_conversations")
      .select("id,app_name,owner_id,state,updated_at")
      .eq("app_name", appName)
      .eq("owner_id", userId)
      .eq("id", sessionId)
      .maybeSingle();
    if (sessionError) throw new Error("The assistant conversation could not be loaded.");
    if (!row) return undefined;

    const { data: storedEvents, error: eventError } = await this.supabase
      .from("teacher_ai_conversation_events")
      .select("event")
      .eq("app_name", appName)
      .eq("owner_id", userId)
      .eq("session_id", sessionId)
      .order("sequence", { ascending: true });
    if (eventError) throw new Error("The assistant conversation could not be loaded.");

    let events = (storedEvents ?? []).map(({ event }) => parseStoredEvent(event));
    if (config?.numRecentEvents) events = events.slice(-config.numRecentEvents);
    if (config?.afterTimestamp) {
      events = events.filter((event) => event.timestamp >= config.afterTimestamp!);
    }
    return makeSession(row, events);
  }

  async listSessions(request: ListSessionsRequest): Promise<ListSessionsResponse> {
    if (request.userId) this.assertOwner(request.userId);
    const limit = request.limit ?? 50;
    const offset = request.page !== undefined ? (request.page - 1) * limit : (request.offset ?? 0);

    let query = this.supabase
      .from("teacher_ai_conversations")
      .select("id,app_name,owner_id,title,state,updated_at", { count: "exact" })
      .eq("app_name", request.appName)
      .eq("owner_id", this.ownerId)
      .order("updated_at", { ascending: request.order === "asc" });
    if (limit > 0) query = query.range(offset, offset + limit - 1);
    const { data, error, count } = await query;
    if (error) throw new Error("Assistant conversation history could not be loaded.");

    const totalItems = count ?? 0;
    const sessions = (data ?? []).map((row) => {
      const lastUpdateTime = Date.parse(row.updated_at);
      if (!Number.isFinite(lastUpdateTime)) {
        throw new Error("A saved assistant conversation has an invalid update time.");
      }
      return createSession({
        id: row.id,
        appName: row.app_name,
        userId: row.owner_id,
        state: { title: row.title },
        events: [],
        lastUpdateTime,
      });
    });
    return {
      sessions,
      page: request.page ?? (limit > 0 ? Math.floor(offset / limit) + 1 : 1),
      limit,
      totalItems,
      totalPages: limit > 0 ? Math.ceil(totalItems / limit) : 0,
    };
  }

  async deleteSession({
    appName,
    userId,
    sessionId,
  }: Parameters<BaseSessionService["deleteSession"]>[0]): Promise<void> {
    this.assertOwner(userId);
    const { error } = await this.supabase
      .from("teacher_ai_conversations")
      .delete()
      .eq("app_name", appName)
      .eq("owner_id", userId)
      .eq("id", sessionId);
    if (error) throw new Error("The assistant conversation could not be deleted.");
  }

  override async appendEvent({
    session,
    event,
  }: Parameters<BaseSessionService["appendEvent"]>[0]): Promise<Event> {
    this.assertOwner(session.userId);
    if (event.partial) return event;

    const appendedEvent = await super.appendEvent({ session, event });
    const { error } = await this.supabase.rpc("append_teacher_ai_event", {
      next_app_name: session.appName,
      next_session_id: session.id,
      next_event_id: appendedEvent.id,
      next_event: serializeJson(appendedEvent),
      next_state: serializeJson(session.state),
      next_title: getConversationTitle(session.events),
      next_updated_at: new Date(appendedEvent.timestamp).toISOString(),
    });
    if (error) throw new Error("The assistant conversation event could not be saved.");
    session.lastUpdateTime = appendedEvent.timestamp;
    return appendedEvent;
  }

  private assertOwner(userId: string): void {
    if (userId !== this.ownerId) {
      throw new Error("The assistant conversation belongs to another account.");
    }
  }
}
