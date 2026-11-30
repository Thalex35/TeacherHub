# TeacherHub AI service

The ADK agent runs as an independent Node service. The Teacher Desk app calls it through its authenticated server function; the browser never calls this service directly or receives the Gemini API key or shared service token.

The assistant can read bounded, user-scoped TeacherHub workspace data for factual questions and curriculum-based lesson planning. It can also prepare calendar events and change the user's display theme; those changes require explicit confirmation. Relevant records returned by the authenticated data endpoint are sent to Google GenAI as tool context. The app privacy policy describes this processing.

## Railway deployment

Create a Railway service for this repository and set its **Root Directory** to `/`.
The AI service imports shared authentication and calendar code from the repository's
`src/` directory, so Railway must include the repository root in its deployment.
The root `railway.json` installs and runs the service package from `teacherhub-ai/`.
Configure:

- **Builder:** Railpack (Railway's default builder).
- **Build command:** `cd teacherhub-ai && npm ci && npm run typecheck`.
- **Start command:** `cd teacherhub-ai && npm run start:service`.
- **Healthcheck path:** `/health`.
- **Node.js:** `>=22.18.0`, as declared in `package.json`.
- **Replicas:** one service instance. Per-session request locks are held in memory and are not shared across replicas.

The server binds to `0.0.0.0` by default and listens on Railway's `PORT`. `AI_HOST` and `AI_PORT` are local-development fallbacks; `PORT` takes precedence. Production startup does not read a `.env` file.

Before enabling chat history, apply `supabase/migrations/20261129200000_add_teacher_ai_conversation_history.sql` to the TeacherHub Supabase project. Conversation history and pending confirmations are stored per user and survive service restarts; users can delete conversations from the app.

Set these variables in the Railway service's Variables settings:

| Variable                      | Requirement                                                                                          |
| ----------------------------- | ---------------------------------------------------------------------------------------------------- |
| `GOOGLE_GENAI_API_KEY`        | Google GenAI API key used by the ADK agent.                                                          |
| `SUPABASE_URL`                | TeacherHub Supabase project URL.                                                                     |
| `SUPABASE_PUBLISHABLE_KEY`    | Supabase publishable key used to verify user-scoped requests. Never use a service-role key here.     |
| `TEACHERHUB_BASE_URL`         | Public HTTPS origin of the deployed TeacherHub app, used by the calendar and user-scoped data tools. |
| `TEACHERHUB_AI_SERVICE_TOKEN` | High-entropy shared secret. Keep this server-side.                                                   |

After deployment, set `TEACHERHUB_AI_SERVICE_URL` to the Railway service's public HTTPS origin and set the exact same `TEACHERHUB_AI_SERVICE_TOKEN` in TeacherHub's Vercel server environment. Configure the app variables for every Vercel environment where the assistant should be available. Do not expose the shared token as a `VITE_*` variable.

Railway's generated public domain supplies HTTPS; no TLS termination or port should be hard-coded in `TEACHERHUB_AI_SERVICE_URL`. Do not deploy until the Vercel URL, Supabase settings, and matching shared token are configured.

## Local setup

1. Copy `.env.example` to `.env` and fill the five required variables above. For local HTTP, `SUPABASE_URL` and `TEACHERHUB_BASE_URL` may use `localhost` or `127.0.0.1`.
2. Set `TEACHERHUB_AI_SERVICE_URL` and the same `TEACHERHUB_AI_SERVICE_TOKEN` in the TeacherHub server environment. Do not set or copy a service-role key into this package.
3. Start TeacherHub and run `npm run serve` from this directory. This development command loads `.env`; `npm run start:service` does not.

The service validates required environment variables at startup and reports missing or malformed names without printing secret values. `GET /health` returns HTTP 200 when the process is running.

The ADK session store persists conversations and events in Supabase, scoped by verified user ID. Authentication, confirmation/cancellation, user-scoped data reads, and idempotent calendar event creation remain enforced by the existing request flow.
