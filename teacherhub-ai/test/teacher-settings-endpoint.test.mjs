import assert from "node:assert/strict";
import test from "node:test";

import { createTeacherSettingsPostHandler } from "../../src/lib/server/teacher-settings-endpoint.ts";
import { signTeacherAiConfirmation } from "../../src/lib/server/teacher-ai-confirmation.ts";

const userId = "teacher-1";
const secret = "teacherhub-settings-test-secret";

class AuditQuery {
  constructor(audits) {
    this.audits = audits;
    this.operation = "select";
    this.key = undefined;
    this.values = undefined;
  }

  select() {
    return this;
  }

  eq(_column, value) {
    this.key = value;
    return this;
  }

  insert(values) {
    this.operation = "insert";
    this.values = values;
    return this;
  }

  update(values) {
    this.operation = "update";
    this.values = values;
    return this;
  }

  execute() {
    if (this.operation === "insert") {
      if (this.audits.some((audit) => audit.idempotency_key === this.values.idempotency_key)) {
        return { data: null, error: { code: "23505" } };
      }
      const row = { ...this.values, owner_id: userId };
      this.audits.push(row);
      return { data: row, error: null };
    }

    const audit = this.audits.find((item) => item.idempotency_key === this.key);
    if (!audit) return { data: null, error: null };
    if (this.operation === "update") Object.assign(audit, this.values);
    return { data: audit, error: null };
  }

  maybeSingle() {
    return Promise.resolve(this.execute());
  }

  then(resolve, reject) {
    return Promise.resolve(this.execute()).then(resolve, reject);
  }
}

function createHarness() {
  const audits = [];
  const operations = [];
  const context = {
    userId,
    accessToken: "teacher-access-token",
    supabase: {
      from(table) {
        assert.equal(table, "teacher_ai_operation_audit");
        return new AuditQuery(audits);
      },
      async rpc(name, args) {
        operations.push({ name, args });
        return { error: null };
      },
    },
  };
  return {
    audits,
    operations,
    handler: createTeacherSettingsPostHandler({
      authenticate: async () => context,
      confirmationSecret: secret,
    }),
  };
}

async function post(handler, payload, idempotencyKey, { confirm = true } = {}) {
  const headers = {
    "content-type": "application/json",
    "idempotency-key": idempotencyKey,
    authorization: "Bearer teacher-access-token",
  };
  if (confirm) {
    headers["x-teacherhub-ai-confirmation"] = await signTeacherAiConfirmation(
      secret,
      userId,
      "manage_teacherhub_settings",
      idempotencyKey,
      payload,
    );
  }
  return handler(
    new Request("https://teacherhub.test/api/ai/teacher-data", {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    }),
  );
}

test("settings writes reject requests without a backend-verifiable confirmation", async () => {
  const { handler, operations, audits } = createHarness();
  const response = await post(
    handler,
    { operation: "update_profile_name", full_name: "Teacher One" },
    "e".repeat(64),
    { confirm: false },
  );

  assert.equal(response.status, 403);
  assert.equal((await response.json()).code, "confirmation_required");
  assert.equal(operations.length, 0);
  assert.equal(audits.length, 0);
});

test("settings writes are audited and retries do not execute twice", async () => {
  const { handler, operations, audits } = createHarness();
  const payload = { operation: "update_profile_name", full_name: "Teacher One" };
  const idempotencyKey = "f".repeat(64);

  const first = await post(handler, payload, idempotencyKey);
  const replay = await post(handler, payload, idempotencyKey);

  assert.equal(first.status, 200);
  assert.equal((await first.json()).dataChanged, true);
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).dataChanged, false);
  assert.equal(operations.length, 1);
  assert.equal(audits.length, 1);
  assert.equal(audits[0].status, "succeeded");
});

test("settings idempotency keys cannot be reused with different changes", async () => {
  const { handler, operations } = createHarness();
  const idempotencyKey = "a".repeat(64);
  await post(
    handler,
    { operation: "update_profile_name", full_name: "Teacher One" },
    idempotencyKey,
  );
  const response = await post(
    handler,
    { operation: "update_profile_name", full_name: "Teacher Two" },
    idempotencyKey,
  );

  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, "idempotency_conflict");
  assert.equal(operations.length, 1);
});
