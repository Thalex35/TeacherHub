import assert from "node:assert/strict";
import test from "node:test";

import { SupabaseAssistantSessionService } from "../supabase-session-service.ts";

class FakeQuery {
  constructor(store, table) {
    this.store = store;
    this.table = table;
    this.filters = [];
    this.orderBy = undefined;
    this.rangeValue = undefined;
    this.operation = "select";
    this.values = undefined;
  }

  insert(values) {
    this.operation = "insert";
    this.values = values;
    return this;
  }

  select() {
    return this;
  }

  delete() {
    this.operation = "delete";
    return this;
  }

  eq(column, value) {
    this.filters.push([column, value]);
    return this;
  }

  order(column, options) {
    this.orderBy = { column, ascending: options?.ascending ?? true };
    return this;
  }

  range(start, end) {
    this.rangeValue = [start, end];
    return this;
  }

  maybeSingle() {
    const result = this.execute();
    return Promise.resolve({ ...result, data: result.data[0] ?? null });
  }

  execute() {
    if (this.operation === "insert") {
      if (this.table === "teacher_ai_conversations") {
        this.store.conversations.set(this.values.id, {
          ...this.values,
          updated_at: new Date().toISOString(),
        });
      }
      return { data: null, error: null };
    }

    let rows =
      this.table === "teacher_ai_conversations"
        ? [...this.store.conversations.values()]
        : [...this.store.events];
    rows = rows.filter((row) => this.filters.every(([column, value]) => row[column] === value));

    if (this.operation === "delete" && this.table === "teacher_ai_conversations") {
      for (const row of rows) {
        this.store.conversations.delete(row.id);
        this.store.events = this.store.events.filter(
          (event) => event.session_id !== row.id || event.owner_id !== row.owner_id,
        );
      }
      return { data: null, error: null };
    }

    const count = rows.length;
    if (this.orderBy) {
      const { column, ascending } = this.orderBy;
      rows.sort((left, right) => {
        const comparison = String(left[column]).localeCompare(String(right[column]));
        return ascending ? comparison : -comparison;
      });
    }
    if (this.rangeValue) {
      const [start, end] = this.rangeValue;
      rows = rows.slice(start, end + 1);
    }
    return { data: rows, error: null, count };
  }

  then(resolve, reject) {
    return Promise.resolve(this.execute()).then(resolve, reject);
  }
}

function createStore(ownerId) {
  const store = {
    conversations: new Map(),
    events: [],
    from(table) {
      return new FakeQuery(store, table);
    },
    async rpc(name, args) {
      assert.equal(name, "append_teacher_ai_event");
      const conversation = store.conversations.get(args.next_session_id);
      if (!conversation || conversation.owner_id !== ownerId) {
        return { error: new Error("conversation not found") };
      }
      conversation.state = args.next_state;
      conversation.title = args.next_title;
      conversation.updated_at = args.next_updated_at;
      store.events.push({
        app_name: args.next_app_name,
        owner_id: ownerId,
        session_id: args.next_session_id,
        event_id: args.next_event_id,
        event: args.next_event,
        sequence: store.events.length + 1,
      });
      return { error: null };
    },
  };
  return store;
}

test("Supabase sessions persist events, list by title, and delete with their event history", async () => {
  const ownerId = "teacher-user-1";
  const store = createStore(ownerId);
  const sessions = new SupabaseAssistantSessionService(store, ownerId);
  const session = await sessions.createSession({
    appName: "teacherhub_assistant",
    userId: ownerId,
  });

  await sessions.appendEvent({
    session,
    event: {
      id: "event-1",
      invocationId: "invocation-1",
      timestamp: Date.now(),
      author: "user",
      actions: {},
      content: { parts: [{ text: "How many active students do I have?" }] },
    },
  });

  const loaded = await sessions.getSession({
    appName: "teacherhub_assistant",
    userId: ownerId,
    sessionId: session.id,
  });
  assert.equal(loaded.events.length, 1);
  assert.equal(loaded.events[0].content.parts[0].text, "How many active students do I have?");

  const list = await sessions.listSessions({
    appName: "teacherhub_assistant",
    userId: ownerId,
    offset: 0,
    limit: 10,
    order: "desc",
  });
  assert.equal(list.totalItems, 1);
  assert.equal(list.sessions[0].state.title, "How many active students do I have?");

  await sessions.deleteSession({
    appName: "teacherhub_assistant",
    userId: ownerId,
    sessionId: session.id,
  });
  assert.equal(
    await sessions.getSession({
      appName: "teacherhub_assistant",
      userId: ownerId,
      sessionId: session.id,
    }),
    undefined,
  );
  assert.equal(store.events.length, 0);
});

test("Supabase sessions reject access from another authenticated user", async () => {
  const sessions = new SupabaseAssistantSessionService(
    createStore("teacher-user-1"),
    "teacher-user-1",
  );

  await assert.rejects(
    sessions.getSession({
      appName: "teacherhub_assistant",
      userId: "teacher-user-2",
      sessionId: "other-session",
    }),
    /belongs to another account/,
  );
});
