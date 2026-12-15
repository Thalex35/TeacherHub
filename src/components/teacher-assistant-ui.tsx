import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  ArrowLeft,
  Bot,
  CalendarDays,
  ExternalLink,
  FileSpreadsheet,
  History,
  Languages,
  LoaderCircle,
  Palette,
  Plus,
  Search,
  Send,
  Settings2,
  Sparkles,
  Trash2,
  Upload,
  UserRound,
  X,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import remarkGfm from "remark-gfm";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useTeacherAssistant } from "@/components/teacher-assistant-context";
import type { AssistantSessionSummary, AssistantTurnResponse } from "@/lib/ai/assistant-contracts";
import type { GradeFileAttachment } from "@/lib/ai/teacher-assessment-contracts";
import { parseGradeImportFile } from "@/lib/grade-import";

type PendingConfirmation = NonNullable<AssistantTurnResponse["pendingConfirmations"]>[number];

const examplePrompts = [
  "Create an evaluation for class 7e, type test, in Control 2, Unit 3, with a maximum grade of 20.",
  "Import grades from my attached file into the Unit 3 test for class 7e.",
  "How many active students do I have?",
  "Use my curriculum to prepare a 45-minute lesson for one of my classes.",
  "Set my TeacherHub theme to dark.",
  "Create an event for November 20 at 9:00 AM called Evaluation Informatique for Grade 7 A.",
  "Help me plan a short lesson about fractions.",
  "Suggest a classroom activity for tomorrow.",
];

export function TeacherAssistantWorkspace() {
  const assistant = useTeacherAssistant();
  const [historyOpen, setHistoryOpen] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(min-width: 1024px)").matches,
  );
  const [search, setSearch] = useState("");

  const filteredSessions = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return query
      ? assistant.sessions.filter((session) => session.title.toLocaleLowerCase().includes(query))
      : assistant.sessions;
  }, [assistant.sessions, search]);

  return (
    <div className="flex h-[100dvh] min-h-0 flex-col overflow-hidden bg-background">
      <header className="flex h-16 shrink-0 items-center justify-between border-b border-border bg-card/70 px-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <Link
            to="/dashboard"
            className="grid size-9 shrink-0 place-items-center rounded-lg border border-border text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            aria-label="Back to TeacherHub"
            title="Back to TeacherHub"
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
          </Link>
          <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-primary/15 text-primary">
            <Sparkles className="size-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h1 className="truncate font-display text-sm font-semibold sm:text-base">
              Teacher Desk AI
            </h1>
            <p className="hidden text-xs text-muted-foreground sm:block">
              Your teaching workspace assistant
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="lg:hidden"
            onClick={() => setHistoryOpen(true)}
            aria-label="Show conversation history"
          >
            <History className="size-4" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="outline"
            className="hidden sm:inline-flex"
            onClick={assistant.startNewConversation}
            disabled={assistant.busy}
          >
            <Plus className="size-4" aria-hidden="true" />
            New conversation
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="sm:hidden"
            onClick={assistant.startNewConversation}
            disabled={assistant.busy}
            aria-label="New conversation"
          >
            <Plus className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </header>

      <div className="relative flex min-h-0 flex-1">
        <main className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="mx-auto flex w-full max-w-4xl items-center justify-between gap-3 px-4 py-4 sm:px-6">
              <div className="min-w-0">
                <h2 className="font-display text-lg font-semibold">Conversation</h2>
                <p className="text-sm text-muted-foreground">
                  Ask about your records, curriculum, or classroom planning.
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="hidden lg:inline-flex"
                onClick={() => setHistoryOpen((open) => !open)}
                aria-label={historyOpen ? "Hide conversation history" : "Show conversation history"}
              >
                <History className="size-4" aria-hidden="true" />
              </Button>
            </div>

            <ConversationPanel className="mx-auto w-full max-w-4xl flex-1 px-4 pb-4 sm:px-6" />
          </div>
        </main>

        {historyOpen ? (
          <>
            <button
              type="button"
              className="fixed inset-0 z-30 bg-background/70 backdrop-blur-sm lg:hidden"
              onClick={() => setHistoryOpen(false)}
              aria-label="Close conversation history"
            />
            <aside className="fixed inset-y-0 right-0 z-40 flex w-[min(88vw,22rem)] flex-col border-l border-border bg-card shadow-2xl lg:static lg:z-auto lg:w-80 lg:shrink-0 lg:shadow-none xl:w-[22rem]">
              <div className="flex h-16 shrink-0 items-center justify-between border-b border-border px-4">
                <div>
                  <h2 className="font-semibold">Conversation history</h2>
                  <p className="text-xs text-muted-foreground">Private to your account</p>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => setHistoryOpen(false)}
                  aria-label="Close conversation history"
                >
                  <X className="size-4" aria-hidden="true" />
                </Button>
              </div>

              <div className="border-b border-border p-3">
                <label className="relative block">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <Input
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="Search conversations"
                    className="pl-9"
                    aria-label="Search conversations"
                  />
                </label>
                {assistant.historyError ? (
                  <div className="mt-3 space-y-2" role="alert">
                    <p className="text-sm text-destructive">{assistant.historyError}</p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void assistant.refreshHistory()}
                    >
                      Try again
                    </Button>
                  </div>
                ) : null}
              </div>

              <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
                {assistant.historyLoading ? (
                  <p className="flex items-center gap-2 px-2 py-4 text-sm text-muted-foreground">
                    <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                    Loading conversations…
                  </p>
                ) : null}
                {!assistant.historyLoading && filteredSessions.length === 0 ? (
                  <p className="px-2 py-5 text-sm text-muted-foreground">
                    {search ? "No conversations match your search." : "No saved conversations yet."}
                  </p>
                ) : null}
                {filteredSessions.map((conversation) => (
                  <ConversationHistoryItem
                    key={conversation.id}
                    conversation={conversation}
                    active={conversation.id === assistant.sessionId}
                    busy={assistant.busy}
                    deleting={assistant.deletingSessionId === conversation.id}
                    onOpen={() => {
                      void assistant.openConversation(conversation);
                      setHistoryOpen(false);
                    }}
                    onDelete={() => void assistant.deleteConversation(conversation)}
                  />
                ))}
                {assistant.sessions.length < assistant.historyTotal ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full"
                    onClick={() => void assistant.refreshHistory(assistant.sessions.length)}
                    disabled={assistant.historyMoreLoading}
                  >
                    {assistant.historyMoreLoading ? (
                      <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                    ) : null}
                    Load more
                  </Button>
                ) : null}
              </div>

              <div className="border-t border-border p-3 sm:hidden">
                <Button
                  type="button"
                  variant="outline"
                  className="w-full"
                  onClick={() => {
                    assistant.startNewConversation();
                    setHistoryOpen(false);
                  }}
                  disabled={assistant.busy}
                >
                  <Plus className="size-4" aria-hidden="true" />
                  New conversation
                </Button>
              </div>
            </aside>
          </>
        ) : null}
      </div>
    </div>
  );
}

export function FloatingTeacherAssistant() {
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const assistant = useTeacherAssistant();
  const [open, setOpen] = useState(false);

  if (pathname === "/ai-assistant" || pathname.startsWith("/admin")) return null;

  return (
    <div className="fixed bottom-4 right-4 z-50 sm:bottom-6 sm:right-6">
      {open ? (
        <section
          role="dialog"
          aria-modal="false"
          aria-label="Teacher Desk AI assistant"
          className="fixed inset-2 flex flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl sm:absolute sm:inset-auto sm:bottom-16 sm:right-0 sm:h-[min(76vh,42rem)] sm:w-[min(25rem,calc(100vw-2rem))]"
        >
          <header className="flex h-14 shrink-0 items-center justify-between border-b border-border px-4">
            <div className="flex min-w-0 items-center gap-2">
              <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/15 text-primary">
                <Sparkles className="size-4" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h2 className="truncate text-sm font-semibold">Teacher Desk AI</h2>
                <p className="text-[11px] text-muted-foreground">Your workspace assistant</p>
              </div>
            </div>
            <div className="flex items-center">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => void navigate({ to: "/ai-assistant" })}
                aria-label="Open full AI workspace"
                title="Open full workspace"
              >
                <ExternalLink className="size-4" aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => setOpen(false)}
                aria-label="Close assistant"
              >
                <X className="size-4" aria-hidden="true" />
              </Button>
            </div>
          </header>
          <p className="border-b border-border px-4 py-2 text-xs text-muted-foreground">
            Conversation stays available as you move around TeacherHub.
          </p>
          <ConversationPanel className="min-h-0 flex-1 p-3" compact />
          <div className="flex shrink-0 items-center justify-between border-t border-border px-4 py-2 text-[11px] text-muted-foreground">
            <button
              type="button"
              className="inline-flex items-center gap-1.5 hover:text-foreground"
              onClick={() => void navigate({ to: "/ai-assistant" })}
            >
              <History className="size-3.5" aria-hidden="true" />
              Conversation history
            </button>
            <button
              type="button"
              className="hover:text-foreground"
              onClick={assistant.startNewConversation}
              disabled={assistant.busy}
            >
              New chat
            </button>
          </div>
        </section>
      ) : null}
      <Button
        type="button"
        size="icon"
        className={open ? "hidden" : "size-14 rounded-full shadow-xl shadow-primary/25"}
        onClick={() => setOpen((current) => !current)}
        aria-label={open ? "Close Teacher Desk AI" : "Open Teacher Desk AI"}
        aria-expanded={open}
      >
        <Sparkles className="size-5" aria-hidden="true" />
      </Button>
    </div>
  );
}

function ConversationPanel({
  className,
  compact = false,
}: {
  className?: string;
  compact?: boolean;
}) {
  const assistant = useTeacherAssistant();
  const endOfMessages = useRef<HTMLDivElement>(null);
  const messageForm = useRef<HTMLFormElement>(null);
  const gradeFileInput = useRef<HTMLInputElement>(null);
  const [gradeFile, setGradeFile] = useState<GradeFileAttachment>();
  const [uploadError, setUploadError] = useState("");
  const previousSessionId = useRef(assistant.sessionId);

  useEffect(() => {
    endOfMessages.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [assistant.messages, assistant.pendingConfirmations, assistant.busy]);

  useEffect(() => {
    if (previousSessionId.current !== assistant.sessionId) {
      setGradeFile(undefined);
      setUploadError("");
      previousSessionId.current = assistant.sessionId;
    }
  }, [assistant.sessionId]);

  const submitMessage = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const attachedGradeFile = gradeFile;
    setGradeFile(undefined);
    setUploadError("");
    void assistant.sendMessage(assistant.draft, attachedGradeFile);
  };

  const selectGradeFile = async (file: File | undefined) => {
    if (!file) return;
    setUploadError("");
    try {
      const rows = await parseGradeImportFile(file);
      setGradeFile({ fileName: file.name, rows });
    } catch (error) {
      setGradeFile(undefined);
      setUploadError(
        error instanceof Error ? error.message : "The grade document could not be read.",
      );
    } finally {
      if (gradeFileInput.current) gradeFileInput.current.value = "";
    }
  };

  return (
    <section className={`flex min-h-0 flex-col ${className ?? ""}`}>
      <div
        className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain py-3"
        role="log"
        aria-live="polite"
        aria-relevant="additions text"
        aria-label="Assistant conversation"
      >
        {assistant.messages.length === 0 ? (
          <div
            className={`mx-auto flex max-w-xl flex-col justify-center ${compact ? "min-h-52" : "min-h-72"} py-6`}
          >
            <div className="mb-4 flex justify-center">
              <span className="grid size-12 place-items-center rounded-full bg-primary/10 text-primary">
                <Bot className="size-6" aria-hidden="true" />
              </span>
            </div>
            <h2 className="text-center font-display text-lg font-semibold">
              How can I help today?
            </h2>
            <p className="mt-1 text-center text-sm text-muted-foreground">
              Ask about your students, lessons, records, or schedule.
            </p>
            <div className={`mt-4 grid gap-2 ${compact ? "grid-cols-1" : "sm:grid-cols-2"}`}>
              {examplePrompts.slice(0, compact ? 3 : examplePrompts.length).map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  className="rounded-xl border border-border bg-background/70 px-3 py-2.5 text-left text-sm transition-colors hover:border-primary/40 hover:bg-primary/5"
                  onClick={() => assistant.setDraft(prompt)}
                  disabled={assistant.busy}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          assistant.messages.map((message) => (
            <article
              key={message.id}
              className={`flex gap-2.5 ${message.role === "user" ? "justify-end" : "justify-start"}`}
            >
              {message.role === "assistant" ? (
                <span className="mt-1 grid size-7 shrink-0 place-items-center rounded-full bg-primary/10 text-primary">
                  <Bot className="size-3.5" aria-hidden="true" />
                </span>
              ) : null}
              <div
                className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-sm ${
                  message.role === "user"
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted text-foreground"
                }`}
              >
                <p className="mb-1 flex items-center gap-1.5 text-[11px] font-medium opacity-70">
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
                <div className="break-words leading-6 [&_a]:text-primary [&_a]:underline [&_blockquote]:my-2 [&_blockquote]:border-l-2 [&_blockquote]:border-primary/40 [&_blockquote]:pl-3 [&_h1]:my-2 [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:my-2 [&_h2]:font-semibold [&_li]:ml-5 [&_ol]:my-2 [&_ol]:list-decimal [&_p]:my-2 [&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-background/80 [&_pre]:p-2 [&_table]:my-2 [&_table]:w-full [&_td]:border [&_td]:border-border [&_td]:p-1 [&_th]:border [&_th]:border-border [&_th]:p-1 [&_ul]:my-2 [&_ul]:list-disc">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{message.text}</ReactMarkdown>
                </div>
              </div>
              {message.role === "user" ? (
                <span className="mt-1 grid size-7 shrink-0 place-items-center rounded-full bg-secondary text-secondary-foreground">
                  <UserRound className="size-3.5" aria-hidden="true" />
                </span>
              ) : null}
            </article>
          ))
        )}

        {assistant.pendingConfirmations.map((confirmation) => (
          <ConfirmationCard
            key={confirmation.interruptId}
            confirmation={confirmation}
            busy={assistant.busy}
            compact={compact}
            onApprove={() => void assistant.answerConfirmation(confirmation, true)}
            onCancel={() => void assistant.answerConfirmation(confirmation, false)}
          />
        ))}
        {assistant.busy ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
            {assistant.pendingConfirmations.length > 0 ? "Processing your decision…" : "Thinking…"}
          </div>
        ) : null}
        <div ref={endOfMessages} />
      </div>

      {assistant.status ? (
        <p className="mb-2 rounded-md bg-primary/10 px-3 py-2 text-sm text-primary" role="status">
          {assistant.status}
        </p>
      ) : null}
      {assistant.error ? (
        <p
          className="mb-2 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
          role="alert"
        >
          {assistant.error}
        </p>
      ) : null}

      {uploadError ? (
        <p className="mb-2 text-sm text-destructive" role="alert">
          {uploadError}
        </p>
      ) : null}
      {gradeFile ? (
        <>
          <div className="mb-1 flex items-center gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
            <FileSpreadsheet className="size-4 shrink-0 text-primary" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">
              {gradeFile.fileName} · {gradeFile.rows.length} student grades
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-7"
              onClick={() => setGradeFile(undefined)}
              aria-label="Remove attached grade document"
            >
              <X className="size-3.5" aria-hidden="true" />
            </Button>
          </div>
          <p className="mb-2 text-xs text-muted-foreground">
            Student names, classes, and scores are shared with Teacher Desk AI to prepare a review.
            Fraction scores like 13/24 use the numerator only (13). Nothing is saved until you
            approve the grade list.
          </p>
        </>
      ) : null}
      <form ref={messageForm} onSubmit={submitMessage} className="flex shrink-0 items-end gap-2">
        <label
          title="Attach an Excel (.xlsx/.xls) or Word (.docx) grade sheet"
          className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-md border border-input text-muted-foreground transition-colors hover:bg-muted hover:text-foreground has-[:disabled]:pointer-events-none has-[:disabled]:opacity-50"
        >
          <Upload className="size-4" aria-hidden="true" />
          <span className="sr-only">Attach a grade document</span>
          <Input
            ref={gradeFileInput}
            type="file"
            accept=".xlsx,.xls,.docx"
            className="sr-only"
            disabled={assistant.busy || assistant.pendingConfirmations.length > 0}
            onChange={(event) => void selectGradeFile(event.target.files?.[0])}
            aria-label="Attach a grade document"
          />
        </label>
        <Textarea
          value={assistant.draft}
          onChange={(event) => assistant.setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              messageForm.current?.requestSubmit();
            }
          }}
          placeholder={
            assistant.pendingConfirmations.length > 0
              ? "Approve or cancel the pending change above to continue."
              : compact
                ? "Ask about your classroom…"
                : "Message Teacher Desk AI… (Enter to send, Shift+Enter for a new line)"
          }
          aria-label="Message Teacher Desk AI"
          rows={compact ? 2 : 3}
          maxLength={4_000}
          disabled={assistant.busy || assistant.pendingConfirmations.length > 0}
          className="min-h-11 resize-y bg-background text-sm"
        />
        <Button
          type="submit"
          size="icon"
          className="size-11 shrink-0"
          aria-label="Send message"
          disabled={
            assistant.busy || !assistant.draft.trim() || assistant.pendingConfirmations.length > 0
          }
        >
          {assistant.busy ? (
            <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
          ) : (
            <Send className="size-4" aria-hidden="true" />
          )}
        </Button>
      </form>
    </section>
  );
}

function ConversationHistoryItem({
  conversation,
  active,
  busy,
  deleting,
  onOpen,
  onDelete,
}: {
  conversation: AssistantSessionSummary;
  active: boolean;
  busy: boolean;
  deleting: boolean;
  onOpen: () => void;
  onDelete: () => void;
}) {
  return (
    <div
      className={`group flex items-center gap-1 rounded-xl border p-1 transition-colors ${
        active
          ? "border-primary/40 bg-primary/10"
          : "border-transparent hover:border-border hover:bg-muted/60"
      }`}
    >
      <button
        type="button"
        className="min-w-0 flex-1 px-2.5 py-2 text-left"
        onClick={onOpen}
        disabled={busy}
        aria-current={active ? "page" : undefined}
      >
        <span className="block truncate text-sm font-medium">{conversation.title}</span>
        <span className="mt-0.5 block text-xs text-muted-foreground">
          {formatConversationDate(conversation.updatedAt)}
        </span>
      </button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-8 shrink-0"
        aria-label={`Delete conversation: ${conversation.title}`}
        title="Delete conversation"
        onClick={onDelete}
        disabled={busy}
      >
        {deleting ? (
          <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
        ) : (
          <Trash2 className="size-4 text-muted-foreground" aria-hidden="true" />
        )}
      </Button>
    </div>
  );
}

function ConfirmationCard({
  confirmation,
  busy,
  compact,
  onApprove,
  onCancel,
}: {
  confirmation: PendingConfirmation;
  busy: boolean;
  compact: boolean;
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
      <CardHeader className={compact ? "p-3" : undefined}>
        <div className="flex items-center gap-2">
          {event ? (
            <CalendarDays className="size-4 text-primary" aria-hidden="true" />
          ) : isLanguageChange ? (
            <Languages className="size-4 text-primary" aria-hidden="true" />
          ) : hasSettingsChange ? (
            <Settings2 className="size-4 text-primary" aria-hidden="true" />
          ) : (
            <Palette className="size-4 text-primary" aria-hidden="true" />
          )}
          <CardTitle className="text-sm">{title}</CardTitle>
        </div>
        <CardDescription className="text-xs">
          {event
            ? "This event will be saved to your TeacherHub calendar after approval."
            : isLanguageChange
              ? "The interface language changes on this device after approval."
              : "This change will only be applied after you approve it."}
        </CardDescription>
      </CardHeader>
      <CardContent className={`space-y-3 ${compact ? "p-3 pt-0" : undefined}`}>
        {event ? (
          <dl className="grid grid-cols-[6rem_1fr] gap-x-3 gap-y-1 text-xs">
            <dt className="text-muted-foreground">Title</dt>
            <dd className="break-words font-medium">{event.title}</dd>
            <dt className="text-muted-foreground">Date</dt>
            <dd>{formatEventDate(event.event_date)}</dd>
            <dt className="text-muted-foreground">Time</dt>
            <dd>
              {event.start_time ? formatEventTime(event.start_time) : "Not specified"}
              {event.end_time ? ` – ${formatEventTime(event.end_time)}` : ""}
            </dd>
            <dt className="text-muted-foreground">Class</dt>
            <dd>
              {event.class_name
                ? `${event.class_name}${event.section ? ` ${event.section}` : ""}`
                : "All classes"}
            </dd>
            <dt className="text-muted-foreground">Type</dt>
            <dd className="capitalize">{event.event_type}</dd>
            {event.description ? (
              <>
                <dt className="text-muted-foreground">Description</dt>
                <dd className="whitespace-pre-wrap break-words">{event.description}</dd>
              </>
            ) : null}
          </dl>
        ) : confirmation.change ? (
          <div className="space-y-1 text-sm">
            <p className="font-medium">{confirmation.change.title}</p>
            <p className="break-words whitespace-pre-wrap text-xs text-muted-foreground">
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
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
          <Button type="button" size="sm" onClick={onApprove} disabled={busy}>
            {busy ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> : null}
            {event
              ? "Create event"
              : ["create_teacherhub_evaluation", "import_teacherhub_grades"].includes(
                    confirmation.toolName,
                  )
                ? "Approve and save"
                : "Apply change"}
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
    : new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric", year: "numeric" }).format(
        date,
      );
}

function formatEventTime(value: string): string {
  const [hours, minutes] = value.slice(0, 5).split(":").map(Number);
  if (
    hours === undefined ||
    minutes === undefined ||
    !Number.isInteger(hours) ||
    !Number.isInteger(minutes)
  ) {
    return value;
  }
  const hour12 = ((hours + 11) % 12) + 1;
  return `${hour12}:${String(minutes).padStart(2, "0")} ${hours < 12 ? "AM" : "PM"}`;
}

function formatConversationDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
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
