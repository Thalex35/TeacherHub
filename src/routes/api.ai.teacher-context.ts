import { createFileRoute } from "@tanstack/react-router";
import { env } from "cloudflare:workers";

import { authenticateCalendarRequest } from "@/lib/server/calendar-event-endpoint";
import {
  createTeacherAiContextGetHandler,
  createTeacherAiContextPostHandler,
} from "@/lib/server/teacher-ai-context-endpoint";

const dependencies = {
  authenticate: (request: Request) => authenticateCalendarRequest(request, env),
  confirmationSecret: env.TEACHERHUB_AI_SERVICE_TOKEN,
};

const handleGet = createTeacherAiContextGetHandler(dependencies);
const handlePost = createTeacherAiContextPostHandler(dependencies);

export const Route = createFileRoute("/api/ai/teacher-context")({
  server: {
    handlers: {
      GET: ({ request }) => handleGet(request),
      POST: ({ request }) => handlePost(request),
    },
  },
});
