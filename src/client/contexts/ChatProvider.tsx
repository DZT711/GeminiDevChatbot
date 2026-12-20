import React, { createContext, useContext, useState, useEffect } from "react";
import { storageService } from "@/services/storageService";
import { ChatSession, Message, Attachment } from "@/services/chatSessionManager";
import { Skill } from "@/services/geminiService";

interface ChatContextType {
  sessions: ChatSession[];
  setSessions: React.Dispatch<React.SetStateAction<ChatSession[]>>;
  customSkills: Skill[];
  setCustomSkills: React.Dispatch<React.SetStateAction<Skill[]>>;
  currentSessionId: string | null;
  setCurrentSessionId: React.Dispatch<React.SetStateAction<string | null>>;
  messages: Message[];
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>;
}

const ChatContext = createContext<ChatContextType | undefined>(undefined);

export const ChatProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [sessions, setSessions] = useState<ChatSession[]>(() => {
    try {
      if (!storageService.getItem("session")) return [];
      const saved = storageService.getItem("devengine_sessions") || storageService.getItem("chat_sessions");
      if (saved) {
        const parsed: ChatSession[] = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          return parsed.map((s) => ({
            ...s,
            messages: (s.messages || []).filter(
              (m) =>
                m &&
                (m.role === "user" ||
                  m.stopped === true ||
                  Boolean(m.error) ||
                  Boolean(m.content && m.content.trim()) ||
                  m.imageUrl ||
                  m.videoUrl ||
                  (m.attachments && m.attachments.length > 0)),
            ),
          }));
        }
      }
    } catch {}
    return [];
  });

  const [customSkills, setCustomSkills] = useState<Skill[]>(() => {
    try {
      if (!storageService.getItem("session")) return [];
      const saved = storageService.getItem("devengine_skills");
      if (saved) return JSON.parse(saved);
    } catch {}
    return [];
  });

  const [currentSessionId, setCurrentSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);

  useEffect(() => {
    try {
      if (storageService.getItem("session")) {
        storageService.setItem("devengine_sessions", JSON.stringify(sessions));
        storageService.setItem("devengine_skills", JSON.stringify(customSkills));
      } else {
        storageService.removeItem("devengine_sessions");
        storageService.removeItem("devengine_skills");
        storageService.removeItem("chat_sessions");
      }
    } catch {}
  }, [sessions, customSkills]);

  return (
    <ChatContext.Provider
      value={{
        sessions,
        setSessions,
        customSkills,
        setCustomSkills,
        currentSessionId,
        setCurrentSessionId,
        messages,
        setMessages,
      }}
    >
      {children}
    </ChatContext.Provider>
  );
};

export const useChatContext = () => {
  const context = useContext(ChatContext);
  if (!context) {
    throw new Error("useChatContext must be used within a ChatProvider");
  }
  return context;
};
