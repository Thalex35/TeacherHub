import assert from "node:assert/strict";
import test from "node:test";

import { createTeacherDataGetHandler } from "../../src/lib/server/teacher-data-endpoint.ts";

function queryResult(result) {
  const query = {
    select() {
      return this;
    },
    order() {
      return this;
    },
    limit() {
      return this;
    },
    then(resolve, reject) {
      return Promise.resolve(result).then(resolve, reject);
    },
  };
  return query;
}

test("teacher data reads use the authenticated user's Supabase client", async () => {
  const calls = [];
  const expectedClasses = [
    { id: "class-1", name: "Grade 7", section: "A", is_active: true, subject_id: "subject-1" },
  ];
  const handler = createTeacherDataGetHandler({
    authenticate: async () => ({
      userId: "teacher-1",
      accessToken: "user-access-token",
      supabase: {
        from(table) {
          calls.push(table);
          return queryResult({ data: expectedClasses, error: null });
        },
      },
    }),
  });

  const response = await handler(
    new Request("https://teacherhub.test/api/ai/teacher-data?resource=classes"),
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(calls, ["classes"]);
  assert.deepEqual(body.data.classes, expectedClasses);
});

test("teacher data endpoint rejects unsupported resources", async () => {
  let queried = false;
  const handler = createTeacherDataGetHandler({
    authenticate: async () => ({
      userId: "teacher-1",
      accessToken: "user-access-token",
      supabase: {
        from() {
          queried = true;
          return queryResult({ data: [], error: null });
        },
      },
    }),
  });

  const response = await handler(
    new Request("https://teacherhub.test/api/ai/teacher-data?resource=profiles"),
  );

  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, "invalid_resource");
  assert.equal(queried, false);
});
