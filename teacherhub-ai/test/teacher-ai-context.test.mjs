import assert from "node:assert/strict";
import test from "node:test";

import {
  createTeacherAiContextGetHandler,
  createTeacherAiContextPostHandler,
} from "../../src/lib/server/teacher-ai-context-endpoint.ts";
import {
  signTeacherAiConfirmation,
  verifyTeacherAiConfirmation,
} from "../../src/lib/server/teacher-ai-confirmation.ts";
import { createManageTeacherMemoryTool } from "../tools/teacher-context.ts";

const confirmationSecret = "teacherhub-ai-context-test-secret";
const accessToken = "teacher-access-token";

class FakeQuery {
  constructor(store, ownerId, table) {
    this.store = store;
    this.ownerId = ownerId;
    this.table = table;
    this.filters = [];
    this.operation = "select";
    this.values = undefined;
    this.limitValue = undefined;
    this.searchValue = undefined;
    this.ignoreDuplicates = false;
  }

  select() {
    return this;
  }

  eq(column, value) {
    this.filters.push([column, value]);
    return this;
  }

  order() {
    return this;
  }

  limit(value) {
    this.limitValue = value;
    return this;
  }

  textSearch(_column, query) {
    this.searchValue = query;
    return this;
  }

  insert(values) {
    this.operation = "insert";
    this.values = values;
    return this;
  }

  upsert(values, options) {
    this.operation = "upsert";
    this.values = values;
    this.ignoreDuplicates = options?.ignoreDuplicates ?? false;
    return this;
  }

  update(values) {
    this.operation = "update";
    this.values = values;
    return this;
  }

  delete() {
    this.operation = "delete";
    return this;
  }

  matches(row) {
    return (
      row.owner_id === this.ownerId &&
      this.filters.every(([column, value]) => row[column] === value)
    );
  }

  execute() {
    const rows = this.store[this.table];
    if (this.operation === "insert") {
      if (
        this.table === "teacher_ai_operation_audit" &&
        rows.some(
          (row) =>
            row.owner_id === this.ownerId && row.idempotency_key === this.values.idempotency_key,
        )
      ) {
        return { data: null, error: { code: "23505" } };
      }
      const row = { ...this.values, owner_id: this.ownerId, created_at: new Date().toISOString() };
      rows.push(row);
      return { data: row, error: null };
    }

    if (this.operation === "upsert") {
      const existing = rows.find(
        (row) =>
          row.owner_id === this.ownerId && row.idempotency_key === this.values.idempotency_key,
      );
      if (existing && this.ignoreDuplicates) return { data: null, error: null };
      if (existing) Object.assign(existing, this.values);
      const row = existing ?? {
        id: "11111111-1111-4111-8111-111111111111",
        ...this.values,
        owner_id: this.ownerId,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      if (!existing) rows.push(row);
      return { data: row, error: null };
    }

    const matches = rows.filter(this.matches.bind(this));
    if (this.operation === "update") {
      const row = matches[0];
      if (!row) return { data: null, error: null };
      Object.assign(row, this.values);
      return { data: row, error: null };
    }
    if (this.operation === "delete") {
      const row = matches[0];
      if (!row) return { data: null, error: null };
      this.store[this.table] = rows.filter((candidate) => candidate !== row);
      return { data: { id: row.id }, error: null };
    }

    const filtered = this.searchValue
      ? matches.filter((row) =>
          `${row.title ?? ""} ${row.content ?? ""}`
            .toLocaleLowerCase()
            .includes(this.searchValue.toLocaleLowerCase()),
        )
      : matches;
    return {
      data: this.limitValue ? filtered.slice(0, this.limitValue) : filtered,
      error: null,
    };
  }

  maybeSingle() {
    const result = this.execute();
    return Promise.resolve({
      ...result,
      data: Array.isArray(result.data) ? (result.data[0] ?? null) : result.data,
    });
  }

  then(resolve, reject) {
    return Promise.resolve(this.execute()).then(resolve, reject);
  }
}

function createStore() {
  return {
    teacher_ai_memories: [],
    teacher_ai_operation_audit: [],
    from(table) {
      return new FakeQuery(this, this.currentOwnerId, table);
    },
    async rpc(name, args) {
      assert.equal(name, "search_teacher_ai_conversations");
      this.lastSearch = args;
      return {
        data: this.conversationResults
          .filter((entry) => entry.owner_id === this.currentOwnerId)
          .map(({ owner_id, ...entry }) => entry),
        error: null,
      };
    },
    currentOwnerId: undefined,
    conversationResults: [],
    lastSearch: undefined,
  };
}

function createHandlers(store, userId = "teacher-1") {
  store.currentOwnerId = userId;
  const dependencies = {
    authenticate: async () => ({
      userId,
      accessToken,
      supabase: store,
    }),
    confirmationSecret,
  };
  return {
    get: createTeacherAiContextGetHandler(dependencies),
    post: createTeacherAiContextPostHandler(dependencies),
  };
}

async function postOperation(handler, input, idempotencyKey, signature = true) {
  const headers = {
    authorization: `Bearer ${accessToken}`,
    "content-type": "application/json",
    "idempotency-key": idempotencyKey,
  };
  if (signature) {
    headers["x-teacherhub-ai-confirmation"] = await signTeacherAiConfirmation(
      confirmationSecret,
      "teacher-1",
      "manage_teacher_memory",
      idempotencyKey,
      input,
    );
  }
  return handler(
    new Request("https://teacherhub.test/api/ai/teacher-context", {
      method: "POST",
      headers,
      body: JSON.stringify(input),
    }),
  );
}

test("memory writes require a user-bound server confirmation", async () => {
  const store = createStore();
  const { post } = createHandlers(store);
  const input = {
    operation: "create",
    category: "preference",
    title: "Lesson format",
    content: "Prefer short, activity-based lesson outlines.",
  };

  const response = await postOperation(post, input, "a".repeat(64), false);
  assert.equal(response.status, 403);
  assert.equal((await response.json()).code, "confirmation_required");
  assert.equal(store.teacher_ai_memories.length, 0);
  assert.equal(store.teacher_ai_operation_audit.length, 0);
});

test("memory writes are owner-scoped, audited, and idempotent", async () => {
  const store = createStore();
  const { post } = createHandlers(store);
  const input = {
    operation: "create",
    category: "project",
    title: "Community garden unit",
    content: "Develop a science unit using the school garden.",
  };
  const idempotencyKey = "b".repeat(64);

  const first = await postOperation(post, input, idempotencyKey);
  const firstBody = await first.json();
  const second = await postOperation(post, input, idempotencyKey);
  const secondBody = await second.json();

  assert.equal(first.status, 200);
  assert.equal(firstBody.dataChanged, true);
  assert.equal(second.status, 200);
  assert.equal(secondBody.dataChanged, false);
  assert.equal(store.teacher_ai_memories.length, 1);
  assert.equal(store.teacher_ai_memories[0].owner_id, "teacher-1");
  assert.equal(store.teacher_ai_operation_audit.length, 1);

  const otherTeacher = createHandlers(store, "teacher-2");
  const search = await otherTeacher.get(
    new Request("https://teacherhub.test/api/ai/teacher-context?source=memories"),
  );
  assert.deepEqual((await search.json()).memories, []);
});

test("reusing a memory idempotency key for different content is rejected", async () => {
  const store = createStore();
  const { post } = createHandlers(store);
  const idempotencyKey = "c".repeat(64);
  const firstInput = {
    operation: "create",
    category: "preference",
    title: "Language",
    content: "Use English.",
  };
  const changedInput = { ...firstInput, content: "Use French." };

  await postOperation(post, firstInput, idempotencyKey);
  const response = await postOperation(post, changedInput, idempotencyKey);

  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, "idempotency_conflict");
  assert.equal(store.teacher_ai_memories.length, 1);
});

test("teacher memories can be updated and forgotten after the exact change is confirmed", async () => {
  const store = createStore();
  const memoryId = "22222222-2222-4222-8222-222222222222";
  store.teacher_ai_memories.push({
    id: memoryId,
    owner_id: "teacher-1",
    category: "preference",
    title: "Lesson format",
    content: "Use short outlines.",
    idempotency_key: "0".repeat(64),
    created_at: "2026-11-30T12:00:00.000Z",
    updated_at: "2026-11-30T12:00:00.000Z",
  });
  const { post } = createHandlers(store);
  const updateInput = {
    operation: "update",
    id: memoryId,
    content: "Use short, activity-based outlines.",
  };
  const updateKey = "d".repeat(64);

  const updateResponse = await postOperation(post, updateInput, updateKey);
  const updateBody = await updateResponse.json();
  const replayResponse = await postOperation(post, updateInput, updateKey);
  assert.equal(updateResponse.status, 200);
  assert.equal(updateBody.memory.content, "Use short, activity-based outlines.");
  assert.equal((await replayResponse.json()).dataChanged, false);

  const deleteInput = { operation: "delete", id: memoryId, title: "Lesson format" };
  const deleteResponse = await postOperation(post, deleteInput, "e".repeat(64));
  assert.equal(deleteResponse.status, 200);
  assert.deepEqual(await deleteResponse.json(), { deleted: true });
  assert.equal(store.teacher_ai_memories.length, 0);
  assert.equal(store.teacher_ai_operation_audit.length, 2);
});

test("conversation search returns only the authenticated teacher's sources", async () => {
  const store = createStore();
  store.conversationResults = [
    {
      owner_id: "teacher-1",
      session_id: "conversation-1",
      title: "Fractions",
      role: "user",
      excerpt: "Plan the fractions project.",
      created_at: "2026-11-30T12:00:00.000Z",
      rank: 0.75,
    },
    {
      owner_id: "teacher-2",
      session_id: "conversation-2",
      title: "Private",
      role: "user",
      excerpt: "Other teacher content.",
      created_at: "2026-11-30T12:00:00.000Z",
      rank: 0.99,
    },
  ];
  const { get } = createHandlers(store);

  const response = await get(
    new Request(
      "https://teacherhub.test/api/ai/teacher-context?source=conversations&query=fractions",
    ),
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.conversations.length, 1);
  assert.equal(body.conversations[0].session_id, "conversation-1");
  assert.equal(store.lastSearch.search_query, "fractions");
});

test("memory tool pauses for confirmation before signing and sending the write", async () => {
  const requests = [];
  const tool = createManageTeacherMemoryTool({
    accessToken,
    userId: "teacher-1",
    teacherHubBaseUrl: "https://teacherhub.test",
    confirmationSecret,
    async fetchImplementation(url, init) {
      requests.push({ url: String(url), init });
      return Response.json({ dataChanged: true });
    },
  });
  const args = {
    operation: "create",
    category: "preference",
    title: "Lesson structure",
    content: "Start with a short warm-up activity.",
  };
  let confirmationHint = "";
  const toolContext = {
    functionCallId: "memory-call-1",
    actions: {},
    requestConfirmation({ hint }) {
      confirmationHint = hint;
    },
  };

  await tool.runAsync({ args, toolContext });
  assert.equal(requests.length, 0);
  assert.match(confirmationHint, /Start with a short warm/);

  await tool.runAsync({
    args,
    toolContext: { ...toolContext, toolConfirmation: { confirmed: true } },
  });
  assert.equal(requests.length, 1);
  const idempotencyKey = requests[0].init.headers["idempotency-key"];
  const requestBody = JSON.parse(requests[0].init.body);
  assert.equal(
    await verifyTeacherAiConfirmation(
      confirmationSecret,
      requests[0].init.headers["x-teacherhub-ai-confirmation"],
      "teacher-1",
      "manage_teacher_memory",
      idempotencyKey,
      requestBody,
    ),
    true,
  );
});
