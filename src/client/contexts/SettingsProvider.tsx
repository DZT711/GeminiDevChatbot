import React, { createContext, useContext, useState, useEffect } from "react";
import { storageService } from "@/services/storageService";
import { ApiKey, Provider } from "@/services/types";

interface SettingsContextType {
  apiKeys: ApiKey[];
  setApiKeys: React.Dispatch<React.SetStateAction<ApiKey[]>>;
  activeKeyId: string;
  setActiveKeyId: React.Dispatch<React.SetStateAction<string>>;
  globalEnabledModels: string[];
  setGlobalEnabledModels: React.Dispatch<React.SetStateAction<string[]>>;
  theme: "midnight" | "cyberpunk" | "monochrome" | "light";
  setTheme: React.Dispatch<React.SetStateAction<"midnight" | "cyberpunk" | "monochrome" | "light">>;
}

const SettingsContext = createContext<SettingsContextType | undefined>(undefined);

export const SettingsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [apiKeys, setApiKeys] = useState<ApiKey[]>(() => {
    try {
      // Never hydrate or retain plaintext API keys in browser localStorage.
      storageService.removeItem("devengine_api_keys");
    } catch {}
    return [];
  });

  const [activeKeyId, setActiveKeyId] = useState<string>(() => {
    if (!storageService.getItem("session")) return "";
    return storageService.getItem("devengine_active_key_id") || "";
  });

  const [globalEnabledModels, setGlobalEnabledModels] = useState<string[]>(() => {
    try {
      const saved = storageService.getItem("devengine_enabled_models");
      if (saved) return JSON.parse(saved);
    } catch {}
    return [];
  });

  const [theme, setTheme] = useState<"midnight" | "cyberpunk" | "monochrome" | "light">(() => {
    return (storageService.getItem("theme") as any) || "midnight";
  });

  useEffect(() => {
    try {
      // Always scrub any legacy plaintext key blob if present.
      storageService.removeItem("devengine_api_keys");
      const hasSession = !!storageService.getItem("session");
      if (hasSession) {
        storageService.setItem("devengine_active_key_id", activeKeyId);
      } else {
        storageService.removeItem("devengine_active_key_id");
      }
      storageService.setItem("devengine_enabled_models", JSON.stringify(globalEnabledModels));
      storageService.setItem("theme", theme);
    } catch {}
  }, [activeKeyId, globalEnabledModels, theme]);

  return (
    <SettingsContext.Provider
      value={{
        apiKeys,
        setApiKeys,
        activeKeyId,
        setActiveKeyId,
        globalEnabledModels,
        setGlobalEnabledModels,
        theme,
        setTheme,
      }}
    >
      {children}
    </SettingsContext.Provider>
  );
};

export const useSettings = () => {
  const context = useContext(SettingsContext);
  if (!context) {
    throw new Error("useSettings must be used within a SettingsProvider");
  }
  return context;
};
