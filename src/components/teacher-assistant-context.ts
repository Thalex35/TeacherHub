import { createContext, useContext } from "react";

import type { AssistantSessionSummary, AssistantTurnResponse } from "@/lib/ai/assistant-contracts";
import type { GradeFileAttachment } from "@/lib/ai/teacher-assessment-contracts";

type ChatMessage = NonNullable<AssistantTurnResponse["messages"]>[number];
type PendingConfirmation = NonNullable<AssistantTurnResponse["pendingConfirmations"]>[number];

export type TeacherAssistantContextValue = {
  sessionId: string | undefined;
  messages: ChatMessage[];
  sessions: AssistantSessionSummary[];
  historyTotal: number;
  historyLoading: boolean;
  historyMoreLoading: boolean;
  historyError: string;
  deletingSessionId: string | undefined;
  pendingConfirmations: PendingConfirmation[];
  draft: string;
  busy: boolean;
  error: string;
  status: string;
  setDraft: (value: string) => void;
  refreshHistory: (offset?: number) => Promise<void>;
  sendMessage: (message?: string, gradeFile?: GradeFileAttachment) => Promise<void>;
  answerConfirmation: (confirmation: PendingConfirmation, confirmed: boolean) => Promise<void>;
  openConversation: (conversation: AssistantSessionSummary) => Promise<void>;
  deleteConversation: (conversation: AssistantSessionSummary) => Promise<void>;
  startNewConversation: () => void;
};

export const TeacherAssistantContext = createContext<TeacherAssistantContextValue | null>(null);

export function useTeacherAssistant() {
  const context = useContext(TeacherAssistantContext);
  if (!context) {
    throw new Error("useTeacherAssistant must be used within TeacherAssistantProvider.");
  }
  return context;
}
