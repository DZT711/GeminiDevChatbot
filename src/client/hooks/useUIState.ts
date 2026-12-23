import { useState, useEffect, useCallback, useRef } from "react";
import { sanitizePublicErrorMessage } from "../../shared/errorSanitizer";

export interface AppNotification {
  id: string;
  message: string;
  type: "success" | "error" | "info" | "warning";
  timestamp: Date;
  title?: string;
  duration?: number;
}

export function useUIState() {
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [isModelSelectorOpen, setIsModelSelectorOpen] = useState(false);
  const [isRepoModalOpen, setIsRepoModalOpen] = useState(false);
  const [isImageMode, setIsImageMode] = useState(false);
  const [isVideoMode, setIsVideoMode] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const [isAutoCompact, setIsAutoCompact] = useState(false);
  const [isCommandListDismissed, setIsCommandListDismissed] = useState(false);
  const [selectedCommandIndex, setSelectedCommandIndex] = useState(0);
  const [isImportingGithub, setIsImportingGithub] = useState(false);
  const [validationStatus, setValidationStatusState] = useState<{ type: "success" | "error" | "info"; message: string; operationId?: string } | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [settingsTab, setSettingsTab] = useState<"general" | "profile" | "context" | "theme" | "performance" | "knowledge">("general");
  const [showInputBox, setShowInputBox] = useState(true);
  const [showTransparency, setShowTransparency] = useState(false);
  const [view, setView] = useState<"chat" | "skills" | "knowledge" | "models" | "performance" | "admin-debug" | "keys" | "planning-playground" | "workspace">("chat");
  const [showHistory, setShowHistory] = useState(false);
  
  const [githubUrl, setGithubUrl] = useState("");
  const [repoUrl, setRepoUrl] = useState("");
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const recentNotifRef = useRef<Map<string, number>>(new Map());

  const addNotification = useCallback((
    message: string,
    type: "success" | "error" | "info" | "warning" = "info",
    title?: string,
    duration: number = 4500,
    operationId?: string,
  ) => {
    const safeMessage =
      type === "error" || type === "warning"
        ? sanitizePublicErrorMessage(message, type === "error" ? "An error occurred." : "Warning")
        : String(message ?? "").trim();
    if (!safeMessage) return;

    // R7-06: Deduplicate by explicit logical operationId (when provided) AND by exact type+message
    // so one failed edit/regenerate/stop action never emits two conflicting toasts.
    const dedupeKey = operationId ? `op:${operationId}:${type}` : `${type}:${safeMessage}`;
    const msgKey = `${type}:${safeMessage}`;
    const now = Date.now();
    const lastByOp = recentNotifRef.current.get(dedupeKey);
    const lastByMsg = recentNotifRef.current.get(msgKey);
    if (
      (lastByOp !== undefined && now - lastByOp < 4000) ||
      (lastByMsg !== undefined && now - lastByMsg < 2500)
    ) {
      return;
    }
    recentNotifRef.current.set(dedupeKey, now);
    recentNotifRef.current.set(msgKey, now);
    // Keep map bounded
    if (recentNotifRef.current.size > 60) {
      for (const [k, ts] of recentNotifRef.current.entries()) {
        if (now - ts > 5000) recentNotifRef.current.delete(k);
      }
    }

    const id = Date.now().toString() + Math.random().toString(36).substring(7);
    const newNotif: AppNotification = {
      id,
      message: safeMessage,
      type,
      timestamp: new Date(),
      title,
      duration,
    };
    setNotifications((prev) => {
      const next = [...prev, newNotif];
      return next.slice(-5);
    });
    setTimeout(() => {
      setNotifications((prev) => prev.filter((n) => n.id !== id));
    }, duration);
  }, []);

  const setValidationStatus = useCallback((
    status: { type: "success" | "error" | "info"; message: string; operationId?: string; skipNotification?: boolean } | null,
  ) => {
    setValidationStatusState(status ? { type: status.type, message: status.message, operationId: status.operationId } : null);
    if (status && status.message && !status.skipNotification) {
      addNotification(status.message, status.type, undefined, 4500, status.operationId);
    }
  }, [addNotification]);

  useEffect(() => {
    const handleGlobalNotify = (e: any) => {
      const detail = e?.detail;
      if (detail && detail.message) {
        addNotification(detail.message, detail.type || "info", detail.title, detail.duration, detail.operationId);
      }
    };
    window.addEventListener("app:notify", handleGlobalNotify);
    return () => window.removeEventListener("app:notify", handleGlobalNotify);
  }, [addNotification]);

  return {
    addNotification,
    notifications, setNotifications,
    githubUrl, setGithubUrl,
    repoUrl, setRepoUrl,
    isSidebarCollapsed, setIsSidebarCollapsed,
    isModelSelectorOpen, setIsModelSelectorOpen,
    isRepoModalOpen, setIsRepoModalOpen,
    isImageMode, setIsImageMode,
    isVideoMode, setIsVideoMode,
    autoScroll, setAutoScroll,
    isAutoCompact, setIsAutoCompact,
    isCommandListDismissed, setIsCommandListDismissed,
    selectedCommandIndex, setSelectedCommandIndex,
    isImportingGithub, setIsImportingGithub,
    validationStatus, setValidationStatus,
    showSettings, setShowSettings,
    settingsTab, setSettingsTab,
    showInputBox, setShowInputBox,
    showTransparency, setShowTransparency,
    view, setView,
    showHistory, setShowHistory,
  };
}
