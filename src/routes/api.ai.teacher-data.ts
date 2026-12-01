import { createFileRoute } from "@tanstack/react-router";
import { env } from "cloudflare:workers";

import { authenticateCalendarRequest } from "@/lib/server/calendar-event-endpoint";
import { createTeacherDataGetHandler } from "@/lib/server/teacher-data-endpoint";
import { createTeacherSettingsPostHandler } from "@/lib/server/teacher-settings-endpoint";

const handleTeacherDataGet = createTeacherDataGetHandler({
  authenticate: (request) => authenticateCalendarRequest(request, env),
});
const handleTeacherSettingsPost = createTeacherSettingsPostHandler({
  authenticate: (request) => authenticateCalendarRequest(request, env),
  confirmationSecret: env.TEACHERHUB_AI_SERVICE_TOKEN,
});

export const Route = createFileRoute("/api/ai/teacher-data")({
  server: {
    handlers: {
      GET: ({ request }) => handleTeacherDataGet(request),
      POST: ({ request }) => handleTeacherSettingsPost(request),
    },
  },
});
