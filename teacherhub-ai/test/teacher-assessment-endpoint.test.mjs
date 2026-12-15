import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { createTeacherAssessmentPostHandler } from "../../src/lib/server/teacher-assessment-endpoint.ts";
import { signTeacherAiConfirmation } from "../../src/lib/server/teacher-ai-confirmation.ts";

const confirmationSecret = "teacher-assessment-test-secret";
const teacherId = "teacher-1";
const classId = "11111111-1111-4111-8111-111111111111";
const assessmentId = "22222222-2222-4222-8222-222222222222";
const studentId = "33333333-3333-4333-8333-333333333333";
const typeId = "44444444-4444-4444-8444-444444444444";
const periodId = "55555555-5555-4555-8555-555555555555";
const unitId = "66666666-6666-4666-8666-666666666666";

function createSupabase(writes, students = null) {
  const records = {
    classes: [
      {
        id: classId,
        name: "7e",
        section: null,
        is_active: true,
        academic_year_id: "year-1",
      },
    ],
    evaluation_types: [{ id: typeId, name: "Test", is_active: true }],
    academic_periods: [{ id: periodId, name: "Control 2", academic_year_id: "year-1" }],
    units: [{ id: unitId, title: "Unit 3", class_id: classId }],
    assessments: [{ id: assessmentId, title: "Unit 3 Test", class_id: classId, max_grade: 20 }],
    students: students ?? [
      { id: studentId, first_name: "Ada", last_name: "Lovelace", class_id: classId },
    ],
  };

  return {
    from(table) {
      const filters = {};
      let upsertValues;
      const query = {
        select() {
          return this;
        },
        eq(column, value) {
          filters[column] = value;
          return this;
        },
        limit() {
          return this;
        },
        upsert(values, options) {
          upsertValues = values;
          writes.push({ table, values, options });
          return this;
        },
        maybeSingle() {
          if (upsertValues) {
            return Promise.resolve({
              data:
                table === "assessments"
                  ? {
                      id: assessmentId,
                      title: upsertValues.title,
                      date: upsertValues.date,
                      max_grade: upsertValues.max_grade,
                      weight: upsertValues.weight,
                    }
                  : null,
              error: null,
            });
          }
          const matches = (records[table] ?? []).filter((row) =>
            Object.entries(filters).every(([key, value]) => row[key] === value),
          );
          return Promise.resolve({ data: matches.length === 1 ? matches[0] : null, error: null });
        },
        then(resolve, reject) {
          const rows = (records[table] ?? []).filter((row) =>
            Object.entries(filters).every(([key, value]) => row[key] === value),
          );
          return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
        },
      };
      return query;
    },
  };
}

function makeHandler(writes, students) {
  return createTeacherAssessmentPostHandler({
    authenticate: async () => ({
      userId: teacherId,
      accessToken: "access-token",
      supabase: createSupabase(writes, students),
    }),
    confirmationSecret,
  });
}

async function postAction(handler, action, functionCallId) {
  const idempotencyKey = createHash("sha256")
    .update(`${teacherId}:${functionCallId}`)
    .digest("hex");
  const confirmation = await signTeacherAiConfirmation(
    confirmationSecret,
    teacherId,
    action.operation === "create_evaluation"
      ? "create_teacherhub_evaluation"
      : "import_teacherhub_grades",
    idempotencyKey,
    action,
  );
  return handler(
    new Request("https://teacherhub.test/api/ai/teacher-assessments", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": idempotencyKey,
        "x-teacherhub-ai-confirmation": confirmation,
      },
      body: JSON.stringify(action),
    }),
  );
}

test("confirmed evaluation creation verifies class, period, type and curriculum unit", async () => {
  const writes = [];
  const action = {
    operation: "create_evaluation",
    class: { id: classId, name: "7e", section: null },
    evaluation_type: { id: typeId, name: "Test" },
    period: { id: periodId, name: "Control 2" },
    unit: { id: unitId, name: "Unit 3" },
    title: "Unit 3 Test",
    description: null,
    instructions: null,
    date: "2026-12-14",
    max_grade: 20,
    weight: 1,
  };
  const response = await postAction(makeHandler(writes), action, "evaluation-call");
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.operation, "create_evaluation");
  assert.equal(writes.length, 1);
  assert.equal(writes[0].table, "assessments");
  assert.equal(writes[0].values.class_id, classId);
  assert.equal(writes[0].values.unit_id, unitId);
  assert.equal(writes[0].options.onConflict, "ai_tool_call_id");
});

test("grade imports reject scores above the evaluation maximum before saving", async () => {
  const writes = [];
  const handler = makeHandler(writes);
  const action = {
    operation: "import_grades",
    class: { id: classId, name: "7e", section: null },
    assessment: { id: assessmentId, name: "Unit 3 Test" },
    rows: [
      {
        first_name: "Ada",
        last_name: "Lovelace",
        class_name: "7e",
        score: 21,
      },
    ],
  };

  const invalidResponse = await postAction(handler, action, "invalid-grade-call");
  assert.equal(invalidResponse.status, 400);
  assert.equal((await invalidResponse.json()).code, "grade_exceeds_maximum");
  assert.equal(writes.length, 0);

  const validAction = {
    ...action,
    rows: [{ ...action.rows[0], score: 18 }],
  };
  const validResponse = await postAction(handler, validAction, "valid-grade-call");
  const body = await validResponse.json();

  assert.equal(validResponse.status, 200);
  assert.equal(body.result.imported, 1);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].table, "grades");
  assert.deepEqual(writes[0].values, [
    { assessment_id: assessmentId, student_id: studentId, score: 18 },
  ]);
  assert.equal(writes[0].options.onConflict, "assessment_id,student_id");
});

test("a single-name grade matches one unique first or last name only", async () => {
  const writes = [];
  const action = {
    operation: "import_grades",
    class: { id: classId, name: "7e", section: null },
    assessment: { id: assessmentId, name: "Unit 3 Test" },
    rows: [{ first_name: "Thalon", last_name: "", class_name: "7e", score: 14 }],
  };
  const uniqueStudent = {
    id: studentId,
    first_name: "Marie",
    last_name: "Thalon",
    class_id: classId,
  };
  const uniqueResponse = await postAction(
    makeHandler(writes, [uniqueStudent]),
    action,
    "single-name-grade-call",
  );
  assert.equal(uniqueResponse.status, 200);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].values[0].student_id, studentId);

  const ambiguousWrites = [];
  const ambiguousResponse = await postAction(
    makeHandler(ambiguousWrites, [
      uniqueStudent,
      {
        id: "77777777-7777-4777-8777-777777777777",
        first_name: "Thalon",
        last_name: "Jean",
        class_id: classId,
      },
    ]),
    action,
    "ambiguous-single-name-grade-call",
  );
  assert.equal(ambiguousResponse.status, 409);
  assert.equal((await ambiguousResponse.json()).code, "student_ambiguous");
  assert.equal(ambiguousWrites.length, 0);
});
