import assert from "node:assert/strict";
import test from "node:test";

import { createTeacherDataGetHandler } from "../../src/lib/server/teacher-data-endpoint.ts";

function queryResult(result, filters = [], table = "unknown") {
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
    eq(column, value) {
      filters.push({ table, method: "eq", column, value });
      return this;
    },
    in(column, values) {
      filters.push({ table, method: "in", column, values });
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

test("numbered curriculum filters require a valid position and a specific class", async () => {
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
  const cases = [
    ["resource=curriculum&className=7e&unitPosition=0", "invalid_unit_position"],
    ["resource=students&className=7e&unitPosition=3", "invalid_unit_position"],
    ["resource=curriculum&unitPosition=3", "class_required"],
  ];

  for (const [parameters, expectedCode] of cases) {
    const response = await handler(
      new Request(`https://teacherhub.test/api/ai/teacher-data?${parameters}`),
    );
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, expectedCode);
  }
  assert.equal(queried, false);
});

test("numbered curriculum requests return only that unit and its lessons", async () => {
  const filters = [];
  const data = {
    classes: [
      { id: "class-7e", name: "7e", section: null, is_active: true, subject_id: "informatics" },
    ],
    units: [{ id: "unit-3", class_id: "class-7e", title: "Unit Three", position: 3 }],
    topics: [{ id: "topic-3", unit_id: "unit-3", title: "Topic Three", position: 1 }],
    lessons: [{ id: "lesson-3", class_id: "class-7e", unit_id: "unit-3", title: "Lesson Three" }],
  };
  const handler = createTeacherDataGetHandler({
    authenticate: async () => ({
      userId: "teacher-1",
      accessToken: "user-access-token",
      supabase: {
        from(table) {
          return queryResult({ data: data[table] ?? [], error: null }, filters, table);
        },
      },
    }),
  });

  const response = await handler(
    new Request(
      "https://teacherhub.test/api/ai/teacher-data?resource=curriculum&className=7e&unitPosition=3",
    ),
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(
    body.data.units.map((unit) => unit.title),
    ["Unit Three"],
  );
  assert.deepEqual(
    body.data.lessons.map((lesson) => lesson.title),
    ["Lesson Three"],
  );
  assert.ok(
    filters.some(
      (filter) =>
        filter.table === "units" &&
        filter.method === "eq" &&
        filter.column === "position" &&
        filter.value === 3,
    ),
  );
  assert.ok(
    filters.some(
      (filter) =>
        filter.table === "lessons" &&
        filter.method === "in" &&
        filter.column === "unit_id" &&
        filter.values.includes("unit-3"),
    ),
  );
});
