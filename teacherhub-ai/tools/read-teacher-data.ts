import { FunctionTool } from "@google/adk";
import { z } from "zod";

const parameters = z
  .object({
    resource: z
      .enum([
        "overview",
        "classes",
        "students",
        "curriculum",
        "assessments",
        "grades",
        "attendance",
        "calendar",
        "settings",
        "profile",
      ])
      .describe("Which TeacherHub data to read."),
    className: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .optional()
      .describe(
        "Use a class name to limit student, curriculum, grade, attendance, or calendar data.",
      ),
    section: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .optional()
      .describe("Use a class section when more than one class has the same name."),
    unitPosition: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        "For a question about a numbered curriculum unit, use its 1-based position to load only that unit and its topics and lessons.",
      ),
  })
  .strict();

export type ReadTeacherDataInput = z.infer<typeof parameters>;

export type ReadTeacherDataOptions = {
  accessToken?: string | undefined;
  teacherHubBaseUrl?: string | undefined;
  fetchImplementation?: typeof fetch;
};

function errorMessage(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || !("error" in value)) return undefined;
  return typeof value.error === "string" ? value.error : undefined;
}

export function createReadTeacherDataTool(options: ReadTeacherDataOptions) {
  const fetchImplementation = options.fetchImplementation ?? fetch;
  return new FunctionTool({
    name: "read_teacherhub_data",
    description:
      "Read the authenticated teacher's own TeacherHub data. Use this for factual questions " +
      "about their classes, students, curriculum, assessments, grades, attendance, calendar, " +
      "settings (including school information, academic years and periods, subjects, evaluation " +
      "types, and grade weights), or their own profile. For course preparation based on the " +
      "teacher's plan, read the curriculum. " +
      "For a question about a specific numbered unit, provide its 1-based unitPosition and className " +
      "instead of loading the entire curriculum. " +
      "For grades and attendance, specify a class name. Use only the requested data and never " +
      "claim to have read records unless this tool succeeds.",
    parameters,
    execute: async (input) => {
      const accessToken = options.accessToken;
      const teacherHubBaseUrl = options.teacherHubBaseUrl;
      if (!accessToken || !teacherHubBaseUrl) {
        throw new Error("An authenticated TeacherHub request context is required.");
      }

      const endpoint = new URL("/api/ai/teacher-data", teacherHubBaseUrl);
      const isLocalHttp =
        endpoint.protocol === "http:" && ["localhost", "127.0.0.1"].includes(endpoint.hostname);
      if (endpoint.protocol !== "https:" && !isLocalHttp) {
        throw new Error("The TeacherHub data endpoint must use HTTPS.");
      }
      endpoint.searchParams.set("resource", input.resource);
      if (input.className) endpoint.searchParams.set("className", input.className);
      if (input.section) endpoint.searchParams.set("section", input.section);
      if (input.unitPosition !== undefined) {
        endpoint.searchParams.set("unitPosition", String(input.unitPosition));
      }

      const response = await fetchImplementation(endpoint, {
        method: "GET",
        headers: { authorization: `Bearer ${accessToken}` },
      });
      const text = await response.text();
      if (new TextEncoder().encode(text).byteLength > 48_000) {
        throw new Error(
          input.resource === "curriculum" && input.unitPosition === undefined
            ? "The curriculum response is too large. Retry with the class name and unitPosition (the 1-based unit number)."
            : "The selected TeacherHub data is too large to return in one response.",
        );
      }

      let result: unknown;
      try {
        result = JSON.parse(text);
      } catch {
        throw new Error("TeacherHub returned an invalid data response.");
      }
      if (!response.ok) {
        throw new Error(errorMessage(result) ?? "TeacherHub data could not be loaded.");
      }
      return result;
    },
  });
}
