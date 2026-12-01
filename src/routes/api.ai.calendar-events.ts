import { createFileRoute } from "@tanstack/react-router";
import { env } from "cloudflare:workers";

import {
  authenticateCalendarRequest,
  createCalendarEventPostHandler,
  createSupabaseCalendarEventRepository,
} from "@/lib/server/calendar-event-endpoint";

const handleCalendarEventPost = createCalendarEventPostHandler({
  isWriteEnabled: () => env.TEACHERHUB_PREVIEW_DISABLE_CALENDAR_WRITES !== "true",
  confirmationSecret: env.TEACHERHUB_AI_SERVICE_TOKEN,
  authenticate: (request) => authenticateCalendarRequest(request, env),
  createRepository: createSupabaseCalendarEventRepository,
});

export const Route = createFileRoute("/api/ai/calendar-events")({
  server: {
    handlers: {
      POST: ({ request }) => handleCalendarEventPost(request),
    },
  },
});
