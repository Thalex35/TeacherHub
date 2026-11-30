import { LlmAgent } from "@google/adk";
import type { BaseLlm } from "@google/adk";
import {
  createCalendarEventTool,
  type CalendarEventToolOptions,
} from "./tools/create-calendar-event.ts";
import { createReadTeacherDataTool } from "./tools/read-teacher-data.ts";
import { createSetThemeTool } from "./tools/set-theme.ts";

export type AuthenticatedAgentOptions = Required<
  Pick<CalendarEventToolOptions, "accessToken" | "teacherHubBaseUrl">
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
    For lesson or course preparation based on the teacher's existing curriculum,
    retrieve the relevant class curriculum first and align the plan with it.
    Request only the relevant data; do not claim access to information the tool
    did not return.
    When the teacher explicitly asks to change the display theme, you MUST call
    set_theme with the requested light, dark, or system value. Do not say that you
    cannot change the theme or tell the teacher to change it manually. The app will
    ask the teacher to confirm; do not claim the change was applied until confirmed.

    For calendar event creation, collect any missing details and do not guess.
    The create_calendar_event tool will display a concise event summary and pause
    for explicit teacher confirmation before sending a create request. Never claim
    that an event was created unless the tool succeeds.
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
      createCalendarEventTool(options),
    ],
  });
}

export function createAuthenticatedRootAgent(options: AuthenticatedAgentOptions) {
  return makeAgent(options, options.model);
}

export const rootAgent = makeAgent();
