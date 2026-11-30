import { createFileRoute } from "@tanstack/react-router";

import { TeacherAssistantWorkspace } from "@/components/teacher-assistant-ui";

export const Route = createFileRoute("/_authenticated/ai-assistant")({
  component: TeacherAssistantWorkspace,
});
