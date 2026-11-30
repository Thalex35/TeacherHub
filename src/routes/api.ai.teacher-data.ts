import { createFileRoute } from "@tanstack/react-router";
import { env } from "cloudflare:workers";

import { authenticateCalendarRequest } from "@/lib/server/calendar-event-endpoint";
import { createTeacherDataGetHandler } from "@/lib/server/teacher-data-endpoint";

const handleTeacherDataGet = createTeacherDataGetHandler({
  authenticate: (request) => authenticateCalendarRequest(request, env),
});

export const Route = createFileRoute("/api/ai/teacher-data")({
  server: {
    handlers: {
      GET: ({ request }) => handleTeacherDataGet(request),
    },
  },
});
