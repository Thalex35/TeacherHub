import { createFileRoute } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  Bot,
  CalendarDays,
  History,
  Languages,
  LoaderCircle,
  Palette,
  Plus,
  Send,
  Settings2,
  Sparkles,
  Trash2,
  UserRound,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import remarkGfm from "remark-gfm";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import {
  deleteTeacherAssistantSession,
  listTeacherAssistantSessions,
  loadTeacherAssistantSession,
  sendTeacherAssistantTurn,
} from "@/lib/ai/assistant-server-function";
import type {
  AssistantActionResult,
  AssistantSessionSummary,
  AssistantTurnResponse,
} from "@/lib/ai/assistant-contracts";
import { setLanguage } from "@/lib/i18n";

export const Route = createFileRoute("/_authenticated/ai-assistant")({
  component: TeacherAssistantPage,
});

type ChatMessage = NonNullable<AssistantTurnResponse["messages"]>[number];
type PendingConfirmation = NonNullable<AssistantTurnResponse["pendingConfirmations"]>[number];
const HISTORY_PAGE_SIZE = 30;

const examplePrompts = [
  "How many active students do I have?",
  "Use my curriculum to prepare a 45-minute lesson for one of my classes.",
  "Set my TeacherHub theme to dark.",
  "Create an event for November 20 at 9:00 AM called Evaluation Informatique for Grade 7 A.",
  "Help me plan a short lesson about fractions.",
  "Suggest a classroom activity for tomorrow.",
];

function TeacherAssistantPage() {
  const queryClient = useQueryClient();
  const [sessionId, setSessionId] = useState<string>();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [sessions, setSessions] = useState<AssistantSessionSummary[]>([]);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyMoreLoading, setHistoryMoreLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [deletingSessionId, setDeletingSessionId] = useState<string>();
  const [pendingConfirmations, setPendingConfirmations] = useState<PendingConfirmation[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const endOfMessages = useRef<HTMLDivElement>(null);
  const messageForm = useRef<HTMLFormElement>(null);

  const refreshHistory = useCallback(async (offset = 0) => {
    if (offset === 0) setHistoryLoading(true);
    else setHistoryMoreLoading(true);
    setHistoryError("");
    try {
      const result = await listTeacherAssistantSessions({
        data: { offset, limit: HISTORY_PAGE_SIZE },
      });
      if (!result.ok) throw new Error(result.error.message);
      setSessions((current) =>
        offset === 0 ? result.data.sessions : [...current, ...result.data.sessions],
      );
      setHistoryTotal(result.data.totalItems);
    } catch (historyLoadError) {
      setHistoryError(
        historyLoadError instanceof Error
          ? historyLoadError.message
          : "Conversation history could not be loaded.",
      );
    } finally {
      if (offset === 0) setHistoryLoading(false);
      else setHistoryMoreLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshHistory();
  }, [refreshHistory]);

  useEffect(() => {
    endOfMessages.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, pendingConfirmations, busy]);

  const applyResponse = (response: AssistantTurnResponse) => {
    if (response.sessionId) setSessionId(response.sessionId);
    setMessages(response.messages ?? []);
    setPendingConfirmations(response.pendingConfirmations ?? []);
    if ((response.createdEvents?.length ?? 0) > 0) {
      void queryClient.invalidateQueries({ queryKey: ["calendar_events"] });
      setStatus("The event was created and saved to your TeacherHub calendar.");
    }
    if (response.dataChanged) {
      void queryClient.invalidateQueries();
      setStatus("Your TeacherHub settings were updated.");
    }
    for (const action of response.clientActions ?? []) {
      try {
        if (action.type === "set_theme") {
          applyUserTheme(action.theme);
          setStatus(`Your TeacherHub theme is now ${action.theme}.`);
        } else {
          setLanguage(action.language);
          setStatus(`Your TeacherHub interface language is now ${languageName(action.language)}.`);
        }
      } catch {
        setError("The approved preference change could not be applied in this browser.");
      }
    }
    if (response.warning) setError(response.warning);
    void refreshHistory();
  };

  const handleResult = (result: AssistantActionResult) => {
    if (result.response) applyResponse(result.response);
    if (!result.ok) setError(result.error.message);
  };

  const sendMessage = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    const message = draft.trim();
    if (!message || busy || pendingConfirmations.length > 0) return;

    setDraft("");
    setError("");
    setStatus("");
    setBusy(true);
    try {
      handleResult(
        await sendTeacherAssistantTurn({
          data: { message, ...(sessionId ? { sessionId } : {}) },
        }),
      );
    } catch (sendError) {
      setError(
        sendError instanceof Error
          ? sendError.message
          : "The assistant could not be reached. Please try again.",
      );
    } finally {
      setBusy(false);
    }
  };

  const answerConfirmation = async (confirmation: PendingConfirmation, confirmed: boolean) => {
    if (busy || !sessionId) return;
    setError("");
    setStatus("");
    setBusy(true);
    try {
      const result = await sendTeacherAssistantTurn({
        data: {
          sessionId,
          confirmation: { interruptId: confirmation.interruptId, confirmed },
        },
      });
      handleResult(result);
      if (result.ok && !confirmed) {
        setStatus("The change was canceled. Nothing was changed.");
      }
    } catch (confirmationError) {
      setError(
        confirmationError instanceof Error
          ? confirmationError.message
          : "The confirmation could not be processed. Check your calendar before retrying.",
      );
    } finally {
      setBusy(false);
    }
  };

  const openConversation = async (conversation: AssistantSessionSummary) => {
    if (busy) return;
    setBusy(true);
    setHistoryError("");
    setError("");
    setStatus("");
    try {
      const result = await loadTeacherAssistantSession({
        data: { sessionId: conversation.id },
      });
      if (!result.ok) throw new Error(result.error.message);
      setSessionId(result.data.sessionId);
      setMessages(result.data.messages);
      setPendingConfirmations(result.data.pendingConfirmations);
      setDraft("");
    } catch (loadError) {
      setHistoryError(
        loadError instanceof Error ? loadError.message : "This conversation could not be opened.",
      );
    } finally {
      setBusy(false);
    }
  };

  const deleteConversation = async (conversation: AssistantSessionSummary) => {
    if (
      busy ||
      deletingSessionId ||
      !window.confirm(`Permanently delete "${conversation.title}"?`)
    ) {
      return;
    }
    setDeletingSessionId(conversation.id);
    setHistoryError("");
    try {
      const result = await deleteTeacherAssistantSession({
        data: { sessionId: conversation.id },
      });
      if (!result.ok) throw new Error(result.error.message);
      setSessions((current) => current.filter((item) => item.id !== conversation.id));
      setHistoryTotal((current) => Math.max(0, current - 1));
      if (sessionId === conversation.id) {
        setSessionId(undefined);
        setMessages([]);
        setPendingConfirmations([]);
        setDraft("");
        setError("");
        setStatus("");
      }
    } catch (deleteError) {
      setHistoryError(
        deleteError instanceof Error
          ? deleteError.message
          : "This conversation could not be deleted.",
      );
    } finally {
      setDeletingSessionId(undefined);
    }
  };

  const startNewConversation = () => {
    setSessionId(undefined);
    setMessages([]);
    setPendingConfirmations([]);
    setDraft("");
    setError("");
    setStatus("");
  };

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Sparkles className="size-5 text-primary" aria-hidden="true" />
            <h1 className="font-display text-2xl font-semibold">Teacher Desk AI</h1>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            Ask about your records, use your curriculum to plan lessons, or prepare a calendar
            event.
          </p>
        </div>
        <Button type="button" variant="outline" onClick={startNewConversation} disabled={busy}>
          <Plus className="size-4" />
          New conversation
        </Button>
      </header>

      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <History className="size-5 text-primary" aria-hidden="true" />
            <CardTitle className="text-base">Conversation history</CardTitle>
          </div>
          <CardDescription>
            Your conversations are private to your account. Delete any conversation whenever you
            want.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {historyError ? (
            <div className="flex flex-wrap items-center justify-between gap-2" role="alert">
              <p className="text-sm text-destructive">{historyError}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void refreshHistory()}
              >
                Try again
              </Button>
            </div>
          ) : null}
          {historyLoading ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
              <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
              Loading conversations…
            </p>
          ) : null}
          {!historyLoading && sessions.length === 0 && !historyError ? (
            <p className="text-sm text-muted-foreground">No saved conversations yet.</p>
          ) : null}
          {sessions.map((conversation) => (
            <div key={conversation.id} className="flex items-center gap-2">
              <button
                type="button"
                className={`min-w-0 flex-1 rounded-md border px-3 py-2 text-left transition-colors hover:bg-muted disabled:opacity-60 ${
                  conversation.id === sessionId ? "border-primary/50 bg-primary/5" : "border-border"
                }`}
                onClick={() => void openConversation(conversation)}
                disabled={busy}
                aria-current={conversation.id === sessionId ? "page" : undefined}
              >
                <span className="block truncate text-sm font-medium">{conversation.title}</span>
                <span className="block text-xs text-muted-foreground">
                  {formatConversationDate(conversation.updatedAt)}
                </span>
              </button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Delete conversation: ${conversation.title}`}
                title="Delete conversation"
                onClick={() => void deleteConversation(conversation)}
                disabled={busy || deletingSessionId !== undefined}
              >
                {deletingSessionId === conversation.id ? (
                  <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Trash2 className="size-4 text-muted-foreground" aria-hidden="true" />
                )}
              </Button>
            </div>
          ))}
          {sessions.length < historyTotal ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void refreshHistory(sessions.length)}
              disabled={historyMoreLoading}
            >
              {historyMoreLoading ? (
                <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
              ) : null}
              Load more
            </Button>
          ) : null}
        </CardContent>
      </Card>

      <Card className="overflow-hidden">
        <CardHeader className="border-b border-border bg-muted/30">
          <CardTitle className="text-base">Conversation</CardTitle>
          <CardDescription>
            Relevant workspace data may be sent to Google AI to answer your questions. Review and
            approve changes before Teacher Desk AI applies them.
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-4 p-4 sm:p-6">
          <div
            className="max-h-[55vh] min-h-72 space-y-4 overflow-y-auto"
            role="log"
            aria-live="polite"
            aria-relevant="additions text"
            aria-label="Assistant conversation"
          >
            {messages.length === 0 ? (
              <div className="mx-auto flex min-h-64 max-w-xl flex-col justify-center py-8">
                <div className="mb-4 flex items-center justify-center">
                  <span className="grid size-12 place-items-center rounded-full bg-primary/10 text-primary">
                    <Bot className="size-6" aria-hidden="true" />
                  </span>
                </div>
                <h2 className="text-center font-semibold">How can I help today?</h2>
                <p className="mt-1 text-center text-sm text-muted-foreground">
                  Try one of these prompts:
                </p>
                <div className="mt-4 grid gap-2">
                  {examplePrompts.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      className="rounded-lg border border-border bg-background px-3 py-2 text-left text-sm transition-colors hover:bg-muted"
                      onClick={() => setDraft(prompt)}
                      disabled={busy}
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((message) => (
                <article
                  key={message.id}
                  className={`flex gap-3 ${message.role === "user" ? "justify-end" : "justify-start"}`}
                >
                  {message.role === "assistant" ? (
                    <span className="mt-1 grid size-8 shrink-0 place-items-center rounded-full bg-primary/10 text-primary">
                      <Bot className="size-4" aria-hidden="true" />
                    </span>
                  ) : null}
                  <div
                    className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm ${
                      message.role === "user"
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-foreground"
                    }`}
                  >
                    <p className="mb-1 flex items-center gap-1.5 text-xs font-medium opacity-75">
                      {message.role === "user" ? (
                        <>
                          <UserRound className="size-3" aria-hidden="true" />
                          You
                        </>
                      ) : (
                        <>
                          <Bot className="size-3" aria-hidden="true" />
                          Teacher Desk AI
                        </>
                      )}
                    </p>
                    <div className="max-w-none break-words leading-6">
                      <ReactMarkdown
                        remarkPlugins={[remarkGfm]}
                        components={{
                          p: ({ children }) => (
                            <p className="my-3 whitespace-pre-wrap first:mt-0 last:mb-0">
                              {children}
                            </p>
                          ),
                          h1: ({ children }) => (
                            <h1 className="mb-2 mt-4 text-lg font-semibold first:mt-0">
                              {children}
                            </h1>
                          ),
                          h2: ({ children }) => (
                            <h2 className="mb-2 mt-4 text-base font-semibold first:mt-0">
                              {children}
                            </h2>
                          ),
                          h3: ({ children }) => (
                            <h3 className="mb-1.5 mt-3 text-sm font-semibold first:mt-0">
                              {children}
                            </h3>
                          ),
                          ul: ({ children }) => (
                            <ul className="my-3 list-disc space-y-1 pl-6">{children}</ul>
                          ),
                          ol: ({ children }) => (
                            <ol className="my-3 list-decimal space-y-1 pl-6">{children}</ol>
                          ),
                          li: ({ children }) => <li className="pl-1">{children}</li>,
                          strong: ({ children }) => (
                            <strong className="font-semibold">{children}</strong>
                          ),
                          blockquote: ({ children }) => (
                            <blockquote className="my-3 border-l-2 border-primary/40 pl-4 text-muted-foreground">
                              {children}
                            </blockquote>
                          ),
                          a: ({ href, children }) => (
                            <a
                              href={href}
                              target="_blank"
                              rel="noreferrer"
                              className="text-primary underline underline-offset-2"
                            >
                              {children}
                            </a>
                          ),
                          pre: ({ children }) => (
                            <pre className="my-3 overflow-x-auto rounded-md bg-background/80 p-3 text-xs leading-5">
                              {children}
                            </pre>
                          ),
                          code: ({ children }) => (
                            <code className="rounded bg-background/60 px-1 py-0.5 font-mono text-[0.9em]">
                              {children}
                            </code>
                          ),
                          table: ({ children }) => (
                            <table className="my-3 w-full border-collapse text-left text-xs">
                              {children}
                            </table>
                          ),
                          th: ({ children }) => (
                            <th className="border border-border px-2 py-1.5 font-semibold">
                              {children}
                            </th>
                          ),
                          td: ({ children }) => (
                            <td className="border border-border px-2 py-1.5">{children}</td>
                          ),
                          hr: () => <hr className="my-4 border-border" />,
                        }}
                      >
                        {message.text}
                      </ReactMarkdown>
                    </div>
                  </div>
                  {message.role === "user" ? (
                    <span className="mt-1 grid size-8 shrink-0 place-items-center rounded-full bg-secondary text-secondary-foreground">
                      <UserRound className="size-4" aria-hidden="true" />
                    </span>
                  ) : null}
                </article>
              ))
            )}

            {pendingConfirmations.map((confirmation) => (
              <ConfirmationCard
                key={confirmation.interruptId}
                confirmation={confirmation}
                busy={busy}
                onApprove={() => void answerConfirmation(confirmation, true)}
                onCancel={() => void answerConfirmation(confirmation, false)}
              />
            ))}

            {busy ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
                <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                {pendingConfirmations.length > 0 ? "Processing your decision…" : "Thinking…"}
              </div>
            ) : null}
            <div ref={endOfMessages} />
          </div>

          {status ? (
            <p className="rounded-md bg-primary/10 px-3 py-2 text-sm text-primary" role="status">
              {status}
            </p>
          ) : null}
          {error ? (
            <p
              className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
              role="alert"
            >
              {error}
            </p>
          ) : null}

          <form
            ref={messageForm}
            onSubmit={(event) => void sendMessage(event)}
            className="flex items-end gap-2"
          >
            <Textarea
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  messageForm.current?.requestSubmit();
                }
              }}
              placeholder={
                pendingConfirmations.length > 0
                  ? "Approve or cancel the pending change above to continue."
                  : "Message Teacher Desk AI… (Enter to send, Shift+Enter for a new line)"
              }
              aria-label="Message Teacher Desk AI"
              rows={2}
              maxLength={4_000}
              disabled={busy || pendingConfirmations.length > 0}
              className="min-h-12 resize-y"
            />
            <Button
              type="submit"
              size="icon"
              aria-label="Send message"
              disabled={busy || !draft.trim() || pendingConfirmations.length > 0}
            >
              {busy ? (
                <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
              ) : (
                <Send className="size-4" aria-hidden="true" />
              )}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

function ConfirmationCard({
  confirmation,
  busy,
  onApprove,
  onCancel,
}: {
  confirmation: PendingConfirmation;
  busy: boolean;
  onApprove: () => void;
  onCancel: () => void;
}) {
  const event = confirmation.event;
  const isLanguageChange = Boolean(confirmation.language);
  const hasSettingsChange = Boolean(confirmation.change);
  const title = event
    ? "Review calendar event"
    : isLanguageChange
      ? "Review language change"
      : hasSettingsChange
        ? "Review settings change"
        : "Review requested change";

  return (
    <Card className="border-primary/40 bg-primary/[0.03]">
      <CardHeader>
        <div className="flex items-center gap-2">
          {event ? (
            <CalendarDays className="size-5 text-primary" aria-hidden="true" />
          ) : isLanguageChange ? (
            <Languages className="size-5 text-primary" aria-hidden="true" />
          ) : hasSettingsChange ? (
            <Settings2 className="size-5 text-primary" aria-hidden="true" />
          ) : (
            <Palette className="size-5 text-primary" aria-hidden="true" />
          )}
          <CardTitle className="text-base">{title}</CardTitle>
        </div>
        <CardDescription>
          {event
            ? "Creating this event will save it to your TeacherHub calendar."
            : isLanguageChange
              ? "The interface language will only change on this device after you approve."
              : "This change will only be applied after you approve it."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {event ? (
          <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[9rem_1fr]">
            <dt className="font-medium text-muted-foreground">Title</dt>
            <dd className="break-words font-semibold">{event.title}</dd>
            <dt className="font-medium text-muted-foreground">Date</dt>
            <dd>{formatEventDate(event.event_date)}</dd>
            <dt className="font-medium text-muted-foreground">Start time</dt>
            <dd>{event.start_time ? formatEventTime(event.start_time) : "Not specified"}</dd>
            <dt className="font-medium text-muted-foreground">End time</dt>
            <dd>{event.end_time ? formatEventTime(event.end_time) : "Not specified"}</dd>
            <dt className="font-medium text-muted-foreground">Class</dt>
            <dd>
              {event.class_name
                ? `${event.class_name}${event.section ? ` ${event.section}` : ""}`
                : "All classes"}
            </dd>
            <dt className="font-medium text-muted-foreground">Event type</dt>
            <dd className="capitalize">{event.event_type}</dd>
            {event.description ? (
              <>
                <dt className="font-medium text-muted-foreground">Description</dt>
                <dd className="whitespace-pre-wrap break-words">{event.description}</dd>
              </>
            ) : null}
          </dl>
        ) : confirmation.change ? (
          <div className="space-y-2 text-sm">
            <p className="font-medium">{confirmation.change.title}</p>
            <p className="whitespace-pre-wrap text-muted-foreground">
              {confirmation.change.summary}
            </p>
          </div>
        ) : confirmation.language ? (
          <p className="text-sm">
            Change interface language to <strong>{languageName(confirmation.language)}</strong>.
          </p>
        ) : (
          <p className="whitespace-pre-wrap text-sm">{confirmation.message}</p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
          <Button type="button" onClick={onApprove} disabled={busy}>
            {busy ? <LoaderCircle className="size-4 animate-spin" /> : null}
            {event ? "Create Event" : "Apply Change"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function formatEventDate(value: string): string {
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat(undefined, {
        month: "long",
        day: "numeric",
        year: "numeric",
      }).format(date);
}

function formatEventTime(value: string): string {
  const [hours, minutes] = value.slice(0, 5).split(":").map(Number);
  if (hours === undefined || minutes === undefined) return value;
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return value;
  const hour12 = ((hours + 11) % 12) + 1;
  return `${hour12}:${String(minutes).padStart(2, "0")} ${hours < 12 ? "AM" : "PM"}`;
}

function formatConversationDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(date);
}

function languageName(language: "en" | "fr" | "ht"): string {
  switch (language) {
    case "en":
      return "English";
    case "fr":
      return "French";
    case "ht":
      return "Haitian Creole";
  }
}

function applyUserTheme(theme: "light" | "dark" | "system"): void {
  localStorage.setItem("teacherhub-user-theme", theme);
  const dark =
    theme === "dark" ||
    (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
}
