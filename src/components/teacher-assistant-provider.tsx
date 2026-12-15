import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState, type ReactNode } from "react";

import {
  TeacherAssistantContext,
  type TeacherAssistantContextValue,
} from "@/components/teacher-assistant-context";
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
import type { GradeFileAttachment } from "@/lib/ai/teacher-assessment-contracts";
import { setLanguage } from "@/lib/i18n";

type ChatMessage = NonNullable<AssistantTurnResponse["messages"]>[number];
type PendingConfirmation = NonNullable<AssistantTurnResponse["pendingConfirmations"]>[number];

const HISTORY_PAGE_SIZE = 30;

export function TeacherAssistantProvider({ children }: { children: ReactNode }) {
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
    } catch (loadError) {
      setHistoryError(
        loadError instanceof Error
          ? loadError.message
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

  const applyResponse = useCallback(
    (response: AssistantTurnResponse) => {
      if (response.sessionId) setSessionId(response.sessionId);
      setMessages(response.messages ?? []);
      setPendingConfirmations(response.pendingConfirmations ?? []);
      if ((response.createdEvents?.length ?? 0) > 0) {
        void queryClient.invalidateQueries({ queryKey: ["calendar_events"] });
        setStatus("The event was created and saved to your TeacherHub calendar.");
      }
      if (response.dataChanged) {
        void queryClient.invalidateQueries();
        setStatus("Your TeacherHub records were updated and saved.");
      }
      for (const action of response.clientActions ?? []) {
        try {
          if (action.type === "set_theme") {
            applyUserTheme(action.theme);
            setStatus(`Your TeacherHub theme is now ${action.theme}.`);
          } else {
            setLanguage(action.language);
            setStatus(
              `Your TeacherHub interface language is now ${languageName(action.language)}.`,
            );
          }
        } catch {
          setError("The approved preference change could not be applied in this browser.");
        }
      }
      if (response.warning) setError(response.warning);
      void refreshHistory();
    },
    [queryClient, refreshHistory],
  );

  const handleResult = useCallback(
    (result: AssistantActionResult) => {
      if (result.response) applyResponse(result.response);
      if (!result.ok) setError(result.error.message);
    },
    [applyResponse],
  );

  const sendMessage = useCallback(
    async (message = draft, gradeFile?: GradeFileAttachment) => {
      const trimmedMessage = message.trim();
      if (!trimmedMessage || busy || pendingConfirmations.length > 0) return;

      setDraft("");
      setError("");
      setStatus("");
      setBusy(true);
      try {
        handleResult(
          await sendTeacherAssistantTurn({
            data: {
              message: trimmedMessage,
              ...(sessionId ? { sessionId } : {}),
              ...(gradeFile ? { gradeFile } : {}),
            },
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
    },
    [busy, draft, handleResult, pendingConfirmations.length, sessionId],
  );

  const answerConfirmation = useCallback(
    async (confirmation: PendingConfirmation, confirmed: boolean) => {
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
    },
    [busy, handleResult, sessionId],
  );

  const openConversation = useCallback(
    async (conversation: AssistantSessionSummary) => {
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
    },
    [busy],
  );

  const deleteConversation = useCallback(
    async (conversation: AssistantSessionSummary) => {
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
    },
    [busy, deletingSessionId, sessionId],
  );

  const startNewConversation = useCallback(() => {
    setSessionId(undefined);
    setMessages([]);
    setPendingConfirmations([]);
    setDraft("");
    setError("");
    setStatus("");
  }, []);

  return (
    <TeacherAssistantContext.Provider
      value={{
        sessionId,
        messages,
        sessions,
        historyTotal,
        historyLoading,
        historyMoreLoading,
        historyError,
        deletingSessionId,
        pendingConfirmations,
        draft,
        busy,
        error,
        status,
        setDraft,
        refreshHistory,
        sendMessage,
        answerConfirmation,
        openConversation,
        deleteConversation,
        startNewConversation,
      }}
    >
      {children}
    </TeacherAssistantContext.Provider>
  );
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
