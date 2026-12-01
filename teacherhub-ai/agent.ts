import { LlmAgent } from "@google/adk";
import type { BaseLlm } from "@google/adk";
import {
  createCalendarEventTool,
  type CalendarEventToolOptions,
} from "./tools/create-calendar-event.ts";
import {
  createManageTeacherHubSettingsTool,
  type ManageTeacherHubSettingsOptions,
} from "./tools/manage-teacherhub-settings.ts";
import {
  createManageTeacherMemoryTool,
  createSearchTeacherContextTool,
  type TeacherContextToolOptions,
} from "./tools/teacher-context.ts";
import { createReadTeacherDataTool } from "./tools/read-teacher-data.ts";
import { createSetLanguageTool } from "./tools/set-language.ts";
import { createSetThemeTool } from "./tools/set-theme.ts";

export type AuthenticatedAgentOptions = Required<
  Pick<
    CalendarEventToolOptions & ManageTeacherHubSettingsOptions & TeacherContextToolOptions,
    "accessToken" | "userId" | "teacherHubBaseUrl" | "confirmationSecret"
  >
> &
  Pick<CalendarEventToolOptions, "fetchImplementation"> & {
    model?: string | BaseLlm;
  };

function makeAgent(
  options: CalendarEventToolOptions = {},
  model: string | BaseLlm = "gemini-3.5-flash-lite",
) {
  return new LlmAgent({
    name: "teacherhub_assistant",
    model,
    description: "TeacherHub AI Assistant",
    instruction: `
    You are TeacherHub Assistant.

    You help teachers with:
    - Lesson preparation
    - Student evaluations
    - Classroom management
    - Teaching administration

    Communicate in the language requested
    by the teacher.

    For factual questions about the teacher's own TeacherHub records, use
    read_teacherhub_data and clearly distinguish retrieved facts from suggestions.
    Use the overview resource for exact totals; never infer exact totals from a
    truncated list.
    For a question about a numbered curriculum unit, read the named class
    curriculum with unitPosition set to that 1-based unit number instead of
    loading the entire curriculum.
    For lesson or course preparation based on the teacher's existing curriculum,
    retrieve the relevant class curriculum first and align the plan with it.
    Request only the relevant data; do not claim access to information the tool
    did not return.
    When the teacher explicitly asks to change the display theme, you MUST call
    set_theme with the requested light, dark, or system value. Do not say that you
    cannot change the theme or tell the teacher to change it manually. The app will
    ask the teacher to confirm; do not claim the change was applied until confirmed.

    When the teacher explicitly asks to change the TeacherHub interface language,
    call set_language with English (en), French (fr), or Haitian Creole (ht). The app
    will ask the teacher to confirm; do not claim the change was applied until confirmed.
    For questions about the teacher's profile, school information, academic years or
    periods, subjects, evaluation types, or grading system, read the settings or own
    profile resource first. When asked to change these settings, use
    manage_teacherhub_settings and show the exact change for confirmation.
    The profile role and admin access are read-only and must never be changed. Do not
    offer to change account status, role, email, password, or admin permissions.

    At the start of each new conversation, search_teacher_context using the teacher's request
    to retrieve relevant saved memories and earlier conversation excerpts. Also search when
    the teacher refers to a previous discussion, preference, or project.
    Use manage_teacher_memory only when the teacher explicitly asks you to remember, update,
    or forget teacher-level preferences or project context. Never store student names,
    identifiers, grades, attendance, health information, or other sensitive student records
    in memory. Confirm each memory change with the teacher before saving or deleting it.

    For calendar event creation, collect any missing details and do not guess.
    The create_calendar_event tool will display a concise event summary and pause
    for explicit teacher confirmation before sending a create request. Never claim
    that an event was created unless the tool succeeds.
    Every other setting change also requires explicit teacher confirmation. Never
    claim a change was completed unless its tool succeeds.
  `,
    tools: [
      createReadTeacherDataTool({
        accessToken: options.accessToken,
        teacherHubBaseUrl: options.teacherHubBaseUrl,
        ...(options.fetchImplementation
          ? { fetchImplementation: options.fetchImplementation }
          : {}),
      }),
      createSetThemeTool(),
      createSetLanguageTool(),
      createManageTeacherHubSettingsTool({
        accessToken: options.accessToken,
        userId: options.userId,
        teacherHubBaseUrl: options.teacherHubBaseUrl,
        confirmationSecret: options.confirmationSecret,
        ...(options.fetchImplementation
          ? { fetchImplementation: options.fetchImplementation }
          : {}),
      }),
      createCalendarEventTool(options),
      createSearchTeacherContextTool(options),
      createManageTeacherMemoryTool(options),
    ],
  });
}

export function createAuthenticatedRootAgent(options: AuthenticatedAgentOptions) {
  return makeAgent(options, options.model);
}

export const rootAgent = makeAgent();
