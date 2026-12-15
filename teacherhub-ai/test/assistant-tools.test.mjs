import assert from "node:assert/strict";
import test from "node:test";

import { BaseLlm, InMemorySessionService } from "@google/adk";
import { createAiChatHandler } from "../chat-api.ts";
import {
  createTeacherHubEvaluationTool,
  createTeacherHubGradeImportTool,
} from "../tools/manage-teacherhub-assessments.ts";
import { createReadTeacherDataTool } from "../tools/read-teacher-data.ts";
import { teacherSettingsChangeSchema } from "../../src/lib/ai/teacher-settings-contracts.ts";

const serviceToken = "test-service-token";
const accessToken = "test.teacher.access.token";

class ToolCallingModel extends BaseLlm {
  constructor(toolName, args, finalText) {
    super({ model: "teacherhub-tool-test" });
    this.toolName = toolName;
    this.args = args;
    this.finalText = finalText;
    this.calls = 0;
  }

  async *generateContentAsync() {
    this.calls += 1;
    if (this.calls === 1) {
      yield {
        content: {
          role: "model",
          parts: [
            {
              functionCall: {
                id: `${this.toolName}-call-1`,
                name: this.toolName,
                args: this.args,
              },
            },
          ],
        },
        turnComplete: true,
      };
      return;
    }

    yield {
      content: { role: "model", parts: [{ text: this.finalText }] },
      turnComplete: true,
    };
  }

  async connect() {
    throw new Error("The test model does not support live connections.");
  }
}

function createRequest(body) {
  return new Request("https://ai.test/api/chat", {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
      "x-teacherhub-ai-service-token": serviceToken,
    },
    body: JSON.stringify(body),
  });
}

function createHarness({ model, fetchImplementation }) {
  return createAiChatHandler({
    authenticate: async () => ({ userId: "teacher-user-1", accessToken }),
    sessionService: new InMemorySessionService(),
    serviceToken,
    teacherHubBaseUrl: "https://teacherhub.test",
    model,
    fetchImplementation,
    now: () => Date.now(),
  });
}

test("the curriculum tool uses Gemini-supported constraints for numbered units", () => {
  const tool = createReadTeacherDataTool({});
  const unitPositionSchema = tool._getDeclaration().parameters.properties.unitPosition;

  assert.equal(unitPositionSchema.minimum, 1);
  assert.equal("exclusiveMinimum" in unitPositionSchema, false);
});

test("evaluation tool uses Gemini-compatible positive-number constraints", async () => {
  const tool = createTeacherHubEvaluationTool();
  const properties = tool._getDeclaration().parameters.properties;
  for (const field of ["max_grade", "weight"]) {
    assert.equal(properties[field].minimum, 0);
    assert.equal("exclusiveMinimum" in properties[field], false);
  }

  const validAction = {
    operation: "create_evaluation",
    class: { id: "11111111-1111-4111-8111-111111111111", name: "7e" },
    evaluation_type: { id: "22222222-2222-4222-8222-222222222222", name: "Test" },
    title: "Unit 3 Test",
    max_grade: 20,
    weight: 1,
  };
  for (const field of ["max_grade", "weight"]) {
    await assert.rejects(() =>
      tool.runAsync({ args: { ...validAction, [field]: 0 }, toolContext: {} }),
    );
  }
});

test("grade import tool permits a blank last name for a single-name student", () => {
  const tool = createTeacherHubGradeImportTool();
  const lastNameSchema = tool._getDeclaration().parameters.properties.rows.items.properties.last_name;

  assert.equal(lastNameSchema.type, "STRING");
  assert.equal("minLength" in lastNameSchema, false);
});

test("the assistant reads authenticated curriculum context before answering", async () => {
  const model = new ToolCallingModel(
    "read_teacherhub_data",
    { resource: "curriculum", className: "Grade 7", section: "A" },
    "Here is a lesson based on your curriculum.",
  );
  const requests = [];
  const handler = createHarness({
    model,
    fetchImplementation: async (url, init) => {
      requests.push({ url: String(url), init });
      return Response.json({
        resource: "curriculum",
        data: { units: [{ title: "Fractions" }], lessons: [] },
      });
    },
  });

  const response = await handler(createRequest({ message: "Use my curriculum to plan a lesson." }));
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(requests.length, 1);
  assert.equal(
    requests[0].url,
    "https://teacherhub.test/api/ai/teacher-data?resource=curriculum&className=Grade+7&section=A",
  );
  assert.equal(requests[0].init.headers.authorization, `Bearer ${accessToken}`);
  assert.match(body.messages.at(-1).text, /based on your curriculum/);
});

test("the curriculum tool can request a specific numbered unit", async () => {
  const model = new ToolCallingModel(
    "read_teacherhub_data",
    { resource: "curriculum", className: "7e", unitPosition: 3 },
    "The third unit is Data and Information.",
  );
  const requests = [];
  const handler = createHarness({
    model,
    fetchImplementation: async (url) => {
      requests.push(String(url));
      return Response.json({
        resource: "curriculum",
        data: { units: [{ position: 3, title: "Data and Information" }], topics: [], lessons: [] },
      });
    },
  });

  const response = await handler(
    createRequest({ message: "What is the third unit in the curriculum for class 7e?" }),
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(requests, [
    "https://teacherhub.test/api/ai/teacher-data?resource=curriculum&className=7e&unitPosition=3",
  ]);
  assert.match(body.messages.at(-1).text, /Data and Information/);
});

test("the assistant searches owner-scoped memories and prior conversations", async () => {
  const model = new ToolCallingModel(
    "search_teacher_context",
    { query: "fractions", source: "all" },
    "You previously planned a fractions unit.",
  );
  const requests = [];
  const handler = createHarness({
    model,
    fetchImplementation: async (url, init) => {
      requests.push({ url: String(url), init });
      return Response.json({
        memories: [{ category: "project", title: "Fractions unit" }],
        conversations: [{ session_id: "conversation-1", title: "Fractions" }],
      });
    },
  });

  const response = await handler(
    createRequest({ message: "Can we continue the fractions project we discussed?" }),
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(requests.length, 1);
  assert.equal(
    requests[0].url,
    "https://teacherhub.test/api/ai/teacher-context?source=all&query=fractions",
  );
  assert.equal(requests[0].init.headers.authorization, `Bearer ${accessToken}`);
  assert.match(body.messages.at(-1).text, /fractions unit/);
});

test("theme changes pause for approval and only return an action after confirmation", async () => {
  const model = new ToolCallingModel("set_theme", { theme: "dark" }, "Your display theme is dark.");
  const handler = createHarness({
    model,
    fetchImplementation: async () => {
      throw new Error("Theme changes must not call a server endpoint.");
    },
  });

  const pendingResponse = await handler(createRequest({ message: "Set my theme to dark." }));
  const pending = await pendingResponse.json();
  assert.equal(pendingResponse.status, 200);
  assert.equal(pending.pendingConfirmations.length, 1);
  assert.equal(pending.pendingConfirmations[0].toolName, "set_theme");
  assert.equal(pending.pendingConfirmations[0].theme, "dark");
  assert.deepEqual(pending.clientActions, []);

  const confirmedResponse = await handler(
    createRequest({
      sessionId: pending.sessionId,
      confirmation: {
        interruptId: pending.pendingConfirmations[0].interruptId,
        confirmed: true,
      },
    }),
  );
  const confirmed = await confirmedResponse.json();

  assert.equal(confirmedResponse.status, 200);
  assert.deepEqual(confirmed.clientActions, [{ type: "set_theme", theme: "dark" }]);
  assert.equal(confirmed.pendingConfirmations.length, 0);
});

test("declining a theme change does not return a browser action", async () => {
  const model = new ToolCallingModel("set_theme", { theme: "dark" }, "No theme change was made.");
  const handler = createHarness({
    model,
    fetchImplementation: async () => {
      throw new Error("Theme changes must not call a server endpoint.");
    },
  });

  const pendingResponse = await handler(createRequest({ message: "Set my theme to dark." }));
  const pending = await pendingResponse.json();
  const declinedResponse = await handler(
    createRequest({
      sessionId: pending.sessionId,
      confirmation: {
        interruptId: pending.pendingConfirmations[0].interruptId,
        confirmed: false,
      },
    }),
  );
  const declined = await declinedResponse.json();

  assert.equal(declinedResponse.status, 200);
  assert.deepEqual(declined.clientActions, []);
});

test("language changes pause for approval and only return an action after confirmation", async () => {
  const model = new ToolCallingModel(
    "set_language",
    { language: "fr" },
    "The interface language is now French.",
  );
  const handler = createHarness({
    model,
    fetchImplementation: async () => {
      throw new Error("Language changes must not call a server endpoint.");
    },
  });

  const pendingResponse = await handler(
    createRequest({ message: "Change the language to French." }),
  );
  const pending = await pendingResponse.json();
  assert.equal(pendingResponse.status, 200);
  assert.equal(pending.pendingConfirmations[0].language, "fr");

  const confirmedResponse = await handler(
    createRequest({
      sessionId: pending.sessionId,
      confirmation: {
        interruptId: pending.pendingConfirmations[0].interruptId,
        confirmed: true,
      },
    }),
  );
  const confirmed = await confirmedResponse.json();

  assert.equal(confirmedResponse.status, 200);
  assert.deepEqual(confirmed.clientActions, [{ type: "set_language", language: "fr" }]);
});

test("settings changes pause for approval before calling the authenticated endpoint", async () => {
  const model = new ToolCallingModel(
    "manage_teacherhub_settings",
    { change: { operation: "update_profile_name", full_name: "A Teacher" } },
    "Your profile name was updated.",
  );
  const requests = [];
  const handler = createHarness({
    model,
    fetchImplementation: async (url, init) => {
      requests.push({ url: String(url), init });
      return Response.json({ updated: true });
    },
  });

  const pendingResponse = await handler(
    createRequest({ message: "Change my profile name to A Teacher." }),
  );
  const pending = await pendingResponse.json();
  assert.equal(pendingResponse.status, 200);
  assert.equal(pending.pendingConfirmations[0].change.title, "Update your profile");
  assert.equal(requests.length, 0);

  const confirmedResponse = await handler(
    createRequest({
      sessionId: pending.sessionId,
      confirmation: {
        interruptId: pending.pendingConfirmations[0].interruptId,
        confirmed: true,
      },
    }),
  );
  const confirmed = await confirmedResponse.json();

  assert.equal(confirmedResponse.status, 200);
  assert.equal(confirmed.dataChanged, true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://teacherhub.test/api/ai/teacher-data");
  assert.equal(requests[0].init.headers.authorization, `Bearer ${accessToken}`);
  assert.deepEqual(JSON.parse(requests[0].init.body), {
    operation: "update_profile_name",
    full_name: "A Teacher",
  });
});

test("evaluation creation pauses for approval before saving to TeacherHub", async () => {
  const action = {
    operation: "create_evaluation",
    class: {
      id: "11111111-1111-4111-8111-111111111111",
      name: "7e",
      section: null,
    },
    evaluation_type: {
      id: "22222222-2222-4222-8222-222222222222",
      name: "Test",
    },
    period: {
      id: "33333333-3333-4333-8333-333333333333",
      name: "Control 2",
    },
    unit: {
      id: "44444444-4444-4444-8444-444444444444",
      name: "Unit 3",
    },
    title: "Unit 3 Test",
    description: null,
    instructions: null,
    date: "2026-12-14",
    max_grade: 20,
    weight: 1,
  };
  const requests = [];
  const handler = createHarness({
    model: new ToolCallingModel(
      "create_teacherhub_evaluation",
      action,
      "The evaluation was saved.",
    ),
    fetchImplementation: async (url, init) => {
      requests.push({ url: String(url), init });
      return Response.json({ dataChanged: true, operation: "create_evaluation" });
    },
  });

  const pendingResponse = await handler(
    createRequest({ message: "Create a Unit 3 test for class 7e." }),
  );
  const pending = await pendingResponse.json();
  assert.equal(pendingResponse.status, 200);
  assert.equal(pending.pendingConfirmations[0].change.title, "Create evaluation");
  assert.match(pending.pendingConfirmations[0].change.summary, /Maximum grade: 20/);
  assert.equal(requests.length, 0);

  const confirmedResponse = await handler(
    createRequest({
      sessionId: pending.sessionId,
      confirmation: {
        interruptId: pending.pendingConfirmations[0].interruptId,
        confirmed: true,
      },
    }),
  );
  const confirmed = await confirmedResponse.json();

  assert.equal(confirmedResponse.status, 200);
  assert.equal(confirmed.dataChanged, true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://teacherhub.test/api/ai/teacher-assessments");
  assert.equal(requests[0].init.headers.authorization, `Bearer ${accessToken}`);
  assert.deepEqual(JSON.parse(requests[0].init.body), action);
});

test("settings contracts reject attempts to change the account role", () => {
  const result = teacherSettingsChangeSchema.safeParse({
    operation: "update_profile_name",
    full_name: "A Teacher",
    role: "admin",
  });

  assert.equal(result.success, false);
});
