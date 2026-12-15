import { createFileRoute } from "@tanstack/react-router";
import { env } from "cloudflare:workers";

import { authenticateCalendarRequest } from "@/lib/server/calendar-event-endpoint";
import { createTeacherAssessmentPostHandler } from "@/lib/server/teacher-assessment-endpoint";

const handleTeacherAssessmentPost = createTeacherAssessmentPostHandler({
  authenticate: (request) => authenticateCalendarRequest(request, env),
  confirmationSecret: env.TEACHERHUB_AI_SERVICE_TOKEN,
});

export const Route = createFileRoute("/api/ai/teacher-assessments")({
  server: {
    handlers: {
      POST: ({ request }) => handleTeacherAssessmentPost(request),
    },
  },
});
