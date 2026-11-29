import { createServerFn } from "@tanstack/react-start";
import { env } from "cloudflare:workers";

export const getCalendarWritesDisabled = createServerFn({ method: "GET" }).handler(
  () => env.TEACHERHUB_PREVIEW_DISABLE_CALENDAR_WRITES === "true",
);
