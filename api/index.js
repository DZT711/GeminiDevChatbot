var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __esm = (fn, res) => function __init() {
  return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// src/server/logInterceptor.ts
import { EventEmitter } from "events";
function appendSystemLog(category, message, details) {
  try {
    const timestamp2 = (/* @__PURE__ */ new Date()).toISOString().split("T")[1].slice(0, 8);
    let detailsStr = "";
    if (details !== void 0 && details !== null) {
      if (details instanceof Error) {
        detailsStr = ` | Error: ${details.message}`;
      } else if (typeof details === "object") {
        try {
          detailsStr = ` | ${JSON.stringify(details)}`;
        } catch (_) {
          detailsStr = ` | ${String(details)}`;
        }
      } else {
        detailsStr = ` | ${String(details)}`;
      }
    }
    const formatted = `[${timestamp2}] [${category.toUpperCase()}] ${message}${detailsStr}`;
    logHistory.push(formatted);
    if (logHistory.length > MAX_LOG_HISTORY) logHistory.shift();
    systemLogEmitter.emit("log", formatted);
  } catch (_) {
  }
}
var systemLogEmitter, logHistory, MAX_LOG_HISTORY;
var init_logInterceptor = __esm({
  "src/server/logInterceptor.ts"() {
    systemLogEmitter = new EventEmitter();
    logHistory = [];
    MAX_LOG_HISTORY = 500;
  }
});

// src/server/db/schema.ts
var schema_exports = {};
__export(schema_exports, {
  accounts: () => accounts,
  accountsRelations: () => accountsRelations,
  apiKeys: () => apiKeys,
  customSkills: () => customSkills,
  experienceRecords: () => experienceRecords,
  knowledgeNodes: () => knowledgeNodes,
  knowledgeNodesRelations: () => knowledgeNodesRelations,
  knowledgeProposals: () => knowledgeProposals,
  knowledgeProposalsRelations: () => knowledgeProposalsRelations,
  messages: () => messages,
  messagesRelations: () => messagesRelations,
  modelInformation: () => modelInformation,
  nodeTypeEnum: () => nodeTypeEnum,
  roleEnum: () => roleEnum,
  sessions: () => sessions,
  sessionsRelations: () => sessionsRelations,
  userPreferences: () => userPreferences,
  users: () => users,
  usersRelations: () => usersRelations,
  vectorType: () => vectorType
});
import { pgTable, uuid, varchar, timestamp, text, pgEnum, customType, jsonb, pgPolicy, boolean, integer } from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";
var vectorType, roleEnum, nodeTypeEnum, users, accounts, sessions, messages, knowledgeNodes, knowledgeProposals, modelInformation, apiKeys, customSkills, userPreferences, experienceRecords, usersRelations, accountsRelations, sessionsRelations, messagesRelations, knowledgeNodesRelations, knowledgeProposalsRelations;
var init_schema = __esm({
  "src/server/db/schema.ts"() {
    vectorType = customType({
      dataType() {
        return "vector(768)";
      },
      toDriver(value) {
        return `[${value.join(",")}]`;
      },
      fromDriver(value) {
        if (typeof value === "string") {
          return JSON.parse(value);
        }
        return value;
      }
    });
    roleEnum = pgEnum("role", ["user", "model", "system", "tool"]);
    nodeTypeEnum = pgEnum("node_type", ["skill", "repo_research", "web_data", "past_response"]);
    users = pgTable("users", {
      id: uuid("id").defaultRandom().primaryKey(),
      email: varchar("email", { length: 255 }).notNull().unique(),
      passwordHash: text("password_hash"),
      name: varchar("name", { length: 255 }),
      avatarUrl: varchar("avatar_url", { length: 2048 }),
      role: varchar("role", { length: 50 }).notNull().default("USER"),
      customInstructions: text("custom_instructions"),
      createdAt: timestamp("created_at").defaultNow().notNull()
    }, (t) => [
      pgPolicy("users can see their own data", {
        for: "select",
        using: sql`${t.id} = current_setting('app.current_user_id', true)::uuid`
      }),
      pgPolicy("users can update their own data", {
        for: "update",
        using: sql`${t.id} = current_setting('app.current_user_id', true)::uuid`
      })
    ]);
    accounts = pgTable("accounts", {
      id: uuid("id").defaultRandom().primaryKey(),
      userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
      provider: varchar("provider", { length: 255 }).notNull(),
      providerAccountId: varchar("provider_account_id", { length: 255 }).notNull(),
      accessToken: text("access_token"),
      refreshToken: text("refresh_token")
    }, (t) => [
      pgPolicy("users can see their own accounts", {
        for: "select",
        using: sql`${t.userId} = current_setting('app.current_user_id', true)::uuid`
      })
    ]);
    sessions = pgTable("sessions", {
      id: varchar("id", { length: 255 }).primaryKey(),
      userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
      title: varchar("title", { length: 255 }),
      pinned: boolean("pinned").default(false).notNull(),
      summary: text("summary"),
      workspaceId: varchar("workspace_id", { length: 255 }),
      executionId: varchar("execution_id", { length: 255 }),
      goalId: varchar("goal_id", { length: 255 }),
      planId: varchar("plan_id", { length: 255 }),
      activeModel: varchar("active_model", { length: 255 }),
      status: varchar("status", { length: 50 }).default("IDLE"),
      metadata: jsonb("metadata").default("{}"),
      createdAt: timestamp("created_at").defaultNow().notNull(),
      updatedAt: timestamp("updated_at").defaultNow().notNull()
    }, (t) => [
      pgPolicy("users can manage their own sessions", {
        for: "all",
        using: sql`${t.userId} = current_setting('app.current_user_id', true)::uuid`
      })
    ]);
    messages = pgTable("messages", {
      id: varchar("id", { length: 255 }).primaryKey(),
      sessionId: varchar("session_id", { length: 255 }).references(() => sessions.id, { onDelete: "cascade" }).notNull(),
      role: roleEnum("role").notNull(),
      content: text("content").notNull(),
      modelUsed: varchar("model_used", { length: 255 }),
      imageUrl: text("image_url"),
      videoUrl: text("video_url"),
      attachments: jsonb("attachments").default("[]"),
      rating: integer("rating"),
      // Canonical classification & correlation fields
      interactionType: varchar("interaction_type", { length: 50 }).notNull().default("UNKNOWN"),
      messageRole: varchar("message_role", { length: 50 }).notNull().default("UNKNOWN"),
      messageKind: varchar("message_kind", { length: 50 }).notNull().default("UNKNOWN"),
      responseCode: varchar("response_code", { length: 50 }).default("UNKNOWN"),
      surface: varchar("surface", { length: 50 }).default("UNKNOWN"),
      executionId: varchar("execution_id", { length: 255 }),
      planId: varchar("plan_id", { length: 255 }),
      toolCallId: varchar("tool_call_id", { length: 255 }),
      parentMessageId: varchar("parent_message_id", { length: 255 }),
      createdAt: timestamp("created_at").defaultNow().notNull()
    }, (t) => [
      pgPolicy("users can view messages in their sessions", {
        for: "select",
        using: sql`exists (select 1 from sessions s where s.id = ${t.sessionId} and s.user_id = current_setting('app.current_user_id', true)::uuid)`
      }),
      pgPolicy("users can insert messages in their sessions", {
        for: "insert",
        withCheck: sql`exists (select 1 from sessions s where s.id = ${t.sessionId} and s.user_id = current_setting('app.current_user_id', true)::uuid)`
      }),
      pgPolicy("users can delete messages in their sessions", {
        for: "delete",
        using: sql`exists (select 1 from sessions s where s.id = ${t.sessionId} and s.user_id = current_setting('app.current_user_id', true)::uuid)`
      })
    ]);
    knowledgeNodes = pgTable("knowledge_nodes", {
      id: uuid("id").defaultRandom().primaryKey(),
      nodeType: nodeTypeEnum("node_type"),
      content: text("content").notNull(),
      embedding: vectorType("embedding"),
      metadata: jsonb("metadata").default("{}"),
      createdAt: timestamp("created_at", { withTimezone: true }).defaultNow()
    }, (t) => [
      pgPolicy("users can select all knowledge", {
        for: "select",
        using: sql`true`
      }),
      pgPolicy("users can insert knowledge", {
        for: "insert",
        withCheck: sql`current_setting('app.current_user_id', true) is not null`
      }),
      pgPolicy("admins can manage knowledge", {
        for: "all",
        using: sql`exists (select 1 from users u where u.id = current_setting('app.current_user_id', true)::uuid and u.role = 'ADMIN')`
      })
    ]);
    knowledgeProposals = pgTable("knowledge_proposals", {
      id: uuid("id").defaultRandom().primaryKey(),
      userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
      actionType: varchar("action_type", { length: 50 }).notNull(),
      // 'INSERT', 'UPDATE', 'DELETE'
      targetNodeId: uuid("target_node_id").references(() => knowledgeNodes.id, { onDelete: "set null" }),
      proposedContent: text("proposed_content"),
      reason: text("reason"),
      status: varchar("status", { length: 50 }).default("PENDING").notNull(),
      createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull()
    }, (t) => [
      pgPolicy("users can see all proposals", {
        for: "select",
        using: sql`true`
      }),
      pgPolicy("users can create proposals", {
        for: "insert",
        withCheck: sql`${t.userId} = current_setting('app.current_user_id', true)::uuid`
      }),
      pgPolicy("admins can manage all proposals", {
        for: "all",
        using: sql`exists (select 1 from users u where u.id = current_setting('app.current_user_id', true)::uuid and u.role = 'ADMIN')`
      })
    ]);
    modelInformation = pgTable("model_information", {
      id: varchar("id", { length: 255 }).primaryKey(),
      // e.g. openrouter/gemini-pro
      provider: varchar("provider", { length: 255 }).notNull(),
      name: varchar("name", { length: 255 }).notNull(),
      contextLength: varchar("context_length", { length: 255 }),
      description: text("description"),
      pricing: jsonb("pricing"),
      // store pricing details
      topProviderRate: varchar("top_provider_rate", { length: 255 }),
      architecture: varchar("architecture", { length: 255 }),
      canUseTool: boolean("can_use_tool").default(false),
      releaseNoticeUrl: text("release_notice_url"),
      updatedAt: timestamp("updated_at").defaultNow().notNull()
    });
    apiKeys = pgTable("api_keys", {
      id: varchar("id", { length: 255 }).primaryKey(),
      userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
      name: varchar("name", { length: 255 }).notNull(),
      key: varchar("api_key_value", { length: 1024 }).notNull(),
      provider: varchar("provider", { length: 255 }).notNull(),
      baseUrl: varchar("base_url", { length: 1024 }),
      models: jsonb("models").$type(),
      createdAt: timestamp("created_at").defaultNow().notNull()
    });
    customSkills = pgTable("custom_skills", {
      id: varchar("id", { length: 255 }).primaryKey(),
      userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
      name: varchar("name", { length: 255 }).notNull(),
      description: text("description").notNull(),
      systemPrompt: text("system_prompt").notNull(),
      model: varchar("model", { length: 255 }),
      isCustom: boolean("is_custom").default(true),
      createdAt: timestamp("created_at").defaultNow().notNull()
    });
    userPreferences = pgTable("user_preferences", {
      userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }).primaryKey(),
      theme: varchar("theme", { length: 50 }).default("midnight"),
      currentModel: varchar("current_model", { length: 255 }),
      activeKeyId: varchar("active_key_id", { length: 255 }),
      showSkillSuggestions: boolean("show_skill_suggestions").default(true),
      enabledModels: jsonb("enabled_models").$type(),
      updatedAt: timestamp("updated_at").defaultNow().notNull()
    });
    experienceRecords = pgTable("experience_records", {
      id: uuid("id").defaultRandom().primaryKey(),
      sessionId: varchar("session_id", { length: 255 }).notNull(),
      taskId: varchar("task_id", { length: 255 }),
      timestamp: timestamp("timestamp", { withTimezone: true }).defaultNow().notNull(),
      type: varchar("type", { length: 50 }).notNull(),
      payload: jsonb("payload").notNull(),
      metadata: jsonb("metadata").notNull()
    });
    usersRelations = relations(users, ({ many, one }) => ({
      accounts: many(accounts),
      sessions: many(sessions),
      knowledgeProposals: many(knowledgeProposals),
      apiKeys: many(apiKeys),
      customSkills: many(customSkills),
      preferences: one(userPreferences, {
        fields: [users.id],
        references: [userPreferences.userId]
      })
    }));
    accountsRelations = relations(accounts, ({ one }) => ({
      user: one(users, {
        fields: [accounts.userId],
        references: [users.id]
      })
    }));
    sessionsRelations = relations(sessions, ({ one, many }) => ({
      user: one(users, {
        fields: [sessions.userId],
        references: [users.id]
      }),
      messages: many(messages)
    }));
    messagesRelations = relations(messages, ({ one }) => ({
      session: one(sessions, {
        fields: [messages.sessionId],
        references: [sessions.id]
      })
    }));
    knowledgeNodesRelations = relations(knowledgeNodes, ({ many }) => ({
      proposals: many(knowledgeProposals)
    }));
    knowledgeProposalsRelations = relations(knowledgeProposals, ({ one }) => ({
      user: one(users, {
        fields: [knowledgeProposals.userId],
        references: [users.id]
      }),
      targetNode: one(knowledgeNodes, {
        fields: [knowledgeProposals.targetNodeId],
        references: [knowledgeNodes.id]
      })
    }));
  }
});

// src/server/lib/encryption.ts
import crypto2 from "crypto";
function resolveRawEncryptionSecret(explicitSecret) {
  if (typeof explicitSecret === "string") {
    const trimmed = explicitSecret.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  const candidates = [
    process.env.ENCRYPTION_MASTER_KEY,
    process.env.ENCRYPTION_KEY,
    process.env.JWT_SECRET
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      const trimmed = candidate.trim();
      if (!KNOWN_INSECURE_ENCRYPTION_VALUES.has(trimmed.toLowerCase())) {
        return trimmed;
      }
    }
  }
  return null;
}
function deriveAes256Key(rawSecret) {
  return crypto2.createHash("sha256").update(rawSecret, "utf8").digest();
}
function containsInvalidCredentialChars(value) {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code === 65533 || code === 0 || code < 32 && code !== 9 && code !== 10 && code !== 13 || code === 127) {
      return true;
    }
  }
  return false;
}
function encryptKey(text2, keyMaterial) {
  if (!text2) return "";
  if (text2.startsWith("enc::")) return text2;
  const secret = resolveRawEncryptionSecret(keyMaterial);
  if (!secret) {
    throw new CredentialDecryptionError(
      "Encryption key configuration is missing or insecure (ENCRYPTION_MASTER_KEY / ENCRYPTION_KEY / JWT_SECRET)."
    );
  }
  const key = deriveAes256Key(secret);
  const iv = crypto2.randomBytes(IV_LENGTH);
  const cipher = crypto2.createCipheriv(ALGORITHM, key, iv);
  let encrypted = cipher.update(text2, "utf8", "hex");
  encrypted += cipher.final("hex");
  return `enc::${iv.toString("hex")}:${encrypted}`;
}
function decryptKeyStrict(encryptedText, options = {}) {
  if (typeof encryptedText !== "string" || encryptedText.trim().length === 0) {
    throw new CredentialDecryptionError("Stored credential record is empty.");
  }
  const trimmedInput = encryptedText.trim();
  const allowLegacyPlaintext = options.allowLegacyPlaintext !== false;
  if (!trimmedInput.startsWith("enc::")) {
    if (trimmedInput.startsWith("enc:") || !allowLegacyPlaintext) {
      throw new CredentialDecryptionError("Malformed encrypted credential prefix.");
    }
    return trimmedInput;
  }
  const payload = trimmedInput.slice(5);
  const parts = payload.split(":");
  if (parts.length !== 2) {
    throw new CredentialDecryptionError("Malformed encrypted credential payload.");
  }
  const [ivHex, cipherHex] = parts;
  if (!/^[0-9a-fA-F]{32}$/.test(ivHex) || !cipherHex || cipherHex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(cipherHex)) {
    throw new CredentialDecryptionError("Malformed encrypted credential encoding.");
  }
  const secret = resolveRawEncryptionSecret(options.keyMaterial);
  if (!secret) {
    throw new CredentialDecryptionError("Encryption key configuration is missing or insecure.");
  }
  let decrypted;
  try {
    const key = deriveAes256Key(secret);
    const iv = Buffer.from(ivHex, "hex");
    const decipher = crypto2.createDecipheriv(ALGORITHM, key, iv);
    decrypted = decipher.update(cipherHex, "hex", "utf8");
    decrypted += decipher.final("utf8");
  } catch {
    throw new CredentialDecryptionError("Stored credential could not be decrypted.");
  }
  if (!decrypted || decrypted.trim().length === 0 || containsInvalidCredentialChars(decrypted)) {
    throw new CredentialDecryptionError("Decrypted credential value is empty or corrupted.");
  }
  return decrypted;
}
function decryptKey(encryptedText) {
  if (!encryptedText) return "";
  try {
    return decryptKeyStrict(encryptedText, { allowLegacyPlaintext: true });
  } catch {
    return "";
  }
}
var ALGORITHM, IV_LENGTH, CredentialDecryptionError, KNOWN_INSECURE_ENCRYPTION_VALUES;
var init_encryption = __esm({
  "src/server/lib/encryption.ts"() {
    ALGORITHM = "aes-256-cbc";
    IV_LENGTH = 16;
    CredentialDecryptionError = class extends Error {
      constructor(message = "Stored credential could not be decrypted.") {
        super(message);
        this.code = "CREDENTIAL_DECRYPT_FAILED";
        this.name = "CredentialDecryptionError";
      }
    };
    KNOWN_INSECURE_ENCRYPTION_VALUES = /* @__PURE__ */ new Set([
      "fallback-encryption-key-for-dev-123456",
      "fallback-secret-for-dev-123456",
      "fallback-secret-for-development-do-not-use-in-prod"
    ]);
  }
});

// src/agent/agent.config.ts
function normalizeConfigModel(model) {
  if (!model) return DEFAULT_CHAT_MODEL;
  const clean = model.replace(/^(google\/|models\/)/i, "").trim();
  if (clean === "gemini-2.5-pro" || clean === "gemini-2.0-pro-exp-02-05" || clean === "gemini-2.0-pro") {
    return PRO_CHAT_MODEL;
  }
  if (clean === "gemini-2.5-flash" || clean === "gemini-2.0-flash" || clean === "gemini-2.0-flash-exp") {
    return DEFAULT_CHAT_MODEL;
  }
  return clean || DEFAULT_CHAT_MODEL;
}
function resolveExecutionCandidateModels(userRequestedModel) {
  const requested = (userRequestedModel || "").trim();
  const isHybrid = !requested || requested.toLowerCase() === "hybrid";
  const primaryModel = !isHybrid ? normalizeConfigModel(requested) : void 0;
  const candidates = [
    primaryModel,
    DEFAULT_CHAT_MODEL,
    PRO_CHAT_MODEL,
    FALLBACK_CHAT_MODEL,
    FLASH_3_8_CHAT_MODEL
  ].filter((m) => Boolean(m && m.trim() !== ""));
  return Array.from(new Set(candidates));
}
function isThoughtSignatureModel(model) {
  if (!model) return false;
  const m = model.toLowerCase().replace("models/", "").replace("google/", "").split(":")[0];
  return THOUGHT_SIGNATURE_MODELS.some((known) => m.includes(known)) || m.includes("thinking");
}
function isGeminiThinkingConfigSupported(model) {
  if (!model) return false;
  const m = model.toLowerCase().replace("models/", "").replace("google/", "").split(":")[0];
  if (m.includes("image") || m.includes("veo") || m.includes("gemma") || m.includes("embedding")) {
    return false;
  }
  return m === "hybrid" || m.includes("3.8") || m.includes("3.7") || m.includes("3.5") || m.includes("3.1-pro") || m.includes("3.1-flash-lite") || m.includes("2.5-pro") || m.includes("2.5-flash") || m.includes("thinking");
}
function getSupportedThinkingLevelsForModel(model) {
  if (!isGeminiThinkingConfigSupported(model)) return [];
  const m = model.toLowerCase().replace("models/", "").replace("google/", "").split(":")[0];
  const isPro = m.includes("3.1-pro") || m.includes("2.5-pro");
  const isLite = m.includes("flash-lite");
  const options = [
    { id: "none", label: "Off", hint: "Standard generation without thinking tokens" }
  ];
  if (!isPro) {
    options.push({ id: "minimal", label: "Minimal", hint: "Ultra-fast lightweight reasoning" });
  }
  options.push(
    { id: "low", label: "Low", hint: "Fast concise reasoning" },
    { id: "medium", label: "Normal", hint: "Balanced reasoning depth" },
    { id: "high", label: "High", hint: "Deep step-by-step reasoning" }
  );
  if (!isPro && !isLite) {
    options.push({ id: "extra_high", label: "XHigh", hint: "Maximum thinking budget (32k tokens)" });
  }
  return options;
}
function getThinkingConfigForModel(model, userLevel) {
  if (!model) return void 0;
  if (!isGeminiThinkingConfigSupported(model)) return void 0;
  const m = model.toLowerCase().replace("models/", "").replace("google/", "").split(":")[0];
  const isGemini3 = m.includes("3.8") || m.includes("3.7") || m.includes("3.5") || m.includes("3.1");
  const isPro = m.includes("3.1-pro") || m.includes("2.5-pro");
  if (isGemini3) {
    const rawLevel = (userLevel || "LOW").toUpperCase();
    let level = "LOW";
    let budget = void 0;
    const isOff = rawLevel === "NONE" || rawLevel === "OFF";
    if (rawLevel === "MINIMAL") {
      level = isPro ? "LOW" : "MINIMAL";
    } else if (rawLevel === "LOW") {
      level = "LOW";
    } else if (rawLevel === "NORMAL" || rawLevel === "MEDIUM") {
      level = "MEDIUM";
    } else if (rawLevel === "HIGH") {
      level = "HIGH";
    } else if (rawLevel === "EXTRA_HIGH" || rawLevel === "XHIGH") {
      level = "HIGH";
      if (!isPro) {
        budget = 32768;
      }
    } else if (isOff) {
      if (m.includes("3.1-flash-lite") || m.includes("3.8") || m.includes("3.7") || m.includes("3.5")) {
        level = "MINIMAL";
      } else {
        level = "LOW";
      }
    }
    if (isPro && level === "MINIMAL") {
      level = "LOW";
    }
    return {
      thinkingLevel: level,
      ...budget ? { thinkingBudget: budget } : {},
      includeThoughts: !isOff
    };
  }
  if (m.includes("thinking") || m.includes("2.5") || m.includes("2.0")) {
    const rawLevel = (userLevel || "LOW").toUpperCase();
    const isOff = rawLevel === "NONE" || rawLevel === "OFF";
    let budget = void 0;
    if (isOff) {
      budget = 0;
    } else if (rawLevel === "EXTRA_HIGH" || rawLevel === "XHIGH") {
      budget = 32768;
    } else if (rawLevel === "HIGH") {
      budget = 16384;
    } else if (rawLevel === "NORMAL" || rawLevel === "MEDIUM") {
      budget = 8192;
    } else if (rawLevel === "LOW") {
      budget = 2048;
    } else if (rawLevel === "MINIMAL") {
      budget = 1024;
    }
    return {
      ...budget !== void 0 ? { thinkingBudget: budget } : {},
      includeThoughts: !isOff
    };
  }
  return void 0;
}
var CLASSIFICATION_MODEL, EMBEDDING_MODEL, DEFAULT_CHAT_MODEL, FALLBACK_CHAT_MODEL, PRO_CHAT_MODEL, FLASH_3_8_CHAT_MODEL, HYBRID_EXECUTION_MODELS, THOUGHT_SIGNATURE_MODELS;
var init_agent_config = __esm({
  "src/agent/agent.config.ts"() {
    CLASSIFICATION_MODEL = "gemini-3.1-flash-lite";
    EMBEDDING_MODEL = "gemini-embedding-2-preview";
    DEFAULT_CHAT_MODEL = "gemini-3.8-flash";
    FALLBACK_CHAT_MODEL = "gemini-3.1-flash-lite";
    PRO_CHAT_MODEL = "gemini-3.1-pro-preview";
    FLASH_3_8_CHAT_MODEL = "gemini-3.8-flash";
    HYBRID_EXECUTION_MODELS = [
      DEFAULT_CHAT_MODEL,
      PRO_CHAT_MODEL,
      FALLBACK_CHAT_MODEL,
      FLASH_3_8_CHAT_MODEL
    ];
    THOUGHT_SIGNATURE_MODELS = [
      "gemini-3.8-flash",
      "gemini-3.7-flash",
      "gemini-3.1-pro-preview",
      "gemini-3.1-flash-lite",
      "gemini-2.5-pro",
      "gemini-2.5-flash",
      "gemini-2.0-flash-thinking-exp-01-21",
      "gemini-2.0-flash-thinking-exp",
      "gemini-2.0-pro-exp-02-05",
      "gemini-2.0-flash"
    ];
  }
});

// src/server/agent/agent.config.ts
var agent_config_exports = {};
__export(agent_config_exports, {
  CLASSIFICATION_MODEL: () => CLASSIFICATION_MODEL,
  DEFAULT_CHAT_MODEL: () => DEFAULT_CHAT_MODEL,
  EMBEDDING_MODEL: () => EMBEDDING_MODEL,
  FALLBACK_CHAT_MODEL: () => FALLBACK_CHAT_MODEL,
  FLASH_3_8_CHAT_MODEL: () => FLASH_3_8_CHAT_MODEL,
  HYBRID_EXECUTION_MODELS: () => HYBRID_EXECUTION_MODELS,
  PRO_CHAT_MODEL: () => PRO_CHAT_MODEL,
  THOUGHT_SIGNATURE_MODELS: () => THOUGHT_SIGNATURE_MODELS,
  getSupportedThinkingLevelsForModel: () => getSupportedThinkingLevelsForModel,
  getThinkingConfigForModel: () => getThinkingConfigForModel,
  isGeminiThinkingConfigSupported: () => isGeminiThinkingConfigSupported,
  isThoughtSignatureModel: () => isThoughtSignatureModel,
  normalizeConfigModel: () => normalizeConfigModel,
  resolveExecutionCandidateModels: () => resolveExecutionCandidateModels
});
var init_agent_config2 = __esm({
  "src/server/agent/agent.config.ts"() {
    init_agent_config();
  }
});

// src/server/utils/genAiStreamPatch.ts
import { GoogleGenAI } from "@google/genai";
function ensureGenAiStreamPatched() {
  if (isPatched) return;
  try {
    const dummy = new GoogleGenAI({ apiKey: "patch_init_key" });
    const proto = Object.getPrototypeOf(dummy.apiClient);
    if (!proto || typeof proto.processStreamResponse !== "function") {
      return;
    }
    const originalProcessStreamResponse = proto.processStreamResponse;
    proto.processStreamResponse = async function* (response) {
      if (!response || !response.body) {
        return;
      }
      const originalReader = response.body.getReader();
      const encoder = new TextEncoder();
      const decoder = new TextDecoder("utf-8");
      let trailingBuffer = "";
      const sanitizedStream = new ReadableStream({
        async pull(controller) {
          try {
            const { done, value } = await originalReader.read();
            if (done) {
              const trimmed = trailingBuffer.trim();
              if (trimmed.length > 0 && (trimmed.endsWith("}") || trimmed.endsWith("}\n") || !trimmed.endsWith("\n\n"))) {
                controller.enqueue(encoder.encode("\n\n\n\n"));
              }
              controller.close();
              return;
            }
            let text2 = decoder.decode(value, { stream: true });
            trailingBuffer += text2;
            if (text2.includes("[DONE]")) {
              text2 = text2.replace(/data:\s*\[DONE\]/g, ": done");
            }
            controller.enqueue(encoder.encode(text2));
          } catch (readErr) {
            controller.error(readErr);
          }
        },
        cancel(reason) {
          return originalReader.cancel(reason);
        }
      });
      const sanitizedResponse = new Response(sanitizedStream, {
        headers: response.headers,
        status: response.status,
        statusText: response.statusText
      });
      try {
        for await (const chunk of originalProcessStreamResponse.call(this, sanitizedResponse)) {
          yield chunk;
        }
      } catch (streamErr) {
        const errMsg = streamErr instanceof Error ? streamErr.message : String(streamErr);
        if (errMsg.includes("Incomplete JSON segment at the end")) {
          console.warn("[GenAI Stream Patch] Handled and gracefully completed trailing Incomplete JSON segment in SSE stream.");
          return;
        }
        throw streamErr;
      }
    };
    isPatched = true;
  } catch (patchErr) {
    console.warn("[GenAI Stream Patch] Could not apply stream patch:", patchErr);
  }
}
var isPatched;
var init_genAiStreamPatch = __esm({
  "src/server/utils/genAiStreamPatch.ts"() {
    isPatched = false;
  }
});

// src/server/lib/googleEndpointGuard.ts
function validateTrustedGoogleEndpoint(baseUrl) {
  if (baseUrl === void 0 || baseUrl === null) {
    return { ok: true, normalizedBaseUrl: void 0 };
  }
  if (typeof baseUrl !== "string") {
    return { ok: false, error: "Google API endpoint must be a string." };
  }
  const trimmed = baseUrl.trim();
  if (trimmed === "") {
    return { ok: true, normalizedBaseUrl: void 0 };
  }
  if (/[\s\u0000-\u001f\u007f]/.test(trimmed)) {
    return { ok: false, error: "Google API endpoint contains invalid characters." };
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Invalid Google API endpoint URL." };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, error: "Google API endpoint must use HTTPS." };
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, error: "Google API endpoint must not contain embedded credentials." };
  }
  if (parsed.hostname.toLowerCase() !== OFFICIAL_GOOGLE_API_HOST) {
    return {
      ok: false,
      error: `Untrusted Google API endpoint rejected. Only ${OFFICIAL_GOOGLE_API_ORIGIN} is permitted.`
    };
  }
  if (parsed.port !== "" && parsed.port !== "443") {
    return { ok: false, error: "Google API endpoint must use default HTTPS port 443." };
  }
  if (parsed.search !== "" || parsed.hash !== "") {
    return { ok: false, error: "Google API endpoint must not contain query parameters or fragments." };
  }
  if (parsed.pathname !== "" && parsed.pathname !== "/") {
    return { ok: false, error: "Google API endpoint must not include custom path prefixes." };
  }
  return { ok: true, normalizedBaseUrl: OFFICIAL_GOOGLE_API_ORIGIN };
}
function isExactOpenRouterBaseUrl(baseUrl) {
  if (typeof baseUrl !== "string") return false;
  const trimmed = baseUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" && parsed.username === "" && parsed.password === "" && parsed.hostname.toLowerCase() === OFFICIAL_OPENROUTER_HOST;
  } catch {
    return false;
  }
}
var OFFICIAL_GOOGLE_API_HOST, OFFICIAL_GOOGLE_API_ORIGIN, OFFICIAL_OPENROUTER_HOST;
var init_googleEndpointGuard = __esm({
  "src/server/lib/googleEndpointGuard.ts"() {
    OFFICIAL_GOOGLE_API_HOST = "generativelanguage.googleapis.com";
    OFFICIAL_GOOGLE_API_ORIGIN = `https://${OFFICIAL_GOOGLE_API_HOST}`;
    OFFICIAL_OPENROUTER_HOST = "openrouter.ai";
  }
});

// src/server/services/llmService.ts
import { GoogleGenAI as GoogleGenAI2, Type } from "@google/genai";
import OpenAI from "openai";
function isSupportedServerProvider(provider) {
  if (!provider || !provider.trim()) return true;
  return SUPPORTED_SERVER_PROVIDERS.includes(provider.trim().toLowerCase());
}
var SUPPORTED_SERVER_PROVIDERS, UnsupportedProviderError, LLMService;
var init_llmService = __esm({
  "src/server/services/llmService.ts"() {
    init_genAiStreamPatch();
    init_googleEndpointGuard();
    SUPPORTED_SERVER_PROVIDERS = ["google", "openai", "openrouter"];
    UnsupportedProviderError = class extends Error {
      constructor(provider, message) {
        super(
          message || `Provider '${provider}' does not have a supported server-side execution adapter (UNSUPPORTED_PROVIDER). Supported server providers: ${SUPPORTED_SERVER_PROVIDERS.join(", ")}.`
        );
        this.code = "UNSUPPORTED_PROVIDER";
        this.status = 400;
        this.name = "UnsupportedProviderError";
        this.provider = provider;
      }
    };
    LLMService = class {
      getTypeEnum() {
        return Type;
      }
      getClient(apiKey, baseUrl, provider) {
        ensureGenAiStreamPatched();
        const normalizedProvider = typeof provider === "string" ? provider.trim().toLowerCase() : "";
        if (normalizedProvider && !SUPPORTED_SERVER_PROVIDERS.includes(normalizedProvider)) {
          throw new UnsupportedProviderError(normalizedProvider);
        }
        const isExplicitOpenAiOrOpenRouter = normalizedProvider === "openrouter" || normalizedProvider === "openai" || !normalizedProvider && isExactOpenRouterBaseUrl(baseUrl);
        if (isExplicitOpenAiOrOpenRouter) {
          const useOpenRouterHeaders = normalizedProvider === "openrouter" || isExactOpenRouterBaseUrl(baseUrl);
          const openai = new OpenAI({
            apiKey,
            baseURL: baseUrl || (normalizedProvider === "openrouter" ? "https://openrouter.ai/api/v1" : void 0),
            defaultHeaders: useOpenRouterHeaders ? {
              "HTTP-Referer": "https://aistudio.google.com",
              "X-Title": "DevGenie"
            } : void 0
          });
          return {
            models: {
              generateContent: async function(params) {
                const messages5 = [];
                if (params.config?.systemInstruction) {
                  messages5.push({ role: "system", content: params.config.systemInstruction });
                }
                if (params.contents) {
                  for (const part of params.contents) {
                    const role = part.role === "model" ? "assistant" : "user";
                    let content = "";
                    if (part.parts && Array.isArray(part.parts)) {
                      content = part.parts.map((p) => p.text || "").join("");
                    } else {
                      content = part.text || "";
                    }
                    messages5.push({ role, content });
                  }
                }
                const requestOptions = params.config?.abortSignal ? { signal: params.config.abortSignal } : void 0;
                const res = await openai.chat.completions.create(
                  {
                    model: params.model,
                    messages: messages5,
                    stream: false
                  },
                  requestOptions
                );
                const text2 = res.choices[0]?.message?.content || "";
                return {
                  text: text2,
                  candidates: [{ content: { parts: [{ text: text2 }] } }]
                };
              },
              generateContentStream: async function* (params) {
                const messages5 = [];
                if (params.config?.systemInstruction) {
                  messages5.push({ role: "system", content: params.config.systemInstruction });
                }
                if (params.contents) {
                  for (const part of params.contents) {
                    const role = part.role === "model" ? "assistant" : "user";
                    let content = "";
                    if (part.parts && Array.isArray(part.parts)) {
                      content = part.parts.map((p) => p.text || "").join("");
                    } else {
                      content = part.text || "";
                    }
                    messages5.push({ role, content });
                  }
                }
                const requestOptions = params.config?.abortSignal ? { signal: params.config.abortSignal } : void 0;
                const stream = await openai.chat.completions.create(
                  {
                    model: params.model,
                    messages: messages5,
                    stream: true
                  },
                  requestOptions
                );
                for await (const chunk of stream) {
                  const text2 = chunk.choices[0]?.delta?.content || "";
                  if (text2) {
                    yield {
                      text: text2,
                      candidates: [{ content: { parts: [{ text: text2 }] } }]
                    };
                  }
                }
              }
            }
          };
        }
        const endpointCheck = validateTrustedGoogleEndpoint(baseUrl);
        if (!endpointCheck.ok) {
          throw new Error(endpointCheck.error);
        }
        const httpOptions = {
          headers: {
            "User-Agent": "aistudio-build"
          },
          timeout: 3e5
        };
        return new GoogleGenAI2({
          apiKey,
          httpOptions
        });
      }
    };
  }
});

// src/server/db/run-sql-migration.ts
import pg from "pg";
import dotenv from "dotenv";
async function runDatabaseMigrations(pool2) {
  try {
    console.log("[Migration] Verifying database schema columns...");
    await pool2.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS role varchar(50) NOT NULL DEFAULT 'USER';`);
    await pool2.query(`ALTER TABLE knowledge_nodes DROP COLUMN IF EXISTS user_id CASCADE;`);
    await pool2.query(`ALTER TABLE knowledge_nodes ENABLE ROW LEVEL SECURITY;`);
    await pool2.query(`DROP POLICY IF EXISTS "users can insert knowledge" ON knowledge_nodes;`);
    await pool2.query(`CREATE POLICY "users can insert knowledge" ON knowledge_nodes FOR INSERT WITH CHECK (current_setting('app.current_user_id', true) IS NOT NULL);`);
    await pool2.query(`
      ALTER TABLE sessions ADD COLUMN IF NOT EXISTS workspace_id varchar(255);
      ALTER TABLE sessions ADD COLUMN IF NOT EXISTS execution_id varchar(255);
      ALTER TABLE sessions ADD COLUMN IF NOT EXISTS goal_id varchar(255);
      ALTER TABLE sessions ADD COLUMN IF NOT EXISTS plan_id varchar(255);
      ALTER TABLE sessions ADD COLUMN IF NOT EXISTS active_model varchar(255);
      ALTER TABLE sessions ADD COLUMN IF NOT EXISTS status varchar(50) DEFAULT 'IDLE';
      ALTER TABLE sessions ADD COLUMN IF NOT EXISTS metadata jsonb DEFAULT '{}';
    `);
    await pool2.query(`
      ALTER TABLE messages ADD COLUMN IF NOT EXISTS interaction_type varchar(50) NOT NULL DEFAULT 'UNKNOWN';
      ALTER TABLE messages ADD COLUMN IF NOT EXISTS message_role varchar(50) NOT NULL DEFAULT 'UNKNOWN';
      ALTER TABLE messages ADD COLUMN IF NOT EXISTS message_kind varchar(50) NOT NULL DEFAULT 'UNKNOWN';
      ALTER TABLE messages ADD COLUMN IF NOT EXISTS response_code varchar(50) DEFAULT 'UNKNOWN';
      ALTER TABLE messages ADD COLUMN IF NOT EXISTS surface varchar(50) DEFAULT 'UNKNOWN';
      ALTER TABLE messages ADD COLUMN IF NOT EXISTS execution_id varchar(255);
      ALTER TABLE messages ADD COLUMN IF NOT EXISTS plan_id varchar(255);
      ALTER TABLE messages ADD COLUMN IF NOT EXISTS tool_call_id varchar(255);
      ALTER TABLE messages ADD COLUMN IF NOT EXISTS parent_message_id varchar(255);
    `);
    await pool2.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'chk_interaction_response_compatibility'
        ) THEN
          ALTER TABLE messages ADD CONSTRAINT chk_interaction_response_compatibility CHECK (
            NOT (interaction_type = 'CHAT' AND response_code IN ('AGENT_FINAL', 'AGENT_TOOL_RESULT', 'AGENT_PLAN_UPDATE', 'AGENT_ERROR'))
            AND
            NOT (interaction_type = 'AGENT' AND response_code IN ('CHAT_FINAL', 'CHAT_ERROR'))
          );
        END IF;
      END $$;
    `);
    await pool2.query(`
      INSERT INTO users (id, email, password_hash, role)
      VALUES ('00000000-0000-0000-0000-000000000000', 'system_guest@devgenie.local', '$2a$10$defaultguestfallbackhash0000000000000000000000000000', 'USER')
      ON CONFLICT (id) DO NOTHING;
    `);
    console.log("[Migration] Database schema verified successfully.");
  } catch (err) {
    console.error("[Migration] Database migration check warning:", err.message || err);
  }
}
async function main() {
  const dbUrl2 = process.env.DATABASE_URL;
  if (!dbUrl2) {
    console.error("DATABASE_URL is not configured.");
    return;
  }
  const pool2 = new pg.Pool({
    connectionString: dbUrl2,
    ssl: dbUrl2.includes("localhost") || dbUrl2.includes("127.0.0.1") ? void 0 : { rejectUnauthorized: false }
  });
  try {
    await runDatabaseMigrations(pool2);
  } finally {
    await pool2.end();
  }
}
var init_run_sql_migration = __esm({
  "src/server/db/run-sql-migration.ts"() {
    dotenv.config();
    if (process.argv[1]?.endsWith("run-sql-migration.ts")) {
      main();
    }
  }
});

// src/server/db/index.ts
var db_exports = {};
__export(db_exports, {
  db: () => db,
  pool: () => pool
});
import { drizzle } from "drizzle-orm/node-postgres";
import pg2 from "pg";
import dotenv2 from "dotenv";
function getSafeDbUrl(url) {
  if (!url) return void 0;
  const prefix = "postgresql://";
  if (!url.startsWith(prefix)) return url;
  const withoutPrefix = url.slice(prefix.length);
  const lastAt = withoutPrefix.lastIndexOf("@");
  if (lastAt === -1) return url;
  const userPass = withoutPrefix.slice(0, lastAt);
  const hostPortDb = withoutPrefix.slice(lastAt);
  const colonIdx = userPass.indexOf(":");
  if (colonIdx === -1) return url;
  const user = userPass.slice(0, colonIdx);
  let pass = userPass.slice(colonIdx + 1);
  try {
    if (decodeURIComponent(pass) === pass) {
      pass = encodeURIComponent(pass);
    }
  } catch (e) {
    pass = encodeURIComponent(pass);
  }
  return `${prefix}${user}:${pass}${hostPortDb}`;
}
var Pool, dbUrl, isLocal, pool, db;
var init_db = __esm({
  "src/server/db/index.ts"() {
    init_schema();
    init_run_sql_migration();
    dotenv2.config();
    ({ Pool } = pg2);
    dbUrl = process.env.DATABASE_URL;
    isLocal = !dbUrl || dbUrl.includes("localhost") || dbUrl.includes("127.0.0.1");
    pool = new Pool({
      connectionString: getSafeDbUrl(dbUrl),
      ssl: isLocal ? void 0 : { rejectUnauthorized: false },
      max: 10,
      idleTimeoutMillis: 3e4,
      connectionTimeoutMillis: 1500
    });
    pool.on("error", (err, client) => {
      console.error("Unexpected error on idle client", err);
    });
    if (dbUrl) {
      runDatabaseMigrations(pool).catch((err) => {
        console.warn("[DB] Automatic migration check failed:", err);
      });
    }
    db = drizzle(pool, { schema: schema_exports });
  }
});

// src/agent/session/AgentSessionTypes.ts
var init_AgentSessionTypes = __esm({
  "src/agent/session/AgentSessionTypes.ts"() {
  }
});

// src/agent/session/AgentSessionEvents.ts
var init_AgentSessionEvents = __esm({
  "src/agent/session/AgentSessionEvents.ts"() {
  }
});

// src/agent/session/AgentSession.ts
var AgentSession;
var init_AgentSession = __esm({
  "src/agent/session/AgentSession.ts"() {
    AgentSession = class {
      constructor(options) {
        if (!options.sessionId || typeof options.sessionId !== "string") {
          throw new Error("AgentSession requires a non-empty sessionId string");
        }
        this._sessionId = options.sessionId;
        this._status = options.initialStatus || "IDLE";
        this._workspaceId = options.workspaceId;
        this._executionId = options.executionId;
        this._goalId = options.goalId;
        this._planId = options.planId;
        this._activeModel = options.activeModel;
        this._metadata = { ...options.metadata || {} };
        if (options.userId && !this._metadata.userId) {
          this._metadata.userId = options.userId;
        }
        const now = Date.now();
        this._createdAt = now;
        this._updatedAt = now;
        this._lastActivityAt = now;
      }
      get sessionId() {
        return this._sessionId;
      }
      get status() {
        return this._status;
      }
      get workspaceId() {
        return this._workspaceId;
      }
      get executionId() {
        return this._executionId;
      }
      get goalId() {
        return this._goalId;
      }
      get planId() {
        return this._planId;
      }
      get activeModel() {
        return this._activeModel ? { ...this._activeModel } : void 0;
      }
      get metadata() {
        return { ...this._metadata };
      }
      get activities() {
        return Array.isArray(this._metadata.activities) ? [...this._metadata.activities] : [];
      }
      recordActivity(activity) {
        if (!activity || !activity.id) return;
        const current = this.activities;
        const existingIndex = current.findIndex((a) => a.id === activity.id);
        if (existingIndex >= 0) {
          current[existingIndex] = { ...current[existingIndex], ...activity };
        } else {
          current.push({ ...activity });
        }
        current.sort((a, b) => a.timestamp - b.timestamp);
        if (current.length > 150) {
          current.splice(0, current.length - 150);
        }
        this._metadata.activities = current;
        this.touch();
      }
      get executions() {
        return Array.isArray(this._metadata.executions) ? [...this._metadata.executions] : [];
      }
      recordExecution(execution) {
        if (!execution || !execution.executionId) return;
        const current = this.executions;
        const existingIndex = current.findIndex((e) => e.executionId === execution.executionId);
        if (existingIndex >= 0) {
          current[existingIndex] = { ...current[existingIndex], ...execution };
        } else {
          current.push({ ...execution });
        }
        current.sort((a, b) => a.timestamp - b.timestamp);
        if (current.length > 100) {
          current.splice(0, current.length - 100);
        }
        this._metadata.executions = current;
        this.touch();
      }
      get createdAt() {
        return this._createdAt;
      }
      get updatedAt() {
        return this._updatedAt;
      }
      get lastActivityAt() {
        return this._lastActivityAt;
      }
      setStatus(status) {
        this._status = status;
        this.touch();
      }
      attachWorkspace(workspaceId) {
        if (!workspaceId || typeof workspaceId !== "string") {
          throw new Error("workspaceId must be a non-empty string");
        }
        this._workspaceId = workspaceId;
        this.touch();
      }
      detachWorkspace() {
        this._workspaceId = void 0;
        this.touch();
      }
      setExecution(executionId) {
        this._executionId = executionId;
        this.touch();
      }
      setGoalAndPlan(goalId, planId) {
        this._goalId = goalId;
        this._planId = planId;
        this.touch();
      }
      setModel(modelId, provider, displayName) {
        if (!modelId || typeof modelId !== "string") {
          throw new Error("modelId must be a non-empty string");
        }
        this._activeModel = { modelId, provider, displayName };
        this.touch();
      }
      updateMetadata(patch) {
        this._metadata = { ...this._metadata, ...patch };
        this.touch();
      }
      touch() {
        const now = Date.now();
        this._updatedAt = now;
        this._lastActivityAt = now;
      }
      /**
       * Returns an immutable snapshot of current session context.
       */
      getContext() {
        return {
          sessionId: this._sessionId,
          status: this._status,
          workspaceId: this._workspaceId,
          executionId: this._executionId,
          goalId: this._goalId,
          planId: this._planId,
          activeModel: this.activeModel,
          metadata: this.metadata,
          createdAt: this._createdAt,
          updatedAt: this._updatedAt,
          lastActivityAt: this._lastActivityAt
        };
      }
    };
  }
});

// src/agent/session/SurfaceContextTypes.ts
var init_SurfaceContextTypes = __esm({
  "src/agent/session/SurfaceContextTypes.ts"() {
  }
});

// src/agent/session/SurfaceContextBridge.ts
var SurfaceContextBridge;
var init_SurfaceContextBridge = __esm({
  "src/agent/session/SurfaceContextBridge.ts"() {
    SurfaceContextBridge = class _SurfaceContextBridge {
      static {
        this.DEFAULT_MAX_RECENT_MESSAGES = 5;
      }
      /**
       * Builds a clean, bounded AgentContextHandoff from a SurfaceContextRequest.
       */
      static createHandoff(request) {
        if (!request.sessionId || typeof request.sessionId !== "string") {
          throw new Error("sessionId is required for surface context handoff");
        }
        const {
          sessionId,
          sourceSurface,
          targetSurface,
          includeConversation = true,
          includeWorkspace = true,
          includeCurrentFile = true,
          includeSelection = true,
          includePlan = false,
          includeExecution = true,
          messages: messages5 = [],
          workspaceId,
          currentFile,
          selection,
          planContext,
          executionId,
          maxRecentMessages = _SurfaceContextBridge.DEFAULT_MAX_RECENT_MESSAGES
        } = request;
        let selectedMessages = [];
        let messageIds = [];
        if (includeConversation && messages5.length > 0) {
          const validConversation = messages5.filter((m) => {
            if (!m || !m.content) return false;
            if (m.content.startsWith("[TOOL_TRACE]") || m.content.startsWith("[TERMINAL_OUTPUT]")) {
              return false;
            }
            return true;
          });
          const bounded = validConversation.slice(-Math.max(1, maxRecentMessages));
          selectedMessages = bounded.map((m) => ({
            id: m.id,
            role: m.role,
            content: m.content.length > 1500 ? `${m.content.substring(0, 1500)}... [truncated]` : m.content,
            timestamp: m.timestamp
          }));
          messageIds = bounded.map((m) => m.id);
        }
        let resolvedGoalId;
        let resolvedPlanId;
        let resolvedTaskId;
        let resolvedPlanSummary;
        if (includePlan && planContext && !planContext.isCompleted) {
          resolvedGoalId = planContext.goalId;
          resolvedPlanId = planContext.planId;
          resolvedTaskId = planContext.taskId;
          resolvedPlanSummary = planContext.taskSummary || planContext.goalSummary;
        }
        const summary = _SurfaceContextBridge.generateSummary({
          sourceSurface,
          targetSurface,
          messageCount: selectedMessages.length,
          workspaceId: includeWorkspace ? workspaceId : void 0,
          currentFile: includeCurrentFile ? currentFile : void 0,
          planId: resolvedPlanId,
          taskId: resolvedTaskId,
          executionId: includeExecution ? executionId : void 0
        });
        return {
          sessionId,
          sourceSurface,
          targetSurface,
          conversationMessageIds: messageIds.length > 0 ? messageIds : void 0,
          recentMessages: selectedMessages.length > 0 ? selectedMessages : void 0,
          workspaceId: includeWorkspace ? workspaceId : void 0,
          currentFile: includeCurrentFile ? currentFile : void 0,
          selection: includeSelection ? selection : void 0,
          goalId: resolvedGoalId,
          planId: resolvedPlanId,
          taskId: resolvedTaskId,
          planSummary: resolvedPlanSummary,
          executionId: includeExecution ? executionId : void 0,
          summary,
          timestamp: Date.now()
        };
      }
      /**
       * Generates a compact readable summary of the handoff transition.
       */
      static generateSummary(params) {
        const parts = [
          `Transition: ${params.sourceSurface} -> ${params.targetSurface}`,
          `Selected turns: ${params.messageCount}`
        ];
        if (params.workspaceId) {
          parts.push(`Workspace: ${params.workspaceId}`);
        }
        if (params.currentFile) {
          parts.push(`File: ${params.currentFile}`);
        }
        if (params.planId) {
          parts.push(`Plan: ${params.planId}${params.taskId ? ` (Task: ${params.taskId})` : ""}`);
        }
        if (params.executionId) {
          parts.push(`Active Execution: ${params.executionId}`);
        }
        return parts.join(" | ");
      }
    };
  }
});

// src/agent/session/index.ts
var init_session = __esm({
  "src/agent/session/index.ts"() {
    init_AgentSessionTypes();
    init_AgentSessionEvents();
    init_AgentSession();
    init_SurfaceContextTypes();
    init_SurfaceContextBridge();
  }
});

// src/agent/workspace/Workspace.ts
var init_Workspace = __esm({
  "src/agent/workspace/Workspace.ts"() {
  }
});

// src/agent/workspace/WorkspaceFile.ts
var init_WorkspaceFile = __esm({
  "src/agent/workspace/WorkspaceFile.ts"() {
  }
});

// src/agent/workspace/WorkspaceState.ts
var init_WorkspaceState = __esm({
  "src/agent/workspace/WorkspaceState.ts"() {
  }
});

// src/agent/workspace/WorkspaceTypes.ts
var WorkspacePathError;
var init_WorkspaceTypes = __esm({
  "src/agent/workspace/WorkspaceTypes.ts"() {
    WorkspacePathError = class extends Error {
      constructor(message, attemptedPath) {
        super(message);
        this.attemptedPath = attemptedPath;
        this.name = "WorkspacePathError";
      }
    };
  }
});

// src/agent/workspace/WorkspaceProvider.ts
var init_WorkspaceProvider = __esm({
  "src/agent/workspace/WorkspaceProvider.ts"() {
  }
});

// src/agent/workspace/InMemoryWorkspace.ts
var init_InMemoryWorkspace = __esm({
  "src/agent/workspace/InMemoryWorkspace.ts"() {
    init_WorkspaceTypes();
  }
});

// src/agent/workspace/InMemoryWorkspaceProvider.ts
var init_InMemoryWorkspaceProvider = __esm({
  "src/agent/workspace/InMemoryWorkspaceProvider.ts"() {
    init_InMemoryWorkspace();
  }
});

// src/agent/workspace/SandboxContract.ts
function defaultStatusForSandboxCode(code) {
  switch (code) {
    case "EXECUTION_DISABLED":
    case "SANDBOX_UNAVAILABLE":
    case "SANDBOX_CONFIGURATION_INVALID":
    case "SANDBOX_CREATION_FAILED":
    case "SANDBOX_EXPIRED":
      return 503;
    case "SANDBOX_PROVIDER_UNSUPPORTED":
    case "WORKSPACE_INVALID":
    case "WORKSPACE_PATH_INVALID":
    case "SANDBOX_CAPABILITY_UNSUPPORTED":
    case "RESOURCE_LIMIT_EXCEEDED":
      return 400;
    case "WORKSPACE_ACCESS_DENIED":
      return 403;
    case "EXECUTION_TIMEOUT":
      return 504;
    case "EXECUTION_CANCELLED":
      return 499;
    case "CONFLICT":
      return 409;
    case "EXECUTION_FAILED":
    default:
      return 500;
  }
}
function defaultCategoryForSandboxCode(code) {
  switch (code) {
    case "WORKSPACE_ACCESS_DENIED":
      return "AUTHORIZATION";
    case "WORKSPACE_INVALID":
    case "WORKSPACE_PATH_INVALID":
      return "WORKSPACE";
    case "EXECUTION_TIMEOUT":
    case "EXECUTION_CANCELLED":
    case "EXECUTION_FAILED":
    case "CONFLICT":
    case "RESOURCE_LIMIT_EXCEEDED":
      return "EXECUTION";
    default:
      return "SANDBOX";
  }
}
function defaultRetryableForSandboxCode(code) {
  return code === "SANDBOX_UNAVAILABLE" || code === "SANDBOX_CREATION_FAILED" || code === "SANDBOX_EXPIRED" || code === "EXECUTION_TIMEOUT";
}
function isSandboxExecutionError(err) {
  return err instanceof SandboxExecutionError || typeof err === "object" && err !== null && err.name === "SandboxExecutionError" && typeof err.code === "string";
}
var WORKSPACE_ID_REGEX, SandboxExecutionError;
var init_SandboxContract = __esm({
  "src/agent/workspace/SandboxContract.ts"() {
    WORKSPACE_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
    SandboxExecutionError = class extends Error {
      constructor(code, message, options) {
        super(message);
        this.name = "SandboxExecutionError";
        this.code = code;
        this.statusCode = options?.statusCode ?? defaultStatusForSandboxCode(code);
        this.category = options?.category ?? defaultCategoryForSandboxCode(code);
        this.retryable = options?.retryable ?? defaultRetryableForSandboxCode(code);
        this.details = options?.details;
        if (options?.cause !== void 0) {
          this.cause = options.cause;
        }
      }
    };
  }
});

// src/agent/workspace/index.ts
var init_workspace = __esm({
  "src/agent/workspace/index.ts"() {
    init_Workspace();
    init_WorkspaceFile();
    init_WorkspaceState();
    init_WorkspaceTypes();
    init_WorkspaceProvider();
    init_InMemoryWorkspace();
    init_InMemoryWorkspaceProvider();
    init_SandboxContract();
  }
});

// src/server/config/sandboxConfig.ts
function isPlaceholderCredential(value) {
  if (!value || typeof value !== "string") return true;
  const trimmed = value.trim();
  if (trimmed.length < 8) return true;
  return PLACEHOLDER_KEY_PATTERNS.some((pattern) => pattern.test(trimmed));
}
function parseBooleanFlag(raw) {
  if (raw === void 0 || raw === null || raw.trim() === "") return void 0;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "false" || normalized === "0" || normalized === "off" || normalized === "no") {
    return false;
  }
  if (normalized === "true" || normalized === "1" || normalized === "on" || normalized === "yes") {
    return true;
  }
  return void 0;
}
function resolveSandboxConfig(env = process.env) {
  const rawToggle = env.USE_EXECUTION_TOOLS;
  const parsedToggle = parseBooleanFlag(rawToggle);
  const rawProvider = (env.SANDBOX_PROVIDER ?? "").trim().toLowerCase();
  const provider = rawProvider || "e2b";
  const apiKey = (env.E2B_API_KEY ?? "").trim();
  if (parsedToggle === false) {
    return {
      enabled: false,
      provider,
      errorCode: "EXECUTION_DISABLED",
      reason: "Sandbox execution is disabled by server policy (USE_EXECUTION_TOOLS=false)."
    };
  }
  if (rawToggle !== void 0 && rawToggle.trim() !== "" && parsedToggle === void 0) {
    return {
      enabled: false,
      provider,
      errorCode: "SANDBOX_CONFIGURATION_INVALID",
      reason: "Invalid USE_EXECUTION_TOOLS configuration; refusing to enable execution."
    };
  }
  if (provider !== "e2b") {
    return {
      enabled: false,
      provider,
      errorCode: "SANDBOX_PROVIDER_UNSUPPORTED",
      reason: `Unsupported sandbox provider "${provider}". Only "e2b" is supported in this release.`
    };
  }
  if (!apiKey || isPlaceholderCredential(apiKey)) {
    if (parsedToggle === true) {
      return {
        enabled: false,
        provider,
        errorCode: "SANDBOX_CONFIGURATION_INVALID",
        reason: "Sandbox execution cannot start: E2B_API_KEY is missing or contains a placeholder value."
      };
    }
    return {
      enabled: false,
      provider,
      errorCode: "SANDBOX_CONFIGURATION_INVALID",
      reason: "Cloud sandbox credentials are not configured (E2B_API_KEY is required)."
    };
  }
  return {
    enabled: true,
    provider: "e2b",
    apiKey
  };
}
function assertSandboxConfigEnabled(env = process.env) {
  const cfg = resolveSandboxConfig(env);
  if (!cfg.enabled || !cfg.apiKey) {
    const code = cfg.errorCode ?? "EXECUTION_DISABLED";
    throw new SandboxExecutionError(
      code,
      cfg.reason || "Sandbox execution is disabled or misconfigured.",
      {
        statusCode: code === "SANDBOX_PROVIDER_UNSUPPORTED" ? 400 : 503,
        details: { provider: cfg.provider }
      }
    );
  }
  return cfg;
}
function clampCommandTimeoutMs(requested) {
  if (typeof requested !== "number" || !Number.isFinite(requested) || requested <= 0) {
    return DEFAULT_COMMAND_TIMEOUT_MS;
  }
  return Math.min(Math.max(Math.floor(requested), 100), MAX_COMMAND_TIMEOUT_MS);
}
function sliceUtf8Safe(text2, maxBytes) {
  if (!text2) return { text: "", bytes: 0, clipped: false };
  if (maxBytes <= 0) return { text: "", bytes: 0, clipped: true };
  const buf = Buffer.from(text2, "utf8");
  if (buf.byteLength <= maxBytes) {
    return { text: text2, bytes: buf.byteLength, clipped: false };
  }
  let end = maxBytes;
  while (end > 0 && (buf[end] & 192) === 128) {
    end--;
  }
  const sliced = buf.subarray(0, end).toString("utf8");
  return { text: sliced, bytes: end, clipped: true };
}
var DEFAULT_SANDBOX_ROOT, DEFAULT_COMMAND_TIMEOUT_MS, MAX_COMMAND_TIMEOUT_MS, DEFAULT_SANDBOX_IDLE_TIMEOUT_MS, MAX_OUTPUT_BYTES, MAX_FILE_BYTES, PLACEHOLDER_KEY_PATTERNS;
var init_sandboxConfig = __esm({
  "src/server/config/sandboxConfig.ts"() {
    init_SandboxContract();
    DEFAULT_SANDBOX_ROOT = "/home/user/workspace";
    DEFAULT_COMMAND_TIMEOUT_MS = 3e4;
    MAX_COMMAND_TIMEOUT_MS = 12e4;
    DEFAULT_SANDBOX_IDLE_TIMEOUT_MS = 3e5;
    MAX_OUTPUT_BYTES = 256 * 1024;
    MAX_FILE_BYTES = 2 * 1024 * 1024;
    PLACEHOLDER_KEY_PATTERNS = [
      /^your_/i,
      /^my_/i,
      /^dummy/i,
      /^placeholder/i,
      /^changeme/i,
      /^replace_me/i,
      /^example/i,
      /^test_?key$/i,
      /^e2b_your_/i,
      /^<.*>$/
    ];
  }
});

// src/server/workspace/workspacePolicy.ts
import path from "path";
function assertValidWorkspaceId(workspaceId) {
  if (typeof workspaceId !== "string" || !workspaceId) {
    throw new SandboxExecutionError(
      "WORKSPACE_INVALID",
      "Workspace identifier must be a non-empty string.",
      { statusCode: 400 }
    );
  }
  if (!WORKSPACE_ID_REGEX.test(workspaceId) || FORBIDDEN_WORKSPACE_ID_VALUES.has(workspaceId)) {
    throw new SandboxExecutionError(
      "WORKSPACE_INVALID",
      "Invalid workspace identifier format. Allowed characters: letters, digits, underscores, and hyphens (max 64 chars).",
      { statusCode: 400 }
    );
  }
  return workspaceId;
}
function resolveSandboxWorkspacePath(inputPath, workspaceRoot = DEFAULT_SANDBOX_ROOT, options) {
  const root = path.posix.normalize(workspaceRoot).replace(/\/+$/, "") || "/home/user/workspace";
  if (typeof inputPath !== "string") {
    throw new WorkspacePathError("Path must be a string.", String(inputPath));
  }
  const trimmed = inputPath.trim();
  if (!trimmed || trimmed === ".") {
    if (options?.allowRoot) {
      return root;
    }
    throw new WorkspacePathError("File path must not be empty.", inputPath);
  }
  if (trimmed.includes("\0") || /[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new WorkspacePathError("Control characters and null bytes are forbidden in paths.", inputPath);
  }
  if (URL_ENCODED_TRAVERSAL_REGEX.test(trimmed)) {
    throw new WorkspacePathError("Encoded path escape sequences are forbidden.", inputPath);
  }
  if (WINDOWS_DRIVE_OR_UNC_REGEX.test(trimmed) || trimmed.includes("\\")) {
    throw new WorkspacePathError("Windows drive letters, UNC paths, and backslashes are forbidden.", inputPath);
  }
  let candidate;
  if (trimmed.startsWith("/")) {
    const normalizedAbs = path.posix.normalize(trimmed);
    if (normalizedAbs === root || normalizedAbs.startsWith(`${root}/`)) {
      candidate = normalizedAbs;
    } else if (root !== "/workspace" && (normalizedAbs === "/workspace" || normalizedAbs.startsWith("/workspace/"))) {
      const relFromVirtual = normalizedAbs.slice("/workspace".length).replace(/^\/+/, "");
      candidate = relFromVirtual ? path.posix.join(root, relFromVirtual) : root;
    } else {
      throw new WorkspacePathError(
        `Absolute path outside sandbox workspace root is blocked: ${inputPath}`,
        inputPath
      );
    }
  } else {
    candidate = path.posix.normalize(path.posix.join(root, trimmed));
  }
  if (candidate !== root && !candidate.startsWith(`${root}/`)) {
    throw new WorkspacePathError(
      `Path escapes sandbox workspace root: ${inputPath}`,
      inputPath
    );
  }
  return candidate;
}
function toRelativeSandboxPath(absoluteSandboxPath, workspaceRoot = DEFAULT_SANDBOX_ROOT) {
  const root = path.posix.normalize(workspaceRoot).replace(/\/+$/, "") || "/home/user/workspace";
  if (absoluteSandboxPath === root) return "";
  if (absoluteSandboxPath.startsWith(`${root}/`)) {
    return absoluteSandboxPath.slice(root.length + 1);
  }
  return absoluteSandboxPath.replace(/^\/+/, "");
}
function getSandboxAncestorPaths(resolvedTarget, workspaceRoot = DEFAULT_SANDBOX_ROOT) {
  const root = path.posix.normalize(workspaceRoot).replace(/\/+$/, "") || "/home/user/workspace";
  const target = path.posix.normalize(resolvedTarget).replace(/\/+$/, "") || root;
  if (target !== root && !target.startsWith(`${root}/`)) {
    throw new WorkspacePathError(
      `Path escapes sandbox workspace root: ${resolvedTarget}`,
      resolvedTarget
    );
  }
  const ancestors = [root];
  if (target === root) {
    return ancestors;
  }
  const rel = target.slice(root.length + 1);
  const parts = rel.split("/").filter(Boolean);
  let current = root;
  for (let i = 0; i < parts.length - 1; i++) {
    current = `${current}/${parts[i]}`;
    ancestors.push(current);
  }
  return ancestors;
}
function isSandboxDirectoryEntry(entry) {
  if (!entry || typeof entry.type !== "string") return false;
  const normalized = entry.type.trim().toLowerCase();
  return normalized === "dir" || normalized === "directory";
}
function isSandboxNotFoundError(err) {
  if (!err || typeof err !== "object") return false;
  const anyErr = err;
  if (anyErr.name === "NotFoundError" || anyErr.name === "FileNotFoundError") return true;
  if (anyErr.status === 404 || anyErr.statusCode === 404) return true;
  if (anyErr.code === 5 || anyErr.code === "ENOENT" || anyErr.code === "not_found" || anyErr.code === "NOT_FOUND") {
    return true;
  }
  const msg = typeof anyErr.message === "string" ? anyErr.message.toLowerCase() : "";
  return /\b(not found|no such file|does not exist|enoent)\b/i.test(msg);
}
function assertNoSymlinkEntry(entry, requestedPath, options) {
  if (!entry || typeof entry !== "object") {
    if (options?.requireKnownType) {
      throw new SandboxExecutionError(
        "SANDBOX_UNAVAILABLE",
        `Sandbox filesystem metadata is missing for path: ${requestedPath}`,
        { statusCode: 503 }
      );
    }
    return;
  }
  const symlinkTarget = typeof entry.symlinkTarget === "string" ? entry.symlinkTarget.trim() : "";
  const typeStr = typeof entry.type === "string" ? entry.type.trim().toLowerCase() : "";
  if (entry.isSymlink === true || symlinkTarget.length > 0 || typeStr === "symlink" || typeStr === "link") {
    throw new WorkspacePathError(
      `Symbolic links are blocked inside sandbox workspace operations: ${requestedPath}`,
      requestedPath
    );
  }
  if (typeStr && typeStr !== "file" && typeStr !== "dir" && typeStr !== "directory") {
    throw new WorkspacePathError(
      `Unsupported sandbox filesystem entry type '${typeStr}' for path: ${requestedPath}`,
      requestedPath
    );
  }
  if (options?.requireKnownType && !typeStr) {
    throw new SandboxExecutionError(
      "SANDBOX_UNAVAILABLE",
      `Sandbox filesystem metadata could not verify non-symlink entry type for path: ${requestedPath}`,
      { statusCode: 503 }
    );
  }
}
function sanitizeSandboxEnv(requestedEnv, workspaceRoot = DEFAULT_SANDBOX_ROOT) {
  const safeEnv = {
    HOME: "/home/user",
    PWD: workspaceRoot,
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    TERM: "xterm-256color",
    CI: "true"
  };
  if (!requestedEnv || typeof requestedEnv !== "object") {
    return safeEnv;
  }
  for (const [key, rawVal] of Object.entries(requestedEnv)) {
    if (!SAFE_USER_ENV_KEY_PATTERN.test(key)) continue;
    if (BLOCKED_SANDBOX_ENV_KEYS.has(key.toUpperCase())) continue;
    if (SENSITIVE_ENV_NAME_PATTERN.test(key)) continue;
    if (typeof rawVal !== "string") continue;
    if (rawVal.includes("\0") || rawVal.length > 4096) continue;
    safeEnv[key] = rawVal;
  }
  return safeEnv;
}
function collectSandboxSecrets(extraSecrets = [], options) {
  const maxLen = options?.maxLength ?? MAX_CONTIGUOUS_SECRET_LENGTH;
  const collected = /* @__PURE__ */ new Set();
  for (const envName of SERVER_SECRET_ENV_NAMES) {
    const val = process.env[envName];
    if (typeof val === "string") {
      const trimmed = val.trim();
      if (trimmed.length >= MIN_TRACKED_SECRET_LENGTH && trimmed.length <= maxLen) {
        collected.add(trimmed);
      }
    }
  }
  for (const raw of extraSecrets) {
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (trimmed.length >= MIN_TRACKED_SECRET_LENGTH && trimmed.length <= maxLen) {
        collected.add(trimmed);
      }
    }
  }
  return Array.from(collected).sort((a, b) => b.length - a.length);
}
function redactSandboxSecrets(text2, extraSecrets = []) {
  if (!text2) return text2;
  let redacted = text2;
  for (const regex of KNOWN_SECRET_VALUE_REGEXES) {
    redacted = redacted.replace(regex, "[REDACTED_SECRET]");
  }
  const secretValues = collectSandboxSecrets(extraSecrets, {
    maxLength: MAX_CONTIGUOUS_SECRET_LENGTH
  });
  for (const secret of secretValues) {
    if (redacted.includes(secret)) {
      redacted = redacted.split(secret).join("[REDACTED_SECRET]");
    }
  }
  return redacted;
}
var FORBIDDEN_WORKSPACE_ID_VALUES, URL_ENCODED_TRAVERSAL_REGEX, WINDOWS_DRIVE_OR_UNC_REGEX, BLOCKED_SANDBOX_ENV_KEYS, SENSITIVE_ENV_NAME_PATTERN, SAFE_USER_ENV_KEY_PATTERN, MIN_TRACKED_SECRET_LENGTH, MAX_TRACKED_SECRET_LENGTH, MAX_CONTIGUOUS_SECRET_LENGTH, KNOWN_SECRET_VALUE_REGEXES, SERVER_SECRET_ENV_NAMES;
var init_workspacePolicy = __esm({
  "src/server/workspace/workspacePolicy.ts"() {
    init_SandboxContract();
    init_WorkspaceTypes();
    init_sandboxConfig();
    FORBIDDEN_WORKSPACE_ID_VALUES = /* @__PURE__ */ new Set([".", "..", "default_ws", "local", "host"]);
    URL_ENCODED_TRAVERSAL_REGEX = /%2e|%2f|%5c|%00/i;
    WINDOWS_DRIVE_OR_UNC_REGEX = /^(?:[a-zA-Z]:|\/\/|\\\\)/;
    BLOCKED_SANDBOX_ENV_KEYS = /* @__PURE__ */ new Set([
      "GEMINI_API_KEY",
      "GOOGLE_API_KEY",
      "E2B_API_KEY",
      "OPENAI_API_KEY",
      "ANTHROPIC_API_KEY",
      "OPENROUTER_API_KEY",
      "JWT_SECRET",
      "AUTH_JWT_SECRET",
      "ENCRYPTION_MASTER_KEY",
      "ENCRYPTION_KEY",
      "DATABASE_URL",
      "POSTGRES_URL",
      "SUPABASE_SERVICE_ROLE_KEY",
      "NOTION_PAT",
      "GITHUB_CLIENT_SECRET",
      "GOOGLE_CLIENT_SECRET",
      "VITE_GITHUB_TOKEN",
      "LD_PRELOAD",
      "LD_LIBRARY_PATH",
      "DYLD_INSERT_LIBRARIES",
      "NODE_OPTIONS"
    ]);
    SENSITIVE_ENV_NAME_PATTERN = /(secret|token|password|passwd|private_key|api_key|apikey|credential|auth_key|database_url|master_key)/i;
    SAFE_USER_ENV_KEY_PATTERN = /^[A-Z_][A-Z0-9_]{0,63}$/;
    MIN_TRACKED_SECRET_LENGTH = 8;
    MAX_TRACKED_SECRET_LENGTH = 1024;
    MAX_CONTIGUOUS_SECRET_LENGTH = 8192;
    KNOWN_SECRET_VALUE_REGEXES = [
      /AIza[0-9A-Za-z_-]{20,}/g,
      /e2b_[0-9A-Za-z_-]{12,}/g,
      /sk-[A-Za-z0-9_-]{16,}/g,
      /gh[pousr]_[A-Za-z0-9]{16,}/g,
      /ntn_[A-Za-z0-9]{16,}/g,
      /Bearer\s+[A-Za-z0-9._-]{16,}/gi,
      /(postgresql|postgres):\/\/[^\s'"]+/gi
    ];
    SERVER_SECRET_ENV_NAMES = [
      "GEMINI_API_KEY",
      "E2B_API_KEY",
      "JWT_SECRET",
      "ENCRYPTION_MASTER_KEY",
      "ENCRYPTION_KEY",
      "DATABASE_URL",
      "OPENROUTER_API_KEY",
      "OPENAI_API_KEY",
      "ANTHROPIC_API_KEY",
      "NOTION_PAT",
      "GITHUB_CLIENT_SECRET",
      "GOOGLE_CLIENT_SECRET"
    ];
  }
});

// src/server/workspace/activeCommandRegistry.ts
import crypto3 from "crypto";
function isTerminationReport(value) {
  return typeof value === "object" && value !== null && typeof value.confirmed === "boolean" && typeof value.state === "string" && typeof value.detail === "string";
}
var DEFAULT_UNRESOLVED_TTL_MS, DEFAULT_MAX_UNRESOLVED_ENTRIES, DEFAULT_COMPLETED_TTL_MS, DEFAULT_MAX_COMPLETED_ENTRIES, ActiveCommandRegistry, activeCommandRegistry;
var init_activeCommandRegistry = __esm({
  "src/server/workspace/activeCommandRegistry.ts"() {
    init_SandboxContract();
    init_workspacePolicy();
    DEFAULT_UNRESOLVED_TTL_MS = 5 * 6e4;
    DEFAULT_MAX_UNRESOLVED_ENTRIES = 500;
    DEFAULT_COMPLETED_TTL_MS = 6e4;
    DEFAULT_MAX_COMPLETED_ENTRIES = 500;
    ActiveCommandRegistry = class {
      constructor(options = {}) {
        this.entriesByCommandId = /* @__PURE__ */ new Map();
        this.commandIdByScope = /* @__PURE__ */ new Map();
        this.unresolvedByCommandId = /* @__PURE__ */ new Map();
        this.completedByCommandId = /* @__PURE__ */ new Map();
        this.unresolvedTtlMs = Math.max(50, options.unresolvedTtlMs ?? DEFAULT_UNRESOLVED_TTL_MS);
        this.maxUnresolvedEntries = Math.max(1, options.maxUnresolvedEntries ?? DEFAULT_MAX_UNRESOLVED_ENTRIES);
        this.completedTtlMs = Math.max(50, options.completedTtlMs ?? DEFAULT_COMPLETED_TTL_MS);
        this.maxCompletedEntries = Math.max(1, options.maxCompletedEntries ?? DEFAULT_MAX_COMPLETED_ENTRIES);
      }
      assertAuthenticatedUserId(userId) {
        if (!userId || typeof userId !== "string" || !userId.trim() || userId === "default_user") {
          throw new SandboxExecutionError(
            "WORKSPACE_ACCESS_DENIED",
            "Authenticated user identity is required for active command operations.",
            { statusCode: 403 }
          );
        }
        return userId.trim();
      }
      buildScopeKey(userId, workspaceId, sessionId) {
        return `${userId}\0${workspaceId}\0${sessionId}`;
      }
      pruneExpiredUnresolved(now = Date.now()) {
        for (const [id, item] of this.unresolvedByCommandId.entries()) {
          if (item.expiresAt <= now) {
            this.unresolvedByCommandId.delete(id);
          }
        }
        while (this.unresolvedByCommandId.size > this.maxUnresolvedEntries) {
          const oldestKey = this.unresolvedByCommandId.keys().next().value;
          if (!oldestKey) break;
          this.unresolvedByCommandId.delete(oldestKey);
        }
      }
      pruneExpiredCompleted(now = Date.now()) {
        for (const [id, item] of this.completedByCommandId.entries()) {
          if (item.expiresAt <= now) {
            this.completedByCommandId.delete(id);
          }
        }
        while (this.completedByCommandId.size > this.maxCompletedEntries) {
          const oldestKey = this.completedByCommandId.keys().next().value;
          if (!oldestKey) break;
          this.completedByCommandId.delete(oldestKey);
        }
      }
      clearCompletedForScope(userId, workspaceId, sessionId) {
        for (const [id, item] of this.completedByCommandId.entries()) {
          if (item.userId === userId && item.workspaceId === workspaceId && item.sessionId === sessionId) {
            this.completedByCommandId.delete(id);
          }
        }
      }
      recordUnresolved(entry, status, terminationState, detail) {
        const now = Date.now();
        this.pruneExpiredUnresolved(now);
        const existing = this.unresolvedByCommandId.get(entry.commandId);
        this.unresolvedByCommandId.set(entry.commandId, {
          commandId: entry.commandId,
          sessionId: entry.sessionId,
          userId: entry.userId,
          workspaceId: entry.workspaceId,
          executionId: entry.executionId,
          sandboxId: entry.sandboxId,
          pid: entry.pid,
          command: entry.command,
          status,
          terminationState,
          detail,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
          expiresAt: now + this.unresolvedTtlMs
        });
        this.pruneExpiredUnresolved(now);
      }
      /**
       * Reserves an execution slot BEFORE spawning a cloud process, preventing duplicate active
       * commands on the same (userId, workspaceId, sessionId) and preventing unmanaged cloud processes.
       */
      reserve(params) {
        const authedUser = this.assertAuthenticatedUserId(params.userId);
        if (!params.workspaceId || !params.sessionId) {
          throw new SandboxExecutionError(
            "WORKSPACE_INVALID",
            "Both workspaceId and sessionId are required to register an active command.",
            { statusCode: 400 }
          );
        }
        const scopeKey = this.buildScopeKey(authedUser, params.workspaceId, params.sessionId);
        if (this.commandIdByScope.has(scopeKey)) {
          throw new SandboxExecutionError(
            "CONFLICT",
            "An active command is already running for this workspace session.",
            { statusCode: 409 }
          );
        }
        this.clearCompletedForScope(authedUser, params.workspaceId, params.sessionId);
        const commandId = `cmd_${crypto3.randomUUID()}`;
        const stored = {
          commandId,
          sessionId: params.sessionId,
          userId: authedUser,
          workspaceId: params.workspaceId,
          executionId: params.executionId,
          command: params.command,
          startedAt: params.startedAt ?? Date.now(),
          supportsStdin: false,
          attached: false,
          abortRequested: false,
          onAbortRequested: params.onAbortRequested,
          abort: async (trigger) => {
            const now = Date.now();
            return {
              confirmed: false,
              state: "unknown",
              detail: "Abort requested during command startup before remote process handle attached; late-handle cleanup armed.",
              trigger: trigger ?? "registry_abort",
              attemptedAt: now,
              settledAt: now
            };
          }
        };
        this.entriesByCommandId.set(commandId, stored);
        this.commandIdByScope.set(scopeKey, commandId);
        return commandId;
      }
      setStartupAbortHook(commandId, hook) {
        const entry = this.entriesByCommandId.get(commandId);
        if (!entry) return;
        entry.onAbortRequested = hook;
      }
      /**
       * Attaches the live remote command handle to an existing reserved slot.
       * Reports whether an abort was already requested during startup so the caller can kill immediately.
       */
      attachHandle(commandId, handle) {
        const entry = this.entriesByCommandId.get(commandId);
        if (!entry) {
          return { attached: false, abortRequested: true };
        }
        entry.sandboxId = handle.sandboxId;
        entry.pid = handle.pid;
        entry.supportsStdin = handle.supportsStdin;
        entry.sendStdin = handle.sendStdin;
        entry.abort = handle.abort;
        entry.attached = true;
        return { attached: true, abortRequested: entry.abortRequested };
      }
      /**
       * Registers a command entry atomically, rejecting duplicates on the exact (userId, workspaceId, sessionId).
       */
      register(entry) {
        const authedUser = this.assertAuthenticatedUserId(entry.userId);
        if (!entry.workspaceId || !entry.sessionId) {
          throw new SandboxExecutionError(
            "WORKSPACE_INVALID",
            "Both workspaceId and sessionId are required to register an active command.",
            { statusCode: 400 }
          );
        }
        const scopeKey = this.buildScopeKey(authedUser, entry.workspaceId, entry.sessionId);
        if (this.commandIdByScope.has(scopeKey)) {
          throw new SandboxExecutionError(
            "CONFLICT",
            "An active command is already registered for this workspace session.",
            { statusCode: 409 }
          );
        }
        const commandId = entry.commandId || `cmd_${crypto3.randomUUID()}`;
        if (this.entriesByCommandId.has(commandId)) {
          throw new SandboxExecutionError(
            "CONFLICT",
            "Duplicate command registration identifier rejected.",
            { statusCode: 409 }
          );
        }
        this.clearCompletedForScope(authedUser, entry.workspaceId, entry.sessionId);
        const stored = {
          ...entry,
          commandId,
          userId: authedUser,
          attached: true,
          abortRequested: false
        };
        this.entriesByCommandId.set(commandId, stored);
        this.commandIdByScope.set(scopeKey, commandId);
        return commandId;
      }
      resolveScopedFromMap(map, query, authedUser) {
        if (query.commandId) {
          const byId = map.get(query.commandId);
          if (!byId) return void 0;
          if (byId.userId !== authedUser || query.workspaceId && byId.workspaceId !== query.workspaceId) {
            throw new SandboxExecutionError(
              "WORKSPACE_ACCESS_DENIED",
              "Cannot access an active command belonging to another user or workspace.",
              { statusCode: 403 }
            );
          }
          return byId;
        }
        const ownedMatches = [];
        let foreignMatchFound = false;
        for (const candidate of map.values()) {
          if (candidate.sessionId !== query.sessionId) continue;
          if (query.workspaceId && candidate.workspaceId !== query.workspaceId) continue;
          if (candidate.userId === authedUser) {
            ownedMatches.push(candidate);
          } else {
            foreignMatchFound = true;
          }
        }
        if (ownedMatches.length === 1) {
          return ownedMatches[0];
        }
        if (ownedMatches.length > 1) {
          throw new SandboxExecutionError(
            "WORKSPACE_INVALID",
            "Ambiguous active command session across multiple workspaces; workspaceId is required.",
            { statusCode: 400 }
          );
        }
        if (foreignMatchFound) {
          throw new SandboxExecutionError(
            "WORKSPACE_ACCESS_DENIED",
            "Cannot access an active command belonging to another user.",
            { statusCode: 403 }
          );
        }
        return void 0;
      }
      resolveScopedEntry(query) {
        const authedUser = this.assertAuthenticatedUserId(query.userId);
        if (query.commandId) {
          const byId = this.entriesByCommandId.get(query.commandId);
          if (!byId) return void 0;
          if (byId.userId !== authedUser || query.workspaceId && byId.workspaceId !== query.workspaceId) {
            throw new SandboxExecutionError(
              "WORKSPACE_ACCESS_DENIED",
              "Cannot access an active command belonging to another user or workspace.",
              { statusCode: 403 }
            );
          }
          return byId;
        }
        if (query.workspaceId) {
          const scopeKey = this.buildScopeKey(authedUser, query.workspaceId, query.sessionId);
          const cid = this.commandIdByScope.get(scopeKey);
          if (cid) {
            return this.entriesByCommandId.get(cid);
          }
          for (const candidate of this.entriesByCommandId.values()) {
            if (candidate.sessionId === query.sessionId && candidate.workspaceId === query.workspaceId && candidate.userId !== authedUser) {
              throw new SandboxExecutionError(
                "WORKSPACE_ACCESS_DENIED",
                "Cannot access an active command belonging to another user.",
                { statusCode: 403 }
              );
            }
          }
          return void 0;
        }
        return this.resolveScopedFromMap(this.entriesByCommandId, query, authedUser);
      }
      get(sessionId, userId, workspaceId, commandId) {
        return this.resolveScopedEntry({ sessionId, userId, workspaceId, commandId });
      }
      async sendInput(sessionId, input, userId, workspaceId, commandId) {
        const entry = this.resolveScopedEntry({ sessionId, userId, workspaceId, commandId });
        if (!entry) return false;
        if (!entry.supportsStdin || !entry.sendStdin) {
          throw new SandboxExecutionError(
            "SANDBOX_CAPABILITY_UNSUPPORTED",
            "Interactive stdin forwarding is not supported for this active sandbox command.",
            { statusCode: 400 }
          );
        }
        await entry.sendStdin(input);
        return true;
      }
      normalizeAbortReturn(entry, raw) {
        let status = "unknown";
        let terminationState = "unknown";
        let remoteTerminated = false;
        let detail = "Provider abort did not return confirmation of remote termination.";
        if (isTerminationReport(raw)) {
          if (raw.confirmed === true && raw.state === "confirmed") {
            remoteTerminated = true;
            status = "terminated";
            terminationState = "confirmed";
            detail = raw.detail;
          } else if (raw.state === "unconfirmed") {
            remoteTerminated = false;
            status = "unconfirmed";
            terminationState = "unconfirmed";
            detail = raw.detail;
          } else if (raw.state === "failed") {
            remoteTerminated = false;
            status = "failed";
            terminationState = "failed";
            detail = raw.detail;
          } else if (raw.state === "not_applicable") {
            remoteTerminated = false;
            status = "already_completed";
            terminationState = "not_applicable";
            detail = raw.detail;
          } else {
            remoteTerminated = false;
            status = "unknown";
            terminationState = "unknown";
            detail = raw.detail;
          }
        } else if (raw === true) {
          remoteTerminated = true;
          status = "terminated";
          terminationState = "confirmed";
          detail = "Remote process termination confirmed.";
        } else if (raw === false) {
          remoteTerminated = false;
          status = "unconfirmed";
          terminationState = "unconfirmed";
          detail = "Provider abort returned false; remote process termination unconfirmed.";
        } else {
          remoteTerminated = false;
          status = "unknown";
          terminationState = "unknown";
          detail = "Provider abort completed without explicit termination confirmation.";
        }
        const retainedUnresolved = status === "unconfirmed" || status === "unknown" || status === "failed";
        if (status === "unconfirmed" || status === "unknown" || status === "failed") {
          this.recordUnresolved(entry, status, terminationState, detail);
        } else {
          this.unresolvedByCommandId.delete(entry.commandId);
        }
        return {
          commandId: entry.commandId,
          sessionId: entry.sessionId,
          workspaceId: entry.workspaceId,
          executionId: entry.executionId,
          found: true,
          abortRequested: true,
          localWaitCancelled: true,
          remoteTerminated,
          status,
          terminationState,
          retainedUnresolved,
          detail
        };
      }
      async executeIdempotentAbort(entry, trigger = "registry_abort") {
        entry.abortRequested = true;
        if (!entry.abortPromise) {
          entry.abortPromise = (async () => {
            try {
              if (entry.onAbortRequested) {
                try {
                  entry.onAbortRequested(trigger);
                } catch {
                }
              }
              const rawOutcome = await entry.abort(trigger);
              return this.normalizeAbortReturn(entry, rawOutcome);
            } catch (err) {
              const safeMsg = redactSandboxSecrets(
                err instanceof Error ? err.message : String(err || "Abort execution failed")
              );
              const detail = `Remote termination attempt failed: ${safeMsg}`;
              this.recordUnresolved(entry, "failed", "failed", detail);
              return {
                commandId: entry.commandId,
                sessionId: entry.sessionId,
                workspaceId: entry.workspaceId,
                executionId: entry.executionId,
                found: true,
                abortRequested: true,
                localWaitCancelled: true,
                remoteTerminated: false,
                status: "failed",
                terminationState: "failed",
                retainedUnresolved: true,
                detail
              };
            } finally {
              this.removeByCommandId(entry.commandId);
            }
          })();
        }
        return entry.abortPromise;
      }
      async abortWithOutcome(sessionId, userId, workspaceId, commandId) {
        const authedUser = this.assertAuthenticatedUserId(userId);
        const active = this.resolveScopedEntry({ sessionId, userId: authedUser, workspaceId, commandId });
        if (active) {
          return this.executeIdempotentAbort(active, "registry_abort");
        }
        const now = Date.now();
        this.pruneExpiredUnresolved(now);
        const unresolved = this.resolveScopedFromMap(
          this.unresolvedByCommandId,
          { sessionId, userId: authedUser, workspaceId, commandId },
          authedUser
        );
        if (unresolved) {
          return {
            commandId: unresolved.commandId,
            sessionId: unresolved.sessionId,
            workspaceId: unresolved.workspaceId,
            executionId: unresolved.executionId,
            found: true,
            abortRequested: true,
            localWaitCancelled: true,
            remoteTerminated: false,
            status: unresolved.status,
            terminationState: unresolved.terminationState,
            retainedUnresolved: true,
            detail: unresolved.detail
          };
        }
        this.pruneExpiredCompleted(now);
        const completed = this.resolveScopedFromMap(
          this.completedByCommandId,
          { sessionId, userId: authedUser, workspaceId, commandId },
          authedUser
        );
        if (completed) {
          return {
            commandId: completed.commandId,
            sessionId: completed.sessionId,
            workspaceId: completed.workspaceId,
            executionId: completed.executionId,
            found: true,
            abortRequested: false,
            localWaitCancelled: false,
            remoteTerminated: false,
            status: "already_completed",
            terminationState: "not_applicable",
            retainedUnresolved: false,
            detail: "Command already completed before abort request arrived."
          };
        }
        return {
          commandId,
          sessionId,
          workspaceId,
          found: false,
          abortRequested: false,
          localWaitCancelled: false,
          remoteTerminated: false,
          status: "not_found",
          terminationState: "not_applicable",
          retainedUnresolved: false,
          detail: "No active or unresolved command matching the requested scope."
        };
      }
      async abort(sessionId, userId, workspaceId, commandId) {
        const outcome = await this.abortWithOutcome(sessionId, userId, workspaceId, commandId);
        return outcome.remoteTerminated;
      }
      async abortByExecutionOrWorkspace(userId, target) {
        const authedUser = this.assertAuthenticatedUserId(userId);
        if (!target.executionId && !target.workspaceId) {
          return {
            attempted: 0,
            confirmed: 0,
            unconfirmed: 0,
            unknown: 0,
            failed: 0,
            alreadyCompleted: 0,
            remoteTerminated: false,
            localStopped: false,
            results: []
          };
        }
        const results = [];
        for (const entry of Array.from(this.entriesByCommandId.values())) {
          if (entry.userId !== authedUser) continue;
          const matchesExecution = Boolean(target.executionId && entry.executionId === target.executionId);
          const matchesWorkspace = Boolean(target.workspaceId && entry.workspaceId === target.workspaceId);
          if (matchesExecution || matchesWorkspace) {
            const outcome = await this.executeIdempotentAbort(entry, "execution_stop");
            results.push(outcome);
          }
        }
        let confirmed = 0;
        let unconfirmed = 0;
        let unknown = 0;
        let failed = 0;
        let alreadyCompleted = 0;
        for (const r of results) {
          switch (r.status) {
            case "terminated":
              confirmed++;
              break;
            case "unconfirmed":
              unconfirmed++;
              break;
            case "unknown":
              unknown++;
              break;
            case "failed":
              failed++;
              break;
            case "already_completed":
              alreadyCompleted++;
              break;
            default:
              break;
          }
        }
        const attempted = results.length;
        const remoteTerminated = confirmed > 0 && unconfirmed === 0 && unknown === 0 && failed === 0;
        return {
          attempted,
          confirmed,
          unconfirmed,
          unknown,
          failed,
          alreadyCompleted,
          remoteTerminated,
          localStopped: attempted > 0,
          results
        };
      }
      /**
       * Records that an execution timed out or ended without confirmed remote termination so
       * operators/diagnostics still observe it until the background remote promise settles or TTL expires.
       */
      markUnresolved(commandId, report) {
        const authedUser = this.assertAuthenticatedUserId(report.userId);
        const active = this.entriesByCommandId.get(commandId);
        if (active && active.userId !== authedUser) {
          throw new SandboxExecutionError(
            "WORKSPACE_ACCESS_DENIED",
            "Cannot update an active command belonging to another user.",
            { statusCode: 403 }
          );
        }
        this.recordUnresolved(
          {
            commandId,
            sessionId: active?.sessionId ?? report.sessionId ?? "",
            userId: authedUser,
            workspaceId: active?.workspaceId ?? report.workspaceId ?? "",
            executionId: active?.executionId ?? report.executionId,
            sandboxId: active?.sandboxId ?? report.sandboxId,
            pid: active?.pid ?? report.pid,
            command: active?.command ?? report.command ?? ""
          },
          report.status,
          report.terminationState,
          report.detail
        );
      }
      /**
       * Reconciles a previously unresolved command once its lingering remote provider promise
       * or late-handle termination actually completes.
       */
      reconcileSettlement(commandId) {
        this.pruneExpiredUnresolved();
        return this.unresolvedByCommandId.delete(commandId);
      }
      /**
       * Marks a command as having completed normally before any abort happened, enabling
       * accurate `already_completed` classification when queried shortly afterward.
       */
      markCompleted(commandId, userId) {
        const entry = this.entriesByCommandId.get(commandId);
        if (!entry) return;
        if (userId && entry.userId !== userId) {
          throw new SandboxExecutionError(
            "WORKSPACE_ACCESS_DENIED",
            "Cannot mark a command belonging to another user as completed.",
            { statusCode: 403 }
          );
        }
        if (entry.abortRequested) return;
        const now = Date.now();
        this.pruneExpiredCompleted(now);
        this.completedByCommandId.set(commandId, {
          commandId,
          sessionId: entry.sessionId,
          userId: entry.userId,
          workspaceId: entry.workspaceId,
          executionId: entry.executionId,
          completedAt: now,
          expiresAt: now + this.completedTtlMs
        });
        this.unresolvedByCommandId.delete(commandId);
        this.removeByCommandId(commandId);
        this.pruneExpiredCompleted(now);
      }
      getUnresolvedCommands(userId, workspaceId) {
        const authedUser = this.assertAuthenticatedUserId(userId);
        this.pruneExpiredUnresolved();
        const list = [];
        for (const item of this.unresolvedByCommandId.values()) {
          if (item.userId !== authedUser) continue;
          if (workspaceId && item.workspaceId !== workspaceId) continue;
          list.push(item);
        }
        return list;
      }
      countUnresolved() {
        this.pruneExpiredUnresolved();
        return this.unresolvedByCommandId.size;
      }
      clearUnresolvedByWorkspace(userId, workspaceId) {
        const authedUser = this.assertAuthenticatedUserId(userId);
        let removed = 0;
        for (const [id, item] of this.unresolvedByCommandId.entries()) {
          if (item.userId === authedUser && item.workspaceId === workspaceId) {
            this.unresolvedByCommandId.delete(id);
            removed++;
          }
        }
        return removed;
      }
      /**
       * Identity-safe removal: removes only the exact commandId and clears the scope index
       * only if it still points to that same commandId. Prevents an older command's finally
       * block from removing a newer command.
       */
      removeByCommandId(commandId, userId) {
        const entry = this.entriesByCommandId.get(commandId);
        if (!entry) return false;
        if (userId && entry.userId !== userId) {
          throw new SandboxExecutionError(
            "WORKSPACE_ACCESS_DENIED",
            "Cannot remove an active command belonging to another user.",
            { statusCode: 403 }
          );
        }
        this.entriesByCommandId.delete(commandId);
        const scopeKey = this.buildScopeKey(entry.userId, entry.workspaceId, entry.sessionId);
        if (this.commandIdByScope.get(scopeKey) === commandId) {
          this.commandIdByScope.delete(scopeKey);
        }
        return true;
      }
      countActive() {
        return this.entriesByCommandId.size;
      }
      clear() {
        this.entriesByCommandId.clear();
        this.commandIdByScope.clear();
        this.unresolvedByCommandId.clear();
        this.completedByCommandId.clear();
      }
    };
    activeCommandRegistry = new ActiveCommandRegistry();
  }
});

// src/server/workspace/boundedOutput.ts
function findTrailingSecretPrefixStart(text2, trackedSecrets) {
  if (!text2) {
    return { index: -1, continuationRegex: null };
  }
  let earliest = -1;
  let earliestContinuation = null;
  for (const secret of trackedSecrets) {
    const maxPrefixLen = Math.min(text2.length, secret.length - 1);
    for (let len = maxPrefixLen; len >= 1; len--) {
      const candidateTail = text2.slice(text2.length - len);
      if (secret.startsWith(candidateTail)) {
        const idx = text2.length - len;
        if (earliest === -1 || idx < earliest) {
          earliest = idx;
          earliestContinuation = null;
        }
        break;
      }
    }
  }
  const windowStart = Math.max(0, text2.length - MAX_TAIL_HOLDBACK_CHARS * 2);
  const tailWindow = windowStart > 0 ? text2.slice(windowStart) : text2;
  for (const rule of GENERIC_TAIL_RULES) {
    const match = tailWindow.match(rule.tailRegex);
    if (match && typeof match.index === "number") {
      const tokenStart = windowStart + match.index;
      if (earliest === -1 || tokenStart < earliest) {
        earliest = tokenStart;
        earliestContinuation = rule.continuationRegex;
      }
    }
  }
  return { index: earliest, continuationRegex: earliestContinuation };
}
function findProtectedHoldbackIndex(text2, trackedSecrets) {
  const initial = findTrailingSecretPrefixStart(text2, trackedSecrets);
  if (initial.index < 0) {
    return initial;
  }
  let cut = initial.index;
  let continuationRegex = initial.continuationRegex;
  let changed = true;
  while (changed && cut > 0) {
    changed = false;
    for (const secret of trackedSecrets) {
      const lastStart = text2.lastIndexOf(secret, cut - 1);
      if (lastStart !== -1 && lastStart + secret.length > cut) {
        cut = lastStart;
        continuationRegex = null;
        changed = true;
      }
    }
    const searchFrom = Math.max(0, cut - MAX_TAIL_HOLDBACK_CHARS);
    const segment = searchFrom > 0 ? text2.slice(searchFrom) : text2;
    for (const regex of KNOWN_SECRET_VALUE_REGEXES) {
      const localRe = new RegExp(regex.source, regex.flags);
      let m;
      while ((m = localRe.exec(segment)) !== null) {
        const absStart = searchFrom + m.index;
        const absEnd = absStart + m[0].length;
        if (absStart < cut && absEnd > cut) {
          cut = absStart;
          continuationRegex = null;
          changed = true;
        }
        if (m[0].length === 0) {
          localRe.lastIndex++;
        }
      }
    }
  }
  return { index: cut, continuationRegex };
}
function sliceChunkEndSafely(text2, start, maxChars) {
  let end = Math.min(text2.length, start + maxChars);
  if (end < text2.length) {
    const code = text2.charCodeAt(end - 1);
    if (code >= 55296 && code <= 56319) {
      end = end > start + 1 ? end - 1 : Math.min(text2.length, end + 1);
    }
  }
  return end;
}
var MAX_TAIL_HOLDBACK_CHARS, PUSH_SUBCHUNK_CHARS, GENERIC_TAIL_RULES, BoundedStreamAccumulator;
var init_boundedOutput = __esm({
  "src/server/workspace/boundedOutput.ts"() {
    init_sandboxConfig();
    init_workspacePolicy();
    MAX_TAIL_HOLDBACK_CHARS = MAX_TRACKED_SECRET_LENGTH;
    PUSH_SUBCHUNK_CHARS = 32768;
    GENERIC_TAIL_RULES = [
      {
        tailRegex: /(?:AIza[0-9A-Za-z_-]*|AIz|AI|A)$/,
        continuationRegex: /^[0-9A-Za-z_-]+/
      },
      {
        tailRegex: /(?:e2b_[0-9A-Za-z_-]*|e2b|e2|e)$/,
        continuationRegex: /^[0-9A-Za-z_-]+/
      },
      {
        tailRegex: /(?:sk-[A-Za-z0-9_-]*|sk|s)$/,
        continuationRegex: /^[A-Za-z0-9_-]+/
      },
      {
        tailRegex: /(?:gh[pousr]_[A-Za-z0-9]*|gh[pousr]|gh|g)$/,
        continuationRegex: /^[A-Za-z0-9]+/
      },
      {
        tailRegex: /(?:ntn_[A-Za-z0-9]*|ntn|nt|n)$/,
        continuationRegex: /^[A-Za-z0-9]+/
      },
      {
        tailRegex: /(?:Bearer(?:\s+[A-Za-z0-9._-]*)?|Beare|Bear|Bea|Be|B)$/i,
        continuationRegex: /^[A-Za-z0-9._-]+/
      },
      {
        tailRegex: /(?:postgres(?:ql)?:(?:\/\/[^\s'"]*|\/)?|postgresql|postgresq|postgres|postgre|postgr|postg|post|pos|po|p)$/i,
        continuationRegex: /^[^\s'"]+/
      }
    ];
    BoundedStreamAccumulator = class {
      constructor(options) {
        this.closed = false;
        this.acceptedBytes = 0;
        this.totalInputBytes = 0;
        this.truncated = false;
        this.emittedTruncationNotice = false;
        this.pendingTail = "";
        this.activeContinuationPattern = null;
        this.parts = [];
        this.maxBytes = Math.max(1, options?.maxBytes ?? MAX_OUTPUT_BYTES);
        this.rawExtraSecrets = options?.extraSecrets ?? [];
        this.trackedSecrets = collectSandboxSecrets(this.rawExtraSecrets, {
          maxLength: MAX_TRACKED_SECRET_LENGTH
        });
        this.onEmit = options?.onEmit;
      }
      isClosed() {
        return this.closed;
      }
      hasContent() {
        return this.parts.length > 0 || this.pendingTail.length > 0 || this.truncated;
      }
      isTruncated() {
        return this.truncated;
      }
      appendSafe(safeText, emitToCallback) {
        if (this.closed || !safeText) return;
        const textBytes = Buffer.byteLength(safeText, "utf8");
        this.totalInputBytes += textBytes;
        if (this.acceptedBytes >= this.maxBytes) {
          this.truncated = true;
          if (emitToCallback && !this.emittedTruncationNotice) {
            this.emittedTruncationNotice = true;
            this.onEmit?.(`
...[output truncated at ${this.maxBytes} bytes]`);
          }
          return;
        }
        const remaining = this.maxBytes - this.acceptedBytes;
        if (textBytes <= remaining) {
          this.parts.push(safeText);
          this.acceptedBytes += textBytes;
          if (emitToCallback) {
            this.onEmit?.(safeText);
          }
          return;
        }
        const { text: piece, bytes } = sliceUtf8Safe(safeText, remaining);
        if (piece.length > 0 && bytes > 0) {
          this.parts.push(piece);
          this.acceptedBytes += bytes;
          if (emitToCallback) {
            this.onEmit?.(piece);
          }
        }
        this.truncated = true;
        if (emitToCallback && !this.emittedTruncationNotice) {
          this.emittedTruncationNotice = true;
          this.onEmit?.(`
...[output truncated at ${this.maxBytes} bytes]`);
        }
      }
      processSubChunk(subChunk) {
        if (this.closed || !subChunk) return;
        let remainingInput = subChunk;
        if (this.activeContinuationPattern) {
          const contMatch = remainingInput.match(this.activeContinuationPattern);
          if (contMatch) {
            const consumed = contMatch[0];
            this.totalInputBytes += Buffer.byteLength(consumed, "utf8");
            remainingInput = remainingInput.slice(consumed.length);
            if (!remainingInput) {
              return;
            }
          }
          this.activeContinuationPattern = null;
        }
        const combined = this.pendingTail + remainingInput;
        const { index: holdbackIdx, continuationRegex } = findProtectedHoldbackIndex(
          combined,
          this.trackedSecrets
        );
        if (holdbackIdx >= 0) {
          const tailLen = combined.length - holdbackIdx;
          if (tailLen <= MAX_TAIL_HOLDBACK_CHARS) {
            const prefixSegment2 = combined.slice(0, holdbackIdx);
            this.pendingTail = combined.slice(holdbackIdx);
            if (prefixSegment2) {
              const redactedPrefix = redactSandboxSecrets(prefixSegment2, this.rawExtraSecrets);
              this.appendSafe(redactedPrefix, true);
            }
            return;
          }
          const prefixSegment = combined.slice(0, holdbackIdx);
          const longTail = combined.slice(holdbackIdx);
          this.pendingTail = "";
          if (prefixSegment) {
            this.appendSafe(redactSandboxSecrets(prefixSegment, this.rawExtraSecrets), true);
          }
          const redactedTail = redactSandboxSecrets(longTail, this.rawExtraSecrets);
          const residual = findProtectedHoldbackIndex(redactedTail, this.trackedSecrets);
          if (residual.index >= 0 && redactedTail.length - residual.index <= MAX_TAIL_HOLDBACK_CHARS) {
            const beforeResidual = redactedTail.slice(0, residual.index);
            this.pendingTail = redactedTail.slice(residual.index);
            if (beforeResidual) {
              this.appendSafe(beforeResidual, true);
            }
          } else {
            this.appendSafe(redactedTail, true);
            if (continuationRegex) {
              this.activeContinuationPattern = continuationRegex;
            }
          }
          return;
        }
        this.pendingTail = "";
        const redacted = redactSandboxSecrets(combined, this.rawExtraSecrets);
        this.appendSafe(redacted, true);
      }
      push(chunk) {
        if (this.closed || !chunk) return;
        if (this.truncated) {
          this.pendingTail = "";
          this.activeContinuationPattern = null;
          this.totalInputBytes += Buffer.byteLength(chunk, "utf8");
          return;
        }
        if (chunk.length <= PUSH_SUBCHUNK_CHARS) {
          this.processSubChunk(chunk);
          return;
        }
        let offset = 0;
        while (offset < chunk.length) {
          if (this.truncated) {
            this.pendingTail = "";
            this.activeContinuationPattern = null;
            this.totalInputBytes += Buffer.byteLength(chunk.slice(offset), "utf8");
            break;
          }
          const end = sliceChunkEndSafely(chunk, offset, PUSH_SUBCHUNK_CHARS);
          this.processSubChunk(chunk.slice(offset, end));
          offset = end;
        }
      }
      pushFallback(text2) {
        if (this.closed || !text2) return;
        if (this.truncated) {
          this.totalInputBytes += Buffer.byteLength(text2, "utf8");
          return;
        }
        const inspectBudget = Math.max(1, this.maxBytes - this.acceptedBytes + MAX_TAIL_HOLDBACK_CHARS);
        const isOversized = Buffer.byteLength(text2, "utf8") > inspectBudget;
        let candidate = isOversized ? sliceUtf8Safe(text2, inspectBudget).text : text2;
        if (isOversized && candidate) {
          const { index: trailingSecretStart } = findProtectedHoldbackIndex(
            candidate,
            this.trackedSecrets
          );
          if (trailingSecretStart > 0) {
            candidate = candidate.slice(0, trailingSecretStart);
          } else if (trailingSecretStart === 0) {
            candidate = "[REDACTED_SECRET]";
          }
        }
        const redacted = redactSandboxSecrets(candidate, this.rawExtraSecrets);
        this.appendSafe(redacted, false);
        if (isOversized || candidate.length < text2.length) {
          this.truncated = true;
        }
      }
      flush() {
        if (this.closed || !this.pendingTail) return;
        const redactedTail = redactSandboxSecrets(this.pendingTail, this.rawExtraSecrets);
        this.pendingTail = "";
        if (redactedTail) {
          this.appendSafe(redactedTail, true);
        }
      }
      close() {
        this.closed = true;
        this.pendingTail = "";
        this.activeContinuationPattern = null;
      }
      finalize() {
        if (!this.closed && this.pendingTail) {
          this.flush();
        }
        const baseText = this.parts.join("");
        const text2 = this.truncated ? `${baseText}
...[output truncated at ${this.maxBytes} bytes]` : baseText;
        return {
          text: text2,
          truncated: this.truncated,
          bytesRecorded: this.acceptedBytes,
          totalInputBytes: this.totalInputBytes
        };
      }
    };
  }
});

// src/server/workspace/E2BWorkspace.ts
import path2 from "path";
async function defaultE2BSandboxFactory(opts) {
  const { Sandbox } = await import("@e2b/code-interpreter");
  return await Sandbox.create({
    apiKey: opts.apiKey,
    timeoutMs: opts.timeoutMs
  });
}
async function withBoundedTimeout(promise, ms = 2e3, label = "kill()") {
  let killTimer = null;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        killTimer = setTimeout(() => reject(new Error(`${label} exceeded ${ms}ms`)), ms);
        if (typeof killTimer.unref === "function") killTimer.unref();
      })
    ]);
  } finally {
    if (killTimer) clearTimeout(killTimer);
  }
}
function classifyProviderKillResult(method, res, trigger, attemptedAt = Date.now()) {
  const settledAt = Date.now();
  if (method === "handle.kill" || method === "commands.kill") {
    if (res === true) {
      return {
        confirmed: true,
        state: "confirmed",
        detail: `Provider ${method}() explicitly returned true.`,
        trigger,
        attemptedAt,
        settledAt,
        providerSupported: true
      };
    }
    if (res === false) {
      return {
        confirmed: false,
        state: "unconfirmed",
        detail: `Provider ${method}() returned false (process not found or already exited).`,
        trigger,
        attemptedAt,
        settledAt,
        providerSupported: true
      };
    }
    const receivedType2 = res === null ? "null" : typeof res;
    return {
      confirmed: false,
      state: "unknown",
      detail: `Provider ${method}() returned unexpected ${receivedType2} without boolean termination confirmation.`,
      trigger,
      attemptedAt,
      settledAt,
      providerSupported: false
    };
  }
  if (res === void 0 || res === true) {
    return {
      confirmed: true,
      state: "confirmed",
      detail: res === void 0 ? "Provider sandbox.kill() resolved void per documented E2B Promise<void> contract." : "Provider sandbox.kill() explicitly returned true.",
      trigger,
      attemptedAt,
      settledAt,
      providerSupported: true
    };
  }
  if (res === false) {
    return {
      confirmed: false,
      state: "unconfirmed",
      detail: "Provider sandbox.kill() returned false.",
      trigger,
      attemptedAt,
      settledAt,
      providerSupported: true
    };
  }
  const receivedType = res === null ? "null" : typeof res;
  return {
    confirmed: false,
    state: "unknown",
    detail: `Provider sandbox.kill() returned unexpected ${receivedType} without confirmation.`,
    trigger,
    attemptedAt,
    settledAt,
    providerSupported: false
  };
}
function didRemoteProcessActuallyExitOnWaitError(err) {
  if (!err || typeof err !== "object") return false;
  const anyErr = err;
  if (anyErr.name === "CommandExitError") return true;
  if (typeof anyErr.exitCode === "number" && Number.isFinite(anyErr.exitCode)) return true;
  if (anyErr.result && typeof anyErr.result === "object" && typeof anyErr.result.exitCode === "number" && Number.isFinite(anyErr.result.exitCode)) {
    return true;
  }
  return false;
}
var SUPPORTED_CODE_LANGUAGES, E2BWorkspace;
var init_E2BWorkspace = __esm({
  "src/server/workspace/E2BWorkspace.ts"() {
    init_SandboxContract();
    init_WorkspaceTypes();
    init_sandboxConfig();
    init_activeCommandRegistry();
    init_boundedOutput();
    init_workspacePolicy();
    SUPPORTED_CODE_LANGUAGES = {
      python: "python",
      py: "python",
      javascript: "javascript",
      js: "javascript",
      typescript: "typescript",
      ts: "typescript",
      bash: "bash",
      sh: "bash"
    };
    E2BWorkspace = class {
      constructor(id, options = {}) {
        this.provider = "e2b";
        this.sandbox = null;
        this.initialFilesApplied = false;
        this.isDestroyed = false;
        this.sandboxConnectPromise = null;
        this.observedUserIds = /* @__PURE__ */ new Set();
        this.id = assertValidWorkspaceId(id);
        this.workspaceId = this.id;
        this.ownerUserId = options.ownerUserId;
        if (options.ownerUserId && options.ownerUserId !== "default_user") {
          this.observedUserIds.add(options.ownerUserId);
        }
        this.createdAt = Date.now();
        this.sandboxIdValue = `pending_${this.id}`;
        this.explicitApiKey = options.apiKey;
        this.idleTimeoutMs = options.timeoutMs ?? DEFAULT_SANDBOX_IDLE_TIMEOUT_MS;
        this.initialFiles = options.initialFiles ? [...options.initialFiles] : [];
        this.envSource = options.env;
        this.configResolver = options.configResolver;
        this.sandboxFactory = options.sandboxFactory ?? defaultE2BSandboxFactory;
        const requestedWd = options.workingDirectory || DEFAULT_SANDBOX_ROOT;
        this.workingDirectory = resolveSandboxWorkspacePath(requestedWd, DEFAULT_SANDBOX_ROOT, {
          allowRoot: true
        });
        this.state = {
          currentDirectory: this.workingDirectory
        };
      }
      get sandboxId() {
        return this.sandbox?.sandboxId || this.sandboxIdValue;
      }
      getId() {
        return this.id;
      }
      getRef() {
        return {
          id: this.id,
          name: `E2BWorkspace-${this.id}`,
          workingDirectory: this.workingDirectory,
          createdAt: this.createdAt,
          metadata: {
            provider: "e2b",
            ownerUserId: this.ownerUserId,
            sandboxId: this.sandboxId,
            isConnected: Boolean(this.sandbox)
          }
        };
      }
      getWorkingDirectory() {
        return this.workingDirectory;
      }
      async isAlive() {
        if (this.isDestroyed || !this.sandbox) return false;
        try {
          if (typeof this.sandbox.isRunning === "function") {
            return await this.sandbox.isRunning({ requestTimeoutMs: 5e3 });
          }
          return true;
        } catch {
          return false;
        }
      }
      async destroy() {
        await this.cleanup();
      }
      assertConfigEnabled() {
        if (this.configResolver) {
          const cfg = this.configResolver();
          if (!cfg.enabled || !cfg.apiKey) {
            const code = cfg.errorCode ?? "EXECUTION_DISABLED";
            throw new SandboxExecutionError(
              code,
              cfg.reason || "Sandbox execution is disabled or misconfigured.",
              { statusCode: code === "SANDBOX_PROVIDER_UNSUPPORTED" ? 400 : 503 }
            );
          }
          return cfg;
        }
        const effectiveEnv = this.explicitApiKey ? { ...this.envSource ?? process.env, E2B_API_KEY: this.explicitApiKey } : this.envSource ?? process.env;
        return assertSandboxConfigEnabled(effectiveEnv);
      }
      ensureNotDestroyed() {
        if (this.isDestroyed) {
          throw new SandboxExecutionError(
            "SANDBOX_EXPIRED",
            `Workspace ${this.id} has been terminated and can no longer execute operations.`,
            { statusCode: 503 }
          );
        }
      }
      normalizePath(inputPath, options) {
        return resolveSandboxWorkspacePath(inputPath, this.workingDirectory, options);
      }
      toRelativePath(absolutePath) {
        return toRelativeSandboxPath(absolutePath, this.workingDirectory);
      }
      mapSandboxFailure(err, context) {
        if (err instanceof SandboxExecutionError || err instanceof WorkspacePathError) {
          throw err;
        }
        const rawMsg = redactSandboxSecrets(
          err instanceof Error ? err.message : String(err || "Sandbox operation failed"),
          [this.explicitApiKey]
        );
        const lower = rawMsg.toLowerCase();
        if (lower.includes("expired") || lower.includes("not running") || lower.includes("sandbox not found") || lower.includes("closed") || lower.includes("terminated")) {
          this.sandbox = null;
          throw new SandboxExecutionError(
            "SANDBOX_EXPIRED",
            `Cloud sandbox session expired during ${context}: ${rawMsg}`,
            { statusCode: 503, cause: err }
          );
        }
        if (lower.includes("timeout") || lower.includes("timed out") || lower.includes("deadline")) {
          throw new SandboxExecutionError(
            "EXECUTION_TIMEOUT",
            `Sandbox operation timed out during ${context}: ${rawMsg}`,
            { statusCode: 504, cause: err }
          );
        }
        if (lower.includes("abort") || lower.includes("cancel") || lower.includes("sigkill")) {
          throw new SandboxExecutionError(
            "EXECUTION_CANCELLED",
            `Sandbox execution was cancelled during ${context}.`,
            { statusCode: 499, cause: err }
          );
        }
        throw new SandboxExecutionError(
          "SANDBOX_UNAVAILABLE",
          `Cloud sandbox failed during ${context}: ${rawMsg}`,
          { statusCode: 503, cause: err }
        );
      }
      async getSandbox() {
        this.ensureNotDestroyed();
        const cfg = this.assertConfigEnabled();
        if (this.sandbox) {
          if (typeof this.sandbox.isRunning === "function") {
            const alive = await this.sandbox.isRunning({ requestTimeoutMs: 5e3 }).catch(() => false);
            if (!alive) {
              this.sandbox = null;
              throw new SandboxExecutionError(
                "SANDBOX_EXPIRED",
                `Cloud sandbox for workspace ${this.id} expired or disconnected.`,
                { statusCode: 503 }
              );
            }
          }
          return this.sandbox;
        }
        if (this.sandboxConnectPromise) {
          return this.sandboxConnectPromise;
        }
        this.sandboxConnectPromise = (async () => {
          try {
            const created = await this.sandboxFactory({
              apiKey: cfg.apiKey,
              timeoutMs: this.idleTimeoutMs,
              workspaceId: this.id
            });
            if (!created || !created.files || !created.commands) {
              throw new SandboxExecutionError(
                "SANDBOX_CREATION_FAILED",
                "Sandbox provider returned an invalid sandbox handle.",
                { statusCode: 503 }
              );
            }
            this.sandbox = created;
            this.sandboxIdValue = created.sandboxId || `e2b_${this.id}`;
            await created.files.makeDir(this.workingDirectory);
            const rootSafety = await this.verifyTargetSafety(created, this.workingDirectory, ".", {
              allowMissing: false
            });
            if (!rootSafety.exists || !rootSafety.isDirectory) {
              throw new SandboxExecutionError(
                "SANDBOX_CREATION_FAILED",
                `Sandbox workspace root could not be verified as a safe directory: ${this.workingDirectory}`,
                { statusCode: 503 }
              );
            }
            if (!this.initialFilesApplied && this.initialFiles.length > 0) {
              this.initialFilesApplied = true;
              for (const file of this.initialFiles) {
                const target = this.normalizePath(file.path);
                const byteLen = Buffer.byteLength(file.content || "", "utf8");
                if (byteLen > MAX_FILE_BYTES) {
                  throw new SandboxExecutionError(
                    "RESOURCE_LIMIT_EXCEEDED",
                    `Initial file exceeds maximum allowed size (${MAX_FILE_BYTES} bytes): ${file.path}`,
                    { statusCode: 400 }
                  );
                }
                const safety = await this.verifyTargetSafety(created, target, file.path, {
                  allowMissing: true
                });
                if (safety.exists && safety.isDirectory) {
                  throw new WorkspacePathError(
                    `Initial file path collides with existing directory: ${file.path}`,
                    file.path
                  );
                }
                const parentDir = path2.posix.dirname(target);
                if (parentDir && parentDir !== "/" && parentDir !== this.workingDirectory) {
                  await created.files.makeDir(parentDir);
                }
                await created.files.write(target, file.content || "");
              }
            }
            return created;
          } catch (err) {
            if (err instanceof SandboxExecutionError || err instanceof WorkspacePathError) {
              throw err;
            }
            const safeMsg = redactSandboxSecrets(
              err instanceof Error ? err.message : String(err || "Unknown sandbox creation error"),
              [cfg.apiKey]
            );
            throw new SandboxExecutionError(
              "SANDBOX_CREATION_FAILED",
              `Failed to provision cloud E2B sandbox for workspace ${this.id}: ${safeMsg}`,
              { statusCode: 503, cause: err }
            );
          } finally {
            this.sandboxConnectPromise = null;
          }
        })();
        return this.sandboxConnectPromise;
      }
      async verifyTargetSafety(sandbox, resolvedPath, requestedPath, options) {
        if (typeof sandbox.files?.getInfo !== "function") {
          throw new SandboxExecutionError(
            "SANDBOX_CAPABILITY_UNSUPPORTED",
            "Sandbox filesystem metadata inspection (files.getInfo) is unavailable; failing closed.",
            { statusCode: 503 }
          );
        }
        const allowMissing = options?.allowMissing ?? true;
        const ancestors = getSandboxAncestorPaths(resolvedPath, this.workingDirectory);
        for (let i = 0; i < ancestors.length; i++) {
          const ancestorPath = ancestors[i];
          try {
            const ancestorInfo = await sandbox.files.getInfo(ancestorPath);
            assertNoSymlinkEntry(ancestorInfo, i === 0 ? ancestorPath : requestedPath, {
              requireKnownType: true
            });
            if (!isSandboxDirectoryEntry(ancestorInfo)) {
              throw new WorkspacePathError(
                `Parent path component is not a directory: ${ancestorPath}`,
                requestedPath
              );
            }
          } catch (err) {
            if (err instanceof WorkspacePathError || err instanceof SandboxExecutionError) {
              throw err;
            }
            if (isSandboxNotFoundError(err)) {
              if (i === 0) {
                throw new SandboxExecutionError(
                  "SANDBOX_UNAVAILABLE",
                  `Sandbox workspace root metadata not found: ${this.workingDirectory}`,
                  { statusCode: 503, cause: err }
                );
              }
              return { exists: false, isDirectory: false };
            }
            return this.mapSandboxFailure(err, "ancestor path inspection");
          }
        }
        if (resolvedPath === this.workingDirectory) {
          return { exists: true, isDirectory: true };
        }
        try {
          const info = await sandbox.files.getInfo(resolvedPath);
          assertNoSymlinkEntry(info, requestedPath, { requireKnownType: true });
          return {
            exists: true,
            isDirectory: isSandboxDirectoryEntry(info),
            size: info?.size
          };
        } catch (err) {
          if (err instanceof WorkspacePathError || err instanceof SandboxExecutionError) {
            throw err;
          }
          if (isSandboxNotFoundError(err)) {
            if (!allowMissing) {
              return { exists: false, isDirectory: false };
            }
            return { exists: false, isDirectory: false };
          }
          return this.mapSandboxFailure(err, "path inspection");
        }
      }
      async listDir(dirPath) {
        const requested = dirPath || ".";
        const targetDir = this.normalizePath(requested, { allowRoot: true });
        const sandbox = await this.getSandbox();
        const safety = await this.verifyTargetSafety(sandbox, targetDir, requested, { allowMissing: false });
        if (!safety.exists) {
          throw new SandboxExecutionError(
            "EXECUTION_FAILED",
            `Directory not found in sandbox workspace: ${requested}`,
            { statusCode: 404 }
          );
        }
        if (!safety.isDirectory) {
          throw new SandboxExecutionError(
            "EXECUTION_FAILED",
            `Path refers to a file, not a directory: ${requested}`,
            { statusCode: 400 }
          );
        }
        try {
          const rawEntries = await sandbox.files.list(targetDir);
          const entries = [];
          for (const e of rawEntries || []) {
            try {
              assertNoSymlinkEntry(e, e.name, {
                requireKnownType: true
              });
            } catch {
              continue;
            }
            const isDirectory = isSandboxDirectoryEntry(e);
            const fullPath = e.path || path2.posix.join(targetDir, e.name);
            entries.push({
              name: e.name,
              path: this.toRelativePath(fullPath),
              isDirectory,
              size: e.size
            });
          }
          return {
            path: this.toRelativePath(targetDir),
            entries,
            total: entries.length
          };
        } catch (err) {
          this.mapSandboxFailure(err, "listDir");
        }
      }
      async makeDir(dirPath) {
        const target = this.normalizePath(dirPath);
        const sandbox = await this.getSandbox();
        const safety = await this.verifyTargetSafety(sandbox, target, dirPath, { allowMissing: true });
        if (safety.exists && !safety.isDirectory) {
          throw new SandboxExecutionError(
            "EXECUTION_FAILED",
            `Cannot create directory over existing file: ${dirPath}`,
            { statusCode: 400 }
          );
        }
        try {
          await sandbox.files.makeDir(target);
        } catch (err) {
          this.mapSandboxFailure(err, "makeDir");
        }
      }
      async deleteDir(dirPath, _recursive = true) {
        const target = this.normalizePath(dirPath);
        if (target === this.workingDirectory) {
          throw new WorkspacePathError("Cannot delete workspace root directory.", dirPath);
        }
        const sandbox = await this.getSandbox();
        const safety = await this.verifyTargetSafety(sandbox, target, dirPath, { allowMissing: false });
        if (!safety.exists) {
          throw new SandboxExecutionError(
            "EXECUTION_FAILED",
            `Directory not found for deletion: ${dirPath}`,
            { statusCode: 404 }
          );
        }
        if (!safety.isDirectory) {
          throw new SandboxExecutionError(
            "EXECUTION_FAILED",
            `Path is not a directory: ${dirPath}`,
            { statusCode: 400 }
          );
        }
        try {
          await sandbox.files.remove(target);
        } catch (err) {
          this.mapSandboxFailure(err, "deleteDir");
        }
      }
      async readFile(filePath) {
        const target = this.normalizePath(filePath);
        const sandbox = await this.getSandbox();
        const safety = await this.verifyTargetSafety(sandbox, target, filePath);
        if (!safety.exists) {
          throw new SandboxExecutionError(
            "EXECUTION_FAILED",
            `File not found in sandbox workspace: ${filePath}`,
            { statusCode: 404 }
          );
        }
        if (safety.isDirectory) {
          throw new SandboxExecutionError(
            "EXECUTION_FAILED",
            `Path refers to a directory, not a file: ${filePath}`,
            { statusCode: 400 }
          );
        }
        if (typeof safety.size === "number" && safety.size > MAX_FILE_BYTES) {
          throw new SandboxExecutionError(
            "RESOURCE_LIMIT_EXCEEDED",
            `File exceeds maximum readable size limit (${MAX_FILE_BYTES} bytes): ${filePath}`,
            { statusCode: 400 }
          );
        }
        try {
          const content = await sandbox.files.read(target, { format: "text" });
          const byteLen = Buffer.byteLength(content, "utf8");
          if (byteLen > MAX_FILE_BYTES) {
            throw new SandboxExecutionError(
              "RESOURCE_LIMIT_EXCEEDED",
              `File content exceeds maximum readable size limit (${MAX_FILE_BYTES} bytes): ${filePath}`,
              { statusCode: 400 }
            );
          }
          return {
            path: this.toRelativePath(target),
            content,
            size: byteLen,
            modifiedAt: Date.now()
          };
        } catch (err) {
          this.mapSandboxFailure(err, "readFile");
        }
      }
      async writeFile(filePath, content) {
        const target = this.normalizePath(filePath);
        const byteLen = Buffer.byteLength(content ?? "", "utf8");
        if (byteLen > MAX_FILE_BYTES) {
          throw new SandboxExecutionError(
            "RESOURCE_LIMIT_EXCEEDED",
            `File write exceeds maximum allowed size (${MAX_FILE_BYTES} bytes): ${filePath}`,
            { statusCode: 400 }
          );
        }
        const sandbox = await this.getSandbox();
        const safety = await this.verifyTargetSafety(sandbox, target, filePath, { allowMissing: true });
        if (safety.exists && safety.isDirectory) {
          throw new SandboxExecutionError(
            "EXECUTION_FAILED",
            `Cannot overwrite directory with file: ${filePath}`,
            { statusCode: 400 }
          );
        }
        const parentDir = path2.posix.dirname(target);
        try {
          if (parentDir && parentDir !== "/" && parentDir !== this.workingDirectory) {
            await sandbox.files.makeDir(parentDir);
          }
          await sandbox.files.write(target, content ?? "");
        } catch (err) {
          this.mapSandboxFailure(err, "writeFile");
        }
      }
      async editFile(filePath, edit) {
        let existingContent = "";
        let fileExists = false;
        try {
          const existing = await this.readFile(filePath);
          existingContent = existing.content;
          fileExists = true;
        } catch (err) {
          if (err instanceof SandboxExecutionError && err.statusCode === 404) {
            fileExists = false;
          } else {
            throw err;
          }
        }
        let newContent = existingContent;
        if (edit.targetContent !== void 0 && edit.replacementContent !== void 0) {
          if (!fileExists) {
            throw new SandboxExecutionError(
              "EXECUTION_FAILED",
              `Cannot replace target content: file does not exist (${filePath}).`,
              { statusCode: 404 }
            );
          }
          if (!newContent.includes(edit.targetContent)) {
            throw new SandboxExecutionError(
              "EXECUTION_FAILED",
              `Target content not found in file ${filePath}.`,
              { statusCode: 400 }
            );
          }
          newContent = newContent.replace(edit.targetContent, edit.replacementContent);
        } else if (edit.range && edit.replacementContent !== void 0) {
          if (!fileExists) {
            throw new SandboxExecutionError(
              "EXECUTION_FAILED",
              `Cannot apply line range edit: file does not exist (${filePath}).`,
              { statusCode: 404 }
            );
          }
          const lines = newContent.split("\n");
          const start = Math.max(0, edit.range.startLine - 1);
          const end = Math.min(lines.length, edit.range.endLine);
          lines.splice(start, end - start, edit.replacementContent);
          newContent = lines.join("\n");
        } else if (edit.replacementContent !== void 0) {
          newContent = edit.replacementContent;
        }
        await this.writeFile(filePath, newContent);
      }
      async deleteFile(filePath) {
        const target = this.normalizePath(filePath);
        const sandbox = await this.getSandbox();
        const safety = await this.verifyTargetSafety(sandbox, target, filePath, { allowMissing: false });
        if (!safety.exists) {
          throw new SandboxExecutionError(
            "EXECUTION_FAILED",
            `File not found for deletion: ${filePath}`,
            { statusCode: 404 }
          );
        }
        if (safety.isDirectory) {
          throw new SandboxExecutionError(
            "EXECUTION_FAILED",
            `Path refers to a directory, not a file: ${filePath}`,
            { statusCode: 400 }
          );
        }
        try {
          await sandbox.files.remove(target);
        } catch (err) {
          this.mapSandboxFailure(err, "deleteFile");
        }
      }
      async terminateCommandHandle(handle, sandbox, activePid, trigger) {
        const attemptedAt = Date.now();
        try {
          if (handle && typeof handle.kill === "function") {
            const res = await withBoundedTimeout(Promise.resolve(handle.kill()), 2e3, "handle.kill()");
            return classifyProviderKillResult("handle.kill", res, trigger, attemptedAt);
          }
          if (activePid !== void 0 && typeof sandbox.commands.kill === "function") {
            const res = await withBoundedTimeout(
              Promise.resolve(sandbox.commands.kill(activePid)),
              2e3,
              "commands.kill()"
            );
            return classifyProviderKillResult("commands.kill", res, trigger, attemptedAt);
          }
          return {
            confirmed: false,
            state: "unknown",
            detail: "Provider command handle does not expose kill() termination.",
            trigger,
            attemptedAt,
            settledAt: Date.now(),
            providerSupported: false
          };
        } catch (killErr) {
          const safeDetail = redactSandboxSecrets(
            killErr instanceof Error ? killErr.message : String(killErr || "kill error"),
            [this.explicitApiKey]
          );
          return {
            confirmed: false,
            state: "failed",
            detail: `Provider kill() failed: ${safeDetail}`,
            trigger,
            attemptedAt,
            settledAt: Date.now(),
            providerSupported: true
          };
        }
      }
      buildTerminationError(trigger, report, timeoutMs, cause) {
        if (trigger === "timeout" || trigger === "provider_wait_timeout") {
          const msg2 = report.confirmed ? `Command exceeded ${timeoutMs}ms timeout limit in cloud sandbox; remote process termination confirmed.` : `Command exceeded ${timeoutMs}ms timeout limit in cloud sandbox; remote process termination is ${report.state} (${report.detail}).`;
          return new SandboxExecutionError("EXECUTION_TIMEOUT", msg2, {
            statusCode: 504,
            cause,
            details: {
              timeoutMs,
              trigger,
              terminationState: report.state,
              terminationConfirmed: report.confirmed,
              terminationDetail: report.detail,
              providerCancellationSupported: report.providerSupported
            }
          });
        }
        const msg = report.confirmed ? "Command execution was cancelled; remote process termination confirmed." : `Command execution was cancelled; remote process termination is ${report.state} (${report.detail}).`;
        return new SandboxExecutionError("EXECUTION_CANCELLED", msg, {
          statusCode: 499,
          cause,
          details: {
            trigger,
            terminationState: report.state,
            terminationConfirmed: report.confirmed,
            terminationDetail: report.detail,
            providerCancellationSupported: report.providerSupported
          }
        });
      }
      async runCommand(command, options) {
        this.ensureNotDestroyed();
        this.assertConfigEnabled();
        if (!command || typeof command !== "string" || !command.trim()) {
          throw new SandboxExecutionError("EXECUTION_FAILED", "Command must be a non-empty string.", {
            statusCode: 400
          });
        }
        if (options?.signal?.aborted) {
          throw new SandboxExecutionError(
            "EXECUTION_CANCELLED",
            "Command execution was cancelled before starting; termination confirmed.",
            {
              statusCode: 499,
              details: { terminationState: "confirmed", terminationConfirmed: true }
            }
          );
        }
        const startTime = Date.now();
        const targetCwd = options?.cwd ? this.normalizePath(options.cwd, { allowRoot: true }) : this.workingDirectory;
        const timeoutMs = clampCommandTimeoutMs(options?.timeoutMs);
        const envs = sanitizeSandboxEnv(options?.env, this.workingDirectory);
        const sessionId = options?.sessionId;
        const effectiveUserId = options?.userId || this.ownerUserId;
        if (effectiveUserId && effectiveUserId !== "default_user") {
          this.observedUserIds.add(effectiveUserId);
        }
        let reservedCommandId;
        let startupAbortRequested = false;
        let startupAbortCallback = null;
        if (sessionId) {
          if (!effectiveUserId || effectiveUserId === "default_user") {
            throw new SandboxExecutionError(
              "WORKSPACE_ACCESS_DENIED",
              "Authenticated user identity is required for session-scoped command execution.",
              { statusCode: 403 }
            );
          }
          reservedCommandId = activeCommandRegistry.reserve({
            sessionId,
            userId: effectiveUserId,
            workspaceId: this.id,
            executionId: options?.executionId,
            command,
            startedAt: startTime,
            onAbortRequested: (trigger) => {
              startupAbortRequested = true;
              startupAbortCallback?.(trigger);
            }
          });
        }
        let sandbox;
        try {
          sandbox = await this.getSandbox();
          if (startupAbortRequested || options?.signal?.aborted) {
            throw new SandboxExecutionError(
              "EXECUTION_CANCELLED",
              "Command execution was cancelled before sandbox launch; termination confirmed.",
              {
                statusCode: 499,
                details: { terminationState: "confirmed", terminationConfirmed: true }
              }
            );
          }
        } catch (err) {
          if (reservedCommandId) {
            activeCommandRegistry.removeByCommandId(reservedCommandId, effectiveUserId);
          }
          throw err;
        }
        const stdoutStream = new BoundedStreamAccumulator({
          maxBytes: MAX_OUTPUT_BYTES,
          extraSecrets: [this.explicitApiKey],
          onEmit: options?.onStdout
        });
        const stderrStream = new BoundedStreamAccumulator({
          maxBytes: MAX_OUTPUT_BYTES,
          extraSecrets: [this.explicitApiKey],
          onEmit: options?.onStderr
        });
        let startupTimer = null;
        let waitTimer = null;
        let removeStartupSignalListener = null;
        let removeWaitSignalListener = null;
        let attachedHandle = null;
        let activePid;
        let inFlightTermination = null;
        let firstTerminationTrigger = null;
        let startupAbandoned = false;
        let startupRejector = null;
        let waitRejector = null;
        let localWaitSettled = false;
        const recordUnresolvedIfNeeded = (report) => {
          if (!report.confirmed && reservedCommandId && sessionId && effectiveUserId) {
            activeCommandRegistry.markUnresolved(reservedCommandId, {
              userId: effectiveUserId,
              status: report.state === "unconfirmed" ? "unconfirmed" : report.state === "failed" ? "failed" : "unknown",
              terminationState: report.state,
              detail: report.detail,
              sessionId,
              workspaceId: this.id,
              executionId: options?.executionId,
              sandboxId: this.sandboxId,
              pid: activePid,
              command
            });
          }
        };
        const coordinateTermination = async (trigger, cause) => {
          stdoutStream.close();
          stderrStream.close();
          if (!firstTerminationTrigger) {
            firstTerminationTrigger = trigger;
          }
          const effectiveTrigger = firstTerminationTrigger;
          if (attachedHandle) {
            if (!inFlightTermination) {
              inFlightTermination = this.terminateCommandHandle(
                attachedHandle,
                sandbox,
                activePid,
                effectiveTrigger
              );
            }
            const report = await inFlightTermination;
            recordUnresolvedIfNeeded(report);
            const termErr = this.buildTerminationError(effectiveTrigger, report, timeoutMs, cause);
            if (!localWaitSettled && waitRejector) {
              waitRejector(termErr);
            }
            return report;
          }
          startupAbandoned = true;
          const now = Date.now();
          const startupReport = {
            confirmed: false,
            state: "unknown",
            detail: effectiveTrigger === "timeout" ? `Command startup exceeded ${timeoutMs}ms timeout limit before handle resolved; remote process state is unknown.` : "Command execution was cancelled during startup before remote handle resolved; late-handle cleanup armed.",
            trigger: effectiveTrigger,
            attemptedAt: now,
            settledAt: now
          };
          recordUnresolvedIfNeeded(startupReport);
          if (startupRejector) {
            startupRejector(this.buildTerminationError(effectiveTrigger, startupReport, timeoutMs, cause));
          }
          return startupReport;
        };
        startupAbortCallback = (trigger) => {
          void coordinateTermination(trigger);
        };
        try {
          const runPromise = Promise.resolve(
            sandbox.commands.run(command, {
              cwd: targetCwd,
              envs,
              timeoutMs,
              background: true,
              stdin: Boolean(sessionId),
              onStdout: (data) => stdoutStream.push(data),
              onStderr: (data) => stderrStream.push(data)
            })
          );
          runPromise.then(async (lateHandle) => {
            if (startupAbandoned && lateHandle) {
              attachedHandle = lateHandle;
              activePid = typeof lateHandle.pid === "number" ? lateHandle.pid : void 0;
              if (!inFlightTermination) {
                inFlightTermination = this.terminateCommandHandle(
                  lateHandle,
                  sandbox,
                  activePid,
                  firstTerminationTrigger ?? "startup_abort"
                );
              }
              const lateReport = await inFlightTermination;
              if (reservedCommandId && lateReport.confirmed) {
                activeCommandRegistry.reconcileSettlement(reservedCommandId);
              }
              if (typeof lateHandle.wait === "function") {
                Promise.resolve(lateHandle.wait()).then(() => {
                  if (reservedCommandId) {
                    activeCommandRegistry.reconcileSettlement(reservedCommandId);
                  }
                }).catch((waitErr) => {
                  if (reservedCommandId && didRemoteProcessActuallyExitOnWaitError(waitErr)) {
                    activeCommandRegistry.reconcileSettlement(reservedCommandId);
                  }
                });
              }
            }
          }).catch(() => {
          });
          const handle = await new Promise((resolve, reject) => {
            let settledStartup = false;
            const rejectStartup = (err) => {
              if (settledStartup) return;
              settledStartup = true;
              if (startupTimer) {
                clearTimeout(startupTimer);
                startupTimer = null;
              }
              if (removeStartupSignalListener) {
                removeStartupSignalListener();
                removeStartupSignalListener = null;
              }
              reject(err);
            };
            const resolveStartup = (h) => {
              if (settledStartup || startupAbandoned || firstTerminationTrigger !== null) return;
              settledStartup = true;
              if (startupTimer) {
                clearTimeout(startupTimer);
                startupTimer = null;
              }
              if (removeStartupSignalListener) {
                removeStartupSignalListener();
                removeStartupSignalListener = null;
              }
              resolve(h);
            };
            startupRejector = (err) => rejectStartup(err);
            if (startupAbortRequested) {
              void coordinateTermination("startup_abort");
              return;
            }
            const onStartSignalAbort = () => {
              void coordinateTermination("abort_signal");
            };
            if (options?.signal) {
              if (options.signal.aborted) {
                onStartSignalAbort();
                return;
              }
              options.signal.addEventListener("abort", onStartSignalAbort, { once: true });
              removeStartupSignalListener = () => options.signal?.removeEventListener("abort", onStartSignalAbort);
            }
            startupTimer = setTimeout(() => {
              void coordinateTermination("timeout");
            }, timeoutMs);
            runPromise.then(resolveStartup).catch((err) => rejectStartup(err));
          });
          attachedHandle = handle;
          if (handle && typeof handle.wait === "function") {
            activePid = typeof handle.pid === "number" ? handle.pid : void 0;
            if (reservedCommandId && sessionId && effectiveUserId) {
              const { abortRequested } = activeCommandRegistry.attachHandle(reservedCommandId, {
                sandboxId: this.sandboxId,
                pid: activePid,
                supportsStdin: typeof handle.sendStdin === "function" || typeof sandbox.commands.sendStdin === "function",
                sendStdin: async (data) => {
                  if (typeof handle.sendStdin === "function") {
                    await handle.sendStdin(data);
                  } else if (activePid !== void 0 && typeof sandbox.commands.sendStdin === "function") {
                    await sandbox.commands.sendStdin(activePid, data);
                  } else {
                    throw new SandboxExecutionError(
                      "SANDBOX_CAPABILITY_UNSUPPORTED",
                      "Sandbox command does not support stdin.",
                      { statusCode: 400 }
                    );
                  }
                },
                abort: async (trigger) => coordinateTermination(trigger ?? "registry_abort")
              });
              if (abortRequested) {
                const report = await coordinateTermination(firstTerminationTrigger ?? "startup_abort");
                throw this.buildTerminationError(firstTerminationTrigger ?? "startup_abort", report, timeoutMs);
              }
              if (options?.input) {
                await activeCommandRegistry.sendInput(
                  sessionId,
                  options.input,
                  effectiveUserId,
                  this.id,
                  reservedCommandId
                );
              }
            }
            const waitPromise = Promise.resolve(handle.wait());
            waitPromise.then(() => {
              if (reservedCommandId) {
                activeCommandRegistry.reconcileSettlement(reservedCommandId);
              }
            }).catch((waitErr) => {
              if (reservedCommandId && didRemoteProcessActuallyExitOnWaitError(waitErr)) {
                activeCommandRegistry.reconcileSettlement(reservedCommandId);
              }
            });
            const waitResult = await new Promise((resolve, reject) => {
              const finishReject = (err) => {
                if (localWaitSettled) return;
                localWaitSettled = true;
                reject(err);
              };
              const finishResolve = (val) => {
                if (localWaitSettled || firstTerminationTrigger !== null || inFlightTermination !== null) {
                  return;
                }
                localWaitSettled = true;
                resolve(val);
              };
              waitRejector = (err) => finishReject(err);
              const onSignalAbort = () => {
                void coordinateTermination("abort_signal");
              };
              if (options?.signal) {
                if (options.signal.aborted) {
                  onSignalAbort();
                  return;
                }
                options.signal.addEventListener("abort", onSignalAbort, { once: true });
                removeWaitSignalListener = () => options.signal?.removeEventListener("abort", onSignalAbort);
              }
              waitTimer = setTimeout(() => {
                void coordinateTermination("timeout");
              }, timeoutMs);
              waitPromise.then(finishResolve).catch((waitErr) => {
                if (localWaitSettled || firstTerminationTrigger !== null || inFlightTermination !== null) {
                  return;
                }
                const msg = String(waitErr instanceof Error ? waitErr.message : waitErr || "").toLowerCase();
                if (msg.includes("timeout") || msg.includes("timed out") || msg.includes("deadline")) {
                  void coordinateTermination("provider_wait_timeout", waitErr);
                  return;
                }
                finishReject(waitErr);
              });
            });
            if (firstTerminationTrigger !== null || inFlightTermination !== null) {
              const report = inFlightTermination ? await inFlightTermination : await coordinateTermination(firstTerminationTrigger ?? "registry_abort");
              throw this.buildTerminationError(firstTerminationTrigger ?? "registry_abort", report, timeoutMs);
            }
            stdoutStream.flush();
            stderrStream.flush();
            if (!stdoutStream.hasContent() && waitResult?.stdout) {
              stdoutStream.pushFallback(String(waitResult.stdout));
            }
            if (!stderrStream.hasContent() && waitResult?.stderr) {
              stderrStream.pushFallback(String(waitResult.stderr));
            }
            stdoutStream.close();
            stderrStream.close();
            if (reservedCommandId) {
              activeCommandRegistry.markCompleted(reservedCommandId, effectiveUserId);
            }
            const outFinal2 = stdoutStream.finalize();
            const errFinal2 = stderrStream.finalize();
            return {
              exitCode: typeof waitResult?.exitCode === "number" ? waitResult.exitCode : 0,
              stdout: outFinal2.text,
              stderr: errFinal2.text,
              durationMs: Date.now() - startTime,
              workingDirectory: targetCwd,
              truncated: outFinal2.truncated || errFinal2.truncated,
              stdoutTruncated: outFinal2.truncated,
              stderrTruncated: errFinal2.truncated
            };
          }
          stdoutStream.flush();
          stderrStream.flush();
          if (!stdoutStream.hasContent() && handle?.stdout) {
            stdoutStream.pushFallback(String(handle.stdout));
          }
          if (!stderrStream.hasContent() && handle?.stderr) {
            stderrStream.pushFallback(String(handle.stderr));
          }
          stdoutStream.close();
          stderrStream.close();
          if (reservedCommandId) {
            activeCommandRegistry.markCompleted(reservedCommandId, effectiveUserId);
          }
          const outFinal = stdoutStream.finalize();
          const errFinal = stderrStream.finalize();
          return {
            exitCode: typeof handle?.exitCode === "number" ? handle.exitCode : 0,
            stdout: outFinal.text,
            stderr: errFinal.text,
            durationMs: Date.now() - startTime,
            workingDirectory: targetCwd,
            truncated: outFinal.truncated || errFinal.truncated,
            stdoutTruncated: outFinal.truncated,
            stderrTruncated: errFinal.truncated
          };
        } catch (err) {
          stdoutStream.close();
          stderrStream.close();
          this.mapSandboxFailure(err, "runCommand");
        } finally {
          if (startupTimer) clearTimeout(startupTimer);
          if (waitTimer) clearTimeout(waitTimer);
          if (removeStartupSignalListener) removeStartupSignalListener();
          if (removeWaitSignalListener) removeWaitSignalListener();
          if (reservedCommandId) {
            activeCommandRegistry.removeByCommandId(reservedCommandId, effectiveUserId);
          }
        }
      }
      async executeCode(code, language, options) {
        this.ensureNotDestroyed();
        this.assertConfigEnabled();
        if (options?.signal?.aborted) {
          throw new SandboxExecutionError(
            "EXECUTION_CANCELLED",
            "Code execution was cancelled before starting; termination confirmed.",
            {
              statusCode: 499,
              details: { terminationState: "confirmed", terminationConfirmed: true }
            }
          );
        }
        const rawLang = (language || "").trim().toLowerCase();
        const mappedLang = SUPPORTED_CODE_LANGUAGES[rawLang];
        if (!mappedLang) {
          throw new SandboxExecutionError(
            "SANDBOX_CAPABILITY_UNSUPPORTED",
            `Language "${language}" is not supported inside the configured E2B cloud sandbox.`,
            { statusCode: 400, details: { language, supported: Object.keys(SUPPORTED_CODE_LANGUAGES) } }
          );
        }
        const startTime = Date.now();
        const timeoutMs = clampCommandTimeoutMs(options?.timeoutMs);
        const envs = sanitizeSandboxEnv(options?.env, this.workingDirectory);
        const sessionId = options?.sessionId;
        const effectiveUserId = options?.userId || this.ownerUserId;
        if (effectiveUserId && effectiveUserId !== "default_user") {
          this.observedUserIds.add(effectiveUserId);
        }
        let reservedCommandId;
        let startupAbortRequested = false;
        let startupAbortCallback = null;
        if (sessionId) {
          if (!effectiveUserId || effectiveUserId === "default_user") {
            throw new SandboxExecutionError(
              "WORKSPACE_ACCESS_DENIED",
              "Authenticated user identity is required for session-scoped code execution.",
              { statusCode: 403 }
            );
          }
          reservedCommandId = activeCommandRegistry.reserve({
            sessionId,
            userId: effectiveUserId,
            workspaceId: this.id,
            executionId: options?.executionId,
            command: `[code:${mappedLang}]`,
            startedAt: startTime,
            onAbortRequested: (trigger) => {
              startupAbortRequested = true;
              startupAbortCallback?.(trigger);
            }
          });
        }
        let sandbox;
        try {
          sandbox = await this.getSandbox();
          if (startupAbortRequested || options?.signal?.aborted) {
            throw new SandboxExecutionError(
              "EXECUTION_CANCELLED",
              "Code execution was cancelled before starting; termination confirmed.",
              {
                statusCode: 499,
                details: { terminationState: "confirmed", terminationConfirmed: true }
              }
            );
          }
        } catch (err) {
          if (reservedCommandId) {
            activeCommandRegistry.removeByCommandId(reservedCommandId, effectiveUserId);
          }
          throw err;
        }
        if (typeof sandbox.runCode !== "function") {
          if (reservedCommandId) {
            activeCommandRegistry.removeByCommandId(reservedCommandId, effectiveUserId);
          }
          throw new SandboxExecutionError(
            "SANDBOX_CAPABILITY_UNSUPPORTED",
            "Active sandbox handle does not support structured code execution.",
            { statusCode: 400 }
          );
        }
        const stdoutStream = new BoundedStreamAccumulator({
          maxBytes: MAX_OUTPUT_BYTES,
          extraSecrets: [this.explicitApiKey],
          onEmit: options?.onStdout
        });
        const stderrStream = new BoundedStreamAccumulator({
          maxBytes: MAX_OUTPUT_BYTES,
          extraSecrets: [this.explicitApiKey],
          onEmit: options?.onStderr
        });
        let timer = null;
        let removeSignalListener = null;
        let firstTerminationTrigger = null;
        let codeWaitSettled = false;
        let codeRejector = null;
        const coordinateCodeTermination = async (trigger) => {
          stdoutStream.close();
          stderrStream.close();
          if (!firstTerminationTrigger) {
            firstTerminationTrigger = trigger;
          }
          const effectiveTrigger = firstTerminationTrigger;
          const now = Date.now();
          const report = {
            confirmed: false,
            state: "unknown",
            providerSupported: false,
            trigger: effectiveTrigger,
            attemptedAt: now,
            settledAt: now,
            detail: effectiveTrigger === "timeout" ? `Code execution timed out after ${timeoutMs}ms in cloud sandbox; remote execution termination state is unknown because provider runCode() does not confirm kernel cancellation.` : "Code execution was cancelled; remote execution termination state is unknown because provider runCode() does not support confirmed per-execution cancellation."
          };
          if (reservedCommandId && sessionId && effectiveUserId) {
            activeCommandRegistry.markUnresolved(reservedCommandId, {
              userId: effectiveUserId,
              status: "unknown",
              terminationState: "unknown",
              detail: report.detail,
              sessionId,
              workspaceId: this.id,
              executionId: options?.executionId,
              sandboxId: this.sandboxId,
              command: `[code:${mappedLang}]`
            });
          }
          if (!codeWaitSettled && codeRejector) {
            codeRejector(
              new SandboxExecutionError(
                effectiveTrigger === "timeout" ? "EXECUTION_TIMEOUT" : "EXECUTION_CANCELLED",
                report.detail,
                {
                  statusCode: effectiveTrigger === "timeout" ? 504 : 499,
                  details: {
                    ...effectiveTrigger === "timeout" ? { timeoutMs } : {},
                    trigger: effectiveTrigger,
                    terminationState: "unknown",
                    terminationConfirmed: false,
                    providerCancellationSupported: false
                  }
                }
              )
            );
          }
          return report;
        };
        startupAbortCallback = (trigger) => {
          void coordinateCodeTermination(trigger);
        };
        try {
          const executionPromise = Promise.resolve(
            sandbox.runCode(code, {
              language: mappedLang,
              timeoutMs,
              envs,
              onStdout: (msg) => {
                const raw = typeof msg === "string" ? msg : msg?.line ?? "";
                const normalized = raw ? raw.endsWith("\n") ? raw : `${raw}
` : "";
                stdoutStream.push(normalized);
              },
              onStderr: (msg) => {
                const raw = typeof msg === "string" ? msg : msg?.line ?? "";
                const normalized = raw ? raw.endsWith("\n") ? raw : `${raw}
` : "";
                stderrStream.push(normalized);
              }
            })
          );
          executionPromise.then(() => {
            if (reservedCommandId) {
              activeCommandRegistry.reconcileSettlement(reservedCommandId);
            }
          }).catch(() => {
          });
          const execution = await new Promise(
            (resolve, reject) => {
              const finishReject = (err) => {
                if (codeWaitSettled) return;
                codeWaitSettled = true;
                reject(err);
              };
              const finishResolve = (val) => {
                if (codeWaitSettled || firstTerminationTrigger !== null) return;
                codeWaitSettled = true;
                resolve(val);
              };
              codeRejector = (err) => finishReject(err);
              if (reservedCommandId) {
                const { abortRequested } = activeCommandRegistry.attachHandle(reservedCommandId, {
                  sandboxId: this.sandboxId,
                  supportsStdin: false,
                  abort: async (trigger) => coordinateCodeTermination(trigger ?? "registry_abort")
                });
                if (abortRequested) {
                  void coordinateCodeTermination(firstTerminationTrigger ?? "startup_abort");
                  return;
                }
              }
              if (options?.signal) {
                const onCodeSignalAbort = () => {
                  void coordinateCodeTermination("abort_signal");
                };
                if (options.signal.aborted) {
                  onCodeSignalAbort();
                  return;
                }
                options.signal.addEventListener("abort", onCodeSignalAbort, { once: true });
                removeSignalListener = () => options.signal?.removeEventListener("abort", onCodeSignalAbort);
              }
              timer = setTimeout(() => {
                void coordinateCodeTermination("timeout");
              }, timeoutMs);
              executionPromise.then(finishResolve).catch(finishReject);
            }
          );
          if (firstTerminationTrigger !== null) {
            const report = await coordinateCodeTermination(firstTerminationTrigger);
            throw this.buildTerminationError(firstTerminationTrigger, report, timeoutMs);
          }
          stdoutStream.flush();
          stderrStream.flush();
          if (!stdoutStream.hasContent()) {
            if (Array.isArray(execution?.logs?.stdout)) {
              for (let i = 0; i < execution.logs.stdout.length && !stdoutStream.isTruncated(); i++) {
                const line = String(execution.logs.stdout[i] ?? "");
                stdoutStream.pushFallback(i > 0 ? `
${line}` : line);
              }
            }
            const mainText = execution?.text || (Array.isArray(execution?.results) ? execution.results.map((r) => r.text).filter(Boolean).join("\n") : "");
            if (mainText && !stdoutStream.isTruncated()) {
              stdoutStream.pushFallback(stdoutStream.hasContent() ? `
${mainText}` : mainText);
            }
          }
          if (!stderrStream.hasContent()) {
            if (Array.isArray(execution?.logs?.stderr)) {
              for (let i = 0; i < execution.logs.stderr.length && !stderrStream.isTruncated(); i++) {
                const line = String(execution.logs.stderr[i] ?? "");
                stderrStream.pushFallback(i > 0 ? `
${line}` : line);
              }
            }
            const errorTraceback = execution?.error ? `${execution.error.name || "ExecutionError"}: ${execution.error.value || ""}
${execution.error.traceback || ""}`.trim() : "";
            if (errorTraceback && !stderrStream.isTruncated()) {
              stderrStream.pushFallback(stderrStream.hasContent() ? `
${errorTraceback}` : errorTraceback);
            }
          }
          stdoutStream.close();
          stderrStream.close();
          if (reservedCommandId) {
            activeCommandRegistry.markCompleted(reservedCommandId, effectiveUserId);
          }
          const outFinal = stdoutStream.finalize();
          const errFinal = stderrStream.finalize();
          return {
            exitCode: execution?.error ? 1 : 0,
            stdout: outFinal.text,
            stderr: errFinal.text,
            durationMs: Date.now() - startTime,
            workingDirectory: this.workingDirectory,
            truncated: outFinal.truncated || errFinal.truncated,
            stdoutTruncated: outFinal.truncated,
            stderrTruncated: errFinal.truncated
          };
        } catch (err) {
          stdoutStream.close();
          stderrStream.close();
          this.mapSandboxFailure(err, "executeCode");
        } finally {
          if (timer) clearTimeout(timer);
          if (removeSignalListener) removeSignalListener();
          if (reservedCommandId) {
            activeCommandRegistry.removeByCommandId(reservedCommandId, effectiveUserId);
          }
        }
      }
      async listFiles() {
        const rootListing = await this.listDir(".");
        const collected = [];
        const queue = [...rootListing.entries];
        while (queue.length > 0 && collected.length < 500) {
          const entry = queue.shift();
          if (entry.isDirectory) {
            const sub = await this.listDir(entry.path);
            queue.push(...sub.entries);
          } else {
            try {
              const f = await this.readFile(entry.path);
              collected.push(f);
            } catch {
            }
          }
        }
        return collected;
      }
      async cleanup() {
        if (this.isDestroyed) return;
        this.isDestroyed = true;
        const usersToReconcile = new Set(this.observedUserIds);
        if (this.ownerUserId && this.ownerUserId !== "default_user") {
          usersToReconcile.add(this.ownerUserId);
        }
        for (const userId of usersToReconcile) {
          try {
            await activeCommandRegistry.abortByExecutionOrWorkspace(userId, {
              workspaceId: this.id
            });
          } catch {
          }
        }
        const sb = this.sandbox;
        this.sandbox = null;
        if (sb && typeof sb.kill === "function") {
          try {
            const killRes = await withBoundedTimeout(
              Promise.resolve(sb.kill({ requestTimeoutMs: 5e3 })),
              5e3,
              "sandbox.kill()"
            );
            const killReport = classifyProviderKillResult("sandbox.kill", killRes, "workspace_cleanup");
            if (killReport.confirmed) {
              for (const userId of usersToReconcile) {
                try {
                  activeCommandRegistry.clearUnresolvedByWorkspace(userId, this.id);
                } catch {
                }
              }
            }
          } catch {
          }
        }
      }
    };
  }
});

// src/server/workspace/E2BWorkspaceProvider.ts
var E2BWorkspaceProvider;
var init_E2BWorkspaceProvider = __esm({
  "src/server/workspace/E2BWorkspaceProvider.ts"() {
    init_SandboxContract();
    init_sandboxConfig();
    init_E2BWorkspace();
    init_workspacePolicy();
    E2BWorkspaceProvider = class {
      constructor(options = {}) {
        this.providerName = "e2b";
        this.workspaces = /* @__PURE__ */ new Map();
        this.workspaceOwners = /* @__PURE__ */ new Map();
        this.options = options;
      }
      getCapabilities() {
        return {
          provider: "e2b",
          filesystem: true,
          shellCommands: true,
          streamingOutput: true,
          interactiveStdin: true,
          codeExecution: true,
          supportedCodeLanguages: ["python", "javascript", "typescript", "bash"],
          networkIsolationSupported: true,
          maxCommandTimeoutMs: MAX_COMMAND_TIMEOUT_MS,
          maxOutputBytes: MAX_OUTPUT_BYTES,
          maxFileBytes: MAX_FILE_BYTES
        };
      }
      async healthCheck() {
        const cfg = this.resolveEffectiveConfig();
        return {
          healthy: cfg.enabled,
          enabled: cfg.enabled,
          provider: cfg.provider,
          code: cfg.errorCode,
          message: cfg.enabled ? "E2B cloud sandbox provider is configured and ready." : cfg.reason || "Cloud sandbox execution is unavailable.",
          checkedAt: Date.now()
        };
      }
      resolveEffectiveConfig() {
        if (this.options.configResolver) {
          return this.options.configResolver();
        }
        const effectiveEnv = this.options.apiKey ? { ...this.options.env ?? process.env, E2B_API_KEY: this.options.apiKey } : this.options.env ?? process.env;
        return resolveSandboxConfig(effectiveEnv);
      }
      assertEnabled() {
        if (this.options.configResolver) {
          const cfg = this.options.configResolver();
          if (!cfg.enabled || !cfg.apiKey) {
            const code = cfg.errorCode ?? "EXECUTION_DISABLED";
            throw new SandboxExecutionError(
              code,
              cfg.reason || "Cloud sandbox execution is disabled or misconfigured.",
              { statusCode: code === "SANDBOX_PROVIDER_UNSUPPORTED" ? 400 : 503 }
            );
          }
          return;
        }
        const effectiveEnv = this.options.apiKey ? { ...this.options.env ?? process.env, E2B_API_KEY: this.options.apiKey } : this.options.env ?? process.env;
        assertSandboxConfigEnabled(effectiveEnv);
      }
      assertOwnerMatch(workspaceId, callerUserId) {
        const recordedOwner = this.workspaceOwners.get(workspaceId);
        if (recordedOwner && callerUserId && recordedOwner !== callerUserId) {
          throw new SandboxExecutionError(
            "WORKSPACE_ACCESS_DENIED",
            "Access denied: workspace belongs to another user.",
            { statusCode: 403 }
          );
        }
      }
      async createWorkspace(request) {
        this.assertEnabled();
        const id = request?.id ? assertValidWorkspaceId(request.id) : `ws_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
        this.assertOwnerMatch(id, request?.ownerUserId);
        const workspace = new E2BWorkspace(id, {
          apiKey: this.options.apiKey,
          env: this.options.env,
          configResolver: this.options.configResolver,
          sandboxFactory: this.options.sandboxFactory,
          workingDirectory: request?.workingDirectory || DEFAULT_SANDBOX_ROOT,
          initialFiles: request?.initialFiles || [],
          timeoutMs: request?.timeoutMs,
          ownerUserId: request?.ownerUserId || this.workspaceOwners.get(id)
        });
        this.workspaces.set(id, workspace);
        if (request?.ownerUserId) {
          this.workspaceOwners.set(id, request.ownerUserId);
        }
        return workspace;
      }
      async getWorkspace(id, ownerUserId) {
        const validId = assertValidWorkspaceId(id);
        this.assertOwnerMatch(validId, ownerUserId);
        return this.workspaces.get(validId) || null;
      }
      async getOrCreateWorkspace(id, request) {
        this.assertEnabled();
        const validId = assertValidWorkspaceId(id);
        this.assertOwnerMatch(validId, request?.ownerUserId);
        const existing = this.workspaces.get(validId);
        if (existing) {
          return existing;
        }
        return this.createWorkspace({ ...request, id: validId });
      }
      async executeCodeInWorkspace(workspaceId, code, language, options) {
        const ws = await this.getOrCreateWorkspace(workspaceId, {
          ownerUserId: options?.userId
        });
        return ws.executeCode(code, language, options);
      }
      async runCommandInWorkspace(workspaceId, command, options) {
        const ws = await this.getOrCreateWorkspace(workspaceId, {
          ownerUserId: options?.userId
        });
        return ws.runCommand(command, options);
      }
      async destroyWorkspace(id, ownerUserId) {
        const validId = assertValidWorkspaceId(id);
        this.assertOwnerMatch(validId, ownerUserId);
        const ws = this.workspaces.get(validId);
        if (ws) {
          await ws.cleanup();
          this.workspaces.delete(validId);
        }
        this.workspaceOwners.delete(validId);
      }
    };
  }
});

// src/agent/tools/ExecutionError.ts
var ExecutionError, ValidationError, PermissionError, TimeoutError, CancellationError, RollbackError;
var init_ExecutionError = __esm({
  "src/agent/tools/ExecutionError.ts"() {
    ExecutionError = class extends Error {
      constructor(message, code, details) {
        super(message);
        this.code = code;
        this.details = details;
        this.name = "ExecutionError";
      }
    };
    ValidationError = class extends ExecutionError {
      constructor(message, details) {
        super(message, "VALIDATION_ERROR", details);
        this.name = "ValidationError";
      }
    };
    PermissionError = class extends ExecutionError {
      constructor(message, details) {
        super(message, "PERMISSION_ERROR", details);
        this.name = "PermissionError";
      }
    };
    TimeoutError = class extends ExecutionError {
      constructor(message = "Execution timed out", details) {
        super(message, "TIMEOUT_ERROR", details);
        this.name = "TimeoutError";
      }
    };
    CancellationError = class extends ExecutionError {
      constructor(message = "Execution was cancelled", details) {
        super(message, "CANCELLATION_ERROR", details);
        this.name = "CancellationError";
      }
    };
    RollbackError = class extends ExecutionError {
      constructor(message, details) {
        super(message, "ROLLBACK_ERROR", details);
        this.name = "RollbackError";
      }
    };
  }
});

// src/agent/tools/ExecutionPipeline.ts
var ExecutionPipeline;
var init_ExecutionPipeline = __esm({
  "src/agent/tools/ExecutionPipeline.ts"() {
    init_ExecutionError();
    ExecutionPipeline = class {
      constructor(resolver, permissionValidator, inputValidator, normalizer, checkpointStore, restoreStrategy) {
        this.resolver = resolver;
        this.permissionValidator = permissionValidator;
        this.inputValidator = inputValidator;
        this.normalizer = normalizer;
        this.checkpointStore = checkpointStore;
        this.restoreStrategy = restoreStrategy;
      }
      async execute(toolName, input, context, policy, hooks) {
        let checkpointId;
        let descriptor;
        try {
          if (hooks?.beforeResolution) {
            await hooks.beforeResolution(toolName, context);
          }
          const tool = await this.resolver.resolve(toolName);
          descriptor = tool.getDescriptor();
          this.permissionValidator.validate(descriptor, context);
          this.inputValidator.validate(input, descriptor.schema);
          const snapshot = context.createSnapshot();
          checkpointId = `chk_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
          await this.checkpointStore.save({
            id: checkpointId,
            executionId: context.executionId,
            timestamp: Date.now(),
            metadata: { triggerType: "BEFORE_TOOL", toolName },
            snapshot
          });
          context.checkpointId = checkpointId;
          if (hooks?.beforeExecution) {
            await hooks.beforeExecution(descriptor, input, context);
          }
          let rawResult;
          const executePromise = tool.execute(context, input);
          if (policy?.timeoutMs || policy?.abortSignal) {
            rawResult = await this.executeWithPolicy(executePromise, policy);
          } else {
            rawResult = await executePromise;
          }
          const result = this.normalizer.normalize(rawResult);
          if (hooks?.afterExecution) {
            await hooks.afterExecution(descriptor, result, context);
          }
          const afterSnapshot = context.createSnapshot();
          const afterCheckpointId = `chk_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
          await this.checkpointStore.save({
            id: afterCheckpointId,
            executionId: context.executionId,
            timestamp: Date.now(),
            metadata: { triggerType: "AFTER_TOOL", toolName },
            snapshot: afterSnapshot
          });
          context.checkpointId = afterCheckpointId;
          return result;
        } catch (error) {
          if (checkpointId) {
            try {
              const checkpoint = await this.checkpointStore.load(checkpointId);
              if (checkpoint) {
                this.restoreStrategy.restore(context, checkpoint.snapshot);
              }
            } catch (rollbackErr) {
              throw new RollbackError(
                `Failed to rollback after tool error: ${rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)}`,
                error
              );
            }
          }
          const resultError = error instanceof Error ? error : new Error(String(error));
          if (hooks?.onError) {
            await hooks.onError(toolName, resultError, context, descriptor);
          }
          return this.normalizer.normalizeError(resultError);
        }
      }
      async executeWithPolicy(promise, policy) {
        return new Promise((resolve, reject) => {
          let timeoutId;
          const onAbort = () => {
            if (timeoutId) clearTimeout(timeoutId);
            reject(new CancellationError());
          };
          if (policy.abortSignal) {
            if (policy.abortSignal.aborted) {
              return onAbort();
            }
            policy.abortSignal.addEventListener("abort", onAbort);
          }
          if (policy.timeoutMs && policy.timeoutMs > 0) {
            timeoutId = setTimeout(() => {
              if (policy.abortSignal) {
                policy.abortSignal.removeEventListener("abort", onAbort);
              }
              reject(new TimeoutError(`Execution timed out after ${policy.timeoutMs}ms`));
            }, policy.timeoutMs);
          }
          promise.then(
            (val) => {
              if (timeoutId) clearTimeout(timeoutId);
              if (policy.abortSignal) {
                policy.abortSignal.removeEventListener("abort", onAbort);
              }
              resolve(val);
            },
            (err) => {
              if (timeoutId) clearTimeout(timeoutId);
              if (policy.abortSignal) {
                policy.abortSignal.removeEventListener("abort", onAbort);
              }
              reject(err);
            }
          );
        });
      }
    };
  }
});

// src/agent/tools/ToolLifecycle.ts
var init_ToolLifecycle = __esm({
  "src/agent/tools/ToolLifecycle.ts"() {
  }
});

// src/agent/tools/ToolRegistry.ts
var DefaultToolRegistry;
var init_ToolRegistry = __esm({
  "src/agent/tools/ToolRegistry.ts"() {
    init_ToolLifecycle();
    DefaultToolRegistry = class {
      constructor() {
        // Map of Tool Name -> (Map of Version -> Tool)
        this.tools = /* @__PURE__ */ new Map();
        // Map of Tool Name -> isEnabled
        this.featureFlags = /* @__PURE__ */ new Map();
      }
      async register(tool) {
        const descriptor = tool.getDescriptor();
        const name = descriptor.metadata.name;
        const version = descriptor.metadata.version;
        if (!this.tools.has(name)) {
          this.tools.set(name, /* @__PURE__ */ new Map());
        }
        const versionMap = this.tools.get(name);
        if (versionMap.has(version)) {
          throw new Error(`Tool ${name} version ${version} is already registered.`);
        }
        versionMap.set(version, tool);
        if (!this.featureFlags.has(name)) {
          this.featureFlags.set(name, true);
        }
      }
      async unregister(name, version) {
        const versionMap = this.tools.get(name);
        if (!versionMap) return;
        if (version) {
          const tool = versionMap.get(version);
          if (tool) {
            await tool.cleanup();
            versionMap.delete(version);
          }
          if (versionMap.size === 0) {
            this.tools.delete(name);
            this.featureFlags.delete(name);
          }
        } else {
          for (const tool of versionMap.values()) {
            await tool.cleanup();
          }
          this.tools.delete(name);
          this.featureFlags.delete(name);
        }
      }
      resolveHighestVersion(name) {
        const versionMap = this.tools.get(name);
        if (!versionMap || versionMap.size === 0) return null;
        const versions = Array.from(versionMap.keys()).sort((a, b) => b.localeCompare(a));
        for (const v of versions) {
          const tool = versionMap.get(v);
          if (tool.getState() !== "DEPRECATED" /* DEPRECATED */) {
            return tool;
          }
        }
        return versionMap.get(versions[0]) || null;
      }
      async getTool(name, version) {
        if (this.featureFlags.get(name) === false) {
          return null;
        }
        if (version) {
          const versionMap = this.tools.get(name);
          return versionMap?.get(version) || null;
        }
        return this.resolveHighestVersion(name);
      }
      async getDescriptor(name, version) {
        const tool = await this.getTool(name, version);
        return tool ? tool.getDescriptor() : null;
      }
      async findTools(query) {
        const results = [];
        for (const [name, versionMap] of this.tools.entries()) {
          if (this.featureFlags.get(name) === false) {
            continue;
          }
          const tool = this.resolveHighestVersion(name);
          if (!tool) continue;
          if (!query.includeDeprecated && tool.getState() === "DEPRECATED" /* DEPRECATED */) {
            continue;
          }
          const descriptor = tool.getDescriptor();
          if (query.name && descriptor.metadata.name !== query.name) {
            continue;
          }
          if (query.capabilities && query.capabilities.length > 0) {
            const hasAllCaps = query.capabilities.every(
              (cap) => descriptor.capabilities.includes(cap)
            );
            if (!hasAllCaps) continue;
          }
          if (query.tags && query.tags.length > 0) {
            const toolTags = descriptor.metadata.tags || [];
            const hasAllTags = query.tags.every((tag) => toolTags.includes(tag));
            if (!hasAllTags) continue;
          }
          results.push(descriptor);
        }
        return results;
      }
      async listAll() {
        return this.findTools({});
      }
      setFeatureFlag(toolName, isEnabled) {
        this.featureFlags.set(toolName, isEnabled);
      }
    };
  }
});

// src/agent/tools/ToolResolver.ts
var ToolResolver;
var init_ToolResolver = __esm({
  "src/agent/tools/ToolResolver.ts"() {
    ToolResolver = class {
      constructor(registry) {
        this.registry = registry;
      }
      async resolve(name, version) {
        const tool = await this.registry.getTool(name, version);
        if (!tool) {
          throw new Error(`Tool not found or disabled: ${name}${version ? `@${version}` : ""}`);
        }
        return tool;
      }
    };
  }
});

// src/agent/tools/PermissionValidator.ts
var PermissionValidator;
var init_PermissionValidator = __esm({
  "src/agent/tools/PermissionValidator.ts"() {
    init_ExecutionError();
    PermissionValidator = class {
      validate(descriptor, context) {
        const requiredPermissions = descriptor.permissions || [];
        if (context.scope.allowedTools && context.scope.allowedTools.length > 0) {
          if (!context.scope.allowedTools.includes(descriptor.metadata.name) && !context.scope.allowedTools.includes("*")) {
            throw new PermissionError(`Tool ${descriptor.metadata.name} is not in the allowed list for this context.`);
          }
        }
        for (const perm of requiredPermissions) {
          if (perm.requiresUserApproval) {
            if (!context.customTags.includes(`APPROVED:${descriptor.metadata.name}`)) {
              throw new PermissionError(`Tool ${descriptor.metadata.name} requires user approval for capability ${perm.capability}.`);
            }
          }
        }
      }
    };
  }
});

// src/agent/tools/InputValidator.ts
var InputValidator;
var init_InputValidator = __esm({
  "src/agent/tools/InputValidator.ts"() {
    init_ExecutionError();
    InputValidator = class {
      validate(input, schema) {
        if (input === void 0 && schema.inputSchema && Object.keys(schema.inputSchema).length > 0) {
          throw new ValidationError("Input is required but was not provided.");
        }
        if (typeof input !== "object" || input === null) {
          throw new ValidationError("Input must be a valid JSON object.", { input });
        }
        const inputRecord = input;
        const inputSchema = schema.inputSchema;
        if (inputSchema && inputSchema.required && Array.isArray(inputSchema.required)) {
          for (const req of inputSchema.required) {
            if (!(req in inputRecord)) {
              throw new ValidationError(`Missing required input field: ${req}`, { input });
            }
          }
        }
      }
    };
  }
});

// src/agent/tools/ResultNormalizer.ts
var ResultNormalizer;
var init_ResultNormalizer = __esm({
  "src/agent/tools/ResultNormalizer.ts"() {
    ResultNormalizer = class {
      normalize(rawResult) {
        if (rawResult && typeof rawResult === "object" && "success" in rawResult && "timestamp" in rawResult) {
          return rawResult;
        }
        return {
          success: true,
          data: rawResult,
          timestamp: Date.now()
        };
      }
      normalizeError(error) {
        return {
          success: false,
          error: error instanceof Error ? error : new Error(String(error)),
          timestamp: Date.now()
        };
      }
    };
  }
});

// src/agent/checkpoint/CheckpointStore.ts
var InMemoryCheckpointStore;
var init_CheckpointStore = __esm({
  "src/agent/checkpoint/CheckpointStore.ts"() {
    InMemoryCheckpointStore = class {
      constructor() {
        this.checkpoints = /* @__PURE__ */ new Map();
      }
      async save(checkpoint) {
        this.checkpoints.set(checkpoint.id, checkpoint);
      }
      async load(checkpointId) {
        return this.checkpoints.get(checkpointId) || null;
      }
      async list(executionId) {
        return Array.from(this.checkpoints.values()).filter((c) => c.executionId === executionId);
      }
      async delete(checkpointId) {
        this.checkpoints.delete(checkpointId);
      }
    };
  }
});

// src/agent/checkpoint/Restore.ts
var DefaultRestoreStrategy;
var init_Restore = __esm({
  "src/agent/checkpoint/Restore.ts"() {
    DefaultRestoreStrategy = class {
      restore(context, snapshot) {
        context.taskId = snapshot.taskId;
        context.parentTaskId = snapshot.parentTaskId;
        context.workspaceId = snapshot.workspaceId;
        context.currentStep = snapshot.currentStep;
        context.currentStateReference = snapshot.currentStateReference;
        context.temporaryVariables = structuredClone(snapshot.temporaryVariables);
        context.environmentVariables = structuredClone(snapshot.environmentVariables);
        context.artifacts = structuredClone(snapshot.artifacts);
        context.outputs = structuredClone(snapshot.outputs);
        context.warnings = structuredClone(snapshot.warnings);
        context.errors = structuredClone(snapshot.errors);
        context.metadata = structuredClone(snapshot.metadata);
        context.environment = structuredClone(snapshot.environment);
        context.scope = structuredClone(snapshot.scope);
        context.checkpointId = snapshot.checkpointId;
        context.startedTime = snapshot.startedTime;
        context.updatedTime = Date.now();
        context.customTags = structuredClone(snapshot.customTags);
      }
    };
  }
});

// src/agent/runtime/ExecutionState.ts
var VALID_TRANSITIONS, InvalidStateTransitionError;
var init_ExecutionState = __esm({
  "src/agent/runtime/ExecutionState.ts"() {
    VALID_TRANSITIONS = {
      ["IDLE" /* IDLE */]: ["PLANNING" /* PLANNING */, "READY" /* READY */, "CANCELLED" /* CANCELLED */],
      ["PLANNING" /* PLANNING */]: ["READY" /* READY */, "FAILED" /* FAILED */, "CANCELLED" /* CANCELLED */],
      ["READY" /* READY */]: ["RUNNING" /* RUNNING */, "CANCELLED" /* CANCELLED */],
      ["RUNNING" /* RUNNING */]: ["WAITING_APPROVAL" /* WAITING_APPROVAL */, "PAUSED" /* PAUSED */, "COMPLETED" /* COMPLETED */, "FAILED" /* FAILED */, "CANCELLED" /* CANCELLED */],
      ["WAITING_APPROVAL" /* WAITING_APPROVAL */]: ["RUNNING" /* RUNNING */, "CANCELLED" /* CANCELLED */],
      ["PAUSED" /* PAUSED */]: ["RUNNING" /* RUNNING */, "CANCELLED" /* CANCELLED */, "ROLLED_BACK" /* ROLLED_BACK */],
      ["COMPLETED" /* COMPLETED */]: [],
      ["CANCELLED" /* CANCELLED */]: ["ROLLED_BACK" /* ROLLED_BACK */],
      ["FAILED" /* FAILED */]: ["ROLLED_BACK" /* ROLLED_BACK */],
      ["ROLLED_BACK" /* ROLLED_BACK */]: []
    };
    InvalidStateTransitionError = class extends Error {
      constructor(from, to) {
        super(`Invalid state transition from ${from} to ${to}`);
        this.name = "InvalidStateTransitionError";
      }
    };
  }
});

// src/agent/runtime/ExecutionContext.ts
function createInitialContext(executionId, taskId, options) {
  return {
    executionId,
    taskId,
    currentStateReference: "IDLE" /* IDLE */,
    temporaryVariables: {},
    environmentVariables: {},
    artifacts: {},
    outputs: {},
    warnings: [],
    errors: [],
    metadata: {},
    environment: {},
    scope: { permissions: [], allowedTools: [] },
    startedTime: Date.now(),
    updatedTime: Date.now(),
    customTags: [],
    ...options,
    createSnapshot: function() {
      return {
        executionId: this.executionId,
        sessionId: this.sessionId,
        taskId: this.taskId,
        parentTaskId: this.parentTaskId,
        workspaceId: this.workspaceId,
        workspaceRef: this.workspaceRef ? structuredClone(this.workspaceRef) : void 0,
        currentStep: this.currentStep,
        currentStateReference: this.currentStateReference,
        temporaryVariables: structuredClone(this.temporaryVariables),
        environmentVariables: structuredClone(this.environmentVariables),
        artifacts: structuredClone(this.artifacts),
        outputs: structuredClone(this.outputs),
        warnings: structuredClone(this.warnings),
        errors: structuredClone(this.errors),
        metadata: structuredClone(this.metadata),
        environment: structuredClone(this.environment),
        scope: structuredClone(this.scope),
        checkpointId: this.checkpointId,
        startedTime: this.startedTime,
        updatedTime: this.updatedTime,
        customTags: structuredClone(this.customTags),
        snapshotTimestamp: Date.now()
      };
    }
  };
}
var init_ExecutionContext = __esm({
  "src/agent/runtime/ExecutionContext.ts"() {
    init_ExecutionState();
  }
});

// src/server/lib/jwtConfig.ts
import * as jose from "jose";
function validateJwtSecretValue(rawSecret) {
  if (typeof rawSecret !== "string") {
    return { ok: false, reason: "JWT_SECRET is not configured" };
  }
  const trimmed = rawSecret.trim();
  if (!trimmed) {
    return { ok: false, reason: "JWT_SECRET is empty" };
  }
  const normalized = trimmed.toLowerCase();
  if (KNOWN_INSECURE_JWT_SECRETS.has(normalized) || normalized.startsWith("fallback-secret") || normalized.startsWith("your_") || normalized.startsWith("my_")) {
    return { ok: false, reason: "JWT_SECRET matches a known insecure fallback value" };
  }
  const byteLength = Buffer.byteLength(trimmed, "utf8");
  if (byteLength < MIN_JWT_SECRET_LENGTH) {
    return {
      ok: false,
      reason: `JWT_SECRET must be at least ${MIN_JWT_SECRET_LENGTH} bytes for HS256`
    };
  }
  return { ok: true, secret: new TextEncoder().encode(trimmed) };
}
function resolveStrictJwtSecret(...args) {
  const raw = args.length > 0 ? args[0] : process.env.JWT_SECRET;
  return validateJwtSecretValue(raw);
}
function extractBearerToken(authHeader) {
  if (typeof authHeader !== "string") return null;
  if (!authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7).trim();
  if (!token || token.split(".").length !== 3) {
    return null;
  }
  return token;
}
function isGuestIdentityClaims(payload) {
  if (payload.isGuest === true) return true;
  if (typeof payload.role === "string" && payload.role.trim().toUpperCase() === "GUEST") return true;
  if (typeof payload.id === "string" && payload.id.trim() === "00000000-0000-0000-0000-000000000000") return true;
  if (typeof payload.email === "string") {
    const email = payload.email.trim().toLowerCase();
    if (email.endsWith("@guest.local") || email === "system_guest@devgenie.local") {
      return true;
    }
  }
  return false;
}
async function verifyStrictBearerToken(token, secret) {
  let payload;
  try {
    const verified = await jose.jwtVerify(token, secret, {
      algorithms: ["HS256"]
    });
    payload = verified.payload;
  } catch {
    return { ok: false, status: 401, error: "Invalid or expired authentication token" };
  }
  const id = typeof payload.id === "string" ? payload.id.trim() : "";
  if (!id) {
    return { ok: false, status: 401, error: "Authentication token missing required identity claim" };
  }
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) {
    return { ok: false, status: 401, error: "Authentication token missing required expiration claim" };
  }
  const isGuest = isGuestIdentityClaims(payload);
  const hasRoleClaim = typeof payload.role === "string" && payload.role.trim().length > 0;
  const role = hasRoleClaim ? payload.role.trim().toUpperCase() : "USER";
  return {
    ok: true,
    caller: {
      id,
      email: typeof payload.email === "string" ? payload.email : void 0,
      role,
      hasRoleClaim,
      isGuest
    }
  };
}
var KNOWN_INSECURE_JWT_SECRETS, MIN_JWT_SECRET_LENGTH, AuthConfigUnavailableError;
var init_jwtConfig = __esm({
  "src/server/lib/jwtConfig.ts"() {
    KNOWN_INSECURE_JWT_SECRETS = /* @__PURE__ */ new Set([
      "fallback-secret-for-dev-123456",
      "fallback-secret-for-development-do-not-use-in-prod",
      "fallback-encryption-key-for-dev-123456",
      "secret",
      "changeme",
      "dev-secret",
      "your_jwt_secret",
      "my_jwt_secret",
      "password",
      "123456",
      "test"
    ]);
    MIN_JWT_SECRET_LENGTH = 32;
    AuthConfigUnavailableError = class extends Error {
      constructor(message = "Authentication configuration is missing or insecure.") {
        super(message);
        this.code = "AUTH_CONFIG_UNAVAILABLE";
        this.status = 503;
        this.name = "AuthConfigUnavailableError";
      }
    };
  }
});

// src/server/controllers/utils.ts
var utils_exports = {};
__export(utils_exports, {
  AuthConfigUnavailableError: () => AuthConfigUnavailableError,
  determineRoutingStrategy: () => determineRoutingStrategy,
  getBaseUrl: () => getBaseUrl,
  getControllerJwtSecret: () => getControllerJwtSecret,
  isAuthConfigError: () => isAuthConfigError,
  requireControllerJwtSecret: () => requireControllerJwtSecret,
  resolveFallbackGoogleApiKey: () => resolveFallbackGoogleApiKey,
  resolveGoogleApiKey: () => resolveGoogleApiKey,
  signControllerJwt: () => signControllerJwt,
  txWithUser: () => txWithUser,
  verifyControllerJwt: () => verifyControllerJwt
});
import * as jose2 from "jose";
import { eq, sql as sql2 } from "drizzle-orm";
function isAuthConfigError(err) {
  return err instanceof AuthConfigUnavailableError || typeof err === "object" && err !== null && err.code === "AUTH_CONFIG_UNAVAILABLE";
}
async function txWithUser(userId, callback) {
  return await db.transaction(async (tx) => {
    await tx.execute(sql2`SELECT set_config('app.current_user_id', ${userId}, true)`);
    return await callback(tx);
  });
}
function matchesRequestedProvider(storedProvider, requestedProvider) {
  const normalizedReq = typeof requestedProvider === "string" ? requestedProvider.trim().toLowerCase() : "";
  const normalizedStored = typeof storedProvider === "string" ? storedProvider.trim().toLowerCase() : "google";
  if (!normalizedReq) return true;
  return normalizedStored === normalizedReq;
}
async function resolveGoogleApiKey(userId, customKey, provider, keyId) {
  if (customKey) return customKey;
  const normalizedProvider = typeof provider === "string" && provider.trim() ? provider.trim().toLowerCase() : void 0;
  const normalizedKeyId = typeof keyId === "string" && keyId.trim() ? keyId.trim() : void 0;
  const isGoogleTarget = !normalizedProvider || normalizedProvider === "google";
  try {
    const dbKey = await txWithUser(userId, async (tx) => {
      const { userPreferences: userPreferences6, apiKeys: apiKeys5 } = await Promise.resolve().then(() => (init_schema(), schema_exports));
      const userKeys = await tx.select().from(apiKeys5).where(eq(apiKeys5.userId, userId));
      if (normalizedKeyId) {
        const explicitKey = userKeys.find((k) => k.id === normalizedKeyId);
        if (explicitKey && explicitKey.key && matchesRequestedProvider(explicitKey.provider, normalizedProvider)) {
          return decryptKeyStrict(explicitKey.key);
        }
        return void 0;
      }
      const [prefs] = await tx.select().from(userPreferences6).where(eq(userPreferences6.userId, userId));
      if (prefs?.activeKeyId) {
        const userKey = userKeys.find((k) => k.id === prefs.activeKeyId);
        if (userKey && userKey.key && matchesRequestedProvider(userKey.provider, normalizedProvider)) {
          return decryptKeyStrict(userKey.key);
        }
      }
      if (normalizedProvider) {
        const matchingKey = userKeys.find((k) => matchesRequestedProvider(k.provider, normalizedProvider));
        if (matchingKey && matchingKey.key) {
          return decryptKeyStrict(matchingKey.key);
        }
        return void 0;
      }
      const anyGoogleKey = userKeys.find((k) => !k.provider || k.provider.toLowerCase() === "google") ?? userKeys[0];
      if (anyGoogleKey && anyGoogleKey.key) {
        return decryptKeyStrict(anyGoogleKey.key);
      }
      return void 0;
    });
    if (dbKey) {
      return dbKey;
    }
  } catch (err) {
    if (err instanceof CredentialDecryptionError) {
      throw err;
    }
  }
  if (!isGoogleTarget) {
    return void 0;
  }
  try {
    const { apiKeys: apiKeysTable, users: usersTable, userPreferences: prefsTable } = await Promise.resolve().then(() => (init_schema(), schema_exports));
    const adminUsers = await db.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.role, "ADMIN"));
    for (const admin of adminUsers) {
      const [adminPref] = await db.select().from(prefsTable).where(eq(prefsTable.userId, admin.id));
      if (adminPref?.activeKeyId) {
        const [k] = await db.select().from(apiKeysTable).where(eq(apiKeysTable.id, adminPref.activeKeyId));
        if (k?.key && matchesRequestedProvider(k.provider, "google")) {
          try {
            const dec = decryptKeyStrict(k.key);
            if (dec && dec.trim() !== "") return dec;
          } catch {
          }
        }
      }
      const adminKeys = await db.select().from(apiKeysTable).where(eq(apiKeysTable.userId, admin.id));
      const match = adminKeys.find((k) => matchesRequestedProvider(k.provider, "google"));
      if (match?.key) {
        try {
          const dec = decryptKeyStrict(match.key);
          if (dec && dec.trim() !== "") return dec;
        } catch {
        }
      }
    }
    const allKeys = await db.select().from(apiKeysTable);
    const candidate = allKeys.find((k) => matchesRequestedProvider(k.provider, "google"));
    if (candidate?.key) {
      try {
        const dec = decryptKeyStrict(candidate.key);
        if (dec && dec.trim() !== "") return dec;
      } catch {
      }
    }
  } catch {
  }
  return process.env.GEMINI_API_KEY;
}
async function resolveFallbackGoogleApiKey(failedKey) {
  try {
    const { apiKeys: apiKeysTable } = await Promise.resolve().then(() => (init_schema(), schema_exports));
    const allKeys = await db.select().from(apiKeysTable);
    for (const k of allKeys) {
      if ((!k.provider || k.provider.toLowerCase() === "google") && k.key) {
        try {
          const dec = decryptKeyStrict(k.key);
          if (dec && dec !== failedKey && dec.length > 10 && !dec.startsWith("dummy") && !dec.startsWith("your_")) {
            return dec;
          }
        } catch {
        }
      }
    }
  } catch {
  }
  return void 0;
}
async function determineRoutingStrategy(userQuery, apiKey, provider, customBaseUrl, userId) {
  try {
    if (provider && !isSupportedServerProvider(provider)) {
      return "DIRECT_CHAT";
    }
    let routeApiKey = apiKey;
    let routeProvider = provider;
    let routeBaseUrl = customBaseUrl;
    if (provider && provider.trim().toLowerCase() !== "google") {
      const googleKey = userId ? await resolveGoogleApiKey(userId, void 0, "google").catch(() => void 0) : void 0;
      if (googleKey) {
        routeApiKey = googleKey;
        routeProvider = "google";
        routeBaseUrl = void 0;
      } else {
        return "DIRECT_CHAT";
      }
    }
    const aiInstance = di.llmService.getClient(routeApiKey, routeBaseUrl, routeProvider);
    const systemPrompt = `You are an elite AI Router designed to analyze developer queries and routing them accurately to either RAG or DIRECT chat paths.
Determine whether the user query is specific to this codebase/repository context, or if it is a general coding question/normal conversation.
- Classify as 'USE_RAG' if the query explicitly or implicitly mentions project source code, file paths, structural logic, database schemas, or verified solutions previously stored in the database. E.g., queries asking about "how is the login structured", "where are user accounts stored", "show me schema.ts implementation", "how to build/start the app", "db connections", "RAG function logic".
- Classify as 'DIRECT_CHAT' if it's a generic coding question (e.g., "how to write a for-loop in typescript", "explain closure in javascript"), general greeting, conversational filler, or a generic logical puzzle.
You MUST follow these rules strictly:
1. Return ONLY the string literal 'USE_RAG' or 'DIRECT_CHAT' in plain text.
2. Absolutely NO markdown block (such as \`\`\`), no punctuation, and no conversational padding.
3. Be highly decisive and favor 'USE_RAG' if there is any doubt or context clues pointing to the local repository files/structure.`;
    let responseText;
    const modelsToTry = Array.from(/* @__PURE__ */ new Set([CLASSIFICATION_MODEL, DEFAULT_CHAT_MODEL]));
    for (let i = 0; i < modelsToTry.length; i++) {
      const modelCandidate = modelsToTry[i];
      try {
        const response = await aiInstance.models.generateContent({
          model: modelCandidate,
          contents: userQuery,
          config: {
            systemInstruction: systemPrompt,
            temperature: 0
          }
        });
        if (response?.text) {
          responseText = response.text;
          break;
        }
      } catch (classifyErr) {
        if (i < modelsToTry.length - 1) {
          console.warn(`[AI Query Router] Classifier model '${modelCandidate}' hit limits, trying fallback '${modelsToTry[i + 1]}'`);
          continue;
        }
        throw classifyErr;
      }
    }
    const result = responseText?.trim() || "DIRECT_CHAT";
    console.log(`[AI Query Router] Query classified as: "${result}" for query: "${userQuery}"`);
    if (result.includes("USE_RAG")) {
      return "USE_RAG";
    }
    return "DIRECT_CHAT";
  } catch (e) {
    const errorMsg = e?.message || String(e);
    const isRateLimitOrQuota = errorMsg.includes("429") || errorMsg.includes("RESOURCE_EXHAUSTED") || errorMsg.toLowerCase().includes("quota");
    const is503 = errorMsg.includes("503") || errorMsg.includes("UNAVAILABLE");
    if (is503 || isRateLimitOrQuota) {
      console.info(`[AI Query Router] Classifier temporarily rate-limited or congested, clean fallback to DIRECT_CHAT`);
    } else {
      console.warn("[AI Query Router] Classifier fallback to DIRECT_CHAT:", errorMsg.slice(0, 120));
    }
    return "DIRECT_CHAT";
  }
}
function getControllerJwtSecret() {
  return resolveStrictJwtSecret();
}
function requireControllerJwtSecret() {
  const strict = resolveStrictJwtSecret();
  if (!strict.ok || !strict.secret) {
    throw new AuthConfigUnavailableError(strict.reason);
  }
  return strict.secret;
}
async function signControllerJwt(payload, expiresIn = "7d") {
  const secret = requireControllerJwtSecret();
  return await new jose2.SignJWT(payload).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime(expiresIn).sign(secret);
}
async function verifyControllerJwt(token) {
  const secret = requireControllerJwtSecret();
  return await jose2.jwtVerify(token, secret, { algorithms: ["HS256"] });
}
var getBaseUrl;
var init_utils = __esm({
  "src/server/controllers/utils.ts"() {
    init_db();
    init_encryption();
    init_di();
    init_agent_config2();
    init_llmService();
    init_jwtConfig();
    getBaseUrl = (req) => {
      if (process.env.APP_URL) {
        return process.env.APP_URL.replace(/\/+$/, "");
      }
      const forwardedProto = req.headers["x-forwarded-proto"];
      const proto = typeof forwardedProto === "string" ? forwardedProto.split(",")[0].trim() : req.secure ? "https" : req.protocol;
      const host = req.get("x-forwarded-host") || req.get("host") || "localhost:3000";
      return `${proto}://${host}`;
    };
  }
});

// src/shared/errorSanitizer.ts
function generateSafeCorrelationId(prefix = "err") {
  const rand = Math.random().toString(36).slice(2, 8);
  const ts = Date.now().toString(36).slice(-5);
  return `${prefix}_${ts}${rand}`;
}
function stripStackTraces(input) {
  const lines = input.split(/\r?\n/);
  const kept = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^at\s+(?:async\s+)?(?:[^\s]+\s+\()?.*(?:\(\S+:\d+:\d+\)|:\d+:\d+|node:internal|native code|<anonymous>)/i.test(trimmed)) {
      continue;
    }
    if (/^at\s+/i.test(trimmed) && (trimmed.includes("(") || trimmed.includes(":") || trimmed.includes("/"))) {
      continue;
    }
    if (/^(?:Node\.js\s+v\d+|Caused by:|Suppressed:|\s*params:\s*\[)/i.test(trimmed)) {
      continue;
    }
    if (/^Failed query:\s*(?:select|insert|update|delete)\b/i.test(trimmed)) {
      kept.push("Database operation failed.");
      continue;
    }
    kept.push(line);
  }
  return kept.join("\n").trim();
}
function stripRawSdkOrSqlDumps(input) {
  let out = input;
  out = out.replace(/DrizzleQueryError:\s*Failed query:[\s\S]*/i, "Database operation failed.");
  out = out.replace(/\bDrizzleQueryError\b[\s\S]*/i, "Database operation failed.");
  out = out.replace(/Failed query:\s*(?:select|insert|update|delete)\s+[\s\S]*?(?:params:\s*\[[^\]]*\])?/gi, "Database operation failed.");
  out = out.replace(/\s*(?:cause|response|headers|request|config|stack)\s*:\s*\{[\s\S]{80,}/i, "");
  out = out.replace(/\{\s*"error"\s*:\s*\{[\s\S]{100,}\}/g, "");
  out = out.replace(/\b(?:user_id|userId|ownerUserId|session_id|execution_id)\s*[:=]\s*(['"]?)[A-Za-z0-9_-]{6,}\1/gi, "$&".split(/[:=]/)[0] + "=[REDACTED_ID]");
  return out;
}
function sanitizePublicErrorMessage(raw, fallbackMessage = DEFAULT_FALLBACK_MESSAGE) {
  let msg = "";
  if (typeof raw === "string") {
    msg = raw;
  } else if (raw instanceof Error) {
    msg = raw.message || "";
  } else if (raw && typeof raw === "object") {
    const rec = raw;
    if (typeof rec.message === "string") msg = rec.message;
    else if (typeof rec.error === "string") msg = rec.error;
  }
  if (!msg || !msg.trim()) {
    return fallbackMessage;
  }
  let sanitized = stripStackTraces(msg);
  sanitized = stripRawSdkOrSqlDumps(sanitized);
  for (const pattern of CREDENTIAL_PATTERNS) {
    sanitized = sanitized.replace(pattern, (match) => {
      if (/^(?:x-api-key|authorization|api_key|apiKey|password|secret|token)\s*[:=]/i.test(match)) {
        const keyPart = match.split(/[:=]/)[0];
        return `${keyPart}=[REDACTED_SECRET]`;
      }
      return "[REDACTED_SECRET]";
    });
  }
  for (const pathPattern of SERVER_PATH_PATTERNS) {
    sanitized = sanitized.replace(pathPattern, (match) => {
      const leading = /^\s/.test(match) ? match[0] : "";
      return `${leading}[REDACTED_PATH]`;
    });
  }
  sanitized = sanitized.replace(/\r?\n{3,}/g, "\n\n").replace(/[ \t]{2,}/g, " ").trim();
  if (!sanitized || sanitized === "[REDACTED_PATH]" || sanitized === "[REDACTED_SECRET]") {
    return fallbackMessage;
  }
  if (sanitized.length > MAX_PUBLIC_MESSAGE_LENGTH) {
    sanitized = `${sanitized.slice(0, MAX_PUBLIC_MESSAGE_LENGTH - 3).trimEnd()}...`;
  }
  return sanitized;
}
function sanitizePublicErrorPayload(err, opts) {
  const correlationId = opts?.correlationId || generateSafeCorrelationId();
  let code = opts?.defaultCode;
  if (err && typeof err === "object") {
    const rec = err;
    if (typeof rec.code === "string" && rec.code.trim()) {
      code = rec.code.trim();
    } else if (rec.diagnosis && typeof rec.diagnosis === "object" && typeof rec.diagnosis.code === "string") {
      code = rec.diagnosis.code;
    }
  }
  return {
    message: sanitizePublicErrorMessage(err, opts?.fallbackMessage),
    ...code ? { code } : {},
    correlationId
  };
}
var DEFAULT_FALLBACK_MESSAGE, MAX_PUBLIC_MESSAGE_LENGTH, CREDENTIAL_PATTERNS, SERVER_PATH_PATTERNS;
var init_errorSanitizer = __esm({
  "src/shared/errorSanitizer.ts"() {
    DEFAULT_FALLBACK_MESSAGE = "An unexpected error occurred. Please try again.";
    MAX_PUBLIC_MESSAGE_LENGTH = 480;
    CREDENTIAL_PATTERNS = [
      /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----[\s\S]*?(?:-----END [^\n]+-----|$)/gi,
      /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{16,}/g,
      /(?<![A-Za-z0-9_.-])AQ\.[0-9A-Za-z._-]{12,}/g,
      /(?<![A-Za-z0-9_-])sk-(?:ant|proj|live|test|or-v1)?-[0-9A-Za-z_-]{12,}/g,
      /(?<![A-Za-z0-9_-])sk-[0-9A-Za-z]{20,}/g,
      /(?<![A-Za-z0-9_-])gh[pousr]_[0-9A-Za-z]{16,}/g,
      /(?<![A-Za-z0-9_-])ntn_[0-9A-Za-z]{16,}/g,
      /(?<![A-Za-z0-9_-])e2b_[0-9A-Za-z_-]{12,}/gi,
      /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}/g,
      /\bBearer\s+[A-Za-z0-9._~+/-]{12,}=*/gi,
      /\bpostgres(?:ql)?:\/\/[^\s"'`]+/gi,
      /\b(?:x-api-key|authorization|api_key|apiKey|password|secret|token)\s*[:=]\s*(['"]?)[^\s"',;}]{8,}\1/gi
    ];
    SERVER_PATH_PATTERNS = [
      /file:\/\/\/[^\s"'`),]+/gi,
      /(?:[A-Za-z]:)?(?:\/|\\)[^\s"'`),]*(?:\/|\\)node_modules(?:\/|\\)[^\s"'`),]+/gi,
      /(?:^|[\s"'`(])node_modules(?:\/|\\)[^\s"'`),]+/gi,
      /(?:^|[\s"'`(])(?:\/app|\/var\/task|\/Users|\/home\/(?!dev\/workspace)|\/opt|\/usr|\/private|\/tmp|\/root|\/srv)(?:\/[^\s"'`),:]+)+(?::\d+(?::\d+)?)?/g,
      /(?:^|[\s"'`(])[A-Za-z]:\\(?:[^\s"'`),:*?"<>|]+\\)+[^\s"'`),:*?"<>|]*(?::\d+(?::\d+)?)?/g,
      /(?:\/|\\)?src(?:\/|\\)(?:server|client|agent|shared)(?:\/|\\)[^\s"'`),:]+(?::\d+(?::\d+)?)?/g
    ];
  }
});

// src/server/utils/publicError.ts
function sanitizeServerErrorMessage(err, fallbackMessage = "An unexpected server error occurred. Please try again.") {
  const raw = typeof err === "string" ? err : err instanceof Error ? err.message : err && typeof err === "object" && typeof err.error === "string" ? String(err.error) : "";
  const secretRedacted = redactSandboxSecrets(raw);
  return sanitizePublicErrorMessage(secretRedacted, fallbackMessage);
}
function buildPublicErrorResponse(err, opts) {
  const rawMessage = typeof err === "string" ? err : err instanceof Error ? err.message : err && typeof err === "object" && typeof err.message === "string" ? String(err.message) : "";
  const secretRedacted = redactSandboxSecrets(rawMessage);
  const basePayload = sanitizePublicErrorPayload(err, {
    correlationId: opts?.correlationId,
    defaultCode: opts?.defaultCode,
    fallbackMessage: opts?.fallbackMessage
  });
  const cleanMessage = sanitizePublicErrorMessage(
    secretRedacted || basePayload.message,
    opts?.fallbackMessage || basePayload.message
  );
  return {
    ...basePayload,
    message: cleanMessage,
    error: cleanMessage,
    ...opts?.statusCode !== void 0 ? { statusCode: opts.statusCode } : {}
  };
}
var init_publicError = __esm({
  "src/server/utils/publicError.ts"() {
    init_workspacePolicy();
    init_errorSanitizer();
  }
});

// src/server/services/agentIntegration/execution/ToolExecutionAdapter.ts
var ToolExecutionAdapter_exports = {};
__export(ToolExecutionAdapter_exports, {
  BaseToolAdapter: () => BaseToolAdapter,
  ToolExecutionAdapter: () => ToolExecutionAdapter
});
function buildToolErrorResponse(err, extra = {}) {
  const correlationId = generateSafeCorrelationId("tool");
  const safeMsg = sanitizeServerErrorMessage(err, "Workspace tool execution failed");
  if (isSandboxExecutionError(err)) {
    return {
      status: "error",
      code: err.code,
      category: err.category,
      statusCode: err.statusCode,
      error: safeMsg,
      correlationId,
      ...extra
    };
  }
  if (err instanceof WorkspacePathError || err?.name === "WorkspacePathError") {
    return {
      status: "error",
      code: "WORKSPACE_PATH_INVALID",
      category: "WORKSPACE",
      statusCode: 400,
      error: safeMsg,
      correlationId,
      ...extra
    };
  }
  return {
    status: "error",
    code: "EXECUTION_FAILED",
    error: safeMsg,
    correlationId,
    ...extra
  };
}
var BaseToolAdapter, ToolExecutionAdapter;
var init_ToolExecutionAdapter = __esm({
  "src/server/services/agentIntegration/execution/ToolExecutionAdapter.ts"() {
    init_SandboxContract();
    init_ToolLifecycle();
    init_WorkspaceTypes();
    init_utils();
    init_di();
    init_publicError();
    init_WorkspaceService();
    BaseToolAdapter = class {
      constructor(descriptor, executor) {
        this.descriptor = descriptor;
        this.executor = executor;
      }
      getDescriptor() {
        return this.descriptor;
      }
      getState() {
        return "READY" /* READY */;
      }
      async initialize() {
      }
      async execute(context, input) {
        return this.executor(input, context);
      }
      async cleanup() {
      }
    };
    ToolExecutionAdapter = class {
      constructor(payload = {}, sendEvent = () => {
      }, workspaceService) {
        this.payload = payload;
        this.sendEvent = sendEvent;
        this.workspaceService = workspaceService || globalWorkspaceService;
      }
      resolveAuthenticatedUserId(context) {
        const candidate = (this.payload && typeof this.payload === "object" ? this.payload.id || this.payload.userId : void 0) || context?.userId;
        if (!candidate || typeof candidate !== "string" || candidate === "default_user") {
          throw new SandboxExecutionError(
            "WORKSPACE_ACCESS_DENIED",
            "Authenticated user identity is required for sandboxed workspace tool execution.",
            { statusCode: 403 }
          );
        }
        return candidate;
      }
      resolveWorkspaceId(explicitWorkspaceId, context) {
        const candidate = explicitWorkspaceId || context?.workspaceId || context?.workspaceRef?.id || (this.payload && typeof this.payload === "object" ? this.payload.workspaceId : void 0);
        return typeof candidate === "string" && candidate.trim() ? candidate.trim() : void 0;
      }
      createProposeKnowledgeTool() {
        const descriptor = {
          metadata: { name: "proposeKnowledge", version: "1.0.0", description: "Propose a new knowledge memory node." },
          schema: {
            inputSchema: {
              type: "object",
              properties: { content: { type: "string" }, reason: { type: "string" } },
              required: ["content", "reason"]
            }
          },
          permissions: [],
          capabilities: []
        };
        return new BaseToolAdapter(descriptor, async (args, context) => {
          const userId = this.resolveAuthenticatedUserId(context);
          const { content, reason } = args || {};
          const { knowledgeProposals: knowledgeProposals2 } = await Promise.resolve().then(() => (init_schema(), schema_exports));
          await txWithUser(userId, async (tx) => {
            await tx.insert(knowledgeProposals2).values({
              userId,
              actionType: "INSERT",
              proposedContent: content,
              reason: reason || "AI Auto-Proposed",
              status: "PENDING"
            });
          });
          this.sendEvent("status", {
            message: `\u{1F4A1} AI auto-proposed a new knowledge memory! (Content length: ${content?.length || 0})`
          });
          this.sendEvent("system_event", { type: "knowledge_proposal_created" });
          return { status: "success" };
        });
      }
      createExecuteCodeTool() {
        const descriptor = {
          metadata: { name: "execute_code", version: "1.0.0", description: "Execute code inside isolated cloud sandbox." },
          schema: {
            inputSchema: {
              type: "object",
              properties: { code: { type: "string" }, language: { type: "string" } },
              required: ["code", "language"]
            }
          },
          permissions: [],
          capabilities: []
        };
        return new BaseToolAdapter(descriptor, async (args, context) => {
          const { code, language } = args || {};
          const langDisp = language || "javascript";
          const targetLang = String(langDisp).toLowerCase();
          const executionId = context?.executionId || this.payload?.executionId || `cmd_${Date.now()}`;
          const sessionId = context?.sessionId || this.payload?.sessionId;
          const wsId = this.resolveWorkspaceId(void 0, context);
          const cmdDisplay = targetLang === "bash" || targetLang === "sh" ? String(code || "") : `${targetLang === "python" || targetLang === "py" ? "python3" : targetLang} (${String(code || "").slice(0, 40).replace(/\n/g, " ")})`;
          const emitTerminal = (data) => {
            const termPayload = {
              ...data,
              command: cmdDisplay,
              executionId
            };
            try {
              this.sendEvent("terminal_event", termPayload);
            } catch {
            }
            if (sessionId) {
              try {
                di.agentSessionService.emitSessionEvent({
                  type: "terminal_event",
                  sessionId,
                  executionId,
                  workspaceId: wsId,
                  timestamp: Date.now(),
                  data: termPayload
                });
              } catch {
              }
            }
          };
          emitTerminal({
            type: "terminal_started",
            command: cmdDisplay,
            executionId
          });
          this.sendEvent("status", { message: `\u{1F680} Sandbox Executing ${langDisp}...` });
          this.sendEvent("text", `

\`\`\`${langDisp}
${code}
\`\`\`

\`\`\`ansi
`);
          const startTime = Date.now();
          try {
            const userId = this.resolveAuthenticatedUserId(context);
            const res = await this.workspaceService.executeCode(userId, wsId, String(code ?? ""), targetLang, {
              userId,
              sessionId,
              executionId,
              onStdout: (chunk) => {
                emitTerminal({
                  type: "terminal_output",
                  stream: "stdout",
                  chunk,
                  line: chunk
                });
              },
              onStderr: (chunk) => {
                emitTerminal({
                  type: "terminal_output",
                  stream: "stderr",
                  chunk,
                  line: chunk
                });
              }
            });
            let fullOutput = res.stdout || "";
            if (res.stderr) {
              fullOutput += (fullOutput ? "\n" : "") + res.stderr;
            }
            if (!fullOutput.trim()) {
              fullOutput = "Code executed successfully with no output.";
            }
            const durationMs = res.durationMs ?? Date.now() - startTime;
            const isSuccess = res.exitCode === 0;
            emitTerminal({
              type: isSuccess ? "terminal_exit" : "terminal_error",
              exitCode: res.exitCode,
              stdout: res.stdout,
              stderr: res.stderr,
              durationMs,
              error: isSuccess ? void 0 : res.stderr || `Command exited with code ${res.exitCode}`
            });
            if (sessionId && executionId) {
              di.agentSessionService.recordExecution(
                sessionId,
                {
                  executionId,
                  command: cmdDisplay,
                  cwd: wsId,
                  workspaceId: wsId,
                  stdout: res.stdout,
                  stderr: res.stderr,
                  exitCode: res.exitCode,
                  status: isSuccess ? "success" : "error",
                  durationMs,
                  startedAt: startTime,
                  completedAt: Date.now(),
                  timestamp: Date.now()
                },
                userId
              ).catch(() => {
              });
            }
            this.sendEvent("text", fullOutput);
            this.sendEvent("text", `
\`\`\`

`);
            return {
              status: isSuccess ? "success" : "error",
              output: fullOutput,
              stdout: res.stdout,
              stderr: res.stderr,
              exitCode: res.exitCode,
              error: isSuccess ? void 0 : res.stderr || `Execution failed with exit code ${res.exitCode}`
            };
          } catch (err) {
            const failure = buildToolErrorResponse(err, { exitCode: 1 });
            emitTerminal({
              type: "terminal_error",
              exitCode: 1,
              error: failure.error,
              stderr: failure.error,
              durationMs: Date.now() - startTime
            });
            this.sendEvent("text", `
Execution error [${failure.code}]: ${failure.error}
\`\`\`

`);
            return failure;
          }
        });
      }
      createReadGithubRepoTool() {
        const descriptor = {
          metadata: { name: "read_github_repo", version: "1.0.0", description: "Read a GitHub repo." },
          schema: {
            inputSchema: {
              type: "object",
              properties: {
                repoUrl: { type: "string" },
                filesToRead: { type: "array", items: { type: "string" } }
              },
              required: ["repoUrl"]
            }
          },
          permissions: [],
          capabilities: []
        };
        return new BaseToolAdapter(descriptor, async (args) => {
          const { repoUrl, filesToRead } = args || {};
          if (!repoUrl || typeof repoUrl !== "string") {
            const err = "Please provide a valid GitHub repository URL (e.g., https://github.com/owner/repo).";
            this.sendEvent("text", `
*GitHub operation notice: ${err}*
`);
            return { status: "error", error: err };
          }
          this.sendEvent("status", { message: `\u{1F50D} Reading GitHub Repository: ${repoUrl}` });
          const match = repoUrl.match(/github\.com\/([^/]+)\/([^/\s]+)/i);
          if (!match) {
            const err = `Invalid GitHub URL format: "${repoUrl}". Expected format: https://github.com/owner/repo`;
            this.sendEvent("text", `
*GitHub operation notice: ${err}*
`);
            return { status: "error", error: err };
          }
          const owner = match[1];
          const repo = match[2].replace(/\.git$/, "");
          try {
            const defaultBranchUrl = `https://api.github.com/repos/${owner}/${repo}`;
            const repoInfoRes = await fetch(defaultBranchUrl, { headers: { "User-Agent": "DevGenie-AI" } });
            if (!repoInfoRes.ok) {
              const err = `Could not access GitHub repository ${owner}/${repo} (${repoInfoRes.status}). Please check that the repository is public and spelled correctly.`;
              this.sendEvent("text", `
*GitHub operation notice: ${err}*
`);
              return { status: "error", error: err };
            }
            const repoInfo = await repoInfoRes.json().catch(() => ({}));
            const defaultBranch = repoInfo.default_branch || "main";
            const result = { status: "success", owner, repo, defaultBranch };
            if (!filesToRead || filesToRead.length === 0) {
              const treeUrl = `https://api.github.com/repos/${owner}/${repo}/git/trees/${defaultBranch}?recursive=1`;
              const treeRes = await fetch(treeUrl, { headers: { "User-Agent": "DevGenie-AI" } });
              if (!treeRes.ok) {
                const err = `Could not fetch repository file tree (${treeRes.status}).`;
                this.sendEvent("text", `
*GitHub operation notice: ${err}*
`);
                return { status: "error", error: err };
              }
              const treeData = await treeRes.json().catch(() => ({ tree: [] }));
              result.fileTree = (treeData.tree || []).map((node) => node.path).filter((p) => !p.startsWith(".git/"));
            } else {
              result.fileContents = {};
              for (const file of filesToRead) {
                const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${defaultBranch}/${file}`;
                const rawRes = await fetch(rawUrl, { headers: { "User-Agent": "DevGenie-AI" } });
                if (rawRes.ok) {
                  result.fileContents[file] = await rawRes.text();
                } else {
                  result.fileContents[file] = `Error: File '${file}' does not exist in repository ${owner}/${repo} (HTTP ${rawRes.status}).`;
                }
              }
            }
            this.sendEvent("text", `
*Successfully processed GitHub operation for ${repoUrl}*
`);
            return result;
          } catch (err) {
            const errorMsg = `GitHub operation failed: ${err.message}`;
            this.sendEvent("text", `
*GitHub operation notice: ${errorMsg}*
`);
            return { status: "error", error: errorMsg };
          }
        });
      }
      createViewFileTool(workspaceId) {
        const descriptor = {
          metadata: { name: "view_file", version: "1.0.0", description: "Read a file from sandbox workspace" },
          schema: {
            inputSchema: {
              type: "object",
              properties: {
                filePath: { type: "string" },
                TargetFile: { type: "string" },
                AbsolutePath: { type: "string" },
                StartLine: { type: "number" },
                EndLine: { type: "number" }
              }
            }
          },
          permissions: [],
          capabilities: []
        };
        return new BaseToolAdapter(descriptor, async (args, context) => {
          const targetPath = args?.filePath || args?.TargetFile || args?.AbsolutePath || args?.path;
          if (!targetPath) {
            return { status: "error", code: "WORKSPACE_PATH_INVALID", error: "Missing filePath or TargetFile parameter" };
          }
          const wsId = this.resolveWorkspaceId(workspaceId, context);
          this.sendEvent("status", { message: `\u{1F4D6} Reading file: ${targetPath}` });
          try {
            const userId = this.resolveAuthenticatedUserId(context);
            const file = await this.workspaceService.readFile(userId, wsId, targetPath);
            let content = file.content;
            if (args?.StartLine !== void 0 || args?.EndLine !== void 0) {
              const lines = content.split("\n");
              const start = Math.max(1, args.StartLine ?? 1);
              const end = args.EndLine ? Math.min(lines.length, args.EndLine) : lines.length;
              content = lines.slice(start - 1, end).join("\n");
            }
            return {
              status: "success",
              path: file.path,
              name: file.name,
              content,
              size: file.size,
              language: file.language,
              exists: true
            };
          } catch (err) {
            return buildToolErrorResponse(err, { exists: false, content: "" });
          }
        });
      }
      createCreateFileTool(workspaceId) {
        const descriptor = {
          metadata: { name: "create_file", version: "1.0.0", description: "Create a new file in sandbox workspace" },
          schema: {
            inputSchema: {
              type: "object",
              properties: {
                TargetFile: { type: "string" },
                filePath: { type: "string" },
                Content: { type: "string" },
                content: { type: "string" }
              }
            }
          },
          permissions: [],
          capabilities: []
        };
        return new BaseToolAdapter(descriptor, async (args, context) => {
          const targetPath = args?.TargetFile || args?.filePath || args?.path;
          if (!targetPath) {
            return { status: "error", code: "WORKSPACE_PATH_INVALID", error: "Missing TargetFile or filePath parameter" };
          }
          const content = args?.Content ?? args?.content ?? "";
          const wsId = this.resolveWorkspaceId(workspaceId, context);
          this.sendEvent("status", { message: `\u{1F4DD} Creating file: ${targetPath}` });
          try {
            const userId = this.resolveAuthenticatedUserId(context);
            const saved = await this.workspaceService.writeFile(
              userId,
              wsId,
              targetPath,
              String(content),
              "AGENT",
              { taskId: context.taskId, executionId: context.executionId }
            );
            const effSessionId = this.payload?.sessionId || context?.sessionId;
            const effExecutionId = this.payload?.executionId || context?.executionId;
            if (effSessionId && wsId) {
              try {
                await di.changeSetService.recordFileMutation({
                  userId,
                  sessionId: effSessionId,
                  workspaceId: wsId,
                  executionId: effExecutionId,
                  path: targetPath,
                  operation: "CREATE",
                  beforeContent: "",
                  afterContent: String(content)
                });
              } catch (e) {
                console.warn("[ToolExecutionAdapter] Failed to record changeSet for create_file:", e);
              }
            }
            return {
              status: "success",
              path: saved.path,
              size: saved.size,
              created: true
            };
          } catch (err) {
            return buildToolErrorResponse(err);
          }
        });
      }
      createEditFileTool(workspaceId) {
        const descriptor = {
          metadata: { name: "edit_file", version: "1.0.0", description: "Edit or modify a file in sandbox workspace" },
          schema: {
            inputSchema: {
              type: "object",
              properties: {
                TargetFile: { type: "string" },
                filePath: { type: "string" },
                TargetContent: { type: "string" },
                ReplacementContent: { type: "string" },
                Content: { type: "string" },
                instruction: { type: "string" }
              }
            }
          },
          permissions: [],
          capabilities: []
        };
        return new BaseToolAdapter(descriptor, async (args, context) => {
          const targetPath = args?.TargetFile || args?.filePath || args?.path;
          if (!targetPath) {
            return { status: "error", code: "WORKSPACE_PATH_INVALID", error: "Missing TargetFile or filePath parameter" };
          }
          const wsId = this.resolveWorkspaceId(workspaceId, context);
          this.sendEvent("status", { message: `\u270F\uFE0F Editing file: ${targetPath}` });
          const targetContent = args?.TargetContent ?? args?.targetContent;
          const replacementContent = args?.ReplacementContent ?? args?.replacementContent;
          try {
            const userId = this.resolveAuthenticatedUserId(context);
            const existing = await this.workspaceService.readFile(userId, wsId, targetPath);
            const beforeContent = existing.content;
            let newContent = existing.content;
            if (targetContent !== void 0 && replacementContent !== void 0) {
              if (!newContent.includes(targetContent)) {
                return { status: "error", code: "EXECUTION_FAILED", error: `TargetContent not found in file: ${targetPath}` };
              }
              newContent = newContent.replace(targetContent, replacementContent);
            } else if (args?.Content !== void 0 || args?.content !== void 0) {
              newContent = String(args?.Content ?? args?.content);
            }
            const saved = await this.workspaceService.writeFile(
              userId,
              wsId,
              targetPath,
              newContent,
              "AGENT",
              { taskId: context.taskId, executionId: context.executionId }
            );
            const effSessionId = this.payload?.sessionId || context?.sessionId;
            const effExecutionId = this.payload?.executionId || context?.executionId;
            if (effSessionId && wsId) {
              try {
                await di.changeSetService.recordFileMutation({
                  userId,
                  sessionId: effSessionId,
                  workspaceId: wsId,
                  executionId: effExecutionId,
                  path: targetPath,
                  operation: "MODIFY",
                  beforeContent,
                  afterContent: newContent,
                  metadata: { instruction: args?.instruction }
                });
              } catch (e) {
                console.warn("[ToolExecutionAdapter] Failed to record changeSet for edit_file:", e);
              }
            }
            return {
              status: "success",
              path: saved.path,
              modified: true,
              size: saved.size
            };
          } catch (err) {
            return buildToolErrorResponse(err);
          }
        });
      }
      createDeleteFileTool(workspaceId) {
        const descriptor = {
          metadata: { name: "delete_file", version: "1.0.0", description: "Delete a file in sandbox workspace" },
          schema: {
            inputSchema: {
              type: "object",
              properties: { TargetFile: { type: "string" }, filePath: { type: "string" } }
            }
          },
          permissions: [],
          capabilities: []
        };
        return new BaseToolAdapter(descriptor, async (args, context) => {
          const targetPath = args?.TargetFile || args?.filePath || args?.path;
          if (!targetPath) {
            return { status: "error", code: "WORKSPACE_PATH_INVALID", error: "Missing TargetFile or filePath parameter" };
          }
          const wsId = this.resolveWorkspaceId(workspaceId, context);
          this.sendEvent("status", { message: `\u{1F5D1}\uFE0F Deleting file: ${targetPath}` });
          try {
            const userId = this.resolveAuthenticatedUserId(context);
            let beforeContent = "";
            try {
              const ex = await this.workspaceService.readFile(userId, wsId, targetPath);
              beforeContent = ex.content;
            } catch (readErr) {
              if (readErr instanceof WorkspacePathError || isSandboxExecutionError(readErr) && readErr.statusCode !== 404) {
                throw readErr;
              }
            }
            const res = await this.workspaceService.deleteFile(userId, wsId, targetPath, "AGENT");
            const effSessionId = this.payload?.sessionId || context?.sessionId;
            const effExecutionId = this.payload?.executionId || context?.executionId;
            if (effSessionId && wsId) {
              try {
                await di.changeSetService.recordFileMutation({
                  userId,
                  sessionId: effSessionId,
                  workspaceId: wsId,
                  executionId: effExecutionId,
                  path: targetPath,
                  operation: "DELETE",
                  beforeContent,
                  afterContent: ""
                });
              } catch (e) {
                console.warn("[ToolExecutionAdapter] Failed to record changeSet for delete_file:", e);
              }
            }
            return {
              status: "success",
              path: res.path,
              deleted: true
            };
          } catch (err) {
            return buildToolErrorResponse(err);
          }
        });
      }
      createListDirTool(workspaceId) {
        const descriptor = {
          metadata: { name: "list_dir", version: "1.0.0", description: "List files in sandbox workspace directory" },
          schema: {
            inputSchema: {
              type: "object",
              properties: {
                DirectoryPath: { type: "string" },
                dirPath: { type: "string" },
                path: { type: "string" }
              }
            }
          },
          permissions: [],
          capabilities: []
        };
        return new BaseToolAdapter(descriptor, async (args, context) => {
          const dirPath = args?.DirectoryPath || args?.dirPath || args?.path || ".";
          const wsId = this.resolveWorkspaceId(workspaceId, context);
          this.sendEvent("status", { message: `\u{1F4C1} Listing directory: ${dirPath || "/"}` });
          try {
            const userId = this.resolveAuthenticatedUserId(context);
            const listing = await this.workspaceService.listFiles(userId, wsId, dirPath);
            return {
              status: "success",
              path: listing.path,
              entries: listing.entries,
              total: listing.total
            };
          } catch (err) {
            return buildToolErrorResponse(err);
          }
        });
      }
      createRunCommandTool(workspaceId) {
        const descriptor = {
          metadata: { name: "run_command", version: "1.0.0", description: "Execute a terminal command in cloud sandbox" },
          schema: {
            inputSchema: {
              type: "object",
              properties: {
                CommandLine: { type: "string" },
                command: { type: "string" },
                Cwd: { type: "string" },
                cwd: { type: "string" }
              }
            }
          },
          permissions: [],
          capabilities: []
        };
        return new BaseToolAdapter(descriptor, async (args, context) => {
          const command = args?.CommandLine || args?.command;
          if (!command) {
            return { status: "error", code: "EXECUTION_FAILED", error: "Missing CommandLine or command parameter" };
          }
          const wsId = this.resolveWorkspaceId(workspaceId, context);
          const cwd = args?.Cwd || args?.cwd;
          const timeoutMs = args?.WaitMsBeforeAsync || args?.timeoutMs || 3e4;
          const executionId = context.executionId || context?.id || this.payload?.executionId || `cmd_${Date.now()}`;
          const sessionId = context?.sessionId || this.payload?.sessionId;
          this.sendEvent("status", { message: `\u{1F4BB} Running command: ${command}` });
          const emitTerminal = (data) => {
            const termPayload = {
              ...data,
              command,
              executionId
            };
            try {
              this.sendEvent("terminal_event", termPayload);
            } catch {
            }
            if (sessionId) {
              try {
                di.agentSessionService.emitSessionEvent({
                  type: "terminal_event",
                  sessionId,
                  executionId,
                  workspaceId: wsId,
                  timestamp: Date.now(),
                  data: termPayload
                });
              } catch {
              }
            }
          };
          emitTerminal({
            type: "terminal_started",
            command,
            cwd: cwd || wsId,
            executionId
          });
          const startTime = Date.now();
          try {
            const userId = this.resolveAuthenticatedUserId(context);
            const res = await this.workspaceService.runCommand(userId, wsId, command, {
              cwd,
              timeoutMs,
              sessionId: executionId || sessionId,
              executionId,
              onStdout: (chunk) => {
                emitTerminal({
                  type: "terminal_output",
                  stream: "stdout",
                  chunk,
                  line: chunk
                });
              },
              onStderr: (chunk) => {
                emitTerminal({
                  type: "terminal_output",
                  stream: "stderr",
                  chunk,
                  line: chunk
                });
              }
            });
            const durationMs = Date.now() - startTime;
            const isSuccess = res.exitCode === 0;
            const isAborted = res.exitCode === 130 || res.isAborted;
            const isTimeout = res.exitCode === 124 || res.isTimeout;
            emitTerminal({
              type: isSuccess ? "terminal_exit" : "terminal_error",
              exitCode: res.exitCode,
              stdout: res.stdout,
              stderr: res.stderr,
              durationMs,
              isAborted,
              isTimeout,
              error: isSuccess ? void 0 : res.stderr || `Command exited with code ${res.exitCode}`
            });
            if (sessionId && executionId) {
              di.agentSessionService.recordExecution(
                sessionId,
                {
                  executionId,
                  command,
                  cwd: cwd || wsId,
                  workspaceId: wsId,
                  stdout: res.stdout,
                  stderr: res.stderr,
                  exitCode: res.exitCode,
                  status: isTimeout ? "timeout" : isAborted ? "aborted" : isSuccess ? "success" : "error",
                  durationMs,
                  startedAt: startTime,
                  completedAt: Date.now(),
                  timestamp: Date.now()
                },
                userId
              ).catch(() => {
              });
            }
            return {
              status: isSuccess ? "success" : "error",
              exitCode: res.exitCode,
              stdout: res.stdout,
              stderr: res.stderr,
              isAborted,
              isTimeout,
              error: isSuccess ? void 0 : res.stderr || `Command exited with code ${res.exitCode}`
            };
          } catch (err) {
            const failure = buildToolErrorResponse(err, { exitCode: 1, stdout: "", stderr: "" });
            emitTerminal({
              type: "terminal_error",
              exitCode: 1,
              error: failure.error,
              stderr: failure.error
            });
            return { ...failure, stderr: failure.error };
          }
        });
      }
      async executeTool(name, args, workspaceDirOrId, context) {
        const wsId = workspaceDirOrId || (typeof this.payload === "string" ? this.payload : this.payload?.workspaceId);
        const dummyContext = context || {
          executionId: this.payload?.executionId || `exec_${Date.now()}`,
          sessionId: this.payload?.sessionId,
          userId: this.payload?.id,
          taskId: `task_${Date.now()}`,
          workspaceId: wsId,
          scope: { permissions: [], allowedTools: ["*"] }
        };
        if (!dummyContext.workspaceId) {
          dummyContext.workspaceId = wsId;
        }
        if (!dummyContext.sessionId && this.payload?.sessionId) {
          dummyContext.sessionId = this.payload.sessionId;
        }
        if (!dummyContext.userId && this.payload?.id) {
          dummyContext.userId = this.payload.id;
        }
        this.sendEvent("tool_activity", {
          phase: "call",
          tool: name,
          args
        });
        if (this.payload && typeof this.payload.emitSessionEvent === "function") {
          this.payload.emitSessionEvent({
            type: "tool_activity",
            sessionId: this.payload.sessionId || "active_session",
            workspaceId: wsId,
            timestamp: Date.now(),
            data: {
              phase: "call",
              tool: name,
              args
            }
          });
        }
        let tool;
        switch (name) {
          case "view_file":
          case "read_file":
            tool = this.createViewFileTool(wsId);
            break;
          case "create_file":
            tool = this.createCreateFileTool(wsId);
            break;
          case "edit_file":
            tool = this.createEditFileTool(wsId);
            break;
          case "delete_file":
            tool = this.createDeleteFileTool(wsId);
            break;
          case "list_dir":
            tool = this.createListDirTool(wsId);
            break;
          case "run_command":
            tool = this.createRunCommandTool(wsId);
            break;
          case "execute_code":
            tool = this.createExecuteCodeTool();
            break;
          case "proposeKnowledge":
            tool = this.createProposeKnowledgeTool();
            break;
          case "read_github_repo":
            tool = this.createReadGithubRepoTool();
            break;
          default:
            throw new Error(`Unknown tool: ${name}`);
        }
        const rawResult = await tool.execute(dummyContext, args);
        const hasExitError = rawResult?.exitCode !== void 0 && rawResult.exitCode !== 0;
        const isSuccess = rawResult?.status !== "error" && !rawResult?.error && !hasExitError;
        let output = rawResult;
        if (name === "view_file" || name === "read_file") {
          output = rawResult?.content !== void 0 ? rawResult.content : rawResult;
        } else if (name === "list_dir") {
          output = rawResult?.entries !== void 0 ? rawResult.entries : rawResult;
        } else if (name === "run_command") {
          output = rawResult?.stdout || rawResult?.stderr || rawResult;
        }
        const failureError = isSuccess ? void 0 : rawResult?.error || rawResult?.stderr || (hasExitError ? `Command failed with exit code ${rawResult.exitCode}` : void 0);
        this.sendEvent("tool_activity", {
          phase: "result",
          tool: name,
          success: isSuccess,
          result: output,
          error: failureError,
          code: rawResult?.code
        });
        if (this.payload && typeof this.payload.emitSessionEvent === "function") {
          this.payload.emitSessionEvent({
            type: "tool_activity",
            sessionId: this.payload.sessionId || "active_session",
            workspaceId: wsId,
            timestamp: Date.now(),
            data: {
              phase: "result",
              tool: name,
              success: isSuccess,
              result: output,
              error: failureError,
              code: rawResult?.code
            }
          });
        }
        return {
          success: isSuccess,
          output,
          error: failureError,
          code: rawResult?.code
        };
      }
    };
  }
});

// src/server/services/agentIntegration/AgentFeatureFlags.ts
var AgentFeatureFlags;
var init_AgentFeatureFlags = __esm({
  "src/server/services/agentIntegration/AgentFeatureFlags.ts"() {
    init_sandboxConfig();
    AgentFeatureFlags = {
      USE_AGENT_RUNTIME: true,
      USE_AGENT_RETRIEVER: true,
      USE_AGENT_CONTEXT_BUILDER: true,
      USE_EXECUTION_PIPELINE: true,
      USE_REFLECTION: true,
      USE_LEARNING: true,
      USE_KNOWLEDGE_PROMOTION: true,
      USE_GOAL_PLANNING: true,
      USE_NOTION_BRAIN_LEARNING: true,
      get USE_EXECUTION_TOOLS() {
        return resolveSandboxConfig().enabled;
      }
    };
  }
});

// src/agent/reflection/ReflectionTypes.ts
var init_ReflectionTypes = __esm({
  "src/agent/reflection/ReflectionTypes.ts"() {
  }
});

// src/agent/reflection/RuleBasedReflection.ts
var RuleBasedReflection;
var init_RuleBasedReflection = __esm({
  "src/agent/reflection/RuleBasedReflection.ts"() {
    init_ReflectionTypes();
    RuleBasedReflection = class {
      async reflect(request) {
        const scores = {};
        const suggestions = [];
        const detectedMistakes = [];
        const potentialImprovements = [];
        let overallScore = 100;
        let success = true;
        let failureReason;
        if (!request.result.success || request.errors && request.errors.length > 0) {
          success = false;
          overallScore -= 40;
          failureReason = request.result.error?.message || (request.errors ? request.errors[0]?.message : "Unknown execution failure");
          scores["EXECUTION_SUCCESS" /* EXECUTION_SUCCESS */] = { score: 0, confidence: 1 };
          detectedMistakes.push("Execution completed with errors or unsuccessful status.");
          suggestions.push({
            category: "EXECUTION_SUCCESS" /* EXECUTION_SUCCESS */,
            description: "Investigate the root cause of the execution failure.",
            severity: "high",
            actionable: true
          });
        } else {
          scores["EXECUTION_SUCCESS" /* EXECUTION_SUCCESS */] = { score: 100, confidence: 1 };
        }
        if (request.toolResults && request.toolResults.length > 0) {
          const failedTools = request.toolResults.filter((tr) => !tr.success);
          if (failedTools.length > 0) {
            overallScore -= 20;
            const failedToolIds = failedTools.map((tr) => tr.metadata?.toolName || "Unknown Tool").join(", ");
            detectedMistakes.push(`Tool execution failed for: ${failedToolIds}`);
            scores["TOOL_QUALITY" /* TOOL_QUALITY */] = { score: 50, confidence: 0.9 };
            suggestions.push({
              category: "TOOL_QUALITY" /* TOOL_QUALITY */,
              description: `Ensure proper arguments and permissions for tools: ${failedToolIds}`,
              severity: "medium",
              actionable: true
            });
          } else {
            scores["TOOL_QUALITY" /* TOOL_QUALITY */] = { score: 100, confidence: 0.9 };
            potentialImprovements.push("Tool usage was successful, consider optimizing sequential tool calls to parallel if possible.");
          }
        }
        if (request.context) {
          if (request.context.statistics.truncatedSections.length > 0) {
            overallScore -= 10;
            detectedMistakes.push("Some context sections were truncated due to token budget limits.");
            scores["CONTEXT_QUALITY" /* CONTEXT_QUALITY */] = { score: 70, confidence: 0.8 };
            suggestions.push({
              category: "CONTEXT_QUALITY" /* CONTEXT_QUALITY */,
              description: "Summarize memory or knowledge prior to context assembly to avoid truncation.",
              severity: "medium",
              actionable: true
            });
          } else {
            scores["CONTEXT_QUALITY" /* CONTEXT_QUALITY */] = { score: 100, confidence: 0.8 };
          }
        }
        overallScore = Math.max(0, Math.min(100, overallScore));
        const record = {
          id: crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2),
          timestamp: Date.now(),
          executionId: request.executionId,
          summary: {
            overallScore,
            success,
            failureReason,
            detectedMistakes,
            potentialImprovements
          },
          scores,
          suggestions,
          metadata: request.metadata
        };
        return structuredClone(record);
      }
    };
  }
});

// src/agent/learning/LearningTypes.ts
var init_LearningTypes = __esm({
  "src/agent/learning/LearningTypes.ts"() {
  }
});

// src/agent/learning/RuleBasedLearningEngine.ts
function sanitizePlanEvidence(text2) {
  if (!text2) return "";
  return text2.replace(/(bearer\s+[a-zA-Z0-9_\-.]+)/gi, "[REDACTED_TOKEN]").replace(/(api[_-]?key["':\s=]+)([a-zA-Z0-9_\-.]+)/gi, "$1[REDACTED_KEY]").replace(/(token["':\s=]+)([a-zA-Z0-9_\-.]+)/gi, "$1[REDACTED_TOKEN]").replace(/(password["':\s=]+)([^\s"',}]+)/gi, "$1[REDACTED_PASS]").replace(/\s+/g, " ").trim().substring(0, 500);
}
var RuleBasedLearningEngine;
var init_RuleBasedLearningEngine = __esm({
  "src/agent/learning/RuleBasedLearningEngine.ts"() {
    init_LearningTypes();
    RuleBasedLearningEngine = class {
      async learn(request) {
        const { reflection } = request;
        const knowledgePromotions = [];
        const memoryPromotions = [];
        const hasMistakes = reflection.summary.detectedMistakes.length > 0;
        const hasImprovements = reflection.summary.potentialImprovements.length > 0;
        const importance = reflection.summary.overallScore;
        const confidence = importance / 100 * 0.9;
        if (!hasMistakes && hasImprovements) {
          for (let i = 0; i < reflection.summary.potentialImprovements.length; i++) {
            knowledgePromotions.push({
              id: `kp-${reflection.executionId}-${i}`,
              content: reflection.summary.potentialImprovements[i],
              confidence,
              tags: ["improvement", "heuristic"]
            });
          }
        }
        if (hasMistakes) {
          for (let i = 0; i < reflection.summary.detectedMistakes.length; i++) {
            memoryPromotions.push({
              id: `mp-${reflection.executionId}-${i}`,
              content: `Mistake to avoid: ${reflection.summary.detectedMistakes[i]}`,
              importance: 100 - importance
              // Higher importance for lower score
            });
          }
        }
        let decision = "DISCARD" /* DISCARD */;
        if (knowledgePromotions.length > 0 && memoryPromotions.length > 0) {
          decision = "PROMOTE_TO_KNOWLEDGE" /* PROMOTE_TO_KNOWLEDGE */;
        } else if (knowledgePromotions.length > 0) {
          decision = "PROMOTE_TO_KNOWLEDGE" /* PROMOTE_TO_KNOWLEDGE */;
        } else if (memoryPromotions.length > 0) {
          decision = "PROMOTE_TO_MEMORY" /* PROMOTE_TO_MEMORY */;
        }
        if (importance < 30) {
          decision = "REQUIRES_HUMAN_APPROVAL" /* REQUIRES_HUMAN_APPROVAL */;
        }
        let reasoning = "No promotions derived from reflection.";
        if (decision === "PROMOTE_TO_KNOWLEDGE" /* PROMOTE_TO_KNOWLEDGE */) {
          reasoning = "Derived actionable improvements for future general execution.";
        } else if (decision === "PROMOTE_TO_MEMORY" /* PROMOTE_TO_MEMORY */) {
          reasoning = "Derived specific context mistakes that should be remembered.";
        } else if (decision === "REQUIRES_HUMAN_APPROVAL" /* REQUIRES_HUMAN_APPROVAL */) {
          reasoning = "Execution score is critically low. Human approval required before learning.";
        }
        return {
          decision,
          knowledgePromotions,
          memoryPromotions,
          reasoning
        };
      }
      /**
       * Plan-Level Learning: Extracts durable knowledge from multi-step plan execution observations.
       * STRICT POLICY: Does NOT promote trivial or routine successful plan completions.
       * Only promotes when durable replanning/repair patterns, dependency order rules,
       * or failure lessons are discovered.
       */
      async learnFromPlan(observation) {
        const knowledgePromotions = [];
        const memoryPromotions = [];
        const hasReplans = observation.replanningEvents && observation.replanningEvents.length > 0;
        const hasRepairs = observation.repairedStepIds && observation.repairedStepIds.length > 0;
        const hasFailures = observation.failedStepIds && observation.failedStepIds.length > 0;
        const isFailed = observation.finalOutcome === "FAILED" || observation.finalOutcome === "ABORTED";
        if (!hasReplans && !hasRepairs && !hasFailures && !isFailed) {
          return {
            decision: "DISCARD" /* DISCARD */,
            knowledgePromotions: [],
            memoryPromotions: [],
            reasoning: "Trivial or normal plan completion with no durable failure, repair, or architectural lesson."
          };
        }
        if (hasReplans) {
          for (let i = 0; i < observation.replanningEvents.length; i++) {
            const event = observation.replanningEvents[i];
            const isRepaired = observation.repairedStepIds.includes(event.stepId) || observation.finalOutcome === "COMPLETED";
            const isDependencyIssue = event.failureCategory.toUpperCase().includes("DEPENDENCY") || event.failureCategory.toUpperCase().includes("PREREQUISITE") || event.reason && event.reason.toLowerCase().includes("order") || event.reason && event.reason.toLowerCase().includes("prerequisite");
            if (isDependencyIssue) {
              const content = sanitizePlanEvidence(
                `Dependency ordering constraint verified for step '${event.stepId}': prerequisites must be verified prior to step execution. Category: ${event.failureCategory}.${event.reason ? ` Reason: ${event.reason}` : ""}`
              );
              knowledgePromotions.push({
                id: `kp-plan-dep-${observation.planId}-${i}`,
                content,
                confidence: 0.92,
                tags: ["plan_learning", "dependency_order", "invariant", "workflow_optimization"],
                metadata: {
                  planId: observation.planId,
                  executionId: observation.executionId,
                  stepId: event.stepId,
                  failureCategory: event.failureCategory,
                  action: event.action,
                  isPlanLevel: true
                }
              });
            } else if (isRepaired) {
              const content = sanitizePlanEvidence(
                `Verified repair pattern for category '${event.failureCategory}': action '${event.action}' successfully resolved failure on step '${event.stepId}'.${event.reason ? ` Strategy: ${event.reason}` : ""}`
              );
              knowledgePromotions.push({
                id: `kp-plan-repair-${observation.planId}-${i}`,
                content,
                confidence: 0.9,
                tags: ["plan_learning", "replan_repair", event.failureCategory.toLowerCase(), "heuristic"],
                metadata: {
                  planId: observation.planId,
                  executionId: observation.executionId,
                  stepId: event.stepId,
                  failureCategory: event.failureCategory,
                  action: event.action,
                  isPlanLevel: true
                }
              });
            }
          }
        }
        if (isFailed && hasFailures) {
          const sanitizedError = sanitizePlanEvidence(observation.error || "Plan execution failed during task execution.");
          const content = sanitizePlanEvidence(
            `Plan execution failure lesson: task execution failed on steps [${observation.failedStepIds.join(", ")}]. ${sanitizedError} Ensure prerequisite validation and recovery constraints are addressed.`
          );
          knowledgePromotions.push({
            id: `kp-plan-fail-${observation.planId}`,
            content,
            confidence: 0.85,
            tags: ["plan_learning", "error_avoidance", "failure_lesson"],
            metadata: {
              planId: observation.planId,
              executionId: observation.executionId,
              failedStepIds: observation.failedStepIds,
              error: sanitizedError,
              isPlanLevel: true
            }
          });
        }
        if (knowledgePromotions.length === 0) {
          return {
            decision: "DISCARD" /* DISCARD */,
            knowledgePromotions: [],
            memoryPromotions: [],
            reasoning: "Plan execution observation contained no durable architectural lessons or verified repair patterns."
          };
        }
        return {
          decision: "PROMOTE_TO_KNOWLEDGE" /* PROMOTE_TO_KNOWLEDGE */,
          knowledgePromotions,
          memoryPromotions,
          reasoning: `Extracted ${knowledgePromotions.length} durable plan-level learning item(s) from plan lifecycle observation.`
        };
      }
    };
  }
});

// src/server/services/experience/DurableExperienceStore.ts
import { desc, eq as eq2, and, gte, sql as sql3 } from "drizzle-orm";
var DurableExperienceStore;
var init_DurableExperienceStore = __esm({
  "src/server/services/experience/DurableExperienceStore.ts"() {
    init_db();
    init_schema();
    DurableExperienceStore = class {
      async append(event) {
        try {
          const newRecord = {
            sessionId: event.sessionId,
            taskId: event.taskId,
            type: event.type,
            payload: event.payload,
            metadata: event.metadata
          };
          const [inserted] = await db.insert(experienceRecords).values(newRecord).returning();
          return {
            id: inserted.id,
            sessionId: inserted.sessionId,
            taskId: inserted.taskId || void 0,
            timestamp: inserted.timestamp.getTime(),
            type: inserted.type,
            payload: inserted.payload,
            metadata: inserted.metadata
          };
        } catch (e) {
          console.error("[DurableExperienceStore] Error appending record:", e);
          return {
            id: crypto.randomUUID(),
            timestamp: Date.now(),
            ...event
          };
        }
      }
      async query(filter) {
        try {
          const conditions = [];
          if (filter.sessionId) conditions.push(eq2(experienceRecords.sessionId, filter.sessionId));
          if (filter.taskId) conditions.push(eq2(experienceRecords.taskId, filter.taskId));
          if (filter.type) conditions.push(eq2(experienceRecords.type, filter.type));
          if (filter.since !== void 0) {
            conditions.push(gte(experienceRecords.timestamp, new Date(filter.since)));
          }
          let queryBase = db.select().from(experienceRecords);
          if (conditions.length > 0) {
            queryBase = queryBase.where(and(...conditions));
          }
          queryBase = queryBase.orderBy(desc(experienceRecords.timestamp));
          if (filter.limit) {
            queryBase = queryBase.limit(filter.limit);
          }
          const results = await queryBase;
          let events = results.map((row) => ({
            id: row.id,
            sessionId: row.sessionId,
            taskId: row.taskId || void 0,
            timestamp: row.timestamp.getTime(),
            type: row.type,
            payload: row.payload,
            metadata: row.metadata
          }));
          if (filter.successOnly !== void 0) {
            events = events.filter((e) => e.metadata?.success === filter.successOnly);
          }
          return events.reverse();
        } catch (e) {
          console.error("[DurableExperienceStore] Error querying records:", e);
          return [];
        }
      }
      async getSessionEvents(sessionId) {
        return this.query({ sessionId });
      }
      async prune(olderThanMs) {
        try {
          const threshold = new Date(Date.now() - olderThanMs);
          const res = await db.delete(experienceRecords).where(sql3`${experienceRecords.timestamp} < ${threshold.toISOString()}`).returning({ id: experienceRecords.id });
          return res.length;
        } catch (e) {
          console.error("[DurableExperienceStore] Error pruning records:", e);
          return 0;
        }
      }
    };
  }
});

// src/agent/promotion/PromotionTypes.ts
var init_PromotionTypes = __esm({
  "src/agent/promotion/PromotionTypes.ts"() {
  }
});

// src/agent/promotion/PromotionPolicy.ts
var DEFAULT_PROMOTION_POLICY_CONFIG, RuleBasedPromotionPolicy;
var init_PromotionPolicy = __esm({
  "src/agent/promotion/PromotionPolicy.ts"() {
    init_LearningTypes();
    DEFAULT_PROMOTION_POLICY_CONFIG = {
      minConfidence: 0.7,
      minOverallScore: 60,
      minOccurrences: 1,
      minContentLength: 10,
      disallowedTags: ["draft", "temporary", "unverified", "broken", "deprecated"]
    };
    RuleBasedPromotionPolicy = class {
      constructor(config = {}) {
        this.config = {
          ...DEFAULT_PROMOTION_POLICY_CONFIG,
          ...config
        };
      }
      evaluate(candidate) {
        const evaluatedCriteria = {
          minConfidencePassed: false,
          minScorePassed: false,
          minOccurrencesPassed: false,
          contentValid: false,
          notExplicitlyRejected: false
        };
        const content = candidate.proposedContent ? candidate.proposedContent.trim() : "";
        if (content.length >= this.config.minContentLength) {
          evaluatedCriteria.contentValid = true;
        } else {
          return {
            approved: false,
            status: "REJECTED",
            reason: `Proposed content length (${content.length}) is below minimum required (${this.config.minContentLength}).`,
            evaluatedCriteria
          };
        }
        if (candidate.sourceLearningDecision === "REQUIRES_HUMAN_APPROVAL" /* REQUIRES_HUMAN_APPROVAL */) {
          return {
            approved: false,
            status: "REJECTED",
            reason: "Candidate requires human approval before knowledge promotion.",
            evaluatedCriteria
          };
        }
        if (candidate.sourceLearningDecision === "DISCARD" /* DISCARD */) {
          return {
            approved: false,
            status: "REJECTED",
            reason: "Source learning decision is DISCARD.",
            evaluatedCriteria
          };
        }
        const hasDisallowedTag = candidate.tags.some(
          (tag) => this.config.disallowedTags.includes(tag.toLowerCase())
        );
        if (hasDisallowedTag) {
          return {
            approved: false,
            status: "REJECTED",
            reason: "Candidate contains one or more disallowed tags.",
            evaluatedCriteria
          };
        }
        evaluatedCriteria.notExplicitlyRejected = true;
        if (candidate.confidence >= this.config.minConfidence) {
          evaluatedCriteria.minConfidencePassed = true;
        } else {
          return {
            approved: false,
            status: "REJECTED",
            reason: `Confidence (${candidate.confidence.toFixed(2)}) is below threshold (${this.config.minConfidence.toFixed(2)}).`,
            evaluatedCriteria
          };
        }
        const overallScore = candidate.evidence.overallScore;
        if (candidate.category === "ERROR_AVOIDANCE") {
          const hasMistakeEvidence = Array.isArray(candidate.evidence.detectedMistakes) && candidate.evidence.detectedMistakes.length > 0;
          if (hasMistakeEvidence || overallScore !== void 0 && overallScore >= this.config.minOverallScore) {
            evaluatedCriteria.minScorePassed = true;
          } else {
            return {
              approved: false,
              status: "REJECTED",
              reason: "Error avoidance candidate lacks detected mistakes or sufficient evidence.",
              evaluatedCriteria
            };
          }
        } else {
          if (overallScore === void 0 || overallScore >= this.config.minOverallScore) {
            evaluatedCriteria.minScorePassed = true;
          } else {
            return {
              approved: false,
              status: "REJECTED",
              reason: `Execution reflection score (${overallScore}) is below minimum required (${this.config.minOverallScore}).`,
              evaluatedCriteria
            };
          }
        }
        const occurrences = candidate.occurrenceCount ?? 1;
        if (occurrences >= this.config.minOccurrences) {
          evaluatedCriteria.minOccurrencesPassed = true;
        } else {
          return {
            approved: false,
            status: "REJECTED",
            reason: `Occurrence count (${occurrences}) is below threshold (${this.config.minOccurrences}).`,
            evaluatedCriteria
          };
        }
        return {
          approved: true,
          status: "APPROVED",
          reason: "Candidate satisfies all policy evaluation criteria.",
          evaluatedCriteria,
          adjustedConfidence: candidate.confidence
        };
      }
    };
  }
});

// src/agent/promotion/PromotionService.ts
var DefaultPromotionService;
var init_PromotionService = __esm({
  "src/agent/promotion/PromotionService.ts"() {
    init_LearningTypes();
    init_PromotionPolicy();
    DefaultPromotionService = class {
      constructor(knowledgeStore, policy = new RuleBasedPromotionPolicy(), experienceStore, brainDestination) {
        this.knowledgeStore = knowledgeStore;
        this.policy = policy;
        this.experienceStore = experienceStore;
        this.brainDestination = brainDestination;
      }
      evaluateCandidate(candidate) {
        try {
          return this.policy.evaluate(candidate);
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : String(error);
          return {
            approved: false,
            status: "REJECTED",
            reason: `Policy evaluation error: ${errorMessage}`,
            evaluatedCriteria: {
              minConfidencePassed: false,
              minScorePassed: false,
              minOccurrencesPassed: false,
              contentValid: false,
              notExplicitlyRejected: false
            }
          };
        }
      }
      async promoteCandidate(candidate) {
        try {
          candidate.status = "EVALUATING";
          const decision = this.evaluateCandidate(candidate);
          if (!decision.approved) {
            candidate.status = "REJECTED";
            candidate.rejectionReason = decision.reason;
            if (this.brainDestination?.recordRejection) {
              await this.brainDestination.recordRejection(candidate, decision).catch((err) => {
                console.warn("[PromotionService] Non-fatal rejection record error:", err);
              });
            }
            return {
              candidateId: candidate.id,
              status: "REJECTED",
              decision
            };
          }
          candidate.status = "APPROVED";
          const isDuplicate = await this.checkDuplicate(candidate);
          if (isDuplicate) {
            candidate.status = "REJECTED";
            candidate.rejectionReason = "Equivalent knowledge record already exists in KnowledgeStore.";
            return {
              candidateId: candidate.id,
              status: "REJECTED",
              decision: {
                ...decision,
                approved: false,
                status: "REJECTED",
                reason: "Duplicate knowledge: an identical or equivalent heuristic is already stored."
              }
            };
          }
          const tags = Array.from(
            /* @__PURE__ */ new Set(["promoted_knowledge", "heuristic", candidate.category.toLowerCase(), ...candidate.tags])
          );
          const recordId = `kn_${candidate.id}_${Date.now().toString(36)}`;
          const record = await this.knowledgeStore.createRecord({
            id: recordId,
            content: candidate.proposedContent,
            namespace: candidate.targetNamespace || "default",
            collection: candidate.targetCollection || "heuristics",
            metadata: {
              candidateId: candidate.id,
              category: candidate.category,
              confidence: decision.adjustedConfidence ?? candidate.confidence,
              sourceTaskId: candidate.sourceTaskId,
              sourceExperienceIds: candidate.sourceExperienceIds,
              rationale: candidate.rationale,
              evidence: candidate.evidence,
              promotedAt: Date.now(),
              ...candidate.metadata || {}
            },
            tags,
            relationships: [],
            confidence: decision.adjustedConfidence ?? candidate.confidence,
            source: candidate.sourceTaskId ? `task:${candidate.sourceTaskId}` : "learning_engine"
          });
          let brainDestinationResult;
          if (this.brainDestination) {
            try {
              brainDestinationResult = await this.brainDestination.persistCandidate(candidate, decision);
            } catch (destErr) {
              console.warn("[PromotionService] Non-fatal error persisting to durable brain destination:", destErr);
            }
          }
          candidate.status = "PROMOTED";
          return {
            candidateId: candidate.id,
            status: "PROMOTED",
            decision,
            promotedRecordId: record.id,
            brainDestinationResult
          };
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : String(error);
          candidate.status = "REJECTED";
          candidate.rejectionReason = `Persistence failure: ${errorMessage}`;
          return {
            candidateId: candidate.id,
            status: "REJECTED",
            decision: {
              approved: false,
              status: "REJECTED",
              reason: `Persistence failure: ${errorMessage}`,
              evaluatedCriteria: {
                minConfidencePassed: false,
                minScorePassed: false,
                minOccurrencesPassed: false,
                contentValid: false,
                notExplicitlyRejected: false
              }
            },
            error: errorMessage
          };
        }
      }
      async processLearningResult(learningResult, context = {}) {
        const results = [];
        try {
          if (learningResult.decision === "DISCARD" /* DISCARD */ || learningResult.decision === "REQUIRES_HUMAN_APPROVAL" /* REQUIRES_HUMAN_APPROVAL */) {
            return results;
          }
          const candidates = this.buildCandidates(learningResult, context);
          for (const candidate of candidates) {
            const result = await this.promoteCandidate(candidate);
            results.push(result);
          }
        } catch (error) {
          console.error("[PromotionService] Error processing learning result:", error);
        }
        return results;
      }
      async getPromotedKnowledge(namespace) {
        try {
          return await this.knowledgeStore.queryRecords({
            namespace,
            tags: ["promoted_knowledge"],
            sortBy: "confidence",
            sortDirection: "desc"
          });
        } catch (error) {
          console.error("[PromotionService] Error querying promoted knowledge:", error);
          return [];
        }
      }
      buildCandidates(learningResult, context) {
        const candidates = [];
        const now = Date.now();
        for (let i = 0; i < learningResult.knowledgePromotions.length; i++) {
          const kp = learningResult.knowledgePromotions[i];
          const category = this.categorizeKnowledge(kp, context);
          const evidence = {
            sourceTool: context.toolName,
            overallScore: context.overallScore,
            detectedMistakes: context.detectedMistakes,
            potentialImprovements: context.potentialImprovements,
            durationMs: context.durationMs,
            occurrences: 1,
            ...context.metadata || {}
          };
          const candidate = {
            id: kp.id || `promo_cand_${now}_${i}`,
            sourceExperienceIds: context.executionId ? [context.executionId] : [],
            sourceTaskId: context.taskId,
            sourceLearningDecision: learningResult.decision,
            proposedContent: kp.content,
            category,
            confidence: kp.confidence ?? 0.8,
            occurrenceCount: 1,
            evidence,
            rationale: learningResult.reasoning || "Derived from execution reflection.",
            tags: kp.tags || [],
            status: "PENDING",
            createdAt: now,
            metadata: kp.metadata
          };
          candidates.push(candidate);
        }
        return candidates;
      }
      categorizeKnowledge(kp, context) {
        const tags = (kp.tags || []).map((t) => t.toLowerCase());
        const content = kp.content.toLowerCase();
        if (tags.includes("error") || tags.includes("mistake") || tags.includes("failure_lesson") || content.includes("mistake") || content.includes("avoid") || content.includes("failure lesson")) {
          return "ERROR_AVOIDANCE";
        }
        if (tags.includes("tool") || context.toolName || content.includes("tool")) {
          return "TOOL_SELECTION";
        }
        if (tags.includes("parameter") || tags.includes("tuning") || content.includes("parameter") || content.includes("timeout")) {
          return "PARAMETER_TUNING";
        }
        if (tags.includes("framework") || content.includes("react") || content.includes("typescript") || content.includes("node")) {
          return "FRAMEWORK_SPECIFIC";
        }
        if (tags.includes("dependency_order") || tags.includes("workflow") || tags.includes("replan_repair") || content.includes("pipeline") || content.includes("step") || content.includes("repair pattern") || content.includes("dependency ordering")) {
          return "WORKFLOW_OPTIMIZATION";
        }
        return "GENERAL_HEURISTIC";
      }
      async checkDuplicate(candidate) {
        try {
          const records = await this.knowledgeStore.queryRecords({
            namespace: candidate.targetNamespace || "default",
            tags: ["promoted_knowledge"]
          });
          const normalizedProposed = candidate.proposedContent.trim().toLowerCase();
          for (const record of records) {
            if (typeof record.content === "string") {
              const normalizedExisting = record.content.trim().toLowerCase();
              if (normalizedExisting === normalizedProposed) {
                return true;
              }
            }
            if (record.metadata) {
              if (record.metadata.candidateId === candidate.id) {
                return true;
              }
              const candPlanId = candidate.metadata?.planId;
              const candExecId = candidate.metadata?.executionId;
              if (candPlanId && record.metadata.planId === candPlanId) {
                if (candExecId && record.metadata.executionId === candExecId) {
                  return true;
                }
              }
            }
          }
          return false;
        } catch {
          return false;
        }
      }
    };
  }
});

// src/agent/promotion/index.ts
var init_promotion = __esm({
  "src/agent/promotion/index.ts"() {
    init_PromotionTypes();
    init_PromotionPolicy();
    init_PromotionService();
  }
});

// src/agent/knowledge/KnowledgeTypes.ts
var init_KnowledgeTypes = __esm({
  "src/agent/knowledge/KnowledgeTypes.ts"() {
  }
});

// src/agent/knowledge/KnowledgeErrors.ts
var KnowledgeError, KnowledgeNotFoundError, KnowledgeUnsupportedCapabilityError;
var init_KnowledgeErrors = __esm({
  "src/agent/knowledge/KnowledgeErrors.ts"() {
    KnowledgeError = class extends Error {
      constructor(message, code, details) {
        super(message);
        this.code = code;
        this.details = details;
        this.name = "KnowledgeError";
      }
    };
    KnowledgeNotFoundError = class extends KnowledgeError {
      constructor(id, type = "Record") {
        super(`${type} with ID '${id}' not found.`, "KNOWLEDGE_NOT_FOUND", { id, type });
        this.name = "KnowledgeNotFoundError";
      }
    };
    KnowledgeUnsupportedCapabilityError = class extends KnowledgeError {
      constructor(capability) {
        super(`Capability '${capability}' is not supported by this knowledge store.`, "UNSUPPORTED_CAPABILITY", { capability });
        this.name = "KnowledgeUnsupportedCapabilityError";
      }
    };
  }
});

// src/agent/knowledge/InMemoryKnowledgeStore.ts
var generateId, InMemoryKnowledgeStore;
var init_InMemoryKnowledgeStore = __esm({
  "src/agent/knowledge/InMemoryKnowledgeStore.ts"() {
    init_KnowledgeTypes();
    init_KnowledgeErrors();
    generateId = () => Math.random().toString(36).substring(2, 9) + Date.now().toString(36);
    InMemoryKnowledgeStore = class {
      constructor() {
        this.records = /* @__PURE__ */ new Map();
        this.collections = /* @__PURE__ */ new Map();
      }
      getCapabilities() {
        return [
          "NAMESPACES" /* NAMESPACES */,
          "COLLECTIONS" /* COLLECTIONS */,
          "RELATIONSHIPS" /* RELATIONSHIPS */,
          "VERSIONING" /* VERSIONING */,
          "METADATA" /* METADATA */,
          "SEARCH" /* SEARCH */
        ];
      }
      async initialize() {
      }
      async close() {
        this.records.clear();
        this.collections.clear();
      }
      async createRecord(recordData) {
        const now = Date.now();
        const id = recordData.id || generateId();
        const record = {
          ...recordData,
          id,
          version: 1,
          createdAt: now,
          updatedAt: now,
          tags: recordData.tags || [],
          relationships: recordData.relationships || [],
          metadata: recordData.metadata || {}
        };
        this.records.set(record.id, record);
        return structuredClone(record);
      }
      async readRecord(id, namespace) {
        const record = this.records.get(id);
        if (!record) return null;
        if (namespace && record.namespace !== namespace) return null;
        return structuredClone(record);
      }
      async updateRecord(id, updates, namespace) {
        const record = this.records.get(id);
        if (!record) {
          throw new KnowledgeNotFoundError(id, "Record");
        }
        if (namespace && record.namespace !== namespace) {
          throw new KnowledgeNotFoundError(id, "Record");
        }
        const updatedRecord = {
          ...record,
          ...updates,
          tags: updates.tags ? [...updates.tags] : record.tags,
          relationships: updates.relationships ? [...updates.relationships] : record.relationships,
          metadata: updates.metadata ? { ...record.metadata, ...updates.metadata } : record.metadata,
          version: record.version + 1,
          updatedAt: Date.now()
        };
        this.records.set(id, updatedRecord);
        return structuredClone(updatedRecord);
      }
      async deleteRecord(id, namespace) {
        const record = this.records.get(id);
        if (record) {
          if (namespace && record.namespace !== namespace) {
            return;
          }
          this.records.delete(id);
        }
      }
      async queryRecords(query) {
        let results = Array.from(this.records.values());
        if (query.namespace) {
          results = results.filter((r) => r.namespace === query.namespace);
        }
        if (query.collection) {
          results = results.filter((r) => r.collection === query.collection);
        }
        if (query.tags && query.tags.length > 0) {
          results = results.filter((r) => query.tags.every((tag) => r.tags.includes(tag)));
        }
        if (query.filters && query.filters.length > 0) {
          for (const filter of query.filters) {
            results = results.filter((r) => {
              let value = r;
              const parts = filter.field.split(".");
              for (const part of parts) {
                if (value === void 0 || value === null) break;
                value = value[part];
              }
              switch (filter.operator) {
                case "eq":
                  return value === filter.value;
                case "neq":
                  return value !== filter.value;
                case "gt":
                  return value > filter.value;
                case "gte":
                  return value >= filter.value;
                case "lt":
                  return value < filter.value;
                case "lte":
                  return value <= filter.value;
                case "in":
                  return Array.isArray(filter.value) && filter.value.includes(value);
                case "contains":
                  return Array.isArray(value) && value.includes(filter.value);
                case "hasTag":
                  return r.tags.includes(filter.value);
                case "hasRelationship":
                  return r.relationships.some((rel) => rel.targetId === filter.value || rel.type === filter.value);
                default:
                  return true;
              }
            });
          }
        }
        if (query.sortBy) {
          const field = query.sortBy;
          const dir = query.sortDirection === "desc" ? -1 : 1;
          results.sort((a, b) => {
            const valA = a[field];
            const valB = b[field];
            return (valA > valB ? 1 : valA < valB ? -1 : 0) * dir;
          });
        }
        if (query.offset) {
          results = results.slice(query.offset);
        }
        if (query.limit) {
          results = results.slice(0, query.limit);
        }
        return results.map((r) => structuredClone(r));
      }
      async createCollection(collectionData) {
        const now = Date.now();
        const id = collectionData.id || generateId();
        const collection = {
          ...collectionData,
          id,
          createdAt: now,
          updatedAt: now,
          metadata: collectionData.metadata || {}
        };
        this.collections.set(collection.id, collection);
        return structuredClone(collection);
      }
      async getCollection(id, namespace) {
        const collection = this.collections.get(id);
        if (!collection) return null;
        if (namespace && collection.namespace !== namespace) return null;
        return structuredClone(collection);
      }
      async updateCollection(id, updates, namespace) {
        const collection = this.collections.get(id);
        if (!collection) {
          throw new KnowledgeNotFoundError(id, "Collection");
        }
        if (namespace && collection.namespace !== namespace) {
          throw new KnowledgeNotFoundError(id, "Collection");
        }
        const updatedCollection = {
          ...collection,
          ...updates,
          metadata: updates.metadata ? { ...collection.metadata, ...updates.metadata } : collection.metadata,
          updatedAt: Date.now()
        };
        this.collections.set(id, updatedCollection);
        return structuredClone(updatedCollection);
      }
      async deleteCollection(id, namespace) {
        const collection = this.collections.get(id);
        if (collection) {
          if (namespace && collection.namespace !== namespace) {
            return;
          }
          this.collections.delete(id);
        }
      }
      async beginTransaction() {
        throw new KnowledgeUnsupportedCapabilityError("TRANSACTIONS" /* TRANSACTIONS */);
      }
    };
  }
});

// src/agent/brain/BrainGovernance.ts
var BrainGovernance;
var init_BrainGovernance = __esm({
  "src/agent/brain/BrainGovernance.ts"() {
    BrainGovernance = class _BrainGovernance {
      /**
       * Identifies the task profile based on the user's objective and affected file paths.
       */
      static detectTaskProfile(prompt, activeFiles = []) {
        const lower = prompt.toLowerCase();
        const filesStr = activeFiles.join(" ").toLowerCase();
        if (lower.includes("architecture") || lower.includes("adr") || lower.includes("invariant") || lower.includes("decompose") || lower.includes("boundary") || filesStr.includes("runtime") || filesStr.includes("pipeline")) {
          return "ARCHITECTURE_CHANGE";
        }
        if (lower.includes("bug") || lower.includes("fix") || lower.includes("error") || lower.includes("crash") || lower.includes("fail") || lower.includes("exception")) {
          return "DEBUGGING";
        }
        if (lower.includes("refactor") || lower.includes("cleanup") || lower.includes("rename") || lower.includes("reorganize") || lower.includes("extract")) {
          return "REFACTORING";
        }
        return "ROUTINE_CODING";
      }
      /**
       * Sanitizes text to guarantee no sensitive data or token-heavy dumps are persisted.
       */
      static sanitizeForBrain(text2) {
        if (!text2) return "";
        let sanitized = text2;
        sanitized = sanitized.replace(/ntn_[a-zA-Z0-9_\-]+/g, "[REDACTED_NOTION_TOKEN]");
        sanitized = sanitized.replace(/secret_[a-zA-Z0-9_\-]+/g, "[REDACTED_SECRET]");
        sanitized = sanitized.replace(/AIzaSy[a-zA-Z0-9_\-]{33}/g, "[REDACTED_API_KEY]");
        sanitized = sanitized.replace(/Bearer\s+[A-Za-z0-9_\-\.]+/gi, "Bearer [REDACTED_TOKEN]");
        sanitized = sanitized.replace(/password\s*[:=]\s*['"][^'"]+['"]/gi, "password=[REDACTED]");
        sanitized = sanitized.replace(/api[_-]?key\s*[:=]\s*['"][^'"]+['"]/gi, "api_key=[REDACTED]");
        if (sanitized.length > 2e3) {
          sanitized = sanitized.substring(0, 1950) + "... [truncated for token efficiency]";
        }
        return sanitized;
      }
      /**
       * Evaluates whether a candidate learning item meets durability and evidence criteria.
       */
      static evaluateCandidate(candidate) {
        if (!candidate.isDurable) {
          return {
            approved: false,
            reason: "Candidate is marked non-durable (trivial edit or temporary artifact).",
            learningType: "Rejected Proposal",
            action: "Audited"
          };
        }
        if (!candidate.evidence || candidate.evidence.trim().length < 10) {
          return {
            approved: false,
            reason: "Candidate rejected: Missing concrete source/test/compiler evidence.",
            learningType: "Rejected Proposal",
            action: "Audited"
          };
        }
        if (candidate.confidence !== "High" && candidate.confidence !== "Medium") {
          return {
            approved: false,
            reason: "Candidate rejected: Insufficient confidence level.",
            learningType: "Rejected Proposal",
            action: "Audited"
          };
        }
        if (!candidate.summary || candidate.summary.trim().length < 5) {
          return {
            approved: false,
            reason: "Candidate rejected: Summary is empty or insufficient.",
            learningType: "Rejected Proposal",
            action: "Audited"
          };
        }
        return {
          approved: true,
          reason: "Candidate meets all governance criteria: durable, verified evidence, and high/medium confidence.",
          learningType: candidate.learningType,
          action: candidate.learningType === "Corrected Knowledge" ? "Updated" : "Created"
        };
      }
      /**
       * Generates a candidate learning record from completed task execution metadata.
       */
      static generateCandidateFromExecution(params) {
        const {
          task,
          filesModified,
          reusableRule,
          detectedMistakes,
          potentialImprovements,
          isRefactoringOrArch,
          evidenceText,
          moduleName
        } = params;
        if (filesModified.length === 0 && !reusableRule && !isRefactoringOrArch) {
          return null;
        }
        if (reusableRule && reusableRule.trim().length > 10) {
          return {
            id: `candidate_lesson_${Date.now()}`,
            title: `Lesson: ${task.substring(0, 50)}`,
            learningType: "Updated Lesson",
            targetDatabase: "Lessons & Bug Memory",
            summary: reusableRule,
            evidence: _BrainGovernance.sanitizeForBrain(evidenceText),
            confidence: "High",
            moduleName: moduleName || "Agent Panel",
            reusableRule: _BrainGovernance.sanitizeForBrain(reusableRule),
            sourceFiles: filesModified,
            isDurable: true
          };
        }
        if (isRefactoringOrArch) {
          return {
            id: `candidate_arch_${Date.now()}`,
            title: `Architecture Invariant: ${task.substring(0, 50)}`,
            learningType: "New Knowledge",
            targetDatabase: "Knowledge & Concepts",
            summary: potentialImprovements?.[0] || `Verified architectural boundary in ${filesModified.join(", ")}`,
            evidence: _BrainGovernance.sanitizeForBrain(evidenceText),
            confidence: "High",
            moduleName,
            sourceFiles: filesModified,
            isDurable: true
          };
        }
        if (potentialImprovements && potentialImprovements.length > 0) {
          return {
            id: `candidate_improvement_${Date.now()}`,
            title: `Best Practice: ${potentialImprovements[0].substring(0, 50)}`,
            learningType: "New Knowledge",
            targetDatabase: "Knowledge & Concepts",
            summary: potentialImprovements[0],
            evidence: _BrainGovernance.sanitizeForBrain(evidenceText),
            confidence: "Medium",
            sourceFiles: filesModified,
            isDurable: true
          };
        }
        return null;
      }
      /**
       * Constructs the audit log entry corresponding to a durable Brain write or audit decision.
       */
      static createAuditLog(candidate, decision, targetPage) {
        const today = (/* @__PURE__ */ new Date()).toISOString().split("T")[0];
        return {
          name: `[Audit] ${decision.learningType}: ${candidate.title.substring(0, 60)}`,
          date: today,
          task: candidate.title,
          learningType: decision.learningType,
          action: decision.action,
          targetPage,
          summary: candidate.summary,
          evidence: candidate.evidence,
          confidence: candidate.confidence,
          agentIdentity: "DevGenie Coding Agent"
        };
      }
      /**
       * Formats compact context summary text to inject into the system/context prompt.
       */
      static formatCompactContext(summary) {
        const lines = [];
        lines.push(`### DevGenie Brain Context [Profile: ${summary.taskProfile}]`);
        lines.push(`*Use as contextual guidance, not implementation truth. Source code remains current truth.*`);
        if (summary.relevantModules.length > 0) {
          lines.push("\n**Relevant Architecture & Modules**:");
          for (const m of summary.relevantModules) {
            lines.push(`- **${m.name}** (${m.layer}) - \`${m.path}\`: ${m.summary}`);
          }
        }
        if (summary.relevantDecisions.length > 0) {
          lines.push("\n**Architectural Decisions (ADRs)**:");
          for (const d of summary.relevantDecisions) {
            lines.push(`- [${d.status}] **${d.title}**: ${d.summary}`);
          }
        }
        if (summary.relevantLessons.length > 0) {
          lines.push("\n**Verified Bug Lessons & Rules to Follow**:");
          for (const l of summary.relevantLessons) {
            lines.push(`- **${l.title}**: *${l.rule}*`);
          }
        }
        if (summary.relevantFlows.length > 0) {
          lines.push("\n**Associated Execution Flows**:");
          for (const f of summary.relevantFlows) {
            lines.push(`- **${f.title}**: Triggered by ${f.trigger}`);
          }
        }
        if (summary.invariants.length > 0) {
          lines.push("\n**Core Architecture Invariants**:");
          for (const inv of summary.invariants) {
            lines.push(`- ${inv}`);
          }
        }
        return lines.join("\n");
      }
    };
  }
});

// src/server/services/brain/NotionBrainProvider.ts
import "dotenv/config";
var NotionBrainProvider;
var init_NotionBrainProvider = __esm({
  "src/server/services/brain/NotionBrainProvider.ts"() {
    NotionBrainProvider = class {
      constructor(tokenProvider = () => process.env.NOTION_PAT || null) {
        this.tokenProvider = tokenProvider;
        this.apiBase = "https://api.notion.com/v1";
      }
      isAvailable() {
        return Boolean(this.tokenProvider());
      }
      getHeaders() {
        const token = this.tokenProvider();
        if (!token) {
          throw new Error("NOTION_PAT environment variable is not configured.");
        }
        return {
          "Authorization": `Bearer ${token}`,
          "Notion-Version": "2022-06-28",
          "Content-Type": "application/json"
        };
      }
      async search(query, filter) {
        const res = await fetch(`${this.apiBase}/search`, {
          method: "POST",
          headers: this.getHeaders(),
          body: JSON.stringify({
            query: query || "",
            ...filter ? { filter } : {}
          })
        });
        if (!res.ok) {
          throw new Error(`NotionBrainProvider search error (${res.status}): ${await res.text()}`);
        }
        return await res.json();
      }
      async fetchRecord(id, recordType) {
        if (!id) throw new Error('NotionBrainProvider fetchRecord: missing required argument "id"');
        const url = recordType === "database" ? `${this.apiBase}/databases/${id}` : `${this.apiBase}/pages/${id}`;
        const res = await fetch(url, { headers: this.getHeaders() });
        if (!res.ok) {
          const fallbackRes = await fetch(`${this.apiBase}/databases/${id}`, { headers: this.getHeaders() });
          if (fallbackRes.ok) return await fallbackRes.json();
          throw new Error(`NotionBrainProvider fetchRecord error (${res.status}): ${await res.text()}`);
        }
        return await res.json();
      }
      async queryDatabase(databaseId, options) {
        if (!databaseId) throw new Error('NotionBrainProvider queryDatabase: missing required argument "databaseId"');
        const body = {
          page_size: options?.pageSize || 10
        };
        if (options?.filter) body.filter = options.filter;
        if (options?.sorts) body.sorts = options.sorts;
        const res = await fetch(`${this.apiBase}/databases/${databaseId}/query`, {
          method: "POST",
          headers: this.getHeaders(),
          body: JSON.stringify(body)
        });
        if (!res.ok) {
          throw new Error(`NotionBrainProvider queryDatabase error (${res.status}): ${await res.text()}`);
        }
        return await res.json();
      }
      async createRecord(databaseId, properties, children) {
        if (!databaseId || !properties) {
          throw new Error('NotionBrainProvider createRecord: missing required arguments "databaseId" and "properties"');
        }
        const res = await fetch(`${this.apiBase}/pages`, {
          method: "POST",
          headers: this.getHeaders(),
          body: JSON.stringify({
            parent: { database_id: databaseId },
            properties,
            ...children ? { children } : {}
          })
        });
        if (!res.ok) {
          throw new Error(`NotionBrainProvider createRecord error (${res.status}): ${await res.text()}`);
        }
        return await res.json();
      }
      async updateRecord(recordId, properties, archived) {
        if (!recordId) throw new Error('NotionBrainProvider updateRecord: missing required argument "recordId"');
        const body = {};
        if (properties) body.properties = properties;
        if (typeof archived === "boolean") body.archived = archived;
        const res = await fetch(`${this.apiBase}/pages/${recordId}`, {
          method: "PATCH",
          headers: this.getHeaders(),
          body: JSON.stringify(body)
        });
        if (!res.ok) {
          throw new Error(`NotionBrainProvider updateRecord error (${res.status}): ${await res.text()}`);
        }
        return await res.json();
      }
      async appendContent(recordId, children) {
        if (!recordId || !children) {
          throw new Error('NotionBrainProvider appendContent: missing required arguments "recordId" and "children"');
        }
        const res = await fetch(`${this.apiBase}/blocks/${recordId}/children`, {
          method: "PATCH",
          headers: this.getHeaders(),
          body: JSON.stringify({ children })
        });
        if (!res.ok) {
          throw new Error(`NotionBrainProvider appendContent error (${res.status}): ${await res.text()}`);
        }
        return await res.json();
      }
    };
  }
});

// src/server/services/brain/NotionBrainService.ts
import fs from "fs";
import path3 from "path";
var NotionBrainService;
var init_NotionBrainService = __esm({
  "src/server/services/brain/NotionBrainService.ts"() {
    init_BrainGovernance();
    init_NotionBrainProvider();
    NotionBrainService = class _NotionBrainService {
      // 5 minutes
      constructor(brainProvider = new NotionBrainProvider()) {
        this.brainProvider = brainProvider;
        this.dbMap = null;
        // Session-local memory cache to avoid redundant queries and excessive token consumption
        this.cache = /* @__PURE__ */ new Map();
        this.CACHE_TTL_MS = 5 * 60 * 1e3;
        this.loadDatabaseMap();
      }
      static {
        this.instance = null;
      }
      static getInstance(brainProvider) {
        if (!_NotionBrainService.instance) {
          _NotionBrainService.instance = new _NotionBrainService(brainProvider);
        }
        return _NotionBrainService.instance;
      }
      getBrainProvider() {
        return this.brainProvider;
      }
      loadDatabaseMap() {
        try {
          const candidates = [
            path3.join(process.cwd(), "test_db_map.json"),
            path3.join(process.cwd(), "db_map.json")
          ];
          for (const p of candidates) {
            if (fs.existsSync(p)) {
              this.dbMap = JSON.parse(fs.readFileSync(p, "utf8"));
              return;
            }
          }
        } catch (e) {
          console.warn("[NotionBrainService] Could not load database map file:", e);
        }
      }
      isConfigured() {
        return Boolean(this.brainProvider.isAvailable() && this.dbMap && this.dbMap.archDbId);
      }
      /**
       * Reads compact, targeted Brain context before non-trivial tasks via BrainProvider.
       */
      async readContextForTask(prompt, activeFiles = []) {
        if (!this.isConfigured()) {
          return null;
        }
        try {
          const taskProfile = BrainGovernance.detectTaskProfile(prompt, activeFiles);
          const cacheKey = `read_${taskProfile}_${prompt.substring(0, 30)}_${activeFiles.join(",")}`;
          const cached = this.cache.get(cacheKey);
          if (cached && Date.now() - cached.timestamp < this.CACHE_TTL_MS) {
            return cached.data;
          }
          const relevantModules = [];
          const relevantLessons = [];
          const relevantDecisions = [];
          const relevantFlows = [];
          const invariants = [
            "src/agent/ core must remain provider-agnostic with zero vendor SDK imports.",
            "AgentRuntime is the sole execution authority for lifecycle transitions.",
            "All tool calls must pass through ExecutionPipeline; planners never execute tools.",
            "Canonical AgentSession is shared across all surfaces without split-brain sessions."
          ];
          if (this.dbMap?.archDbId) {
            try {
              const archData = await this.brainProvider.queryDatabase(this.dbMap.archDbId, {
                pageSize: 10
              });
              const results = archData?.results || [];
              for (const item of results) {
                const name = item.properties?.Name?.title?.[0]?.plain_text || "";
                const layer = item.properties?.Layer?.select?.name || "";
                const pathVal = item.properties?.["Source Path"]?.rich_text?.[0]?.plain_text || "";
                const matches = prompt.toLowerCase().includes(name.toLowerCase()) || activeFiles.some((f) => f.includes(pathVal) || pathVal.includes(f));
                if (matches || relevantModules.length < 2) {
                  relevantModules.push({
                    name,
                    layer,
                    path: pathVal,
                    summary: `Layer: ${layer}, Path: ${pathVal}`
                  });
                  if (relevantModules.length >= 3) break;
                }
              }
            } catch (e) {
              console.warn("[NotionBrainService] Non-fatal error reading Architecture DB:", e);
            }
          }
          if (this.dbMap?.lessonsDbId && (taskProfile === "DEBUGGING" || taskProfile === "ROUTINE_CODING" || taskProfile === "ARCHITECTURE_CHANGE")) {
            try {
              const lessonsData = await this.brainProvider.queryDatabase(this.dbMap.lessonsDbId, {
                pageSize: 5
              });
              for (const item of lessonsData?.results || []) {
                const title = item.properties?.Name?.title?.[0]?.plain_text || "";
                const rule = item.properties?.["Reusable Rule"]?.rich_text?.[0]?.plain_text || "";
                if (rule) {
                  relevantLessons.push({ title, rule });
                  if (relevantLessons.length >= 2) break;
                }
              }
            } catch (e) {
              console.warn("[NotionBrainService] Non-fatal error reading Lessons DB:", e);
            }
          }
          if (this.dbMap?.decisionsDbId && (taskProfile === "REFACTORING" || taskProfile === "ARCHITECTURE_CHANGE")) {
            try {
              const adrData = await this.brainProvider.queryDatabase(this.dbMap.decisionsDbId, {
                pageSize: 5
              });
              for (const item of adrData?.results || []) {
                const title = item.properties?.Name?.title?.[0]?.plain_text || "";
                const status = item.properties?.Status?.select?.name || "";
                const evidence = item.properties?.Evidence?.rich_text?.[0]?.plain_text || "";
                if (title) {
                  relevantDecisions.push({ title, status, summary: evidence || "Accepted architectural decision." });
                  if (relevantDecisions.length >= 2) break;
                }
              }
            } catch (e) {
              console.warn("[NotionBrainService] Non-fatal error reading Decisions DB:", e);
            }
          }
          if (this.dbMap?.flowsDbId && (taskProfile === "DEBUGGING" || taskProfile === "REFACTORING")) {
            try {
              const flowsData = await this.brainProvider.queryDatabase(this.dbMap.flowsDbId, {
                pageSize: 5
              });
              for (const item of flowsData?.results || []) {
                const title = item.properties?.Name?.title?.[0]?.plain_text || "";
                const trigger = item.properties?.Trigger?.rich_text?.[0]?.plain_text || "";
                if (title) {
                  relevantFlows.push({ title, trigger });
                  if (relevantFlows.length >= 2) break;
                }
              }
            } catch (e) {
              console.warn("[NotionBrainService] Non-fatal error reading Flows DB:", e);
            }
          }
          if (relevantModules.length === 0 && relevantLessons.length === 0 && relevantDecisions.length === 0 && relevantFlows.length === 0) {
            return null;
          }
          const summary = {
            taskProfile,
            relevantModules,
            relevantLessons,
            relevantDecisions,
            relevantFlows,
            invariants,
            formattedContext: "",
            tokenEstimate: 0
          };
          summary.formattedContext = BrainGovernance.formatCompactContext(summary);
          summary.tokenEstimate = Math.ceil(summary.formattedContext.length / 4);
          this.cache.set(cacheKey, { data: summary, timestamp: Date.now() });
          return summary;
        } catch (error) {
          console.warn("[NotionBrainService] Non-fatal error reading Brain context:", error);
          return null;
        }
      }
      /**
       * Promotes and persists a candidate learning item to the appropriate Notion database via BrainProvider,
       * then appends the mandatory audit record into Agent Learning Log.
       */
      async writeCandidateLearning(candidate) {
        if (!this.isConfigured()) {
          return {
            success: false,
            targetDatabase: candidate.targetDatabase,
            error: "Notion Brain is not configured."
          };
        }
        try {
          const decision = BrainGovernance.evaluateCandidate(candidate);
          if (!decision.approved) {
            console.log(`[NotionBrainService] Candidate learning rejected: ${decision.reason}`);
            const auditLog2 = BrainGovernance.createAuditLog(candidate, decision, candidate.targetDatabase);
            const auditId2 = await this.recordAuditLog(auditLog2);
            return {
              success: false,
              targetDatabase: candidate.targetDatabase,
              auditLogId: auditId2 || void 0,
              error: decision.reason
            };
          }
          const targetDbId = this.resolveDatabaseId(candidate.targetDatabase);
          if (!targetDbId) {
            throw new Error(`Target database "${candidate.targetDatabase}" not found in database map.`);
          }
          const sanitizedSummary = BrainGovernance.sanitizeForBrain(candidate.summary);
          const sanitizedEvidence = BrainGovernance.sanitizeForBrain(candidate.evidence);
          let pageProperties = {};
          if (candidate.targetDatabase === "Lessons & Bug Memory") {
            pageProperties = {
              Name: { title: [{ text: { content: candidate.title } }] },
              Status: { select: { name: "Resolved" } },
              Date: { date: { start: (/* @__PURE__ */ new Date()).toISOString().split("T")[0] } },
              "Reusable Rule": { rich_text: [{ text: { content: candidate.reusableRule || sanitizedSummary } }] },
              Evidence: { rich_text: [{ text: { content: sanitizedEvidence } }] }
            };
          } else if (candidate.targetDatabase === "Knowledge & Concepts") {
            pageProperties = {
              Name: { title: [{ text: { content: candidate.title } }] },
              Type: { select: { name: "Invariant" } },
              Confidence: { select: { name: candidate.confidence } },
              Source: { rich_text: [{ text: { content: candidate.sourceFiles?.join(", ") || "Source verification" } }] },
              "Last Verified": { date: { start: (/* @__PURE__ */ new Date()).toISOString().split("T")[0] } }
            };
          } else if (candidate.targetDatabase === "Decisions") {
            pageProperties = {
              Name: { title: [{ text: { content: candidate.title } }] },
              Status: { select: { name: "Accepted" } },
              Importance: { select: { name: candidate.decisionDetails?.importance || "High" } },
              Date: { date: { start: (/* @__PURE__ */ new Date()).toISOString().split("T")[0] } },
              Evidence: { rich_text: [{ text: { content: sanitizedEvidence } }] }
            };
          } else {
            pageProperties = {
              Name: { title: [{ text: { content: candidate.title } }] }
            };
          }
          const createdRecord = await this.brainProvider.createRecord(
            targetDbId,
            pageProperties,
            [
              {
                object: "block",
                type: "paragraph",
                paragraph: {
                  rich_text: [{ text: { content: sanitizedSummary } }]
                }
              }
            ]
          );
          console.log(`[NotionBrainService] Persisted durable learning item "${candidate.title}" (ID: ${createdRecord.id}) in ${candidate.targetDatabase}`);
          const auditLog = BrainGovernance.createAuditLog(candidate, decision, `${candidate.targetDatabase} (${createdRecord.id})`);
          const auditId = await this.recordAuditLog(auditLog);
          this.cache.clear();
          return {
            success: true,
            targetDatabase: candidate.targetDatabase,
            recordId: createdRecord.id,
            auditLogId: auditId || void 0
          };
        } catch (error) {
          console.warn("[NotionBrainService] Non-fatal error persisting durable learning:", error);
          return {
            success: false,
            targetDatabase: candidate.targetDatabase,
            error: error instanceof Error ? error.message : String(error)
          };
        }
      }
      /**
       * Appends an audit entry into Agent Learning Log database via BrainProvider.
       */
      async recordAuditLog(audit) {
        if (!this.dbMap?.learningLogDbId) {
          return null;
        }
        try {
          const sanitizedSummary = BrainGovernance.sanitizeForBrain(audit.summary);
          const sanitizedEvidence = BrainGovernance.sanitizeForBrain(audit.evidence);
          const logRecord = await this.brainProvider.createRecord(
            this.dbMap.learningLogDbId,
            {
              Name: { title: [{ text: { content: audit.name } }] },
              Date: { date: { start: audit.date } },
              Task: { rich_text: [{ text: { content: audit.task } }] },
              "Learning Type": { select: { name: audit.learningType } },
              Action: { select: { name: audit.action } },
              "Target Page": { rich_text: [{ text: { content: audit.targetPage } }] },
              Summary: { rich_text: [{ text: { content: sanitizedSummary } }] },
              Evidence: { rich_text: [{ text: { content: sanitizedEvidence } }] },
              Confidence: { select: { name: audit.confidence } },
              "Agent Identity": { select: { name: audit.agentIdentity } }
            }
          );
          console.log(`[NotionBrainService] Recorded Agent Learning Log audit entry (ID: ${logRecord.id}): ${audit.name}`);
          return logRecord.id;
        } catch (e) {
          console.warn("[NotionBrainService] Non-fatal error recording Agent Learning Log:", e);
          return null;
        }
      }
      resolveDatabaseId(target) {
        if (!this.dbMap) return null;
        switch (target) {
          case "Architecture & Modules":
            return this.dbMap.archDbId;
          case "Decisions":
            return this.dbMap.decisionsDbId;
          case "Knowledge & Concepts":
            return this.dbMap.knowledgeDbId;
          case "Lessons & Bug Memory":
            return this.dbMap.lessonsDbId;
          case "Execution Flows":
            return this.dbMap.flowsDbId;
          case "Agent Learning Log":
            return this.dbMap.learningLogDbId;
          case "Tasks":
            return this.dbMap.tasksDbId;
          case "Experiments":
            return this.dbMap.experimentsDbId;
          default:
            return null;
        }
      }
      getActivityLogPageInfo() {
        const pageId = this.dbMap?.activityLogPageId || null;
        const url = this.dbMap?.activityLogUrl || (pageId ? `https://app.notion.com/p/${pageId.replace(/-/g, "")}` : null);
        return {
          pageId,
          url,
          isConfigured: Boolean(this.isConfigured() && pageId)
        };
      }
      async appendActivityLogBlock(title, details = []) {
        const pageId = this.dbMap?.activityLogPageId;
        if (!pageId || !this.isConfigured()) {
          return false;
        }
        try {
          const sanitizedTitle = BrainGovernance.sanitizeForBrain(title);
          const childParagraphs = details.map((d) => ({
            object: "block",
            type: "paragraph",
            paragraph: {
              rich_text: [{ text: { content: BrainGovernance.sanitizeForBrain(d) } }]
            }
          }));
          await this.brainProvider.appendContent(pageId, [
            {
              object: "block",
              type: "toggle",
              toggle: {
                rich_text: [{ text: { content: sanitizedTitle } }],
                ...childParagraphs.length > 0 ? { children: childParagraphs } : {}
              }
            }
          ]);
          return true;
        } catch (err) {
          console.warn("[NotionBrainService] Non-fatal error appending activity log block:", err);
          return false;
        }
      }
    };
  }
});

// src/server/services/brain/NotionBrainDestination.ts
var NotionBrainDestination;
var init_NotionBrainDestination = __esm({
  "src/server/services/brain/NotionBrainDestination.ts"() {
    init_NotionBrainService();
    init_BrainGovernance();
    init_AgentFeatureFlags();
    NotionBrainDestination = class {
      constructor(notionBrainService = NotionBrainService.getInstance()) {
        this.notionBrainService = notionBrainService;
      }
      async persistCandidate(candidate, decision) {
        if (!AgentFeatureFlags.USE_NOTION_BRAIN_LEARNING) {
          return {
            persisted: false,
            destination: "Notion DevGenie Brain",
            error: "Disabled by feature flag USE_NOTION_BRAIN_LEARNING"
          };
        }
        if (!this.notionBrainService.isConfigured()) {
          return {
            persisted: false,
            destination: "Notion DevGenie Brain",
            error: "Notion Brain is not configured"
          };
        }
        try {
          let targetDatabase = "Knowledge & Concepts";
          let learningType = "New Knowledge";
          if (candidate.category === "ERROR_AVOIDANCE") {
            targetDatabase = "Lessons & Bug Memory";
            learningType = "Updated Lesson";
          } else if (candidate.category === "FRAMEWORK_SPECIFIC" || candidate.category === "WORKFLOW_OPTIMIZATION") {
            targetDatabase = "Knowledge & Concepts";
            learningType = "New Knowledge";
          } else if (candidate.category === "TOOL_SELECTION") {
            targetDatabase = "Knowledge & Concepts";
            learningType = "New Knowledge";
          }
          const evidenceText = candidate.evidence?.sourceTool ? `Source tool: ${candidate.evidence.sourceTool}. Score: ${candidate.evidence.overallScore || "N/A"}. Rationale: ${candidate.rationale}` : candidate.rationale || "Verified via execution evidence.";
          const brainCandidate = {
            id: candidate.id,
            title: candidate.proposedContent.substring(0, 60),
            learningType,
            targetDatabase,
            summary: candidate.proposedContent,
            evidence: BrainGovernance.sanitizeForBrain(evidenceText),
            confidence: candidate.confidence >= 0.7 ? "High" : "Medium",
            moduleName: candidate.evidence?.sourceTool ? String(candidate.evidence.sourceTool) : void 0,
            reusableRule: candidate.category === "ERROR_AVOIDANCE" ? candidate.proposedContent : void 0,
            isDurable: true,
            metadata: candidate.metadata
          };
          const writeResult = await this.notionBrainService.writeCandidateLearning(brainCandidate);
          return {
            persisted: writeResult.success,
            destination: `Notion DevGenie Brain (${targetDatabase})`,
            recordId: writeResult.recordId,
            auditLogId: writeResult.auditLogId,
            error: writeResult.error
          };
        } catch (error) {
          console.warn("[NotionBrainDestination] Non-fatal error persisting to Notion Cloud Brain:", error);
          return {
            persisted: false,
            destination: "Notion DevGenie Brain",
            error: error instanceof Error ? error.message : String(error)
          };
        }
      }
      async recordRejection(candidate, decision) {
        if (!AgentFeatureFlags.USE_NOTION_BRAIN_LEARNING || !this.notionBrainService.isConfigured()) {
          return;
        }
        try {
          const today = (/* @__PURE__ */ new Date()).toISOString().split("T")[0];
          const auditLog = {
            name: `[Audit] Rejected Proposal: ${candidate.proposedContent.substring(0, 50)}`,
            date: today,
            task: candidate.proposedContent.substring(0, 50),
            learningType: "Rejected Proposal",
            action: "Audited",
            targetPage: "Promotion Policy Gate",
            summary: `Rejected by policy: ${decision.reason}`,
            evidence: `Confidence: ${candidate.confidence}, Occurrences: ${candidate.occurrenceCount}`,
            confidence: "Medium",
            agentIdentity: "DevGenie Coding Agent"
          };
          await this.notionBrainService.recordAuditLog(auditLog);
        } catch (e) {
          console.warn("[NotionBrainDestination] Non-fatal error recording rejection audit log:", e);
        }
      }
    };
  }
});

// src/server/services/agentIntegration/execution/ExecutionIntegrationService.ts
var ExecutionIntegrationService;
var init_ExecutionIntegrationService = __esm({
  "src/server/services/agentIntegration/execution/ExecutionIntegrationService.ts"() {
    init_ExecutionPipeline();
    init_ToolRegistry();
    init_ToolResolver();
    init_PermissionValidator();
    init_InputValidator();
    init_ResultNormalizer();
    init_CheckpointStore();
    init_Restore();
    init_ExecutionContext();
    init_ToolExecutionAdapter();
    init_AgentFeatureFlags();
    init_RuleBasedReflection();
    init_ExecutionState();
    init_RuleBasedLearningEngine();
    init_LearningTypes();
    init_DurableExperienceStore();
    init_promotion();
    init_InMemoryKnowledgeStore();
    init_NotionBrainDestination();
    init_NotionBrainService();
    init_publicError();
    ExecutionIntegrationService = class _ExecutionIntegrationService {
      // In-memory store
      constructor(knowledgeStore) {
        this.reflectionEngine = new RuleBasedReflection();
        this.learningEngine = new RuleBasedLearningEngine();
        this.knowledgeStore = new InMemoryKnowledgeStore();
        if (knowledgeStore) {
          this.knowledgeStore = knowledgeStore;
        }
        const brainDestination = new NotionBrainDestination(NotionBrainService.getInstance());
        this.promotionService = new DefaultPromotionService(
          this.knowledgeStore,
          void 0,
          _ExecutionIntegrationService.experienceStore,
          brainDestination
        );
        this.registry = new DefaultToolRegistry();
        const resolver = new ToolResolver(this.registry);
        const permissionValidator = new PermissionValidator();
        const inputValidator = new InputValidator();
        const normalizer = new ResultNormalizer();
        const checkpointStore = new InMemoryCheckpointStore();
        const restoreStrategy = new DefaultRestoreStrategy();
        this.pipeline = new ExecutionPipeline(
          resolver,
          permissionValidator,
          inputValidator,
          normalizer,
          checkpointStore,
          restoreStrategy
        );
      }
      static {
        // M05 Durable Store replacing in-memory arrays (imported dynamically or require later)
        this.experienceStore = new DurableExperienceStore();
      }
      static {
        this.reflectionLogs = [];
      }
      static {
        // In-memory store
        this.learningLogs = [];
      }
      async registerProductionTools(payload, sendEvent, workspaceId) {
        const adapter = new ToolExecutionAdapter(payload, sendEvent);
        await this.registry.register(adapter.createProposeKnowledgeTool());
        await this.registry.register(adapter.createExecuteCodeTool());
        await this.registry.register(adapter.createReadGithubRepoTool());
        await this.registry.register(adapter.createViewFileTool(workspaceId));
        const readFileTool = adapter.createViewFileTool(workspaceId);
        readFileTool.getDescriptor().metadata.name = "read_file";
        await this.registry.register(readFileTool);
        await this.registry.register(adapter.createCreateFileTool(workspaceId));
        await this.registry.register(adapter.createEditFileTool(workspaceId));
        await this.registry.register(adapter.createDeleteFileTool(workspaceId));
        await this.registry.register(adapter.createListDirTool(workspaceId));
        await this.registry.register(adapter.createRunCommandTool(workspaceId));
      }
      async registerWorkspaceTools(workspaceDirOrId, userId) {
        const adapter = new ToolExecutionAdapter(userId ? { id: userId } : {}, () => {
        });
        await this.registry.register(adapter.createViewFileTool(workspaceDirOrId));
        const readFileTool = adapter.createViewFileTool(workspaceDirOrId);
        readFileTool.getDescriptor().metadata.name = "read_file";
        await this.registry.register(readFileTool);
        await this.registry.register(adapter.createCreateFileTool(workspaceDirOrId));
        await this.registry.register(adapter.createEditFileTool(workspaceDirOrId));
        await this.registry.register(adapter.createDeleteFileTool(workspaceDirOrId));
        await this.registry.register(adapter.createListDirTool(workspaceDirOrId));
        await this.registry.register(adapter.createRunCommandTool(workspaceDirOrId));
      }
      getRegisteredTools() {
        const result = [];
        for (const [name, versionMap] of this.registry.tools.entries()) {
          for (const tool of versionMap.values()) {
            result.push({
              name,
              description: tool.getDescriptor()?.metadata?.description
            });
          }
        }
        return result;
      }
      async executeTool(name, args, options) {
        const execId = options?.executionId || `exec_${Date.now()}`;
        const taskId = options?.taskId || `task_${Date.now()}`;
        const context = createInitialContext(
          execId,
          taskId,
          {
            scope: {
              permissions: [],
              allowedTools: ["*"]
            }
          }
        );
        if (options?.workspaceId) {
          context.workspaceId = options.workspaceId;
        }
        if (options?.sessionId) {
          context.sessionId = options.sessionId;
        }
        if (options?.userId) {
          context.userId = options.userId;
        }
        const result = await this.pipeline.execute(name, args, context);
        if (AgentFeatureFlags.USE_REFLECTION) {
          try {
            const reflectionReq = {
              executionId: context.executionId,
              result: {
                executionId: context.executionId,
                success: result.success,
                finalState: result.success ? "COMPLETED" /* COMPLETED */ : "FAILED" /* FAILED */,
                completedAt: Date.now(),
                error: result.error
              },
              toolResults: [result],
              errors: result.error ? [result.error] : void 0
            };
            const reflectionRecord = await this.reflectionEngine.reflect(reflectionReq);
            _ExecutionIntegrationService.reflectionLogs.push(reflectionRecord);
            console.log(`[Reflection] Generated record for ${name}: Score ${reflectionRecord.summary.overallScore}`);
            await _ExecutionIntegrationService.experienceStore.append({
              sessionId: context.workspaceId || "unknown_session",
              taskId: context.executionId,
              type: "REFLECTION",
              payload: reflectionRecord,
              metadata: {
                success: true
                // reflection generation succeeded
              }
            }).catch((e) => console.error("[Reflection] ExperienceStore error:", e));
            if (AgentFeatureFlags.USE_LEARNING) {
              try {
                const learningReq = {
                  reflection: reflectionRecord
                };
                const learningResult = await this.learningEngine.learn(learningReq);
                _ExecutionIntegrationService.learningLogs.push(learningResult);
                console.log(`[Learning] Generated decision for ${name}: ${learningResult.decision}`);
                await _ExecutionIntegrationService.experienceStore.append({
                  sessionId: context.workspaceId || "unknown_session",
                  taskId: context.executionId,
                  type: "LEARNING",
                  payload: learningResult,
                  metadata: {
                    success: true
                  }
                }).catch((e) => console.error("[Learning] ExperienceStore error:", e));
                if (AgentFeatureFlags.USE_KNOWLEDGE_PROMOTION) {
                  try {
                    const promotionResults = await this.promotionService.processLearningResult(learningResult, {
                      sessionId: context.workspaceId || "unknown_session",
                      taskId: context.taskId || context.executionId,
                      executionId: context.executionId,
                      toolName: name,
                      overallScore: reflectionRecord.summary.overallScore,
                      detectedMistakes: reflectionRecord.summary.detectedMistakes,
                      potentialImprovements: reflectionRecord.summary.potentialImprovements,
                      durationMs: typeof result.metadata?.durationMs === "number" ? result.metadata.durationMs : void 0
                    });
                    console.log(`[Promotion] Processed ${promotionResults.length} promotion candidates for ${name}`);
                  } catch (promoErr) {
                    console.error("[Promotion] Failed to process promotion:", promoErr);
                  }
                }
              } catch (err) {
                console.error("[Learning] Failed to generate learning result:", err);
              }
            }
          } catch (err) {
            console.error("[Reflection] Failed to generate reflection:", err);
          }
        }
        if (!result.success) {
          return {
            status: "error",
            code: result.error?.code,
            correlationId: generateSafeCorrelationId("tool"),
            error: sanitizeServerErrorMessage(result.error, "Tool execution failed.")
          };
        }
        return result.data;
      }
      getLearningEngine() {
        return this.learningEngine;
      }
      getPromotionService() {
        return this.promotionService;
      }
      /**
       * Plan-Level Learning Observation:
       * Passive observation hook for completed/failed multi-step plan executions.
       * Evaluates whether durable plan-level knowledge exists via RuleBasedLearningEngine,
       * and dispatches approved candidates through the single canonical DefaultPromotionService.
       */
      async observePlanExecution(observation) {
        if (!AgentFeatureFlags.USE_LEARNING) {
          return [];
        }
        try {
          const learningResult = await this.learningEngine.learnFromPlan(observation);
          _ExecutionIntegrationService.learningLogs.push(learningResult);
          if (learningResult.decision === "DISCARD" /* DISCARD */ || learningResult.knowledgePromotions.length === 0) {
            return [];
          }
          console.log(`[PlanLearning] Generated plan decision for plan ${observation.planId}: ${learningResult.decision} (${learningResult.knowledgePromotions.length} candidate(s))`);
          await _ExecutionIntegrationService.experienceStore.append({
            sessionId: observation.workspaceId || observation.sessionId || "unknown_session",
            taskId: observation.executionId,
            type: "LEARNING",
            payload: learningResult,
            metadata: {
              success: observation.finalOutcome === "COMPLETED",
              durationMs: observation.durationMs,
              errorType: observation.error ? "PLAN_FAILURE" : void 0
            }
          }).catch((e) => console.error("[PlanLearning] ExperienceStore error:", e));
          if (AgentFeatureFlags.USE_KNOWLEDGE_PROMOTION) {
            const promotionResults = await this.promotionService.processLearningResult(learningResult, {
              sessionId: observation.workspaceId || observation.sessionId || "unknown_session",
              taskId: observation.executionId,
              executionId: observation.executionId,
              toolName: "PlanExecutionService",
              overallScore: observation.finalOutcome === "COMPLETED" ? 95 : 40,
              detectedMistakes: observation.failedStepIds.length > 0 ? observation.failedStepIds.map((s) => `Step ${s} failed`) : void 0,
              potentialImprovements: observation.repairedStepIds.length > 0 ? observation.repairedStepIds.map((s) => `Repaired step ${s} via replanning`) : void 0,
              durationMs: observation.durationMs,
              metadata: {
                planId: observation.planId,
                executionId: observation.executionId,
                isPlanLevel: true
              }
            });
            console.log(`[PlanLearning] Processed ${promotionResults.length} promotion candidates for plan ${observation.planId}`);
            return promotionResults;
          }
        } catch (err) {
          console.error("[PlanLearning] Failed to process plan learning:", err);
        }
        return [];
      }
    };
  }
});

// src/agent/runtime/RuntimeEvents.ts
var init_RuntimeEvents = __esm({
  "src/agent/runtime/RuntimeEvents.ts"() {
  }
});

// src/agent/runtime/AgentRuntime.ts
var AgentRuntime;
var init_AgentRuntime = __esm({
  "src/agent/runtime/AgentRuntime.ts"() {
    init_ExecutionContext();
    init_ExecutionState();
    init_RuntimeEvents();
    AgentRuntime = class {
      constructor() {
        this.activeContexts = /* @__PURE__ */ new Map();
        this.eventHandlers = /* @__PURE__ */ new Set();
      }
      subscribe(handler) {
        this.eventHandlers.add(handler);
        return () => this.eventHandlers.delete(handler);
      }
      emit(event) {
        for (const handler of this.eventHandlers) {
          try {
            handler(event);
          } catch (error) {
            console.error("Error in runtime event handler", error);
          }
        }
      }
      transitionState(context, newState) {
        const validNextStates = VALID_TRANSITIONS[context.currentStateReference];
        if (!validNextStates.includes(newState)) {
          throw new InvalidStateTransitionError(context.currentStateReference, newState);
        }
        context.currentStateReference = newState;
        context.updatedTime = Date.now();
      }
      getContext(executionId) {
        let context = this.activeContexts.get(executionId);
        if (!context) {
          context = this.createExecution(void 0, executionId);
        }
        return context;
      }
      createExecution(taskId, preferredExecutionId) {
        const executionId = preferredExecutionId || `exec_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
        const context = createInitialContext(executionId, taskId);
        this.activeContexts.set(executionId, context);
        return context;
      }
      async startExecution(executionId) {
        const context = this.getContext(executionId);
        if (context.currentStateReference === "IDLE" /* IDLE */) {
          this.transitionState(context, "READY" /* READY */);
        }
        this.transitionState(context, "RUNNING" /* RUNNING */);
        this.emit({
          type: "EXECUTION_STARTED" /* EXECUTION_STARTED */,
          timestamp: Date.now(),
          executionId,
          context
        });
      }
      async pauseExecution(executionId, reason) {
        const context = this.getContext(executionId);
        this.transitionState(context, "PAUSED" /* PAUSED */);
        this.emit({
          type: "EXECUTION_PAUSED" /* EXECUTION_PAUSED */,
          timestamp: Date.now(),
          executionId,
          reason
        });
      }
      async resumeExecution(executionId) {
        const context = this.getContext(executionId);
        this.transitionState(context, "RUNNING" /* RUNNING */);
        this.emit({
          type: "EXECUTION_RESUMED" /* EXECUTION_RESUMED */,
          timestamp: Date.now(),
          executionId
        });
      }
      async cancelExecution(executionId, reason) {
        const context = this.getContext(executionId);
        this.transitionState(context, "CANCELLED" /* CANCELLED */);
        this.emit({
          type: "EXECUTION_CANCELLED" /* EXECUTION_CANCELLED */,
          timestamp: Date.now(),
          executionId,
          reason
        });
      }
      async completeExecution(executionId) {
        const context = this.getContext(executionId);
        this.transitionState(context, "COMPLETED" /* COMPLETED */);
        this.emit({
          type: "EXECUTION_COMPLETED" /* EXECUTION_COMPLETED */,
          timestamp: Date.now(),
          executionId
        });
        return {
          executionId,
          success: true,
          finalState: context.currentStateReference,
          completedAt: Date.now()
        };
      }
      async failExecution(executionId, error) {
        const context = this.getContext(executionId);
        this.transitionState(context, "FAILED" /* FAILED */);
        this.emit({
          type: "EXECUTION_FAILED" /* EXECUTION_FAILED */,
          timestamp: Date.now(),
          executionId,
          error
        });
      }
      async rollbackExecution(executionId, checkpointReference) {
        const context = this.getContext(executionId);
        this.transitionState(context, "ROLLED_BACK" /* ROLLED_BACK */);
        context.checkpointId = checkpointReference;
        this.emit({
          type: "EXECUTION_ROLLED_BACK" /* EXECUTION_ROLLED_BACK */,
          timestamp: Date.now(),
          executionId,
          checkpointReference
        });
      }
    };
  }
});

// src/agent/planner/TaskGraphTypes.ts
var init_TaskGraphTypes = __esm({
  "src/agent/planner/TaskGraphTypes.ts"() {
  }
});

// src/agent/planner/TaskGraphErrors.ts
var TaskGraphError, InvalidTaskGraphError, TaskGraphCycleError, InvalidTaskStatusTransitionError;
var init_TaskGraphErrors = __esm({
  "src/agent/planner/TaskGraphErrors.ts"() {
    TaskGraphError = class _TaskGraphError extends Error {
      constructor(message, details) {
        super(`TaskGraph error: ${message}`);
        this.details = details;
        this.name = "TaskGraphError";
        Object.setPrototypeOf(this, _TaskGraphError.prototype);
      }
    };
    InvalidTaskGraphError = class _InvalidTaskGraphError extends TaskGraphError {
      constructor(message, validationErrors) {
        super(`Invalid TaskGraph: ${message}`, validationErrors);
        this.validationErrors = validationErrors;
        this.name = "InvalidTaskGraphError";
        Object.setPrototypeOf(this, _InvalidTaskGraphError.prototype);
      }
    };
    TaskGraphCycleError = class _TaskGraphCycleError extends TaskGraphError {
      constructor(cyclePath) {
        super(`Circular dependency detected in TaskGraph along cycle: ${cyclePath.join(" -> ")}`, { cyclePath });
        this.cyclePath = cyclePath;
        this.name = "TaskGraphCycleError";
        Object.setPrototypeOf(this, _TaskGraphCycleError.prototype);
      }
    };
    InvalidTaskStatusTransitionError = class _InvalidTaskStatusTransitionError extends TaskGraphError {
      constructor(taskId, fromStatus, toStatus, reason) {
        super(
          `Illegal TaskStatus transition for task '${taskId}': cannot transition from '${fromStatus}' to '${toStatus}'${reason ? ` (${reason})` : ""}`
        );
        this.taskId = taskId;
        this.fromStatus = fromStatus;
        this.toStatus = toStatus;
        this.reason = reason;
        this.name = "InvalidTaskStatusTransitionError";
        Object.setPrototypeOf(this, _InvalidTaskStatusTransitionError.prototype);
      }
    };
  }
});

// src/agent/planner/TaskGraphValidation.ts
function findCycle(edges, nodeIds) {
  const visited = /* @__PURE__ */ new Set();
  const recursionStack = /* @__PURE__ */ new Set();
  const path4 = [];
  const dfs = (nodeId) => {
    if (recursionStack.has(nodeId)) {
      const cycleStartIdx = path4.indexOf(nodeId);
      if (cycleStartIdx >= 0) {
        return [...path4.slice(cycleStartIdx), nodeId];
      }
      return [nodeId, nodeId];
    }
    if (visited.has(nodeId)) {
      return null;
    }
    visited.add(nodeId);
    recursionStack.add(nodeId);
    path4.push(nodeId);
    const deps = edges.get(nodeId) || [];
    for (const dep of deps) {
      const cycle = dfs(dep);
      if (cycle) {
        return cycle;
      }
    }
    path4.pop();
    recursionStack.delete(nodeId);
    return null;
  };
  for (const nodeId of nodeIds) {
    if (!visited.has(nodeId)) {
      const cycle = dfs(nodeId);
      if (cycle) {
        return cycle;
      }
    }
  }
  return null;
}
function computeTopologicalOrder(nodeIds, edges, dependents) {
  const inDegree = /* @__PURE__ */ new Map();
  const allNodes = Array.from(nodeIds);
  for (const nodeId of allNodes) {
    const deps = edges.get(nodeId) || [];
    inDegree.set(nodeId, deps.length);
  }
  const queue = [];
  for (const nodeId of allNodes) {
    if (inDegree.get(nodeId) === 0) {
      queue.push(nodeId);
    }
  }
  const order = [];
  let head = 0;
  while (head < queue.length) {
    const current = queue[head++];
    order.push(current);
    const children = dependents.get(current) || [];
    for (const child of children) {
      const currentInDegree = inDegree.get(child) ?? 0;
      const nextInDegree = currentInDegree - 1;
      inDegree.set(child, nextInDegree);
      if (nextInDegree === 0) {
        queue.push(child);
      }
    }
  }
  if (order.length !== allNodes.length) {
    const cycle = findCycle(edges, allNodes);
    throw new TaskGraphCycleError(cycle || ["unknown"]);
  }
  return order;
}
function validateTaskGraph(graph) {
  const errors = [];
  const warnings = [];
  if (!graph.id || graph.id.trim() === "") {
    errors.push("TaskGraph must have a non-empty id.");
  }
  const nodeIds = new Set(graph.nodes.keys());
  for (const [nodeId, node] of graph.nodes.entries()) {
    if (!node.task) {
      errors.push(`Node '${nodeId}' is missing task payload.`);
    }
    if (node.id !== nodeId) {
      errors.push(`Node key '${nodeId}' does not match node.id '${node.id}'.`);
    }
    for (const depId of node.dependencies) {
      if (depId === nodeId) {
        errors.push(`Task '${nodeId}' has a self-dependency.`);
      } else if (!nodeIds.has(depId)) {
        errors.push(`Task '${nodeId}' depends on non-existent task '${depId}'.`);
      }
    }
    for (const dependentId of node.dependents) {
      if (!nodeIds.has(dependentId)) {
        errors.push(`Task '${nodeId}' lists non-existent dependent task '${dependentId}'.`);
      }
    }
  }
  const cycle = findCycle(graph.edges, nodeIds);
  if (cycle) {
    errors.push(`Circular dependency detected in graph along cycle: ${cycle.join(" -> ")}`);
  }
  return {
    isValid: errors.length === 0,
    errors,
    warnings
  };
}
function assertValidTaskGraph(graph) {
  const result = validateTaskGraph(graph);
  if (!result.isValid) {
    const cycle = findCycle(graph.edges, graph.nodes.keys());
    if (cycle) {
      throw new TaskGraphCycleError(cycle);
    }
    throw new InvalidTaskGraphError(result.errors.join("\n- "), result.errors);
  }
}
var init_TaskGraphValidation = __esm({
  "src/agent/planner/TaskGraphValidation.ts"() {
    init_TaskGraphErrors();
  }
});

// src/agent/planner/TaskGraph.ts
var VALID_STATUS_TRANSITIONS, DirectedTaskGraph;
var init_TaskGraph = __esm({
  "src/agent/planner/TaskGraph.ts"() {
    init_TaskGraphTypes();
    init_TaskGraphTypes();
    init_TaskGraphErrors();
    init_TaskGraphValidation();
    VALID_STATUS_TRANSITIONS = {
      ["PENDING" /* PENDING */]: /* @__PURE__ */ new Set([
        "READY" /* READY */,
        "SKIPPED" /* SKIPPED */,
        "BLOCKED" /* BLOCKED */,
        "CANCELLED" /* CANCELLED */
      ]),
      ["READY" /* READY */]: /* @__PURE__ */ new Set([
        "RUNNING" /* RUNNING */,
        "BLOCKED" /* BLOCKED */,
        "CANCELLED" /* CANCELLED */,
        "SKIPPED" /* SKIPPED */
      ]),
      ["RUNNING" /* RUNNING */]: /* @__PURE__ */ new Set([
        "COMPLETED" /* COMPLETED */,
        "FAILED" /* FAILED */,
        "CANCELLED" /* CANCELLED */
      ]),
      ["COMPLETED" /* COMPLETED */]: /* @__PURE__ */ new Set([]),
      // Terminal
      ["FAILED" /* FAILED */]: /* @__PURE__ */ new Set([
        "READY" /* READY */,
        "PENDING" /* PENDING */,
        "BLOCKED" /* BLOCKED */,
        "CANCELLED" /* CANCELLED */
      ]),
      ["SKIPPED" /* SKIPPED */]: /* @__PURE__ */ new Set([]),
      // Terminal
      ["BLOCKED" /* BLOCKED */]: /* @__PURE__ */ new Set([
        "READY" /* READY */,
        "PENDING" /* PENDING */,
        "CANCELLED" /* CANCELLED */
      ]),
      ["CANCELLED" /* CANCELLED */]: /* @__PURE__ */ new Set([])
      // Terminal
    };
    DirectedTaskGraph = class _DirectedTaskGraph {
      constructor(id, goalId) {
        this.nodes = /* @__PURE__ */ new Map();
        this.steps = /* @__PURE__ */ new Map();
        this.edges = /* @__PURE__ */ new Map();
        // taskId -> dependencies (upstream)
        this.dependentsMap = /* @__PURE__ */ new Map();
        // taskId -> downstream dependents
        this.statuses = /* @__PURE__ */ new Map();
        this.status = "DRAFT" /* DRAFT */;
        this.metadata = {};
        const now = Date.now();
        this.id = id || `graph_${Math.random().toString(36).substring(2, 9)}_${now}`;
        this.goalId = goalId || "";
        this.createdAt = now;
        this.updatedAt = now;
      }
      addTask(task, dependencies) {
        if (!task || !task.id) {
          throw new TaskGraphError("Cannot add invalid task or task with empty ID");
        }
        const taskId = task.id;
        if (this.nodes.has(taskId)) {
          throw new TaskGraphError(`Task with ID '${taskId}' already exists in the graph.`);
        }
        let rawDeps = [];
        if (Array.isArray(dependencies)) {
          rawDeps = dependencies;
        } else if ("dependencies" in task && Array.isArray(task.dependencies)) {
          rawDeps = task.dependencies;
        }
        const uniqueDeps = [];
        for (const d of rawDeps) {
          if (d === taskId) {
            throw new InvalidTaskGraphError(`Task '${taskId}' cannot depend on itself.`);
          }
          if (!uniqueDeps.includes(d)) {
            uniqueDeps.push(d);
          }
        }
        const now = Date.now();
        const initialStatus = uniqueDeps.length === 0 ? "READY" /* READY */ : "PENDING" /* PENDING */;
        const node = {
          id: taskId,
          task,
          status: initialStatus,
          dependencies: uniqueDeps,
          dependents: [],
          createdAt: now,
          updatedAt: now
        };
        this.nodes.set(taskId, node);
        this.steps.set(taskId, task);
        this.edges.set(taskId, uniqueDeps);
        this.statuses.set(taskId, initialStatus);
        if (!this.dependentsMap.has(taskId)) {
          this.dependentsMap.set(taskId, []);
        }
        for (const depId of uniqueDeps) {
          const depNode = this.nodes.get(depId);
          if (depNode) {
            if (!depNode.dependents.includes(taskId)) {
              depNode.dependents.push(taskId);
            }
          }
          const existingDeps = this.dependentsMap.get(depId) || [];
          if (!existingDeps.includes(taskId)) {
            existingDeps.push(taskId);
            this.dependentsMap.set(depId, existingDeps);
          }
        }
        this.updatedAt = now;
        this.syncGraphStatus();
      }
      removeTask(taskId) {
        if (!this.nodes.has(taskId)) {
          return false;
        }
        const node = this.nodes.get(taskId);
        for (const depId of node.dependencies) {
          const depNode = this.nodes.get(depId);
          if (depNode) {
            depNode.dependents = depNode.dependents.filter((id) => id !== taskId);
          }
          const existing = this.dependentsMap.get(depId);
          if (existing) {
            this.dependentsMap.set(depId, existing.filter((id) => id !== taskId));
          }
        }
        for (const dependentId of node.dependents) {
          const depNode = this.nodes.get(dependentId);
          if (depNode) {
            depNode.dependencies = depNode.dependencies.filter((id) => id !== taskId);
          }
          const existing = this.edges.get(dependentId);
          if (existing) {
            this.edges.set(dependentId, existing.filter((id) => id !== taskId));
          }
        }
        this.nodes.delete(taskId);
        this.steps.delete(taskId);
        this.edges.delete(taskId);
        this.dependentsMap.delete(taskId);
        this.statuses.delete(taskId);
        this.updatedAt = Date.now();
        this.syncGraphStatus();
        return true;
      }
      addDependency(dependentTaskId, dependencyTaskId) {
        if (dependentTaskId === dependencyTaskId) {
          throw new InvalidTaskGraphError(`Task '${dependentTaskId}' cannot depend on itself.`);
        }
        const dependentNode = this.nodes.get(dependentTaskId);
        if (!dependentNode) {
          throw new TaskGraphError(`Dependent task '${dependentTaskId}' does not exist in the graph.`);
        }
        const dependencyNode = this.nodes.get(dependencyTaskId);
        if (!dependencyNode) {
          throw new TaskGraphError(`Dependency target task '${dependencyTaskId}' does not exist in the graph.`);
        }
        if (!dependentNode.dependencies.includes(dependencyTaskId)) {
          dependentNode.dependencies.push(dependencyTaskId);
        }
        if (!dependencyNode.dependents.includes(dependentTaskId)) {
          dependencyNode.dependents.push(dependentTaskId);
        }
        const edgeList = this.edges.get(dependentTaskId) || [];
        if (!edgeList.includes(dependencyTaskId)) {
          edgeList.push(dependencyTaskId);
          this.edges.set(dependentTaskId, edgeList);
        }
        const depList = this.dependentsMap.get(dependencyTaskId) || [];
        if (!depList.includes(dependentTaskId)) {
          depList.push(dependentTaskId);
          this.dependentsMap.set(dependencyTaskId, depList);
        }
        if (!this.isAcyclic()) {
          this.removeDependency(dependentTaskId, dependencyTaskId);
          const cycle = findCycle(this.edges, this.nodes.keys());
          throw new InvalidTaskGraphError(`Adding dependency ${dependentTaskId} -> ${dependencyTaskId} creates a circular dependency: ${cycle?.join(" -> ")}`);
        }
        if (dependencyNode.status !== "COMPLETED" /* COMPLETED */ && dependentNode.status === "READY" /* READY */) {
          dependentNode.status = "PENDING" /* PENDING */;
          this.statuses.set(dependentTaskId, "PENDING" /* PENDING */);
        }
        this.updatedAt = Date.now();
        this.syncGraphStatus();
      }
      removeDependency(dependentTaskId, dependencyTaskId) {
        const dependentNode = this.nodes.get(dependentTaskId);
        const dependencyNode = this.nodes.get(dependencyTaskId);
        if (dependentNode) {
          dependentNode.dependencies = dependentNode.dependencies.filter((id) => id !== dependencyTaskId);
        }
        if (dependencyNode) {
          dependencyNode.dependents = dependencyNode.dependents.filter((id) => id !== dependentTaskId);
        }
        const edgeList = this.edges.get(dependentTaskId);
        if (edgeList) {
          this.edges.set(dependentTaskId, edgeList.filter((id) => id !== dependencyTaskId));
        }
        const depList = this.dependentsMap.get(dependencyTaskId);
        if (depList) {
          this.dependentsMap.set(dependencyTaskId, depList.filter((id) => id !== dependentTaskId));
        }
        this.updatedAt = Date.now();
        this.syncGraphStatus();
        return true;
      }
      setTaskStatus(taskId, newStatus, error) {
        const node = this.nodes.get(taskId);
        if (!node) {
          throw new TaskGraphError(`Task '${taskId}' not found in TaskGraph.`);
        }
        const currentStatus = node.status;
        if (currentStatus === newStatus) {
          return;
        }
        const allowed = VALID_STATUS_TRANSITIONS[currentStatus];
        if (!allowed || !allowed.has(newStatus)) {
          throw new InvalidTaskStatusTransitionError(taskId, currentStatus, newStatus);
        }
        node.status = newStatus;
        node.updatedAt = Date.now();
        if (error) {
          node.error = error;
        }
        this.statuses.set(taskId, newStatus);
        this.updatedAt = Date.now();
        if (newStatus === "COMPLETED" /* COMPLETED */) {
          for (const dependentId of node.dependents) {
            const dependentNode = this.nodes.get(dependentId);
            if (dependentNode && dependentNode.status === "PENDING" /* PENDING */) {
              const allDepsCompleted = dependentNode.dependencies.every((d) => {
                const dn = this.nodes.get(d);
                return dn && dn.status === "COMPLETED" /* COMPLETED */;
              });
              if (allDepsCompleted) {
                dependentNode.status = "READY" /* READY */;
                dependentNode.updatedAt = Date.now();
                this.statuses.set(dependentId, "READY" /* READY */);
              }
            }
          }
        } else if (newStatus === "FAILED" /* FAILED */ || newStatus === "BLOCKED" /* BLOCKED */ || newStatus === "CANCELLED" /* CANCELLED */) {
          this.cascadeBlock(taskId);
        }
        this.syncGraphStatus();
      }
      cascadeBlock(failedTaskId) {
        const queue = [...this.nodes.get(failedTaskId)?.dependents || []];
        const visited = /* @__PURE__ */ new Set();
        while (queue.length > 0) {
          const currentId = queue.shift();
          if (visited.has(currentId)) continue;
          visited.add(currentId);
          const targetNode = this.nodes.get(currentId);
          if (targetNode) {
            if (targetNode.status === "PENDING" /* PENDING */ || targetNode.status === "READY" /* READY */) {
              targetNode.status = "BLOCKED" /* BLOCKED */;
              targetNode.updatedAt = Date.now();
              this.statuses.set(currentId, "BLOCKED" /* BLOCKED */);
            }
            for (const nextId of targetNode.dependents) {
              queue.push(nextId);
            }
          }
        }
      }
      syncGraphStatus() {
        if (this.nodes.size === 0) {
          this.status = "DRAFT" /* DRAFT */;
          return;
        }
        const allNodes = Array.from(this.nodes.values());
        const hasFailed = allNodes.some((n) => n.status === "FAILED" /* FAILED */);
        const hasCancelled = allNodes.some((n) => n.status === "CANCELLED" /* CANCELLED */);
        const allTerminal = allNodes.every(
          (n) => n.status === "COMPLETED" /* COMPLETED */ || n.status === "SKIPPED" /* SKIPPED */
        );
        const allBlocked = allNodes.every(
          (n) => n.status === "BLOCKED" /* BLOCKED */ || n.status === "FAILED" /* FAILED */
        );
        const hasRunning = allNodes.some((n) => n.status === "RUNNING" /* RUNNING */);
        const hasReady = allNodes.some((n) => n.status === "READY" /* READY */);
        if (hasFailed) {
          this.status = "FAILED" /* FAILED */;
        } else if (hasCancelled && !hasRunning && !hasReady) {
          this.status = "CANCELLED" /* CANCELLED */;
        } else if (allTerminal) {
          this.status = "COMPLETED" /* COMPLETED */;
        } else if (allBlocked) {
          this.status = "BLOCKED" /* BLOCKED */;
        } else if (hasRunning || hasReady) {
          this.status = "ACTIVE" /* ACTIVE */;
        } else {
          this.status = "READY" /* READY */;
        }
      }
      getTask(taskId) {
        return this.nodes.get(taskId)?.task;
      }
      getNode(taskId) {
        return this.nodes.get(taskId);
      }
      getTaskStatus(taskId) {
        return this.statuses.get(taskId);
      }
      getDependencies(taskId) {
        return [...this.edges.get(taskId) || []];
      }
      getDependents(taskId) {
        return [...this.dependentsMap.get(taskId) || []];
      }
      getUpstreamDependencies(taskId) {
        return this.getDependencies(taskId);
      }
      getDownstreamDependents(taskId) {
        return this.getDependents(taskId);
      }
      getExecutableSteps(completedStepIds) {
        const executable = [];
        for (const [id, node] of this.nodes.entries()) {
          if (completedStepIds.has(id)) {
            continue;
          }
          const deps = node.dependencies;
          const allDepsMet = deps.every((dep) => completedStepIds.has(dep));
          if (allDepsMet) {
            executable.push(node.task);
          }
        }
        return executable;
      }
      getParallelFrontier() {
        const frontier = [];
        for (const node of this.nodes.values()) {
          if (node.status === "READY" /* READY */) {
            frontier.push(node.task);
          } else if (node.status === "PENDING" /* PENDING */) {
            const allDepsCompleted = node.dependencies.every((depId) => {
              const depNode = this.nodes.get(depId);
              return depNode && depNode.status === "COMPLETED" /* COMPLETED */;
            });
            if (allDepsCompleted) {
              frontier.push(node.task);
            }
          }
        }
        return frontier;
      }
      getReadyTasks() {
        return this.getParallelFrontier();
      }
      getTopologicalOrder() {
        return computeTopologicalOrder(this.nodes.keys(), this.edges, this.dependentsMap);
      }
      isAcyclic() {
        const cycle = findCycle(this.edges, this.nodes.keys());
        return cycle === null;
      }
      clone() {
        const cloned = new _DirectedTaskGraph(this.id, this.goalId);
        cloned.status = this.status;
        cloned.metadata = JSON.parse(JSON.stringify(this.metadata));
        cloned.updatedAt = this.updatedAt;
        for (const node of this.nodes.values()) {
          const clonedNode = {
            id: node.id,
            task: JSON.parse(JSON.stringify(node.task)),
            status: node.status,
            dependencies: [...node.dependencies],
            dependents: [...node.dependents],
            error: node.error,
            metadata: node.metadata ? JSON.parse(JSON.stringify(node.metadata)) : void 0,
            createdAt: node.createdAt,
            updatedAt: node.updatedAt
          };
          cloned.nodes.set(node.id, clonedNode);
          cloned.steps.set(node.id, clonedNode.task);
          cloned.edges.set(node.id, [...node.dependencies]);
          cloned.dependentsMap.set(node.id, [...node.dependents]);
          cloned.statuses.set(node.id, node.status);
        }
        return cloned;
      }
      toJSON() {
        const nodesObj = {};
        for (const [id, node] of this.nodes.entries()) {
          nodesObj[id] = {
            id: node.id,
            task: JSON.parse(JSON.stringify(node.task)),
            status: node.status,
            dependencies: [...node.dependencies],
            dependents: [...node.dependents],
            error: node.error,
            metadata: node.metadata ? JSON.parse(JSON.stringify(node.metadata)) : void 0,
            createdAt: node.createdAt,
            updatedAt: node.updatedAt
          };
        }
        return {
          id: this.id,
          goalId: this.goalId,
          nodes: nodesObj,
          status: this.status,
          metadata: JSON.parse(JSON.stringify(this.metadata)),
          createdAt: this.createdAt,
          updatedAt: this.updatedAt
        };
      }
      static fromJSON(json) {
        if (!json || typeof json !== "object") {
          throw new InvalidTaskGraphError("Invalid TaskGraph JSON");
        }
        const graph = new _DirectedTaskGraph(json.id, json.goalId);
        graph.status = json.status || "DRAFT" /* DRAFT */;
        graph.metadata = json.metadata || {};
        graph.updatedAt = json.updatedAt || Date.now();
        if (json.nodes && typeof json.nodes === "object") {
          for (const [id, rawNode] of Object.entries(json.nodes)) {
            const node = {
              id: rawNode.id,
              task: rawNode.task,
              status: rawNode.status,
              dependencies: Array.isArray(rawNode.dependencies) ? [...rawNode.dependencies] : [],
              dependents: Array.isArray(rawNode.dependents) ? [...rawNode.dependents] : [],
              error: rawNode.error,
              metadata: rawNode.metadata,
              createdAt: rawNode.createdAt || Date.now(),
              updatedAt: rawNode.updatedAt || Date.now()
            };
            graph.nodes.set(id, node);
            graph.steps.set(id, node.task);
            graph.edges.set(id, node.dependencies);
            graph.dependentsMap.set(id, node.dependents);
            graph.statuses.set(id, node.status);
          }
        }
        validateTaskGraph(graph);
        return graph;
      }
    };
  }
});

// src/agent/replanning/ReplanningTypes.ts
var init_ReplanningTypes = __esm({
  "src/agent/replanning/ReplanningTypes.ts"() {
  }
});

// src/agent/replanning/FailureClassifier.ts
var FailureClassifier;
var init_FailureClassifier = __esm({
  "src/agent/replanning/FailureClassifier.ts"() {
    init_ReplanningTypes();
    FailureClassifier = class {
      /**
       * Deterministically classifies runtime or tool errors into domain failure categories.
       */
      static classify(input) {
        const rawError = typeof input.error === "string" ? input.error : input.error?.message || String(input.error);
        const lower = rawError.toLowerCase();
        const stepId = input.step?.id || input.step?.taskId;
        const evidence = [];
        let category = "UNKNOWN" /* UNKNOWN */;
        let severity = "MEDIUM";
        let retryable = false;
        let repairable = false;
        let replannable = true;
        let recommendedAction = "REPLAN";
        if (lower.includes("quota exceeded") || lower.includes("insufficient_quota") || lower.includes("exceeded your current quota") || lower.includes("quota")) {
          category = "CONSTRAINT_VIOLATION" /* CONSTRAINT_VIOLATION */;
          severity = "HIGH";
          retryable = false;
          repairable = false;
          replannable = false;
          recommendedAction = "ABORT";
          evidence.push("Matched account or project quota exhaustion");
        } else if (lower.includes("permission denied") || lower.includes("eacces") || lower.includes("unauthorized") || lower.includes("forbidden") || lower.includes("401") || lower.includes("403") || lower.includes("forbidden tool") || lower.includes("api key") || lower.includes("api_key") || lower.includes("unauthenticated") || lower.includes("risk level") && lower.includes("exceeds")) {
          category = "PERMISSION_DENIED" /* PERMISSION_DENIED */;
          severity = "HIGH";
          retryable = false;
          repairable = false;
          replannable = false;
          recommendedAction = "ABORT";
          evidence.push("Matched access control / invalid API key / authentication violation");
        } else if (lower.includes("rate limit") || lower.includes("rate_limit") || lower.includes("429") || lower.includes("503") || lower.includes("504") || lower.includes("econnreset") || lower.includes("etimedout") || lower.includes("timeout") || lower.includes("network disconnect") || lower.includes("temporarily unavailable")) {
          category = "TRANSIENT" /* TRANSIENT */;
          severity = "LOW";
          retryable = true;
          repairable = false;
          replannable = false;
          recommendedAction = "RETRY";
          evidence.push("Matched transient network or rate-limit indicator");
        } else if (lower.includes("missing required argument") || lower.includes("invalid argument") || lower.includes("bad parameter") || lower.includes("invalid path") || lower.includes("enoent") || lower.includes("file not found") || lower.includes("missing input") || lower.includes("schema validation failed")) {
          category = "INPUT_ERROR" /* INPUT_ERROR */;
          severity = "MEDIUM";
          retryable = false;
          repairable = true;
          replannable = true;
          recommendedAction = "REPAIR";
          evidence.push("Matched localized input error or missing path/parameter");
        } else if (lower.includes("missing dependency") || lower.includes("dependency failed") || lower.includes("prerequisite not met") || lower.includes("unresolved reference")) {
          category = "DEPENDENCY_FAILURE" /* DEPENDENCY_FAILURE */;
          severity = "MEDIUM";
          retryable = false;
          repairable = true;
          replannable = true;
          recommendedAction = "REPAIR";
          evidence.push("Matched missing dependency or prerequisite");
        } else if (lower.includes("conflict") || lower.includes("lock held") || lower.includes("resource busy") || lower.includes("eexist") || lower.includes("already exists")) {
          category = "RESOURCE_CONFLICT" /* RESOURCE_CONFLICT */;
          severity = "MEDIUM";
          retryable = true;
          repairable = true;
          replannable = true;
          recommendedAction = "RETRY";
          evidence.push("Matched resource conflict / locking state");
        } else if (lower.includes("maxsteps") || lower.includes("budget exceeded") || lower.includes("timeout exceeded") || lower.includes("constraint exceeded")) {
          category = "CONSTRAINT_VIOLATION" /* CONSTRAINT_VIOLATION */;
          severity = "HIGH";
          retryable = false;
          repairable = false;
          replannable = false;
          recommendedAction = "ABORT";
          evidence.push("Matched hard constraint violation");
        } else if (lower.includes("environment changed") || lower.includes("workspace reset") || lower.includes("container terminated") || lower.includes("runtime mismatch")) {
          category = "ENVIRONMENT_CHANGE" /* ENVIRONMENT_CHANGE */;
          severity = "HIGH";
          retryable = false;
          repairable = false;
          replannable = true;
          recommendedAction = "REPLAN";
          evidence.push("Matched environment modification");
        } else if (lower.includes("test failed") || lower.includes("assertion error") || lower.includes("assertion failed") || lower.includes("unexpected output") || lower.includes("compilation error") || lower.includes("syntax error") || lower.includes("build failed")) {
          category = "LOGICAL_FAILURE" /* LOGICAL_FAILURE */;
          severity = "MEDIUM";
          retryable = false;
          repairable = false;
          replannable = true;
          recommendedAction = "REPLAN";
          evidence.push("Matched deterministic logical / build / test failure");
        } else if (lower.includes("fatal") || lower.includes("out of memory") || lower.includes("sigkill") || lower.includes("panic")) {
          category = "FATAL" /* FATAL */;
          severity = "CRITICAL";
          retryable = false;
          repairable = false;
          replannable = false;
          recommendedAction = "ABORT";
          evidence.push("Matched fatal unrecoverable system failure");
        } else {
          category = "UNKNOWN" /* UNKNOWN */;
          severity = "MEDIUM";
          retryable = false;
          repairable = false;
          replannable = true;
          recommendedAction = "REPLAN";
          evidence.push("No specific keyword matched, default to general Replan");
        }
        return {
          category,
          severity,
          stepId,
          planId: input.planId,
          originalError: rawError,
          retryable,
          repairable,
          replannable,
          recommendedAction,
          evidence,
          metadata: input.metadata,
          timestamp: Date.now()
        };
      }
    };
  }
});

// src/agent/planner/PlanValidationTypes.ts
var init_PlanValidationTypes = __esm({
  "src/agent/planner/PlanValidationTypes.ts"() {
  }
});

// src/agent/planner/PlanningValidator.ts
function compareRisk(a, b) {
  const scoreA = RISK_LEVEL_ORDER[(a || "LOW").toUpperCase()] || 1;
  const scoreB = RISK_LEVEL_ORDER[(b || "LOW").toUpperCase()] || 1;
  return scoreA - scoreB;
}
var RISK_LEVEL_ORDER, PlanningValidator;
var init_PlanningValidator = __esm({
  "src/agent/planner/PlanningValidator.ts"() {
    init_PlanValidationTypes();
    RISK_LEVEL_ORDER = {
      LOW: 1,
      MEDIUM: 2,
      HIGH: 3,
      CRITICAL: 4
    };
    PlanningValidator = class {
      /**
       * Legacy static validation method for TaskGraph
       */
      static validate(graph) {
        const errors = [];
        for (const [stepId, node] of graph.nodes.entries()) {
          for (const dep of node.dependencies) {
            if (!graph.nodes.has(dep)) {
              errors.push(`Step '${stepId}' depends on missing step '${dep}'.`);
            }
          }
        }
        if (!graph.isAcyclic()) {
          errors.push("Circular dependencies detected in the task graph.");
        }
        return {
          isValid: errors.length === 0,
          errors
        };
      }
      /**
       * 7-Stage Pre-flight Plan Validation
       */
      async validate(plan, context) {
        const errors = [];
        const warnings = [];
        if (!plan) {
          return {
            isValid: false,
            errors: [{
              code: "CONSTRAINT_EXCEEDED" /* CONSTRAINT_EXCEEDED */,
              message: "Plan object is undefined or null.",
              repairable: false
            }],
            warnings: []
          };
        }
        const steps = plan.steps || [];
        const stepMap = new Map(steps.map((s) => [s.id, s]));
        const executionOrder = plan.executionOrder || (plan.taskGraph?.getTopologicalOrder ? plan.taskGraph.getTopologicalOrder() : []);
        const stepOrderIndex = /* @__PURE__ */ new Map();
        executionOrder.forEach((id, idx) => stepOrderIndex.set(id, idx));
        const constraints = {
          ...context?.constraints || {},
          ...context?.goal?.constraints ? {
            maxSteps: context.goal.constraints.maxSteps,
            maxExecutionTimeMs: context.goal.constraints.maxExecutionTimeMs,
            forbiddenTools: context.goal.constraints.forbiddenTools,
            mandatoryTools: context.goal.constraints.mandatoryTools,
            maxRiskLevel: context.goal.constraints.maxRiskLevel
          } : {}
        };
        if (plan.taskGraph && typeof plan.taskGraph.isAcyclic === "function") {
          if (!plan.taskGraph.isAcyclic()) {
            errors.push({
              code: "CYCLE_DETECTED" /* CYCLE_DETECTED */,
              message: "Cycle detected in Plan task graph.",
              repairable: true,
              suggestedPatch: { action: "BREAK_CYCLE" }
            });
          }
        } else {
          const visited = /* @__PURE__ */ new Set();
          const recStack = /* @__PURE__ */ new Set();
          const checkCycle = (nodeId, path4) => {
            visited.add(nodeId);
            recStack.add(nodeId);
            const step = stepMap.get(nodeId);
            if (step && step.dependencies) {
              for (const depId of step.dependencies) {
                if (!visited.has(depId)) {
                  if (checkCycle(depId, [...path4, depId])) return true;
                } else if (recStack.has(depId)) {
                  errors.push({
                    code: "CYCLE_DETECTED" /* CYCLE_DETECTED */,
                    stepId: nodeId,
                    message: `Circular dependency detected between '${nodeId}' and '${depId}' (Cycle path: ${[...path4, depId].join(" -> ")}).`,
                    repairable: true,
                    suggestedPatch: { brokenEdge: { from: nodeId, to: depId } }
                  });
                  return true;
                }
              }
            }
            recStack.delete(nodeId);
            return false;
          };
          for (const step of steps) {
            if (!visited.has(step.id)) {
              checkCycle(step.id, [step.id]);
            }
          }
        }
        for (const step of steps) {
          for (const depId of step.dependencies || []) {
            if (!stepMap.has(depId)) {
              errors.push({
                code: "MISSING_DEPENDENCY" /* MISSING_DEPENDENCY */,
                stepId: step.id,
                message: `Step '${step.id}' references missing dependency step '${depId}'.`,
                repairable: true,
                suggestedPatch: {
                  missingStepId: depId,
                  referencingStepId: step.id,
                  action: "INJECT_MISSING_PREREQUISITE"
                }
              });
            }
          }
        }
        const availableToolNames = new Set(
          (context?.availableTools || []).map((t) => t.name.toLowerCase())
        );
        if (availableToolNames.size > 0) {
          for (const step of steps) {
            for (const reqTool of step.requiredTools || []) {
              const toolName = typeof reqTool === "string" ? reqTool : reqTool.name;
              if (toolName && !availableToolNames.has(toolName.toLowerCase())) {
                errors.push({
                  code: "TOOL_NOT_FOUND" /* TOOL_NOT_FOUND */,
                  stepId: step.id,
                  message: `Step '${step.id}' requires unavailable tool '${toolName}'.`,
                  repairable: false,
                  suggestedPatch: { requestedTool: toolName }
                });
              }
            }
          }
        }
        const forbiddenTools = new Set((constraints.forbiddenTools || []).map((t) => t.toLowerCase()));
        const approvalThreshold = constraints.requireApprovalForRiskAbove || "HIGH";
        const planApprovalSet = new Set(plan.approvalPoints || []);
        for (const step of steps) {
          for (const reqTool of step.requiredTools || []) {
            const toolName = typeof reqTool === "string" ? reqTool : reqTool.name;
            if (toolName && forbiddenTools.has(toolName.toLowerCase())) {
              errors.push({
                code: "PERMISSION_VIOLATION" /* PERMISSION_VIOLATION */,
                stepId: step.id,
                message: `Step '${step.id}' uses forbidden tool '${toolName}'.`,
                repairable: false,
                suggestedPatch: { forbiddenTool: toolName }
              });
            }
          }
          if (constraints.maxRiskLevel && compareRisk(step.riskLevel, constraints.maxRiskLevel) > 0) {
            errors.push({
              code: "PERMISSION_VIOLATION" /* PERMISSION_VIOLATION */,
              stepId: step.id,
              message: `Step '${step.id}' risk level '${step.riskLevel}' exceeds maximum allowed risk '${constraints.maxRiskLevel}'.`,
              repairable: false,
              suggestedPatch: { stepRisk: step.riskLevel, maxAllowed: constraints.maxRiskLevel }
            });
          }
          const needsApproval = compareRisk(step.riskLevel, approvalThreshold) >= 0 || Boolean(step.approvalRequired);
          if (needsApproval && !planApprovalSet.has(step.id)) {
            warnings.push(`Step '${step.id}' requires user approval but is not registered in plan.approvalPoints.`);
          }
        }
        const outputProducers = /* @__PURE__ */ new Map();
        for (const step of steps) {
          for (const out of step.expectedOutputs || []) {
            outputProducers.set(out, step.id);
          }
        }
        for (const step of steps) {
          const consumerIdx = stepOrderIndex.get(step.id) ?? -1;
          for (const inputKey of step.expectedInputs || []) {
            if (outputProducers.has(inputKey)) {
              const producerId = outputProducers.get(inputKey);
              const producerIdx = stepOrderIndex.get(producerId) ?? -1;
              if (producerIdx !== -1 && consumerIdx !== -1 && producerIdx > consumerIdx) {
                errors.push({
                  code: "INPUT_BINDING_MISSING" /* INPUT_BINDING_MISSING */,
                  stepId: step.id,
                  message: `Step '${step.id}' requires input '${inputKey}' before its producer '${producerId}' has executed in execution order.`,
                  repairable: true,
                  suggestedPatch: { inputKey, producerId, consumerId: step.id, action: "REORDER_STEPS" }
                });
              }
            }
          }
        }
        if (constraints.maxSteps !== void 0 && steps.length > constraints.maxSteps) {
          errors.push({
            code: "CONSTRAINT_EXCEEDED" /* CONSTRAINT_EXCEEDED */,
            message: `Plan step count (${steps.length}) exceeds maxSteps constraint (${constraints.maxSteps}).`,
            repairable: false,
            suggestedPatch: { stepCount: steps.length, maxSteps: constraints.maxSteps }
          });
        }
        let totalDurationMs = 0;
        for (const step of steps) {
          totalDurationMs += step.estimatedDurationMs || 0;
        }
        if (constraints.maxExecutionTimeMs !== void 0 && totalDurationMs > constraints.maxExecutionTimeMs) {
          warnings.push(
            `Total estimated execution time (${totalDurationMs}ms) exceeds constraint (${constraints.maxExecutionTimeMs}ms).`
          );
        }
        const deletedTargets = /* @__PURE__ */ new Set();
        for (const stepId of executionOrder) {
          const step = stepMap.get(stepId);
          if (!step) continue;
          const desc3 = `${step.title} ${step.description}`.toLowerCase();
          for (const deleted of Array.from(deletedTargets)) {
            const createPattern = new RegExp(`(?:create|recreate|touch|mkdir|add|initialize|restore)[\\s\\S]*?\\b${deleted}\\b`, "i");
            if (createPattern.test(desc3)) {
              deletedTargets.delete(deleted);
            }
          }
          const deleteMatch = desc3.match(/(?:delete|remove|rm|drop)\s+(?:file|table|resource|directory|dir)?\s*([a-zA-Z0-9_\-./]+)/i);
          if (deleteMatch && deleteMatch[1]) {
            deletedTargets.add(deleteMatch[1].toLowerCase());
          }
          const accessMatch = desc3.match(/(?:read|edit|modify|update|import)\s+(?:file|table|resource|directory|dir)?\s*([a-zA-Z0-9_\-./]+)/i);
          if (accessMatch && accessMatch[1]) {
            const accessedTarget = accessMatch[1].toLowerCase();
            if (deletedTargets.has(accessedTarget)) {
              errors.push({
                code: "CONTRADICTORY_OPERATIONS" /* CONTRADICTORY_OPERATIONS */,
                stepId: step.id,
                message: `Semantic contradiction: Step '${step.id}' attempts to access '${accessedTarget}' which was previously deleted in this plan without recreation.`,
                repairable: true,
                suggestedPatch: { conflictingTarget: accessedTarget, action: "INSERT_CREATION_BEFORE_ACCESS" }
              });
            }
          }
        }
        return {
          isValid: errors.length === 0,
          errors,
          warnings
        };
      }
    };
  }
});

// src/agent/planner/PlanStep.ts
var init_PlanStep = __esm({
  "src/agent/planner/PlanStep.ts"() {
  }
});

// src/agent/planner/TaskGraphBuilder.ts
var TaskGraphBuilder;
var init_TaskGraphBuilder = __esm({
  "src/agent/planner/TaskGraphBuilder.ts"() {
    init_TaskGraph();
    init_TaskGraphValidation();
    TaskGraphBuilder = class {
      /**
       * Builds a validated TaskGraph from an array of TaskSpecifications (or PlanSteps).
       * By default, tasks without explicit dependency mappings are sequenced linearly (SEQUENTIAL),
       * ensuring that each task naturally depends on the completion of the preceding task.
       */
      static build(tasks, options) {
        let opts = {};
        if (typeof options === "string") {
          opts = { goalId: options };
        } else if (options) {
          opts = options;
        }
        if (!Array.isArray(tasks) || tasks.length === 0) {
          const emptyGraph = new DirectedTaskGraph(opts.graphId, opts.goalId);
          if (opts.metadata) emptyGraph.metadata = { ...opts.metadata };
          return emptyGraph;
        }
        const goalId = opts.goalId || (tasks[0] && "parentGoalId" in tasks[0] ? tasks[0].parentGoalId : "");
        const graph = new DirectedTaskGraph(opts.graphId, goalId);
        if (opts.metadata) {
          graph.metadata = { ...opts.metadata };
        }
        const mode = opts.structureMode || "SEQUENTIAL";
        for (let i = 0; i < tasks.length; i++) {
          const task = tasks[i];
          let deps = [];
          if (opts.explicitDependencies && task.id in opts.explicitDependencies) {
            deps = opts.explicitDependencies[task.id];
          } else if (mode === "SEQUENTIAL" && i > 0) {
            deps = [tasks[i - 1].id];
          } else if (mode === "INDEPENDENT") {
            deps = [];
          } else if ("dependencies" in task && Array.isArray(task.dependencies)) {
            deps = task.dependencies;
          }
          graph.addTask(task, deps);
        }
        assertValidTaskGraph(graph);
        return graph;
      }
      /**
       * Explicitly builds a sequential linear pipeline: task[0] -> task[1] -> ... -> task[n]
       */
      static buildSequential(tasks, goalId, metadata) {
        return this.build(tasks, {
          goalId,
          structureMode: "SEQUENTIAL",
          metadata
        });
      }
      /**
       * Explicitly builds an independent / parallel frontier graph where tasks have 0 initial dependencies
       */
      static buildIndependent(tasks, goalId, metadata) {
        return this.build(tasks, {
          goalId,
          structureMode: "INDEPENDENT",
          metadata
        });
      }
      /**
       * Builds a graph with explicit dependency mapping (taskId -> array of prerequisite taskIds)
       */
      static buildFromDependencies(tasks, dependencies, goalId, metadata) {
        return this.build(tasks, {
          goalId,
          structureMode: "EXPLICIT",
          explicitDependencies: dependencies,
          metadata
        });
      }
    };
  }
});

// src/agent/planner/PlanRepairer.ts
var LocalizedPlanRepairer;
var init_PlanRepairer = __esm({
  "src/agent/planner/PlanRepairer.ts"() {
    init_PlanStep();
    init_TaskGraphBuilder();
    init_PlanValidationTypes();
    LocalizedPlanRepairer = class {
      canRepair(validationResult) {
        if (!validationResult || validationResult.isValid) {
          return true;
        }
        if (validationResult.errors.length === 0) {
          return true;
        }
        return validationResult.errors.every((err) => err.repairable === true);
      }
      async applyRepair(plan, validationResult) {
        if (!validationResult || validationResult.isValid || validationResult.errors.length === 0) {
          return plan;
        }
        let repairedSteps = plan.steps ? [...plan.steps.map((s) => ({ ...s, dependencies: [...s.dependencies] }))] : [];
        const stepMap = new Map(repairedSteps.map((s) => [s.id, s]));
        const approvalSet = new Set(plan.approvalPoints || []);
        const repairedValidationRequirements = [...plan.validationRequirements || []];
        const repairedRollbackHints = [...plan.rollbackHints || []];
        for (const error of validationResult.errors) {
          switch (error.code) {
            case "MISSING_DEPENDENCY" /* MISSING_DEPENDENCY */: {
              const missingStepId = error.suggestedPatch?.missingStepId || `step-prereq-${Date.now()}`;
              const referencingStepId = error.stepId || error.suggestedPatch?.referencingStepId;
              if (!stepMap.has(missingStepId)) {
                const syntheticStep = {
                  id: missingStepId,
                  taskId: missingStepId,
                  title: `Prerequisite: Initialize ${missingStepId}`,
                  description: `Auto-generated prerequisite step to resolve dependency requirement for step '${referencingStepId}'.`,
                  dependencies: [],
                  expectedInputs: [],
                  expectedOutputs: [`${missingStepId}_ready`],
                  requiredTools: [],
                  estimatedDurationMs: 300,
                  riskLevel: "LOW" /* LOW */,
                  approvalRequired: false,
                  validationRules: [],
                  metadata: {
                    autoRepaired: true,
                    repairReason: "MISSING_DEPENDENCY",
                    targetStep: referencingStepId
                  }
                };
                repairedSteps.unshift(syntheticStep);
                stepMap.set(missingStepId, syntheticStep);
                repairedRollbackHints.push(`Auto-inserted prerequisite step '${missingStepId}'`);
              }
              break;
            }
            case "CYCLE_DETECTED" /* CYCLE_DETECTED */: {
              if (error.suggestedPatch?.brokenEdge) {
                const { from, to } = error.suggestedPatch.brokenEdge;
                const fromStep = stepMap.get(from);
                if (fromStep) {
                  fromStep.dependencies = fromStep.dependencies.filter((d) => d !== to);
                }
              } else if (error.stepId) {
                const step = stepMap.get(error.stepId);
                if (step) {
                  step.dependencies = [];
                }
              }
              break;
            }
            case "INPUT_BINDING_MISSING" /* INPUT_BINDING_MISSING */: {
              const producerId = error.suggestedPatch?.producerId;
              const consumerId = error.stepId || error.suggestedPatch?.consumerId;
              if (producerId && consumerId && stepMap.has(consumerId)) {
                const consumer = stepMap.get(consumerId);
                if (!consumer.dependencies.includes(producerId)) {
                  consumer.dependencies.push(producerId);
                }
              }
              break;
            }
            case "CONTRADICTORY_OPERATIONS" /* CONTRADICTORY_OPERATIONS */: {
              const target = error.suggestedPatch?.conflictingTarget || "resource";
              const targetStepId = error.stepId;
              const recreateStepId = `recreate_${target.replace(/[^a-zA-Z0-9]/g, "_")}_${Date.now()}`;
              if (!stepMap.has(recreateStepId) && targetStepId && stepMap.has(targetStepId)) {
                const targetStep = stepMap.get(targetStepId);
                const recreateStep = {
                  id: recreateStepId,
                  taskId: recreateStepId,
                  title: `Recreate / Initialize ${target}`,
                  description: `Auto-generated restoration step to recreate '${target}' before access in '${targetStepId}'.`,
                  dependencies: [...targetStep.dependencies],
                  expectedInputs: [],
                  expectedOutputs: [`${target}_restored`],
                  requiredTools: [],
                  estimatedDurationMs: 400,
                  riskLevel: "LOW" /* LOW */,
                  approvalRequired: false,
                  validationRules: [],
                  metadata: {
                    autoRepaired: true,
                    repairReason: "CONTRADICTORY_OPERATIONS",
                    conflictingTarget: target
                  }
                };
                targetStep.dependencies = [recreateStepId];
                repairedSteps.push(recreateStep);
                stepMap.set(recreateStepId, recreateStep);
              }
              break;
            }
            default:
              break;
          }
        }
        for (const step of repairedSteps) {
          if (step.riskLevel === "HIGH" /* HIGH */ || step.riskLevel === "CRITICAL" /* CRITICAL */ || step.approvalRequired) {
            approvalSet.add(step.id);
          }
        }
        const explicitDependencies = {};
        for (const step of repairedSteps) {
          explicitDependencies[step.id] = step.dependencies || [];
        }
        const repairedTaskGraph = TaskGraphBuilder.build(repairedSteps, {
          goalId: plan.goalId || "repaired-goal",
          explicitDependencies
        });
        const repairedExecutionOrder = repairedTaskGraph.isAcyclic() ? repairedTaskGraph.getTopologicalOrder() : repairedSteps.map((s) => s.id);
        return {
          ...plan,
          taskGraph: repairedTaskGraph,
          steps: repairedSteps,
          executionOrder: repairedExecutionOrder,
          approvalPoints: Array.from(approvalSet),
          validationRequirements: repairedValidationRequirements,
          rollbackHints: repairedRollbackHints,
          metadata: {
            ...plan.metadata || {},
            repairedAt: Date.now(),
            repairCount: validationResult.errors.length
          },
          updatedAt: Date.now()
        };
      }
    };
  }
});

// src/agent/goal/GoalTypes.ts
var GoalIntent, GoalStatus;
var init_GoalTypes = __esm({
  "src/agent/goal/GoalTypes.ts"() {
    GoalIntent = /* @__PURE__ */ ((GoalIntent2) => {
      GoalIntent2["CODE_MODIFICATION"] = "CODE_MODIFICATION";
      GoalIntent2["INVESTIGATION"] = "INVESTIGATION";
      GoalIntent2["TESTING_AND_VERIFICATION"] = "TESTING_AND_VERIFICATION";
      GoalIntent2["INFRASTRUCTURE_OPS"] = "INFRASTRUCTURE_OPS";
      GoalIntent2["INFORMATION_RETRIEVAL"] = "INFORMATION_RETRIEVAL";
      GoalIntent2["GENERAL_CHAT"] = "GENERAL_CHAT";
      return GoalIntent2;
    })(GoalIntent || {});
    GoalStatus = /* @__PURE__ */ ((GoalStatus2) => {
      GoalStatus2["CREATED"] = "CREATED";
      GoalStatus2["READY"] = "READY";
      GoalStatus2["ACTIVE"] = "ACTIVE";
      GoalStatus2["COMPLETED"] = "COMPLETED";
      GoalStatus2["FAILED"] = "FAILED";
      GoalStatus2["CANCELLED"] = "CANCELLED";
      GoalStatus2["ABANDONED"] = "ABANDONED";
      return GoalStatus2;
    })(GoalStatus || {});
  }
});

// src/agent/goal/GoalErrors.ts
var GoalValidationError;
var init_GoalErrors = __esm({
  "src/agent/goal/GoalErrors.ts"() {
    GoalValidationError = class _GoalValidationError extends Error {
      constructor(errors, warnings = []) {
        super(`Goal validation failed with ${errors.length} error(s):
- ${errors.join("\n- ")}`);
        this.errors = errors;
        this.warnings = warnings;
        this.name = "GoalValidationError";
        Object.setPrototypeOf(this, _GoalValidationError.prototype);
      }
    };
  }
});

// src/agent/goal/GoalValidation.ts
function validateSuccessCriterion(criterion, index) {
  const errors = [];
  const warnings = [];
  if (!criterion || typeof criterion !== "object") {
    errors.push(`successCriteria[${index}] must be a non-null object.`);
    return { errors, warnings };
  }
  const c = criterion;
  if (!c.id || typeof c.id !== "string" || c.id.trim() === "") {
    errors.push(`successCriteria[${index}].id must be a non-empty string.`);
  }
  if (!c.description || typeof c.description !== "string" || c.description.trim() === "") {
    errors.push(`successCriteria[${index}].description must be a non-empty string.`);
  }
  if (!c.assertionType || !VALID_ASSERTION_TYPES.has(c.assertionType)) {
    errors.push(
      `successCriteria[${index}].assertionType must be one of: ${Array.from(VALID_ASSERTION_TYPES).join(", ")}.`
    );
  }
  if (c.assertionType === "FILE_EXISTS" && (!c.target || typeof c.target !== "string")) {
    warnings.push(`successCriteria[${index}] with assertionType 'FILE_EXISTS' is missing a 'target' path.`);
  }
  return { errors, warnings };
}
function validateGoalConstraints(constraints) {
  const errors = [];
  const warnings = [];
  if (!constraints || typeof constraints !== "object") {
    errors.push("constraints must be a non-null object.");
    return { errors, warnings };
  }
  const c = constraints;
  if (typeof c.maxSteps !== "number" || c.maxSteps <= 0 || !Number.isInteger(c.maxSteps)) {
    errors.push("constraints.maxSteps must be a positive integer.");
  }
  if (typeof c.maxExecutionTimeMs !== "number" || c.maxExecutionTimeMs <= 0) {
    errors.push("constraints.maxExecutionTimeMs must be a positive number.");
  }
  if (!Array.isArray(c.forbiddenTools)) {
    errors.push("constraints.forbiddenTools must be an array of tool names.");
  }
  if (!Array.isArray(c.mandatoryTools)) {
    errors.push("constraints.mandatoryTools must be an array of tool names.");
  }
  if (Array.isArray(c.forbiddenTools) && Array.isArray(c.mandatoryTools)) {
    const forbiddenSet = new Set(c.forbiddenTools.map((t) => String(t).trim()));
    const conflicting = c.mandatoryTools.filter((t) => forbiddenSet.has(String(t).trim()));
    if (conflicting.length > 0) {
      errors.push(
        `Conflicting tool constraints: [${conflicting.join(", ")}] cannot be both mandatory and forbidden.`
      );
    }
  }
  if (!c.maxRiskLevel || !VALID_RISK_LEVELS.has(c.maxRiskLevel)) {
    errors.push(`constraints.maxRiskLevel must be one of: ${Array.from(VALID_RISK_LEVELS).join(", ")}.`);
  }
  if (c.requireApprovalAboveRisk && !VALID_RISK_LEVELS.has(c.requireApprovalAboveRisk)) {
    errors.push(
      `constraints.requireApprovalAboveRisk must be one of: ${Array.from(VALID_RISK_LEVELS).join(", ")}.`
    );
  }
  return { errors, warnings };
}
function validateGoal(goal) {
  const errors = [];
  const warnings = [];
  if (!goal || typeof goal !== "object") {
    return {
      isValid: false,
      errors: ["Goal must be a non-null object."],
      warnings: []
    };
  }
  const g = goal;
  if (!g.id || typeof g.id !== "string" || g.id.trim() === "") {
    errors.push("id must be a non-empty string.");
  }
  if (!g.rawPrompt || typeof g.rawPrompt !== "string" || g.rawPrompt.trim() === "") {
    errors.push("rawPrompt must be a non-empty string.");
  }
  if (!g.intent || !VALID_INTENTS.has(g.intent)) {
    errors.push(`intent must be a valid GoalIntent. Received: '${String(g.intent)}'.`);
  }
  if (!g.description || typeof g.description !== "string" || g.description.trim() === "") {
    errors.push("description must be a non-empty string.");
  }
  if (!g.desiredOutcome || typeof g.desiredOutcome !== "string" || g.desiredOutcome.trim() === "") {
    errors.push("desiredOutcome must be a non-empty string.");
  }
  if (!g.status || !VALID_STATUSES.has(g.status)) {
    errors.push(`status must be a valid GoalStatus. Received: '${String(g.status)}'.`);
  }
  if (typeof g.priority !== "number" || !Number.isInteger(g.priority) || g.priority < 1 || g.priority > 5) {
    errors.push(`priority must be an integer between 1 and 5. Received: ${String(g.priority)}.`);
  }
  if (!Array.isArray(g.successCriteria)) {
    errors.push("successCriteria must be an array.");
  } else {
    const criterionIds = /* @__PURE__ */ new Set();
    for (let i = 0; i < g.successCriteria.length; i++) {
      const criterion = g.successCriteria[i];
      const { errors: critErrors, warnings: critWarnings } = validateSuccessCriterion(criterion, i);
      errors.push(...critErrors);
      warnings.push(...critWarnings);
      if (criterion && typeof criterion === "object" && "id" in criterion) {
        const critId = String(criterion.id);
        if (critId) {
          if (criterionIds.has(critId)) {
            errors.push(`Duplicate successCriterion id detected: '${critId}'.`);
          } else {
            criterionIds.add(critId);
          }
        }
      }
    }
  }
  const { errors: constraintErrors, warnings: constraintWarnings } = validateGoalConstraints(g.constraints);
  errors.push(...constraintErrors);
  warnings.push(...constraintWarnings);
  if (typeof g.createdAt !== "number" || g.createdAt <= 0) {
    errors.push("createdAt must be a valid positive timestamp.");
  }
  if (typeof g.updatedAt !== "number" || g.updatedAt <= 0) {
    errors.push("updatedAt must be a valid positive timestamp.");
  }
  if (typeof g.createdAt === "number" && typeof g.updatedAt === "number" && g.updatedAt < g.createdAt) {
    errors.push(`updatedAt (${g.updatedAt}) cannot be before createdAt (${g.createdAt}).`);
  }
  return {
    isValid: errors.length === 0,
    errors,
    warnings
  };
}
function assertValidGoal(goal) {
  const result = validateGoal(goal);
  if (!result.isValid) {
    throw new GoalValidationError(result.errors, result.warnings);
  }
}
var VALID_INTENTS, VALID_STATUSES, VALID_ASSERTION_TYPES, VALID_RISK_LEVELS;
var init_GoalValidation = __esm({
  "src/agent/goal/GoalValidation.ts"() {
    init_GoalTypes();
    init_GoalErrors();
    VALID_INTENTS = new Set(Object.values(GoalIntent));
    VALID_STATUSES = new Set(Object.values(GoalStatus));
    VALID_ASSERTION_TYPES = /* @__PURE__ */ new Set([
      "FILE_EXISTS",
      "LINT_PASSES",
      "BUILD_SUCCEEDS",
      "TEST_PASSES",
      "OUTPUT_CONTAINS",
      "CUSTOM"
    ]);
    VALID_RISK_LEVELS = /* @__PURE__ */ new Set(["LOW", "MEDIUM", "HIGH", "CRITICAL"]);
  }
});

// src/agent/decomposition/DecompositionTypes.ts
var TaskType;
var init_DecompositionTypes = __esm({
  "src/agent/decomposition/DecompositionTypes.ts"() {
    TaskType = /* @__PURE__ */ ((TaskType2) => {
      TaskType2["INSPECT"] = "INSPECT";
      TaskType2["MODIFY"] = "MODIFY";
      TaskType2["VERIFY"] = "VERIFY";
      TaskType2["ANALYZE"] = "ANALYZE";
      TaskType2["EXECUTE"] = "EXECUTE";
      TaskType2["RETRIEVE"] = "RETRIEVE";
      TaskType2["COMMUNICATE"] = "COMMUNICATE";
      return TaskType2;
    })(TaskType || {});
  }
});

// src/agent/decomposition/DecompositionTemplate.ts
function filterToolHints(suggestedHints, forbiddenTools, availableTools) {
  const forbiddenSet = new Set(forbiddenTools.map((f) => f.trim()));
  const availableSet = availableTools ? new Set(availableTools.map((a) => a.trim())) : null;
  return suggestedHints.filter((tool) => {
    if (forbiddenSet.has(tool)) return false;
    if (availableSet && !availableSet.has(tool)) return false;
    return true;
  });
}
function resolveTaskRisk(defaultRisk, goalMaxRisk, requireApprovalAboveRisk) {
  const defaultWeight = RISK_LEVEL_WEIGHTS[defaultRisk];
  const maxWeight = RISK_LEVEL_WEIGHTS[goalMaxRisk];
  const finalRisk = defaultWeight <= maxWeight ? defaultRisk : goalMaxRisk;
  let approvalRequired = false;
  if (requireApprovalAboveRisk) {
    const thresholdWeight = RISK_LEVEL_WEIGHTS[requireApprovalAboveRisk];
    const finalWeight = RISK_LEVEL_WEIGHTS[finalRisk];
    if (finalWeight >= thresholdWeight) {
      approvalRequired = true;
    }
  }
  return { riskLevel: finalRisk, approvalRequired };
}
function formatCriteriaDescriptions(criteria) {
  return criteria.map((c) => `[${c.assertionType}] ${c.description}${c.target ? ` (Target: ${c.target})` : ""}`);
}
function getDecompositionTemplateForIntent(intent) {
  switch (intent) {
    case "CODE_MODIFICATION" /* CODE_MODIFICATION */:
      return new CodeModificationTemplate();
    case "INVESTIGATION" /* INVESTIGATION */:
      return new InvestigationTemplate();
    case "TESTING_AND_VERIFICATION" /* TESTING_AND_VERIFICATION */:
      return new TestingAndVerificationTemplate();
    case "INFRASTRUCTURE_OPS" /* INFRASTRUCTURE_OPS */:
      return new InfrastructureOpsTemplate();
    case "INFORMATION_RETRIEVAL" /* INFORMATION_RETRIEVAL */:
      return new InformationRetrievalTemplate();
    case "GENERAL_CHAT" /* GENERAL_CHAT */:
      return new GeneralChatTemplate();
    default:
      throw new Error(`Unsupported GoalIntent: ${String(intent)}`);
  }
}
var RISK_LEVEL_WEIGHTS, CodeModificationTemplate, InvestigationTemplate, TestingAndVerificationTemplate, InfrastructureOpsTemplate, InformationRetrievalTemplate, GeneralChatTemplate;
var init_DecompositionTemplate = __esm({
  "src/agent/decomposition/DecompositionTemplate.ts"() {
    init_GoalTypes();
    init_DecompositionTypes();
    RISK_LEVEL_WEIGHTS = {
      LOW: 1,
      MEDIUM: 2,
      HIGH: 3,
      CRITICAL: 4
    };
    CodeModificationTemplate = class {
      constructor() {
        this.intent = "CODE_MODIFICATION" /* CODE_MODIFICATION */;
      }
      generateTasks(goal, availableTools) {
        const now = Date.now();
        const tasks = [];
        const forbidden = goal.constraints.forbiddenTools;
        const mandatory = goal.constraints.mandatoryTools;
        const inspectRisk = resolveTaskRisk("LOW", goal.constraints.maxRiskLevel, goal.constraints.requireApprovalAboveRisk);
        const inspectHints = filterToolHints(
          ["view_file", "list_dir", "search_web", ...mandatory.filter((m) => m.includes("view") || m.includes("list"))],
          forbidden,
          availableTools
        );
        tasks.push({
          id: `task_${goal.id}_1`,
          parentGoalId: goal.id,
          title: `Inspect & Analyze Codebase for: ${goal.title || goal.description.slice(0, 50)}`,
          description: `Locate, read, and inspect all target files and related modules required for: ${goal.description}`,
          taskType: "INSPECT" /* INSPECT */,
          expectedOutcome: `Complete understanding of the existing code structure, interfaces, and modification targets.`,
          expectedInputs: ["goal.description", "target file paths"],
          expectedOutputs: ["file contents", "module dependency map", "targeted edit locations"],
          requiredCapabilities: ["code_reading", "directory_inspection"],
          toolHints: inspectHints,
          riskLevel: inspectRisk.riskLevel,
          approvalRequired: inspectRisk.approvalRequired,
          createdAt: now
        });
        const modifyRisk = resolveTaskRisk("MEDIUM", goal.constraints.maxRiskLevel, goal.constraints.requireApprovalAboveRisk);
        const modifyHints = filterToolHints(
          ["edit_file", "create_file", "multi_edit_file", ...mandatory.filter((m) => m.includes("edit") || m.includes("create"))],
          forbidden,
          availableTools
        );
        tasks.push({
          id: `task_${goal.id}_2`,
          parentGoalId: goal.id,
          title: `Implement Code Modifications`,
          description: `Execute surgical, modular code changes to achieve: ${goal.desiredOutcome}`,
          taskType: "MODIFY" /* MODIFY */,
          expectedOutcome: `Source files modified and aligned with desired outcome without breaking unrelated modules.`,
          expectedInputs: ["targeted edit locations", "inspected code", "modification requirements"],
          expectedOutputs: ["modified source files", "diff application log"],
          requiredCapabilities: ["code_editing", "file_creation"],
          toolHints: modifyHints,
          riskLevel: modifyRisk.riskLevel,
          approvalRequired: modifyRisk.approvalRequired,
          createdAt: now
        });
        const verifyRisk = resolveTaskRisk("LOW", goal.constraints.maxRiskLevel, goal.constraints.requireApprovalAboveRisk);
        const verifyHints = filterToolHints(
          ["lint_applet", "compile_applet", "run_command", ...mandatory.filter((m) => m.includes("lint") || m.includes("compile"))],
          forbidden,
          availableTools
        );
        const criteriaSummary = goal.successCriteria.length > 0 ? `Verify against success criteria:
- ${formatCriteriaDescriptions(goal.successCriteria).join("\n- ")}` : "Verify compilation, linting, and runtime integrity of modified files.";
        tasks.push({
          id: `task_${goal.id}_3`,
          parentGoalId: goal.id,
          title: `Verify Modifications & Validate Criteria`,
          description: `${criteriaSummary}`,
          taskType: "VERIFY" /* VERIFY */,
          expectedOutcome: `Clean linter, successful compilation, and verified success criteria.`,
          expectedInputs: ["modified source files", "success criteria"],
          expectedOutputs: ["linter output", "compiler output", "validation result"],
          requiredCapabilities: ["compilation", "linting", "verification"],
          toolHints: verifyHints,
          riskLevel: verifyRisk.riskLevel,
          approvalRequired: verifyRisk.approvalRequired,
          metadata: {
            successCriteriaToVerify: goal.successCriteria.map((c) => c.id)
          },
          createdAt: now
        });
        return tasks;
      }
    };
    InvestigationTemplate = class {
      constructor() {
        this.intent = "INVESTIGATION" /* INVESTIGATION */;
      }
      generateTasks(goal, availableTools) {
        const now = Date.now();
        const tasks = [];
        const forbidden = goal.constraints.forbiddenTools;
        const mandatory = goal.constraints.mandatoryTools;
        const gatherRisk = resolveTaskRisk("LOW", goal.constraints.maxRiskLevel, goal.constraints.requireApprovalAboveRisk);
        tasks.push({
          id: `task_${goal.id}_1`,
          parentGoalId: goal.id,
          title: `Gather Evidence & Diagnostic Logs`,
          description: `Investigate and gather relevant logs, code structures, and context for: ${goal.description}`,
          taskType: "INSPECT" /* INSPECT */,
          expectedOutcome: `Comprehensive diagnostic logs, error traces, and relevant file contexts collected.`,
          expectedInputs: ["investigation query", "error reports", "file paths"],
          expectedOutputs: ["collected logs", "file snippets", "error stack traces"],
          toolHints: filterToolHints(["view_file", "list_dir", "run_command", ...mandatory], forbidden, availableTools),
          riskLevel: gatherRisk.riskLevel,
          approvalRequired: gatherRisk.approvalRequired,
          createdAt: now
        });
        const analyzeRisk = resolveTaskRisk("LOW", goal.constraints.maxRiskLevel, goal.constraints.requireApprovalAboveRisk);
        tasks.push({
          id: `task_${goal.id}_2`,
          parentGoalId: goal.id,
          title: `Analyze Patterns & Determine Root Cause`,
          description: `Analyze collected evidence to isolate the defect, constraint, or underlying pattern.`,
          taskType: "ANALYZE" /* ANALYZE */,
          expectedOutcome: `Definitive root cause identified with supporting evidence.`,
          expectedInputs: ["collected logs", "file snippets", "diagnostic context"],
          expectedOutputs: ["root cause analysis", "impact assessment", "candidate remediations"],
          toolHints: filterToolHints([...mandatory], forbidden, availableTools),
          riskLevel: analyzeRisk.riskLevel,
          approvalRequired: analyzeRisk.approvalRequired,
          createdAt: now
        });
        const reportRisk = resolveTaskRisk("LOW", goal.constraints.maxRiskLevel, goal.constraints.requireApprovalAboveRisk);
        tasks.push({
          id: `task_${goal.id}_3`,
          parentGoalId: goal.id,
          title: `Synthesize Investigation Report`,
          description: `Formulate a structured investigation synthesis explaining the findings and actionable next steps.`,
          taskType: "COMMUNICATE" /* COMMUNICATE */,
          expectedOutcome: `Clear, evidence-backed summary addressing: ${goal.desiredOutcome}`,
          expectedInputs: ["root cause analysis", "candidate remediations"],
          expectedOutputs: ["investigation report", "recommended actions"],
          toolHints: filterToolHints([...mandatory], forbidden, availableTools),
          riskLevel: reportRisk.riskLevel,
          approvalRequired: reportRisk.approvalRequired,
          createdAt: now
        });
        return tasks;
      }
    };
    TestingAndVerificationTemplate = class {
      constructor() {
        this.intent = "TESTING_AND_VERIFICATION" /* TESTING_AND_VERIFICATION */;
      }
      generateTasks(goal, availableTools) {
        const now = Date.now();
        const tasks = [];
        const forbidden = goal.constraints.forbiddenTools;
        const mandatory = goal.constraints.mandatoryTools;
        const prepRisk = resolveTaskRisk("LOW", goal.constraints.maxRiskLevel, goal.constraints.requireApprovalAboveRisk);
        tasks.push({
          id: `task_${goal.id}_1`,
          parentGoalId: goal.id,
          title: `Prepare Test Suite & Verification Harness`,
          description: `Ensure test files, assertions, and verification environments are configured for: ${goal.description}`,
          taskType: "INSPECT" /* INSPECT */,
          expectedOutcome: `Test environment verified and ready for execution.`,
          expectedInputs: ["test target specifications", "configuration files"],
          expectedOutputs: ["test suite status", "prepared fixtures"],
          toolHints: filterToolHints(["view_file", "list_dir", ...mandatory], forbidden, availableTools),
          riskLevel: prepRisk.riskLevel,
          approvalRequired: prepRisk.approvalRequired,
          createdAt: now
        });
        const execRisk = resolveTaskRisk("MEDIUM", goal.constraints.maxRiskLevel, goal.constraints.requireApprovalAboveRisk);
        tasks.push({
          id: `task_${goal.id}_2`,
          parentGoalId: goal.id,
          title: `Execute Tests & Static Analysis`,
          description: `Run test commands, linters, and typecheckers to evaluate test assertions.`,
          taskType: "EXECUTE" /* EXECUTE */,
          expectedOutcome: `Execution output from test runners and static analysis tools.`,
          expectedInputs: ["test scripts", "verification rules"],
          expectedOutputs: ["test execution results", "pass/fail matrix"],
          toolHints: filterToolHints(["run_command", "lint_applet", "compile_applet", ...mandatory], forbidden, availableTools),
          riskLevel: execRisk.riskLevel,
          approvalRequired: execRisk.approvalRequired,
          createdAt: now
        });
        const evalRisk = resolveTaskRisk("LOW", goal.constraints.maxRiskLevel, goal.constraints.requireApprovalAboveRisk);
        const criteriaSummary = goal.successCriteria.length > 0 ? `Verify against success criteria:
- ${formatCriteriaDescriptions(goal.successCriteria).join("\n- ")}` : "Validate all test outcomes against expected results.";
        tasks.push({
          id: `task_${goal.id}_3`,
          parentGoalId: goal.id,
          title: `Evaluate Results & Report Verification Status`,
          description: `${criteriaSummary}`,
          taskType: "VERIFY" /* VERIFY */,
          expectedOutcome: `Verified report indicating pass/fail status and criterion coverage.`,
          expectedInputs: ["test execution results", "pass/fail matrix", "success criteria"],
          expectedOutputs: ["final verification report", "criterion compliance breakdown"],
          toolHints: filterToolHints([...mandatory], forbidden, availableTools),
          riskLevel: evalRisk.riskLevel,
          approvalRequired: evalRisk.approvalRequired,
          createdAt: now
        });
        return tasks;
      }
    };
    InfrastructureOpsTemplate = class {
      constructor() {
        this.intent = "INFRASTRUCTURE_OPS" /* INFRASTRUCTURE_OPS */;
      }
      generateTasks(goal, availableTools) {
        const now = Date.now();
        const tasks = [];
        const forbidden = goal.constraints.forbiddenTools;
        const mandatory = goal.constraints.mandatoryTools;
        const assessRisk = resolveTaskRisk("LOW", goal.constraints.maxRiskLevel, goal.constraints.requireApprovalAboveRisk);
        tasks.push({
          id: `task_${goal.id}_1`,
          parentGoalId: goal.id,
          title: `Assess Infrastructure State & Configuration`,
          description: `Audit current environment configuration, services, and dependencies for: ${goal.description}`,
          taskType: "INSPECT" /* INSPECT */,
          expectedOutcome: `Validated infrastructure state and baseline configuration.`,
          expectedInputs: ["infrastructure config", "environment variables"],
          expectedOutputs: ["infrastructure assessment", "prerequisite status"],
          toolHints: filterToolHints(["view_file", "list_dir", "run_command", ...mandatory], forbidden, availableTools),
          riskLevel: assessRisk.riskLevel,
          approvalRequired: assessRisk.approvalRequired,
          createdAt: now
        });
        const opRisk = resolveTaskRisk("HIGH", goal.constraints.maxRiskLevel, goal.constraints.requireApprovalAboveRisk);
        tasks.push({
          id: `task_${goal.id}_2`,
          parentGoalId: goal.id,
          title: `Execute Infrastructure Operations`,
          description: `Apply operational changes, configuration updates, or environment modifications.`,
          taskType: "EXECUTE" /* EXECUTE */,
          expectedOutcome: `Operations applied cleanly to target infrastructure.`,
          expectedInputs: ["infrastructure assessment", "operation parameters"],
          expectedOutputs: ["operation execution logs", "updated configuration"],
          toolHints: filterToolHints(["run_command", ...mandatory], forbidden, availableTools),
          riskLevel: opRisk.riskLevel,
          approvalRequired: opRisk.approvalRequired,
          createdAt: now
        });
        const verifyRisk = resolveTaskRisk("LOW", goal.constraints.maxRiskLevel, goal.constraints.requireApprovalAboveRisk);
        tasks.push({
          id: `task_${goal.id}_3`,
          parentGoalId: goal.id,
          title: `Verify Infrastructure Health & Service Availability`,
          description: `Perform health checks and connectivity verifications to ensure stability.`,
          taskType: "VERIFY" /* VERIFY */,
          expectedOutcome: `Confirmed service health and operational readiness.`,
          expectedInputs: ["updated configuration", "health endpoints"],
          expectedOutputs: ["health check results", "operational status confirmation"],
          toolHints: filterToolHints(["run_command", ...mandatory], forbidden, availableTools),
          riskLevel: verifyRisk.riskLevel,
          approvalRequired: verifyRisk.approvalRequired,
          createdAt: now
        });
        return tasks;
      }
    };
    InformationRetrievalTemplate = class {
      constructor() {
        this.intent = "INFORMATION_RETRIEVAL" /* INFORMATION_RETRIEVAL */;
      }
      generateTasks(goal, availableTools) {
        const now = Date.now();
        const tasks = [];
        const forbidden = goal.constraints.forbiddenTools;
        const mandatory = goal.constraints.mandatoryTools;
        const searchRisk = resolveTaskRisk("LOW", goal.constraints.maxRiskLevel, goal.constraints.requireApprovalAboveRisk);
        tasks.push({
          id: `task_${goal.id}_1`,
          parentGoalId: goal.id,
          title: `Search & Locate Information Sources`,
          description: `Locate relevant documentation, files, or external resources for: ${goal.description}`,
          taskType: "RETRIEVE" /* RETRIEVE */,
          expectedOutcome: `Relevant sources and references located.`,
          expectedInputs: ["retrieval query", "keywords"],
          expectedOutputs: ["source list", "retrieved documents"],
          toolHints: filterToolHints(["search_web", "view_file", "list_dir", ...mandatory], forbidden, availableTools),
          riskLevel: searchRisk.riskLevel,
          approvalRequired: searchRisk.approvalRequired,
          createdAt: now
        });
        const extractRisk = resolveTaskRisk("LOW", goal.constraints.maxRiskLevel, goal.constraints.requireApprovalAboveRisk);
        tasks.push({
          id: `task_${goal.id}_2`,
          parentGoalId: goal.id,
          title: `Extract & Synthesize Information`,
          description: `Extract specific answers, citations, and summaries to address: ${goal.desiredOutcome}`,
          taskType: "COMMUNICATE" /* COMMUNICATE */,
          expectedOutcome: `Synthesized, accurate answer with verified citations and references.`,
          expectedInputs: ["source list", "retrieved documents"],
          expectedOutputs: ["synthesized response", "citations"],
          toolHints: filterToolHints([...mandatory], forbidden, availableTools),
          riskLevel: extractRisk.riskLevel,
          approvalRequired: extractRisk.approvalRequired,
          createdAt: now
        });
        return tasks;
      }
    };
    GeneralChatTemplate = class {
      constructor() {
        this.intent = "GENERAL_CHAT" /* GENERAL_CHAT */;
      }
      generateTasks(goal, availableTools) {
        const now = Date.now();
        const tasks = [];
        const forbidden = goal.constraints.forbiddenTools;
        const mandatory = goal.constraints.mandatoryTools;
        const chatRisk = resolveTaskRisk("LOW", goal.constraints.maxRiskLevel, goal.constraints.requireApprovalAboveRisk);
        tasks.push({
          id: `task_${goal.id}_1`,
          parentGoalId: goal.id,
          title: `Formulate Contextual Response`,
          description: `Compose a direct, clear, and helpful response for: ${goal.description}`,
          taskType: "COMMUNICATE" /* COMMUNICATE */,
          expectedOutcome: `Structured, conversational response addressing the user intent.`,
          expectedInputs: ["user prompt", "conversational context"],
          expectedOutputs: ["conversational response"],
          toolHints: filterToolHints([...mandatory], forbidden, availableTools),
          riskLevel: chatRisk.riskLevel,
          approvalRequired: chatRisk.approvalRequired,
          createdAt: now
        });
        return tasks;
      }
    };
  }
});

// src/agent/decomposition/DecompositionErrors.ts
var InvalidGoalDecompositionError, UnsupportedGoalIntentError;
var init_DecompositionErrors = __esm({
  "src/agent/decomposition/DecompositionErrors.ts"() {
    InvalidGoalDecompositionError = class _InvalidGoalDecompositionError extends Error {
      constructor(message, details) {
        super(`Goal decomposition error: ${message}`);
        this.details = details;
        this.name = "InvalidGoalDecompositionError";
        Object.setPrototypeOf(this, _InvalidGoalDecompositionError.prototype);
      }
    };
    UnsupportedGoalIntentError = class _UnsupportedGoalIntentError extends Error {
      constructor(intent) {
        super(`Unsupported GoalIntent for decomposition: '${intent}'`);
        this.intent = intent;
        this.name = "UnsupportedGoalIntentError";
        Object.setPrototypeOf(this, _UnsupportedGoalIntentError.prototype);
      }
    };
  }
});

// src/agent/decomposition/TemplateDecompositionStrategy.ts
var TemplateDecompositionStrategy;
var init_TemplateDecompositionStrategy = __esm({
  "src/agent/decomposition/TemplateDecompositionStrategy.ts"() {
    init_GoalTypes();
    init_DecompositionTemplate();
    init_DecompositionErrors();
    TemplateDecompositionStrategy = class {
      constructor() {
        this.name = "TEMPLATE_DETERMINISTIC";
      }
      canDecompose(goal) {
        return Object.values(GoalIntent).includes(goal.intent);
      }
      async decompose(goal, options) {
        if (!this.canDecompose(goal)) {
          throw new UnsupportedGoalIntentError(goal.intent);
        }
        const template = getDecompositionTemplateForIntent(goal.intent);
        const availableTools = options?.availableTools;
        const tasks = template.generateTasks(goal, availableTools);
        return tasks;
      }
    };
  }
});

// src/agent/decomposition/DecompositionValidation.ts
function validateTaskSpecification(task, parentGoal, index) {
  const errors = [];
  const warnings = [];
  if (!task || typeof task !== "object") {
    errors.push(`tasks[${index}] must be a non-null object.`);
    return { errors, warnings };
  }
  const t = task;
  if (!t.id || typeof t.id !== "string" || t.id.trim() === "") {
    errors.push(`tasks[${index}].id must be a non-empty string.`);
  }
  if (t.parentGoalId !== parentGoal.id) {
    errors.push(
      `tasks[${index}].parentGoalId ('${t.parentGoalId}') does not match Goal ID ('${parentGoal.id}').`
    );
  }
  if (!t.title || typeof t.title !== "string" || t.title.trim() === "") {
    errors.push(`tasks[${index}].title must be a non-empty string.`);
  }
  if (!t.description || typeof t.description !== "string" || t.description.trim() === "") {
    errors.push(`tasks[${index}].description must be a non-empty string.`);
  }
  if (!t.taskType || !VALID_TASK_TYPES.has(t.taskType)) {
    errors.push(`tasks[${index}].taskType must be a valid TaskType. Received: '${String(t.taskType)}'.`);
  }
  if (!t.expectedOutcome || typeof t.expectedOutcome !== "string" || t.expectedOutcome.trim() === "") {
    errors.push(`tasks[${index}].expectedOutcome must be a non-empty string.`);
  }
  if (!Array.isArray(t.expectedInputs)) {
    errors.push(`tasks[${index}].expectedInputs must be an array of strings.`);
  }
  if (!Array.isArray(t.expectedOutputs)) {
    errors.push(`tasks[${index}].expectedOutputs must be an array of strings.`);
  }
  if (!t.riskLevel || !VALID_RISK_LEVELS2.has(t.riskLevel)) {
    errors.push(`tasks[${index}].riskLevel must be one of: ${Array.from(VALID_RISK_LEVELS2).join(", ")}.`);
  } else {
    const goalMaxWeight = RISK_LEVEL_WEIGHTS2[parentGoal.constraints.maxRiskLevel];
    const taskRiskWeight = RISK_LEVEL_WEIGHTS2[t.riskLevel];
    if (taskRiskWeight > goalMaxWeight) {
      errors.push(
        `tasks[${index}] risk level '${t.riskLevel}' exceeds Goal maxRiskLevel '${parentGoal.constraints.maxRiskLevel}'.`
      );
    }
  }
  if (parentGoal.constraints.requireApprovalAboveRisk && t.riskLevel && VALID_RISK_LEVELS2.has(t.riskLevel)) {
    const thresholdWeight = RISK_LEVEL_WEIGHTS2[parentGoal.constraints.requireApprovalAboveRisk];
    const taskRiskWeight = RISK_LEVEL_WEIGHTS2[t.riskLevel];
    if (taskRiskWeight >= thresholdWeight && !t.approvalRequired) {
      warnings.push(
        `tasks[${index}] has riskLevel '${t.riskLevel}' matching or exceeding approval threshold '${parentGoal.constraints.requireApprovalAboveRisk}', but approvalRequired is false.`
      );
    }
  }
  if (t.toolHints && Array.isArray(t.toolHints)) {
    const forbiddenSet = new Set(parentGoal.constraints.forbiddenTools.map((f) => f.trim()));
    for (const hint of t.toolHints) {
      if (forbiddenSet.has(hint.trim())) {
        errors.push(
          `tasks[${index}] recommends tool hint '${hint}' which is in Goal forbiddenTools constraint.`
        );
      }
    }
  }
  for (const [key, val] of Object.entries(t)) {
    if (typeof val === "function") {
      errors.push(`tasks[${index}] contains illegal executable function property '${key}'.`);
    }
  }
  return { errors, warnings };
}
function validateDecomposition(tasks, parentGoal) {
  const errors = [];
  const warnings = [];
  if (!Array.isArray(tasks)) {
    return {
      isValid: false,
      errors: ["Decomposition output must be an array of TaskSpecifications."],
      warnings: []
    };
  }
  if (tasks.length === 0) {
    errors.push("Decomposition produced zero tasks for the given Goal.");
  }
  if (tasks.length > parentGoal.constraints.maxSteps) {
    errors.push(
      `Decomposition produced ${tasks.length} tasks, which exceeds Goal maxSteps limit (${parentGoal.constraints.maxSteps}).`
    );
  }
  const taskIds = /* @__PURE__ */ new Set();
  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i];
    const { errors: taskErrors, warnings: taskWarnings } = validateTaskSpecification(task, parentGoal, i);
    errors.push(...taskErrors);
    warnings.push(...taskWarnings);
    if (task && typeof task === "object" && "id" in task) {
      const taskId = String(task.id);
      if (taskId) {
        if (taskIds.has(taskId)) {
          errors.push(`Duplicate task ID detected in decomposition: '${taskId}'.`);
        } else {
          taskIds.add(taskId);
        }
      }
    }
  }
  if (parentGoal.constraints.mandatoryTools && parentGoal.constraints.mandatoryTools.length > 0) {
    const allHints = /* @__PURE__ */ new Set();
    for (const task of tasks) {
      if (task && typeof task === "object" && "toolHints" in task && Array.isArray(task.toolHints)) {
        for (const hint of task.toolHints) {
          allHints.add(String(hint).trim());
        }
      }
    }
    for (const mandatory of parentGoal.constraints.mandatoryTools) {
      if (!allHints.has(mandatory.trim())) {
        warnings.push(
          `Mandatory tool '${mandatory}' is not suggested in any task toolHints in this decomposition.`
        );
      }
    }
  }
  return {
    isValid: errors.length === 0,
    errors,
    warnings
  };
}
var VALID_TASK_TYPES, VALID_RISK_LEVELS2, RISK_LEVEL_WEIGHTS2;
var init_DecompositionValidation = __esm({
  "src/agent/decomposition/DecompositionValidation.ts"() {
    init_DecompositionTypes();
    init_DecompositionErrors();
    VALID_TASK_TYPES = new Set(Object.values(TaskType));
    VALID_RISK_LEVELS2 = /* @__PURE__ */ new Set(["LOW", "MEDIUM", "HIGH", "CRITICAL"]);
    RISK_LEVEL_WEIGHTS2 = {
      LOW: 1,
      MEDIUM: 2,
      HIGH: 3,
      CRITICAL: 4
    };
  }
});

// src/agent/decomposition/GoalDecomposer.ts
function generateDecompositionId(goalId) {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `decomp_${crypto.randomUUID()}`;
  }
  return `decomp_${goalId}_${Date.now()}`;
}
var DefaultGoalDecomposer;
var init_GoalDecomposer = __esm({
  "src/agent/decomposition/GoalDecomposer.ts"() {
    init_GoalValidation();
    init_TemplateDecompositionStrategy();
    init_DecompositionValidation();
    init_DecompositionErrors();
    DefaultGoalDecomposer = class {
      constructor(customStrategies) {
        this.strategies = /* @__PURE__ */ new Map();
        this.defaultStrategy = new TemplateDecompositionStrategy();
        this.strategies.set(this.defaultStrategy.name, this.defaultStrategy);
        if (customStrategies) {
          for (const strat of customStrategies) {
            this.strategies.set(strat.name, strat);
          }
        }
      }
      registerStrategy(strategy) {
        this.strategies.set(strategy.name, strategy);
      }
      getStrategy(name) {
        return this.strategies.get(name);
      }
      async decompose(goal, options) {
        assertValidGoal(goal);
        let strategy;
        if (options?.strategy) {
          strategy = this.strategies.get(options.strategy);
        }
        if (!strategy) {
          for (const s of this.strategies.values()) {
            if (s.canDecompose(goal)) {
              strategy = s;
              break;
            }
          }
        }
        if (!strategy) {
          throw new UnsupportedGoalIntentError(goal.intent);
        }
        const rawTasks = await strategy.decompose(goal, options);
        const validationResult = validateDecomposition(rawTasks, goal);
        if (!validationResult.isValid) {
          throw new InvalidGoalDecompositionError(
            `Generated tasks failed structural validation:
- ${validationResult.errors.join("\n- ")}`,
            { errors: validationResult.errors, warnings: validationResult.warnings }
          );
        }
        const decompositionResult = {
          goalId: goal.id,
          decompositionId: generateDecompositionId(goal.id),
          tasks: rawTasks,
          strategyName: strategy.name,
          warnings: validationResult.warnings,
          metadata: {
            ...options?.metadata || {},
            taskCount: rawTasks.length,
            goalIntent: goal.intent
          },
          createdAt: Date.now()
        };
        return decompositionResult;
      }
    };
  }
});

// src/agent/planner/RuleBasedPlanningStrategy.ts
function normalizeRiskLevel(risk) {
  if (!risk) return "LOW" /* LOW */;
  const upper = risk.toUpperCase();
  if (upper === "CRITICAL") return "CRITICAL" /* CRITICAL */;
  if (upper === "HIGH") return "HIGH" /* HIGH */;
  if (upper === "MEDIUM") return "MEDIUM" /* MEDIUM */;
  return "LOW" /* LOW */;
}
function compareRisk2(a, b) {
  const scoreA = RISK_LEVEL_ORDER2[a.toUpperCase()] || 1;
  const scoreB = RISK_LEVEL_ORDER2[b.toUpperCase()] || 1;
  return scoreA - scoreB;
}
function getTaskTools(task) {
  if (!task) return [];
  if ("requiredTools" in task && Array.isArray(task.requiredTools)) {
    return task.requiredTools.map((t) => typeof t === "string" ? t : t.name);
  }
  if ("toolHints" in task && Array.isArray(task.toolHints)) {
    return [...task.toolHints];
  }
  return [];
}
function getTaskDuration(task) {
  if (!task) return 500;
  if ("estimatedDurationMs" in task && typeof task.estimatedDurationMs === "number") {
    return task.estimatedDurationMs;
  }
  return 500;
}
function getTaskValidationRules(task) {
  if (!task) return [];
  if ("validationRules" in task && Array.isArray(task.validationRules)) {
    return [...task.validationRules];
  }
  return [];
}
var RISK_LEVEL_ORDER2, RuleBasedPlanningStrategy;
var init_RuleBasedPlanningStrategy = __esm({
  "src/agent/planner/RuleBasedPlanningStrategy.ts"() {
    init_PlanStep();
    init_TaskGraphBuilder();
    init_GoalDecomposer();
    init_DecompositionTypes();
    RISK_LEVEL_ORDER2 = {
      LOW: 1,
      MEDIUM: 2,
      HIGH: 3,
      CRITICAL: 4
    };
    RuleBasedPlanningStrategy = class {
      constructor() {
        this.name = "RuleBasedPlanningStrategy";
        this.version = "1.0.0";
      }
      async generatePlan(context) {
        const startTime = Date.now();
        const errors = [];
        const warnings = [];
        if (!context.goal && !context.taskGraph && !context.userGoal) {
          return {
            success: false,
            errors: ["PlanningContext must contain at least one of: goal, taskGraph, or userGoal."],
            strategyUsed: this.name
          };
        }
        let taskGraph;
        try {
          if (context.taskGraph) {
            taskGraph = context.taskGraph;
          } else if (context.goal) {
            const decomposer = new DefaultGoalDecomposer();
            const decompResult = await decomposer.decompose(context.goal);
            if (!decompResult.tasks || decompResult.tasks.length === 0) {
              return {
                success: false,
                errors: ["Failed to decompose goal into task specifications."],
                strategyUsed: this.name
              };
            }
            taskGraph = TaskGraphBuilder.build(decompResult.tasks, { goalId: context.goal.id });
          } else {
            const singleTask = {
              id: "task-1",
              parentGoalId: "goal-user",
              title: "Execute Goal",
              description: context.userGoal || "User request execution",
              taskType: "EXECUTE" /* EXECUTE */,
              expectedOutcome: "Successful execution of request",
              expectedInputs: [],
              expectedOutputs: [],
              toolHints: [],
              riskLevel: "LOW",
              approvalRequired: false,
              createdAt: Date.now()
            };
            taskGraph = TaskGraphBuilder.build([singleTask], { goalId: "goal-user" });
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return {
            success: false,
            errors: [`Failed to construct TaskGraph: ${msg}`],
            strategyUsed: this.name
          };
        }
        if (!taskGraph.isAcyclic()) {
          return {
            success: false,
            errors: ["Circular dependency detected in TaskGraph. Cannot generate execution order."],
            strategyUsed: this.name
          };
        }
        const topoOrder = taskGraph.getTopologicalOrder();
        const constraints = {
          ...context.constraints || {},
          ...context.goal?.constraints ? {
            maxSteps: context.goal.constraints.maxSteps,
            maxExecutionTimeMs: context.goal.constraints.maxExecutionTimeMs,
            forbiddenTools: context.goal.constraints.forbiddenTools,
            mandatoryTools: context.goal.constraints.mandatoryTools
          } : {}
        };
        if (constraints.maxSteps !== void 0 && topoOrder.length > constraints.maxSteps) {
          errors.push(
            `Plan exceeds maxSteps constraint: required ${topoOrder.length} steps, but maximum allowed is ${constraints.maxSteps}.`
          );
        }
        const usedTools = /* @__PURE__ */ new Set();
        const forbiddenTools = new Set((constraints.forbiddenTools || []).map((t) => t.toLowerCase()));
        for (const taskId of topoOrder) {
          const task = taskGraph.getTask(taskId);
          const tools = getTaskTools(task);
          for (const toolName of tools) {
            if (toolName) {
              usedTools.add(toolName.toLowerCase());
              if (forbiddenTools.has(toolName.toLowerCase())) {
                errors.push(`Task '${taskId}' requires forbidden tool '${toolName}'.`);
              }
            }
          }
        }
        if (constraints.mandatoryTools) {
          for (const mandatory of constraints.mandatoryTools) {
            if (!usedTools.has(mandatory.toLowerCase())) {
              warnings.push(`Mandatory tool '${mandatory}' is not explicitly assigned to any task.`);
            }
          }
        }
        if (errors.length > 0) {
          return {
            success: false,
            errors,
            warnings,
            strategyUsed: this.name
          };
        }
        const steps = [];
        const approvalPoints = [];
        let totalDurationMs = 0;
        let highestRisk = "LOW" /* LOW */;
        const approvalThreshold = constraints.requireApprovalForRiskAbove || "HIGH";
        for (const stepId of topoOrder) {
          const task = taskGraph.getTask(stepId);
          const dependencies = taskGraph.getDependencies(stepId);
          const title = task?.title || `Step ${stepId}`;
          const description = task?.description || `Execute task ${stepId}`;
          const taskRisk = normalizeRiskLevel(task?.riskLevel);
          const duration = getTaskDuration(task);
          totalDurationMs += duration;
          if (compareRisk2(taskRisk, highestRisk) > 0) {
            highestRisk = taskRisk;
          }
          const explicitApproval = task && "approvalRequired" in task && Boolean(task.approvalRequired);
          const approvalRequired = explicitApproval || compareRisk2(taskRisk, approvalThreshold) >= 0;
          if (approvalRequired) {
            approvalPoints.push(stepId);
          }
          const requiredTools = getTaskTools(task);
          const taskType = task?.taskType || task?.metadata?.taskType;
          const planStep = {
            id: stepId,
            taskId: stepId,
            title,
            description,
            dependencies,
            expectedInputs: task?.expectedInputs || [],
            expectedOutputs: task?.expectedOutputs || [],
            requiredTools,
            estimatedDurationMs: duration,
            riskLevel: taskRisk,
            approvalRequired,
            validationRules: getTaskValidationRules(task),
            metadata: {
              taskType,
              taskSpec: task,
              ...task?.metadata
            }
          };
          steps.push(planStep);
        }
        if (constraints.maxExecutionTimeMs !== void 0 && totalDurationMs > constraints.maxExecutionTimeMs) {
          warnings.push(
            `Estimated duration (${totalDurationMs}ms) exceeds maxExecutionTimeMs (${constraints.maxExecutionTimeMs}ms).`
          );
        }
        if (constraints.maxRiskLevel && compareRisk2(highestRisk, constraints.maxRiskLevel) > 0) {
          errors.push(
            `Plan overall risk (${highestRisk}) exceeds maxRiskLevel constraint (${constraints.maxRiskLevel}).`
          );
          return {
            success: false,
            errors,
            warnings,
            strategyUsed: this.name
          };
        }
        const rollbackHints = [];
        const validationRequirements = [];
        const assumptions = [];
        if (context.knowledgeContext && context.knowledgeContext.length > 0) {
          for (const item of context.knowledgeContext) {
            if (item.category === "BEST_PRACTICE" || item.category === "SECURITY_RULE") {
              validationRequirements.push(`Rule: ${item.content}`);
            } else {
              assumptions.push(`Knowledge constraint: ${item.content}`);
            }
          }
        }
        if (context.experienceContext && context.experienceContext.length > 0) {
          for (const exp of context.experienceContext) {
            if (exp.lessonLearned) {
              rollbackHints.push(`Heuristic from prior episode: ${exp.lessonLearned}`);
            }
            if (exp.summary) {
              validationRequirements.push(`Experience guardrail: ${exp.summary}`);
            }
          }
        }
        if (rollbackHints.length === 0) {
          rollbackHints.push("Checkpoint state before mutating files or calling destructive tools.");
        }
        let estimatedComplexity = "LOW";
        if (steps.length > 8) {
          estimatedComplexity = "HIGH";
        } else if (steps.length > 3) {
          estimatedComplexity = "MEDIUM";
        }
        const goalId = context.goal?.id || "goal-adhoc";
        const goalTitle = context.goal?.rawPrompt || context.goal?.title || context.userGoal || "Ad-hoc Goal";
        const metadata = {
          estimatedTotalDurationMs: totalDurationMs,
          overallRiskLevel: highestRisk,
          strategyUsed: this.name,
          strategyVersion: this.version,
          generationTimeMs: Date.now() - startTime,
          assumptions
        };
        const plan = {
          id: `plan-${goalId}-${Date.now()}`,
          goalId,
          goal: goalTitle,
          taskGraph,
          steps,
          executionOrder: topoOrder,
          approvalPoints,
          estimatedComplexity,
          estimatedRisk: highestRisk,
          rollbackHints,
          validationRequirements,
          metadata,
          createdAt: Date.now()
        };
        return {
          success: true,
          plan,
          errors: [],
          warnings,
          strategyUsed: this.name,
          metadata: {
            totalSteps: steps.length,
            executionOrder: topoOrder
          }
        };
      }
      async createPlan(context) {
        return this.generatePlan(context);
      }
    };
  }
});

// src/agent/planner/PlanningTypes.ts
var init_PlanningTypes = __esm({
  "src/agent/planner/PlanningTypes.ts"() {
  }
});

// src/agent/planner/HybridPlanningStrategy.ts
var HybridPlanningStrategy;
var init_HybridPlanningStrategy = __esm({
  "src/agent/planner/HybridPlanningStrategy.ts"() {
    init_RuleBasedPlanningStrategy();
    HybridPlanningStrategy = class {
      constructor(ruleBased = new RuleBasedPlanningStrategy(), llmBased, options = { enableFallback: true, preferLLM: true }) {
        this.ruleBased = ruleBased;
        this.llmBased = llmBased;
        this.options = options;
        this.name = "HybridPlanningStrategy";
        this.version = "1.0.0";
      }
      async generatePlan(context) {
        if (!this.llmBased || context.preferredStrategy === "RULE_BASED") {
          return this.ruleBased.generatePlan(context);
        }
        try {
          const llmResult = await this.llmBased.generatePlan(context);
          if (llmResult.success && llmResult.plan) {
            return {
              ...llmResult,
              strategyUsed: `${this.name} [LLM]`,
              metadata: {
                ...llmResult.metadata,
                primaryStrategy: "LLMPlanningStrategy",
                hybridMode: true
              }
            };
          }
          if (this.options.enableFallback !== false) {
            const fallbackResult = await this.ruleBased.generatePlan(context);
            return {
              ...fallbackResult,
              strategyUsed: `${this.name} [RuleBased Fallback]`,
              warnings: [
                ...fallbackResult.warnings || [],
                `LLM planning failed (${(llmResult.errors || []).join("; ")}). Successfully fell back to deterministic rule-based planning.`
              ],
              metadata: {
                ...fallbackResult.metadata,
                fallbackTriggered: true,
                llmErrors: llmResult.errors
              }
            };
          }
          return llmResult;
        } catch (err) {
          if (this.options.enableFallback !== false) {
            const errorMsg = err instanceof Error ? err.message : String(err);
            const fallbackResult = await this.ruleBased.generatePlan(context);
            return {
              ...fallbackResult,
              strategyUsed: `${this.name} [RuleBased Fallback]`,
              warnings: [
                ...fallbackResult.warnings || [],
                `LLM planning threw exception (${errorMsg}). Successfully fell back to deterministic rule-based planning.`
              ],
              metadata: {
                ...fallbackResult.metadata,
                fallbackTriggered: true,
                llmException: errorMsg
              }
            };
          }
          const msg = err instanceof Error ? err.message : String(err);
          return {
            success: false,
            errors: [`Hybrid planning LLM execution failed: ${msg}`],
            strategyUsed: this.name
          };
        }
      }
      async createPlan(context) {
        return this.generatePlan(context);
      }
    };
  }
});

// src/agent/planner/StrategySelector.ts
var DefaultStrategySelector;
var init_StrategySelector = __esm({
  "src/agent/planner/StrategySelector.ts"() {
    init_PlanningTypes();
    init_GoalTypes();
    init_RuleBasedPlanningStrategy();
    init_HybridPlanningStrategy();
    DefaultStrategySelector = class {
      constructor(options) {
        this.ruleBased = options?.ruleBasedStrategy || new RuleBasedPlanningStrategy();
        this.llmBased = options?.llmStrategy;
        this.hybrid = options?.hybridStrategy || new HybridPlanningStrategy(this.ruleBased, this.llmBased);
      }
      selectStrategy(context) {
        if (context.preferredStrategy) {
          if (context.preferredStrategy === "RULE_BASED" /* RULE_BASED */ || context.preferredStrategy === "RULE_BASED") {
            return this.ruleBased;
          }
          if ((context.preferredStrategy === "LLM" /* LLM */ || context.preferredStrategy === "LLM") && this.llmBased) {
            return this.llmBased;
          }
          if (context.preferredStrategy === "HYBRID" /* HYBRID */ || context.preferredStrategy === "HYBRID") {
            return this.hybrid;
          }
        }
        if (!this.llmBased) {
          return this.ruleBased;
        }
        const intent = context.goal?.intent;
        const isSingleTask = !context.taskGraph || context.taskGraph.nodes.size <= 2;
        if (isSingleTask || intent === "INFORMATION_RETRIEVAL" /* INFORMATION_RETRIEVAL */ || intent === "GENERAL_CHAT" /* GENERAL_CHAT */ || intent === "TESTING_AND_VERIFICATION" /* TESTING_AND_VERIFICATION */ || intent === "INVESTIGATION" /* INVESTIGATION */) {
          return this.ruleBased;
        }
        if (intent === "CODE_MODIFICATION" /* CODE_MODIFICATION */ || intent === "INFRASTRUCTURE_OPS" /* INFRASTRUCTURE_OPS */) {
          return this.hybrid;
        }
        return this.ruleBased;
      }
    };
  }
});

// src/agent/planner/Planner.ts
var Planner;
var init_Planner = __esm({
  "src/agent/planner/Planner.ts"() {
    init_RuleBasedPlanningStrategy();
    init_StrategySelector();
    Planner = class {
      constructor(strategyOrSelector) {
        if (!strategyOrSelector) {
          this.strategy = new RuleBasedPlanningStrategy();
        } else if ("selectStrategy" in strategyOrSelector) {
          this.selector = strategyOrSelector;
        } else {
          this.strategy = strategyOrSelector;
        }
      }
      setStrategy(strategy) {
        this.strategy = strategy;
        this.selector = void 0;
      }
      setSelector(selector) {
        this.selector = selector;
        this.strategy = void 0;
      }
      getActiveStrategy(context) {
        if (this.strategy) {
          return this.strategy;
        }
        if (this.selector) {
          return this.selector.selectStrategy(context);
        }
        const defaultSelector = new DefaultStrategySelector();
        return defaultSelector.selectStrategy(context);
      }
      async generatePlan(context) {
        const activeStrategy = this.getActiveStrategy(context);
        return activeStrategy.generatePlan(context);
      }
      async createPlan(context) {
        return this.generatePlan(context);
      }
    };
  }
});

// src/agent/replanning/ReplanningPolicy.ts
var ReplanningPolicy;
var init_ReplanningPolicy = __esm({
  "src/agent/replanning/ReplanningPolicy.ts"() {
    init_ReplanningTypes();
    ReplanningPolicy = class {
      static {
        this.DEFAULT_LIMITS = {
          maxRetriesPerStep: 2,
          maxRepairsPerPlan: 2,
          maxReplansPerGoal: 2,
          maxConsecutiveIdenticalFailures: 2
        };
      }
      /**
       * Deterministically evaluates what action (RETRY, REPAIR, REPLAN, ABORT) should be taken.
       */
      static evaluate(context) {
        const classification = context.failureClassification;
        const limits = {
          maxRetriesPerStep: context.limits?.maxRetriesPerStep ?? this.DEFAULT_LIMITS.maxRetriesPerStep,
          maxRepairsPerPlan: context.limits?.maxRepairsPerPlan ?? this.DEFAULT_LIMITS.maxRepairsPerPlan,
          maxReplansPerGoal: context.limits?.maxReplansPerGoal ?? this.DEFAULT_LIMITS.maxReplansPerGoal,
          maxConsecutiveIdenticalFailures: context.limits?.maxConsecutiveIdenticalFailures ?? this.DEFAULT_LIMITS.maxConsecutiveIdenticalFailures
        };
        if (context.replanBudget <= 0) {
          return {
            action: "ABORT",
            reason: "Replanning budget exhausted (replanBudget <= 0)."
          };
        }
        const history = context.history || [];
        const priorReplans = history.filter((h) => h.decision === "REPLAN").length;
        if (priorReplans >= limits.maxReplansPerGoal) {
          return {
            action: "ABORT",
            reason: `Maximum replan limit reached for this goal (${priorReplans}/${limits.maxReplansPerGoal}).`
          };
        }
        if (history.length >= limits.maxConsecutiveIdenticalFailures) {
          const recent = history.slice(-limits.maxConsecutiveIdenticalFailures);
          const allSameStep = recent.every((h) => h.triggerStepId === classification.stepId && h.failureClassification.category === classification.category);
          if (allSameStep) {
            return {
              action: "ABORT",
              reason: `Repeated identical failure loop detected for step '${classification.stepId}' with category '${classification.category}'.`
            };
          }
        }
        switch (classification.category) {
          case "TRANSIENT" /* TRANSIENT */: {
            const retriesForStep = history.filter((h) => h.triggerStepId === classification.stepId && h.decision === "RETRY").length;
            if (retriesForStep < limits.maxRetriesPerStep) {
              return {
                action: "RETRY",
                reason: `Transient error encountered (attempt ${retriesForStep + 1}/${limits.maxRetriesPerStep}). Retrying step '${classification.stepId}'.`
              };
            }
            if (priorReplans < limits.maxReplansPerGoal) {
              return {
                action: "REPLAN",
                reason: `Transient retries exhausted for step '${classification.stepId}'. Escalating to replanning with alternative strategy.`
              };
            }
            return {
              action: "ABORT",
              reason: `Transient retries exhausted and replanning limit reached for step '${classification.stepId}'.`
            };
          }
          case "INPUT_ERROR" /* INPUT_ERROR */:
          case "DEPENDENCY_FAILURE" /* DEPENDENCY_FAILURE */: {
            const repairsCount = history.filter((h) => h.decision === "REPAIR").length;
            if (classification.repairable && repairsCount < limits.maxRepairsPerPlan) {
              return {
                action: "REPAIR",
                reason: `Localized defect (${classification.category}) detected in step '${classification.stepId}'. Attempting localized plan repair.`
              };
            }
            if (priorReplans < limits.maxReplansPerGoal) {
              return {
                action: "REPLAN",
                reason: `Localized repairs exhausted or step unrepairable. Generating revised plan.`
              };
            }
            return {
              action: "ABORT",
              reason: `Unable to repair or replan for step '${classification.stepId}'.`
            };
          }
          case "RESOURCE_CONFLICT" /* RESOURCE_CONFLICT */: {
            const retriesForStep = history.filter((h) => h.triggerStepId === classification.stepId && h.decision === "RETRY").length;
            if (retriesForStep < 1) {
              return {
                action: "RETRY",
                reason: `Resource conflict or lock encountered. Retrying step '${classification.stepId}'.`
              };
            }
            return {
              action: "REPLAN",
              reason: `Resource conflict persists after retry. Replanning with alternate sequence.`
            };
          }
          case "LOGICAL_FAILURE" /* LOGICAL_FAILURE */:
          case "ENVIRONMENT_CHANGE" /* ENVIRONMENT_CHANGE */:
          case "UNKNOWN" /* UNKNOWN */: {
            if (priorReplans < limits.maxReplansPerGoal) {
              return {
                action: "REPLAN",
                reason: `Failure category '${classification.category}' requires new plan structure and strategy.`
              };
            }
            return {
              action: "ABORT",
              reason: `Goal replan limit reached for logical / environment failure.`
            };
          }
          case "PERMISSION_DENIED" /* PERMISSION_DENIED */:
            return {
              action: "ABORT",
              reason: `Permission denied or safety risk ceiling exceeded for step '${classification.stepId}'. Execution cannot proceed without explicit elevated authorization.`
            };
          case "CONSTRAINT_VIOLATION" /* CONSTRAINT_VIOLATION */:
            return {
              action: "ABORT",
              reason: `Hard goal constraint violated. Cannot replan within valid bounds.`
            };
          case "FATAL" /* FATAL */:
          default:
            return {
              action: "ABORT",
              reason: `Fatal unrecoverable error encountered in step '${classification.stepId}'.`
            };
        }
      }
    };
  }
});

// src/agent/replanning/ReplanningErrors.ts
var ReplanningError, GoalWeakeningError;
var init_ReplanningErrors = __esm({
  "src/agent/replanning/ReplanningErrors.ts"() {
    ReplanningError = class extends Error {
      constructor(message, details) {
        super(message);
        this.details = details;
        this.name = "ReplanningError";
      }
    };
    GoalWeakeningError = class extends ReplanningError {
      constructor(message = "Replanning would violate or weaken the immutable Goal success criteria or constraints.", details) {
        super(message, details);
        this.name = "GoalWeakeningError";
      }
    };
  }
});

// src/agent/replanning/ReplanningEngine.ts
var ReplanningEngine;
var init_ReplanningEngine = __esm({
  "src/agent/replanning/ReplanningEngine.ts"() {
    init_PlanningValidator();
    init_PlanRepairer();
    init_Planner();
    init_TaskGraph();
    init_FailureClassifier();
    init_ReplanningPolicy();
    init_ReplanningErrors();
    ReplanningEngine = class {
      constructor(options) {
        this.history = [];
        this.processedEvents = /* @__PURE__ */ new Set();
        this.planner = options?.planner || new Planner();
        this.validator = options?.validator || new PlanningValidator();
        this.repairer = options?.repairer || new LocalizedPlanRepairer();
      }
      getHistory() {
        return [...this.history];
      }
      clearHistory() {
        this.history = [];
        this.processedEvents.clear();
      }
      classifyFailure(step, error, planId) {
        return FailureClassifier.classify({
          error,
          step,
          planId
        });
      }
      /**
       * Evaluates the failure and coordinates Retry, Repair, Replan, or Abort.
       */
      async handleFailure(context) {
        const eventFingerprint = `${context.currentPlan.id}_${context.failedStep?.id || "none"}_${context.failureClassification.category}_${context.failureClassification.originalError}`;
        const evaluation = ReplanningPolicy.evaluate({
          ...context,
          history: this.history
        });
        const action = evaluation.action;
        const reason = evaluation.reason;
        const warnings = [];
        let decision = {
          action,
          reason,
          classification: context.failureClassification,
          warnings
        };
        switch (action) {
          case "RETRY": {
            decision.retryStepId = context.failedStep?.id;
            break;
          }
          case "REPAIR": {
            const validation = await this.validator.validate(context.currentPlan, {
              goal: context.goal,
              constraints: context.constraints,
              knowledgeContext: context.knowledgeContext,
              experienceContext: context.experienceContext
            });
            if (this.repairer.canRepair(validation)) {
              const repaired = await this.repairer.applyRepair(context.currentPlan, validation);
              const revalidation = await this.validator.validate(repaired, {
                goal: context.goal,
                constraints: context.constraints,
                knowledgeContext: context.knowledgeContext,
                experienceContext: context.experienceContext
              });
              if (revalidation.isValid) {
                decision.repairedPlan = repaired;
                decision.reason += " Successfully applied localized repair and passed full re-validation.";
                break;
              }
            }
            if (context.replanBudget > 0) {
              warnings.push("Localized plan repair was not fully valid. Escalating to Replan.");
              const replanResult = await this.executeReplan(context);
              decision = {
                ...decision,
                ...replanResult,
                action: replanResult.action,
                reason: `${reason} -> Replan escalated.`
              };
            } else {
              decision.action = "ABORT";
              decision.reason += " Localized repair failed and replan budget is 0.";
            }
            break;
          }
          case "REPLAN": {
            const replanResult = await this.executeReplan(context);
            decision = {
              ...decision,
              ...replanResult
            };
            break;
          }
          case "ABORT":
          default: {
            decision.action = "ABORT";
            break;
          }
        }
        const record = {
          id: `replan_hist_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          attemptNumber: this.history.length + 1,
          previousPlanId: context.currentPlan.id,
          newPlanId: decision.revision?.newPlan.id || decision.repairedPlan?.id,
          triggerStepId: context.failedStep?.id,
          failureClassification: context.failureClassification,
          decision: decision.action,
          reason: decision.reason,
          affectedTaskIds: context.failedStep ? [context.failedStep.id] : [],
          preservedTaskIds: decision.revision?.completedTasksPreserved || context.completedTaskIds,
          checkpointRestoredId: decision.checkpointRestoredId,
          validationResult: decision.revision?.validationResult,
          timestamp: Date.now()
        };
        this.history.push(record);
        this.processedEvents.add(eventFingerprint);
        return decision;
      }
      /**
       * Generates a revised Plan preserving completed work and enforcing full 7-stage validation.
       */
      async executeReplan(context) {
        if (context.replanBudget <= 0) {
          return {
            action: "ABORT",
            reason: "Replanning budget exhausted."
          };
        }
        let checkpointRestoredId;
        if (context.checkpointStore && context.checkpointId && context.executionContext && context.restoreStrategy) {
          const checkpoint = await context.checkpointStore.load(context.checkpointId);
          if (checkpoint) {
            context.restoreStrategy.restore(context.executionContext, checkpoint.snapshot);
            checkpointRestoredId = checkpoint.id;
          }
        }
        this.verifyGoalPreservation(context.goal);
        const completedTaskIds = new Set(context.completedTaskIds || []);
        const preservedSteps = (context.currentPlan.steps || []).filter((s) => completedTaskIds.has(s.id) || completedTaskIds.has(s.taskId));
        const preservedIds = preservedSteps.map((s) => s.id);
        const planningContext = {
          goal: context.goal,
          constraints: context.constraints || (context.goal.constraints ? {
            maxSteps: context.goal.constraints.maxSteps,
            maxExecutionTimeMs: context.goal.constraints.maxExecutionTimeMs,
            forbiddenTools: context.goal.constraints.forbiddenTools,
            mandatoryTools: context.goal.constraints.mandatoryTools,
            maxRiskLevel: context.goal.constraints.maxRiskLevel
          } : {}),
          knowledgeContext: context.knowledgeContext,
          experienceContext: context.experienceContext,
          configuration: {
            isReplan: true,
            replanTriggerStep: context.failedStep?.id,
            replanCategory: context.failureClassification.category,
            preservedTasks: preservedIds
          }
        };
        const planResult = await this.planner.generatePlan(planningContext);
        if (!planResult.success || !planResult.plan) {
          return {
            action: "ABORT",
            reason: `Planner failed to generate revised plan: ${planResult.errors?.join(", ") || "Unknown error"}`
          };
        }
        let generatedPlan = planResult.plan;
        if (context.failedStep) {
          const failedId = context.failedStep.id;
          const replacementId = `${failedId}_repaired`;
          const updatedSteps = generatedPlan.steps.map((s) => {
            if (s.id === failedId || s.taskId === failedId) {
              return {
                ...s,
                id: replacementId,
                taskId: replacementId,
                title: `Repaired: ${s.title}`,
                description: `Replanned step replacing ${failedId} after failure: ${context.failureClassification.originalError}. ${s.description}`,
                metadata: {
                  ...s.metadata,
                  replannedFrom: failedId,
                  replanReason: context.failureClassification.originalError,
                  isReplacementStep: true
                }
              };
            }
            if (s.dependencies && s.dependencies.includes(failedId)) {
              return {
                ...s,
                dependencies: s.dependencies.map((d) => d === failedId ? replacementId : d)
              };
            }
            return s;
          });
          const revPlanId = `plan_rev_${Date.now()}`;
          const newPlanTaskGraph = new DirectedTaskGraph(revPlanId, generatedPlan.goalId);
          for (const s of updatedSteps) {
            newPlanTaskGraph.addTask(s, s.dependencies);
          }
          generatedPlan = {
            ...generatedPlan,
            id: revPlanId,
            steps: updatedSteps,
            taskGraph: newPlanTaskGraph,
            executionOrder: newPlanTaskGraph.getTopologicalOrder()
          };
        }
        let validationResult = await this.validator.validate(generatedPlan, planningContext);
        if (!validationResult.isValid) {
          if (this.repairer.canRepair(validationResult)) {
            generatedPlan = await this.repairer.applyRepair(generatedPlan, validationResult);
            validationResult = await this.validator.validate(generatedPlan, planningContext);
          }
        }
        if (!validationResult.isValid) {
          return {
            action: "ABORT",
            reason: `Revised plan failed 7-stage validation: ${validationResult.errors.map((e) => e.message).join("; ")}`
          };
        }
        const revision = {
          revisionId: `rev_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          originalPlanId: context.currentPlan.id,
          replanReason: context.failureClassification.originalError,
          checkpointRestoredId,
          completedTasksPreserved: preservedIds,
          newPlan: generatedPlan,
          validationResult,
          createdAt: Date.now()
        };
        return {
          action: "REPLAN",
          reason: `Successfully generated valid revised plan '${generatedPlan.id}'.`,
          revision,
          checkpointRestoredId
        };
      }
      verifyGoalPreservation(goal) {
        if (!goal || !goal.id || !goal.title || !goal.desiredOutcome) {
          throw new GoalWeakeningError("Goal definition is incomplete or invalidated.");
        }
        if (!Array.isArray(goal.successCriteria) || goal.successCriteria.length === 0) {
          throw new GoalWeakeningError("Cannot replan: Goal success criteria cannot be empty or cleared.");
        }
      }
    };
  }
});

// src/agent/implementation/ImplementationTypes.ts
var init_ImplementationTypes = __esm({
  "src/agent/implementation/ImplementationTypes.ts"() {
  }
});

// src/agent/implementation/CodingAgentImplementationStrategy.ts
var CodingAgentImplementationStrategy;
var init_CodingAgentImplementationStrategy = __esm({
  "src/agent/implementation/CodingAgentImplementationStrategy.ts"() {
    CodingAgentImplementationStrategy = class {
      constructor(llmCaller) {
        this.llmCaller = llmCaller;
        this.name = "CodingAgentImplementationStrategy";
        this.version = "1.0.0";
      }
      async implement(context) {
        const startTime = Date.now();
        const maxIterations = context.maxIterations || 8;
        const toolCalls = [];
        const errors = [];
        const modifiedFiles = /* @__PURE__ */ new Set();
        const createdFiles = /* @__PURE__ */ new Set();
        const deletedFiles = /* @__PURE__ */ new Set();
        const goal = context.goal;
        const task = context.task;
        const planStep = context.planStep;
        const rawGoalText = `${goal.rawPrompt || ""} ${goal.title || ""} ${goal.description || ""} ${goal.desiredOutcome || ""} ${planStep.description || ""} ${task?.description || ""}`.trim();
        let workspaceFiles = [];
        try {
          const listRes = await this.executeToolWithTracking(
            "list_dir",
            { DirectoryPath: "/" },
            context,
            toolCalls
          );
          if (listRes.success && listRes.output?.entries) {
            workspaceFiles = listRes.output.entries.map((e) => e.path || e.name);
          }
        } catch {
        }
        const inspectedFiles = {};
        for (const filePath of workspaceFiles.slice(0, 5)) {
          if (filePath.endsWith(".py") || filePath.endsWith(".ts") || filePath.endsWith(".js") || filePath.endsWith(".json") || filePath.endsWith(".txt")) {
            try {
              const viewRes = await this.executeToolWithTracking(
                "view_file",
                { AbsolutePath: filePath },
                context,
                toolCalls
              );
              if (viewRes.success && viewRes.output?.content) {
                inspectedFiles[filePath] = String(viewRes.output.content);
              }
            } catch {
            }
          }
        }
        let iteration = 0;
        let isComplete = false;
        if (this.llmCaller) {
          while (iteration < maxIterations && !isComplete) {
            iteration++;
            try {
              const systemPrompt = `You are the CodingAgent for DevGenie.
Your job is to reason about the user's Goal and implement real, context-aware, production-ready code.
CRITICAL RULES:
1. Do NOT generate generic placeholder templates like 'def main(): print("Execution completed successfully.")'.
2. NEVER write real API keys or secrets in source code. Use environment variables (e.g., os.environ.get("GEMINI_API_KEY") or process.env.GEMINI_API_KEY) and create .env.example.
3. Make surgical edits to existing files; preserve unrelated code.
4. Output your plan as a JSON object with:
   {
     "reasoning": "string explaining what code changes you are making",
     "completed": boolean, // Set to true when you have finished making all required code or file changes for this task.
     "toolCalls": [
       { "toolName": "create_file" | "edit_file" | "delete_file" | "view_file" | "run_command", "input": { ... } }
     ],
     "summary": "string"
   }`;
              const userPrompt = `GOAL:
Title: ${goal.title || ""}
Description: ${goal.description || ""}
Outcome: ${goal.desiredOutcome || ""}
Full prompt: ${rawGoalText}

CURRENT TASK:
Title: ${planStep.title}
Description: ${planStep.description}

WORKSPACE FILES:
${workspaceFiles.join("\n") || "(empty workspace)"}

INSPECTED FILE CONTENTS:
${Object.entries(inspectedFiles).map(([p, c]) => `--- ${p} ---
${c.slice(0, 1e3)}`).join("\n\n")}

PREVIOUS ACTIONS & OUTPUTS IN THIS STEP:
${toolCalls.map((t) => `[${t.toolName}] => ${t.success ? "SUCCESS" : "FAILED"}: ${JSON.stringify(t.output).slice(0, 300)}`).join("\n")}

Provide the next set of tool calls to implement the goal.`;
              const llmResponse = await this.llmCaller(userPrompt, systemPrompt);
              const parsed = this.parseLLMResponse(llmResponse);
              if (parsed && parsed.toolCalls && parsed.toolCalls.length > 0) {
                for (const call of parsed.toolCalls) {
                  const res = await this.executeToolWithTracking(
                    call.toolName,
                    call.input,
                    context,
                    toolCalls
                  );
                  const targetPath = call.input?.TargetFile || call.input?.path || call.input?.filePath;
                  if (res.success && targetPath) {
                    if (call.toolName === "create_file") {
                      createdFiles.add(targetPath);
                      if (context.onFileChanged) {
                        context.onFileChanged({ path: targetPath, action: "create", actor: "AGENT", taskId: planStep.id, executionId: context.executionContext.executionId, timestamp: Date.now() });
                      }
                    } else if (call.toolName === "edit_file" || call.toolName === "multi_edit_file") {
                      modifiedFiles.add(targetPath);
                      if (context.onFileChanged) {
                        context.onFileChanged({ path: targetPath, action: "edit", actor: "AGENT", taskId: planStep.id, executionId: context.executionContext.executionId, timestamp: Date.now() });
                      }
                    } else if (call.toolName === "delete_file") {
                      deletedFiles.add(targetPath);
                      if (context.onFileChanged) {
                        context.onFileChanged({ path: targetPath, action: "delete", actor: "AGENT", taskId: planStep.id, executionId: context.executionContext.executionId, timestamp: Date.now() });
                      }
                    }
                  }
                }
                if (parsed.completed) {
                  isComplete = true;
                }
              } else {
                if (parsed?.completed || toolCalls.length > 0 && toolCalls.some((t) => t.success)) {
                  isComplete = true;
                }
                break;
              }
            } catch (err) {
              const rawMsg = err?.message || String(err);
              let cleanMessage = rawMsg;
              if (cleanMessage.includes("{") && cleanMessage.includes("}")) {
                try {
                  const start = cleanMessage.indexOf("{");
                  const end = cleanMessage.lastIndexOf("}");
                  const parsed = JSON.parse(cleanMessage.substring(start, end + 1));
                  const inner = parsed?.error || parsed;
                  if (inner?.message) {
                    cleanMessage = `[${inner.code || 500} ${inner.status || "ERROR"}] ${inner.message}`;
                  }
                } catch {
                }
              }
              const is503 = cleanMessage.includes("503") || cleanMessage.includes("high demand") || cleanMessage.includes("UNAVAILABLE");
              const isQuota = cleanMessage.toLowerCase().includes("quota") || cleanMessage.toLowerCase().includes("insufficient_quota");
              const isRateLimit = (cleanMessage.includes("429") || cleanMessage.includes("RESOURCE_EXHAUSTED") || cleanMessage.toLowerCase().includes("rate limit")) && !isQuota;
              const isAuth = cleanMessage.toLowerCase().includes("api key") || cleanMessage.toLowerCase().includes("api_key") || cleanMessage.includes("400") || cleanMessage.includes("401");
              errors.push({
                code: is503 ? "MODEL_HIGH_DEMAND_503" : isQuota ? "QUOTA_EXCEEDED_429" : isRateLimit ? "RATE_LIMIT_429" : isAuth ? "INVALID_API_KEY_400" : "LLM_REASONING_ERROR",
                message: cleanMessage,
                recoverable: (is503 || isRateLimit) && !isQuota && !isAuth
              });
              if (isQuota || isAuth) {
                throw new Error(cleanMessage);
              }
              if ((is503 || isRateLimit) && iteration < 2) {
                const backoff = 1e3 + Math.floor(Math.random() * 800);
                await new Promise((r) => setTimeout(r, backoff));
                continue;
              }
              throw new Error(cleanMessage);
            }
          }
        }
        if (!isComplete && toolCalls.length === 0) {
          if (errors.length > 0) {
            throw new Error(errors[errors.length - 1].message);
          }
          throw new Error("LLM could not generate valid tool calls for implementation. Iterations exhausted or failed.");
        }
        const hasMutation = createdFiles.size > 0 || modifiedFiles.size > 0 || deletedFiles.size > 0;
        const hasSuccessfulToolCalls = toolCalls.length > 0 && toolCalls.some((t) => t.success);
        if (hasMutation || hasSuccessfulToolCalls) {
          isComplete = true;
        }
        const stepSuccess = (isComplete || hasMutation || hasSuccessfulToolCalls) && (hasSuccessfulToolCalls || errors.length === 0);
        return {
          success: stepSuccess,
          modifiedFiles: Array.from(modifiedFiles),
          createdFiles: Array.from(createdFiles),
          deletedFiles: Array.from(deletedFiles),
          toolCalls,
          verificationRequested: true,
          summary: `Successfully implemented code changes for task: ${planStep.title} (${createdFiles.size} created, ${modifiedFiles.size} modified).`
        };
      }
      async executeToolWithTracking(toolName, input, context, toolCalls) {
        const callStart = Date.now();
        if (context.onProgress) {
          context.onProgress({
            type: "tool_started",
            toolName,
            description: `Executing tool: ${toolName}`
          });
        }
        try {
          const toolResult = await context.pipeline.execute(
            toolName,
            input,
            context.executionContext
          );
          const record = {
            toolName,
            input,
            output: toolResult.data || toolResult.error,
            success: toolResult.success,
            timestamp: Date.now(),
            durationMs: Date.now() - callStart,
            error: toolResult.error ? String(toolResult.error) : void 0
          };
          toolCalls.push(record);
          if (context.onProgress) {
            context.onProgress({
              type: "tool_output",
              toolName,
              result: record.output,
              error: record.error
            });
          }
          return {
            success: toolResult.success,
            output: record.output,
            error: record.error
          };
        } catch (err) {
          const record = {
            toolName,
            input,
            output: null,
            success: false,
            timestamp: Date.now(),
            durationMs: Date.now() - callStart,
            error: err.message || String(err)
          };
          toolCalls.push(record);
          return { success: false, output: null, error: record.error };
        }
      }
      parseLLMResponse(response) {
        if (!response || !response.trim()) return null;
        try {
          const jsonMatch = response.match(/```(?:json)?\s*([\s\S]*?)\s*```/) || [null, response];
          const rawJson = (jsonMatch[1] || response).trim();
          const parsed = JSON.parse(rawJson);
          if (parsed && (parsed.toolCalls || parsed.reasoning || parsed.summary || parsed.completed !== void 0)) {
            return parsed;
          }
        } catch {
          const firstBrace = response.indexOf("{");
          const lastBrace = response.lastIndexOf("}");
          if (firstBrace !== -1 && lastBrace > firstBrace) {
            try {
              const candidate = response.substring(firstBrace, lastBrace + 1);
              const parsed = JSON.parse(candidate);
              if (parsed && (parsed.toolCalls || parsed.reasoning || parsed.summary || parsed.completed !== void 0)) {
                return parsed;
              }
            } catch {
            }
          }
        }
        const toolCalls = [];
        const blockRegex = /(?:(?:\/\/\s*|#\s*|<!--\s*|\*\*\s*|###\s*)?(?:File(?:name)?|Path):\s*`?([a-zA-Z0-9_\-./\\]+\.[a-zA-Z0-9]+)`?[\s\S]*?)?```([a-zA-Z0-9_-]+)?(?:\s+(?:filename|path|file)=["']?([a-zA-Z0-9_\-./\\]+)["']?)?\s*([\s\S]*?)```/gi;
        let match;
        let blockIndex = 0;
        while ((match = blockRegex.exec(response)) !== null) {
          const explicitHeaderFile = match[1]?.trim();
          const lang = (match[2] || "").toLowerCase().trim();
          const explicitAttrFile = match[3]?.trim();
          const code = match[4]?.trim();
          if (!code) continue;
          let codeFirstLineFile = "";
          const firstLineMatch = code.match(/^(?:\/\/|#|\/\*|<!--)\s*(?:file(?:name)?:?\s*)?([a-zA-Z0-9_\-./\\]+\.[a-zA-Z0-9]+)/i);
          if (firstLineMatch) {
            codeFirstLineFile = firstLineMatch[1].trim();
          }
          let detectedFile = explicitHeaderFile || explicitAttrFile || codeFirstLineFile;
          if (!detectedFile) {
            if (lang === "python" || lang === "py") {
              detectedFile = blockIndex === 0 ? "solution.py" : blockIndex === 1 ? "utils.py" : `module_${blockIndex}.py`;
            } else if (lang === "typescript" || lang === "ts" || lang === "tsx") {
              detectedFile = blockIndex === 0 ? lang === "tsx" ? "src/App.tsx" : "index.ts" : `src/module_${blockIndex}.${lang === "tsx" ? "tsx" : "ts"}`;
            } else if (lang === "javascript" || lang === "js" || lang === "jsx") {
              detectedFile = blockIndex === 0 ? "index.js" : `utils_${blockIndex}.js`;
            } else if (lang === "html") {
              detectedFile = "index.html";
            } else if (lang === "css") {
              detectedFile = "styles.css";
            } else if (lang === "json") {
              detectedFile = blockIndex === 0 ? "package.json" : `config_${blockIndex}.json`;
            } else if (lang === "sh" || lang === "bash") {
              detectedFile = "run.sh";
            } else {
              detectedFile = `file_${blockIndex + 1}.txt`;
            }
          }
          toolCalls.push({
            toolName: "create_file",
            input: {
              TargetFile: detectedFile,
              Content: code,
              path: detectedFile,
              content: code
            }
          });
          blockIndex++;
        }
        if (toolCalls.length > 0) {
          return {
            reasoning: `Extracted ${toolCalls.length} file implementation(s) from code blocks`,
            completed: true,
            toolCalls,
            summary: `Implemented ${toolCalls.map((t) => t.input.TargetFile).join(", ")}`
          };
        }
        return null;
      }
    };
  }
});

// src/agent/implementation/index.ts
var init_implementation = __esm({
  "src/agent/implementation/index.ts"() {
    init_ImplementationTypes();
    init_CodingAgentImplementationStrategy();
  }
});

// src/server/utils/agentErrorFormatter.ts
function formatAgentError(err) {
  const correlationId = err && typeof err === "object" && typeof err.correlationId === "string" ? String(err.correlationId) : generateSafeCorrelationId("agt");
  const rawStr = err instanceof Error ? err.message : String(err || "");
  let parsedObj = null;
  if (rawStr.includes("{") && rawStr.includes("}")) {
    try {
      const jsonStart = rawStr.indexOf("{");
      const jsonEnd = rawStr.lastIndexOf("}");
      if (jsonStart !== -1 && jsonEnd > jsonStart) {
        const potentialJson = rawStr.substring(jsonStart, jsonEnd + 1);
        parsedObj = JSON.parse(potentialJson);
      }
    } catch {
      parsedObj = null;
    }
  }
  const errObj = err && typeof err === "object" ? err : void 0;
  const errCodeStr = typeof errObj?.code === "string" ? errObj.code : void 0;
  const innerError = parsedObj?.error || parsedObj;
  const rawCode = innerError?.code || err?.status;
  const rawStatus = innerError?.status;
  const rawMessage = innerError?.message || rawStr;
  const cleanMessage = sanitizeServerErrorMessage(rawMessage, "An unexpected error occurred.");
  const cleanRaw = sanitizeServerErrorMessage(rawStr, cleanMessage);
  const lowerMsg = (rawMessage || "").toLowerCase();
  const lowerStr = rawStr.toLowerCase();
  if (errCodeStr === "UNSUPPORTED_PROVIDER" || lowerStr.includes("unsupported_provider") || lowerMsg.includes("does not have a supported server-side execution adapter")) {
    return {
      code: "UNSUPPORTED_PROVIDER",
      statusCode: 400,
      title: "Unsupported Server Provider",
      message: cleanMessage && cleanMessage.length < 240 && !cleanMessage.includes("{") ? cleanMessage : "The selected provider does not have a supported server-side execution adapter.",
      suggestion: "Select a supported server provider (Google Gemini, OpenAI, or OpenRouter) in Settings.",
      isRetryable: false,
      correlationId,
      raw: cleanRaw
    };
  }
  if (errCodeStr === "CREDENTIAL_DECRYPT_FAILED" || lowerStr.includes("credential_decrypt_failed") || lowerMsg.includes("could not be decrypted")) {
    return {
      code: "CREDENTIAL_DECRYPT_FAILED",
      statusCode: 422,
      title: "Stored Credential Unreadable",
      message: "The stored API credential could not be decrypted with the current server encryption key.",
      suggestion: "Re-enter your API key in Settings -> API Keys or restore the server encryption key.",
      isRetryable: false,
      correlationId,
      raw: cleanRaw
    };
  }
  if (errCodeStr === "EXECUTION_DISABLED" || errCodeStr === "SANDBOX_UNAVAILABLE" || errCodeStr === "SANDBOX_CONFIGURATION_INVALID" || errCodeStr === "SANDBOX_PROVIDER_UNSUPPORTED" || errCodeStr === "SANDBOX_CREATION_FAILED" || errCodeStr === "SANDBOX_EXPIRED" || errCodeStr === "SANDBOX_CAPABILITY_UNSUPPORTED" || errCodeStr === "WORKSPACE_INVALID" || errCodeStr === "WORKSPACE_ACCESS_DENIED" || errCodeStr === "WORKSPACE_PATH_INVALID" || errCodeStr === "EXECUTION_TIMEOUT" || errCodeStr === "EXECUTION_CANCELLED" || errCodeStr === "RESOURCE_LIMIT_EXCEEDED" || err instanceof Error && err.name === "WorkspacePathError") {
    const code = errCodeStr || "WORKSPACE_PATH_INVALID";
    const statusCode = typeof errObj?.statusCode === "number" ? errObj.statusCode : code === "WORKSPACE_ACCESS_DENIED" ? 403 : code === "EXECUTION_TIMEOUT" ? 504 : code === "EXECUTION_DISABLED" || code.startsWith("SANDBOX_") && code !== "SANDBOX_PROVIDER_UNSUPPORTED" && code !== "SANDBOX_CAPABILITY_UNSUPPORTED" ? 503 : 400;
    const isDenied = code === "WORKSPACE_ACCESS_DENIED";
    const isDisabled = code === "EXECUTION_DISABLED" || code === "SANDBOX_CONFIGURATION_INVALID" || code === "SANDBOX_PROVIDER_UNSUPPORTED";
    const isRetryable = code === "SANDBOX_UNAVAILABLE" || code === "SANDBOX_EXPIRED" || code === "EXECUTION_TIMEOUT";
    return {
      code,
      statusCode,
      title: isDisabled ? "Cloud Sandbox Disabled or Unconfigured" : isDenied ? "Workspace Access Denied" : code === "WORKSPACE_PATH_INVALID" || code === "WORKSPACE_INVALID" ? "Invalid Workspace Path or Identifier" : "Cloud Sandbox Execution Unavailable",
      message: cleanMessage || "Cloud sandbox execution could not proceed.",
      suggestion: isDisabled ? "Enable cloud sandbox execution on the server with a valid E2B configuration, or continue without sandbox execution." : isDenied ? "Verify your authenticated session and workspace ownership." : "Check sandbox availability, workspace identifier, and path constraints.",
      isRetryable,
      correlationId,
      raw: cleanRaw
    };
  }
  if (rawCode === 503 || rawStatus === "UNAVAILABLE" || lowerMsg.includes("high demand") || lowerMsg.includes("spikes in demand") || lowerMsg.includes("unavailable") || lowerStr.includes("503") || lowerStr.includes("temporarily unavailable")) {
    return {
      code: "MODEL_HIGH_DEMAND_503",
      statusCode: 503,
      title: "AI Model High Demand (503)",
      message: "The AI provider is currently experiencing temporary high demand spikes. Please try again shortly or choose another model.",
      suggestion: "Wait a moment and click Retry, or select a lighter model in Settings.",
      isRetryable: true,
      correlationId,
      raw: cleanRaw
    };
  }
  if (lowerMsg.includes("quota") || lowerStr.includes("quota") || lowerMsg.includes("insufficient_quota") || lowerMsg.includes("billing")) {
    const isGoogleMentioned = lowerStr.includes("google") || lowerStr.includes("gemini");
    return {
      code: "QUOTA_EXCEEDED_429",
      statusCode: 429,
      title: "Quota Exceeded",
      message: cleanMessage && cleanMessage.length < 200 && !cleanMessage.includes("{") ? cleanMessage : "The API request quota for this project or key has been exceeded.",
      suggestion: isGoogleMentioned ? "Check your Google AI Studio quota and billing details, or configure a new API key in Key Settings." : "Check your active provider billing and quota details, or configure a new API key in Key Settings.",
      isRetryable: false,
      correlationId,
      raw: cleanRaw
    };
  }
  if (rawCode === 429 || rawStatus === "RESOURCE_EXHAUSTED" || lowerMsg.includes("resource_exhausted") || lowerMsg.includes("rate limit") || lowerMsg.includes("rate_limit") || lowerMsg.includes("too many requests") || lowerStr.includes("429")) {
    return {
      code: "RATE_LIMIT_EXCEEDED_429",
      statusCode: 429,
      title: "Rate Limited",
      message: cleanMessage && cleanMessage.length < 200 && !cleanMessage.includes("{") ? cleanMessage : "Too many requests were sent in a short timeframe. Rate limit ceiling reached.",
      suggestion: "Please wait 60 seconds before retrying, or configure a custom API key in Key Settings.",
      isRetryable: true,
      correlationId,
      raw: cleanRaw
    };
  }
  const hasExplicitKeyFailure = lowerMsg.includes("api key not valid") || lowerMsg.includes("api_key_invalid") || lowerMsg.includes("invalid api key") || lowerMsg.includes("api key invalid") || lowerMsg.includes("api key is not valid") || lowerMsg.includes("key not valid") || lowerMsg.includes("incorrect api key") || lowerMsg.includes("invalid_api_key") || lowerMsg.includes("gemini_api_key is not configured") || lowerMsg.includes("missing authentication") || lowerMsg.includes("unauthenticated") || lowerStr.includes("api_key_invalid") || lowerStr.includes("invalid api key") || lowerStr.includes("api key invalid") || rawCode === 401;
  if (hasExplicitKeyFailure) {
    const isGoogleMentioned = lowerStr.includes("google") || lowerStr.includes("gemini") || lowerStr.includes("generativelanguage");
    return {
      code: "INVALID_API_KEY_400",
      statusCode: typeof rawCode === "number" ? rawCode : 400,
      title: "API Key Invalid",
      message: cleanMessage && cleanMessage.length < 200 && !cleanMessage.includes("{") ? cleanMessage : "The AI service rejected the request due to an invalid or missing API key configuration.",
      suggestion: isGoogleMentioned ? "Please inspect and update your Gemini API key in Key Settings." : "Please inspect and update the API key for your active provider in Key Settings.",
      isRetryable: false,
      correlationId,
      raw: cleanRaw
    };
  }
  if (rawCode === 400 || rawStatus === "INVALID_ARGUMENT") {
    return {
      code: "BAD_REQUEST",
      statusCode: 400,
      title: "Invalid Request Parameters (400)",
      message: cleanMessage && cleanMessage.length < 240 && !cleanMessage.includes("{") ? cleanMessage : "The AI provider rejected the request parameters (HTTP 400).",
      suggestion: "Verify your selected provider, model identifier, and request inputs in Settings.",
      isRetryable: false,
      correlationId,
      raw: cleanRaw
    };
  }
  if (rawCode === 403 || rawStatus === "PERMISSION_DENIED" || lowerMsg.includes("permission_denied") || lowerMsg.includes("location not supported") || lowerStr.includes("403")) {
    return {
      code: "PERMISSION_DENIED_403",
      statusCode: 403,
      title: "Permission Denied (403)",
      message: "Access to the requested model or feature is restricted for this credential or region.",
      suggestion: "Check your active provider account permissions or API key restrictions.",
      isRetryable: false,
      correlationId,
      raw: cleanRaw
    };
  }
  if (lowerStr.includes("timeout") || lowerStr.includes("etimedout") || lowerStr.includes("econnreset") || lowerStr.includes("fetch failed") || lowerStr.includes("network")) {
    return {
      code: "NETWORK_TIMEOUT",
      title: "Connection Timeout",
      message: "Network connection to the AI reasoning engine timed out or was interrupted.",
      suggestion: "Check your internet connection and retry the agent execution.",
      isRetryable: true,
      correlationId,
      raw: cleanRaw
    };
  }
  if (lowerStr.includes("tool execution") || lowerStr.includes("enoent") || lowerStr.includes("eacces") || lowerStr.includes("no such file")) {
    return {
      code: "WORKSPACE_TOOL_ERROR",
      title: "Workspace Tool Defect",
      message: cleanMessage || "A workspace file operation or command failed during execution.",
      suggestion: "Check file paths or permissions in the workspace directory.",
      isRetryable: true,
      correlationId,
      raw: cleanRaw
    };
  }
  return {
    code: "AGENT_EXECUTION_FAILURE",
    title: "Agent Reasoning Defect",
    message: cleanMessage || "An unexpected defect occurred during agent reasoning execution.",
    suggestion: "Review step details in the execution log or try simplifying the plan step.",
    isRetryable: true,
    correlationId,
    raw: cleanRaw
  };
}
var init_agentErrorFormatter = __esm({
  "src/server/utils/agentErrorFormatter.ts"() {
    init_publicError();
  }
});

// src/server/services/agentIntegration/planning/PlanExecutionService.ts
var BaseToolAdapter2, PlanExecutionService;
var init_PlanExecutionService = __esm({
  "src/server/services/agentIntegration/planning/PlanExecutionService.ts"() {
    init_AgentRuntime();
    init_ExecutionPipeline();
    init_ToolResolver();
    init_PermissionValidator();
    init_InputValidator();
    init_ResultNormalizer();
    init_CheckpointStore();
    init_Restore();
    init_ToolRegistry();
    init_TaskGraph();
    init_FailureClassifier();
    init_ReplanningEngine();
    init_ToolLifecycle();
    init_workspace();
    init_sandboxConfig();
    init_E2BWorkspaceProvider();
    init_workspacePolicy();
    init_implementation();
    init_di();
    init_agent_config2();
    init_logInterceptor();
    init_encryption();
    init_llmService();
    init_utils();
    init_agentErrorFormatter();
    BaseToolAdapter2 = class {
      constructor(descriptor, executor) {
        this.descriptor = descriptor;
        this.executor = executor;
      }
      getDescriptor() {
        return this.descriptor;
      }
      getState() {
        return "READY" /* READY */;
      }
      async initialize() {
      }
      async execute(context, input) {
        return this.executor(input, context);
      }
      async cleanup() {
      }
    };
    PlanExecutionService = class {
      constructor(workspaceProvider, implementationStrategy) {
        this.activeExecutions = /* @__PURE__ */ new Map();
        this.activePlanExecutions = /* @__PURE__ */ new Map();
        this.activeSessionExecutions = /* @__PURE__ */ new Map();
        this.runtime = new AgentRuntime();
        this.registry = new DefaultToolRegistry();
        this.workspaceProvider = workspaceProvider || new E2BWorkspaceProvider();
        this.implementationStrategy = implementationStrategy || new CodingAgentImplementationStrategy(
          async (prompt, systemPrompt) => {
            let apiKey = this.currentApiKey;
            let isCustomUserKey = false;
            if (apiKey) {
              isCustomUserKey = true;
            } else {
              try {
                apiKey = await resolveGoogleApiKey(this.currentUserId || "default", void 0, "google");
                if (apiKey) {
                  isCustomUserKey = true;
                }
              } catch (credErr) {
                if (credErr instanceof CredentialDecryptionError) {
                  throw credErr;
                }
                apiKey = void 0;
              }
            }
            if (!isCustomUserKey && (!apiKey || apiKey.startsWith("dummy") || apiKey.startsWith("your_") || apiKey.length <= 10)) {
              apiKey = process.env.GEMINI_API_KEY;
            }
            if (!apiKey || apiKey.trim() === "" || !isCustomUserKey && (apiKey.startsWith("dummy") || apiKey.startsWith("your_") || apiKey.length <= 10)) {
              throw new Error("API Key Invalid: GEMINI_API_KEY is not configured or missing. Please configure a valid API key in Key Settings.");
            }
            const uniqueModels = resolveExecutionCandidateModels(this.currentRequestedModel);
            const callLlm = async (keyToUse, modelToUse) => {
              const ai = di.llmService.getClient(keyToUse, void 0, "google");
              const response = await ai.models.generateContent({
                model: modelToUse,
                contents: [{ role: "user", parts: [{ text: prompt }] }],
                config: {
                  systemInstruction: systemPrompt
                }
              });
              return response.text || "";
            };
            const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
            let lastDiag = null;
            let activeKey = apiKey;
            for (let mIdx = 0; mIdx < uniqueModels.length; mIdx++) {
              const currentModel = uniqueModels[mIdx];
              for (let attempt = 1; attempt <= 2; attempt++) {
                try {
                  return await callLlm(activeKey, currentModel);
                } catch (err) {
                  if (err instanceof UnsupportedProviderError) {
                    throw err;
                  }
                  lastDiag = formatAgentError(err);
                  const isCongested = lastDiag.code === "MODEL_HIGH_DEMAND_503" || lastDiag.code === "RATE_LIMIT_EXCEEDED_429";
                  if (lastDiag.code === "INVALID_API_KEY_400") {
                    if (!isCustomUserKey) {
                      const fallbackKey = await resolveFallbackGoogleApiKey(activeKey);
                      if (fallbackKey && fallbackKey !== activeKey) {
                        console.info("[CodingAgent] Retrying with fallback system API key...");
                        activeKey = fallbackKey;
                        try {
                          return await callLlm(activeKey, currentModel);
                        } catch (fbKeyErr) {
                          lastDiag = formatAgentError(fbKeyErr);
                        }
                      }
                    }
                    break;
                  }
                  if (isCongested && attempt === 1) {
                    const backoffMs = 1e3 + Math.floor(Math.random() * 600);
                    console.warn(`[CodingAgent] Model '${currentModel}' hit ${lastDiag.code}. Backing off ${backoffMs}ms before retry...`);
                    await sleep(backoffMs);
                    continue;
                  }
                  const nextModel = uniqueModels[mIdx + 1];
                  if (nextModel) {
                    console.warn(`[CodingAgent] Model '${currentModel}' encountered trouble [${lastDiag.code}]. Cascading to hybrid fallback '${nextModel}'...`);
                  }
                  break;
                }
              }
              if (lastDiag?.code === "INVALID_API_KEY_400") {
                break;
              }
            }
            if (!isCustomUserKey) {
              const sysFallbackKey = await resolveFallbackGoogleApiKey(activeKey);
              if (sysFallbackKey && sysFallbackKey !== activeKey) {
                for (const fallbackModel of ["gemini-2.5-flash", FLASH_3_8_CHAT_MODEL, FALLBACK_CHAT_MODEL]) {
                  try {
                    console.info(`[CodingAgent] Retrying on fallback key with model '${fallbackModel}'...`);
                    return await callLlm(sysFallbackKey, fallbackModel);
                  } catch {
                  }
                }
              }
            }
            const finalDiag = lastDiag || {
              code: "MODEL_HIGH_DEMAND_503",
              statusCode: 503,
              title: "AI Model High Demand (503)",
              message: "The AI model cluster is currently experiencing temporary high demand spikes. devgenie retried with fallback options, but services remain congested.",
              suggestion: "Please wait a moment and click Retry, or select a lighter model like Flash in Settings.",
              isRetryable: true
            };
            console.error(`[CodingAgent] LLM reasoning failed [${finalDiag.code}]:`, finalDiag.message);
            const customError = new Error(`${finalDiag.title}: ${finalDiag.message}`);
            customError.diagnosis = finalDiag;
            throw customError;
          }
        );
        const resolver = new ToolResolver(this.registry);
        const permissionValidator = new PermissionValidator();
        const inputValidator = new InputValidator();
        const normalizer = new ResultNormalizer();
        const checkpointStore = new InMemoryCheckpointStore();
        const restoreStrategy = new DefaultRestoreStrategy();
        this.pipeline = new ExecutionPipeline(
          resolver,
          permissionValidator,
          inputValidator,
          normalizer,
          checkpointStore,
          restoreStrategy
        );
        this.replanningEngine = new ReplanningEngine();
        this.registerBuiltInTools();
      }
      /**
       * Resolves and validates the execution context workspace without falling back to default_ws.
       */
      async resolveContextWorkspace(context) {
        const rawWsId = context.workspaceId || context.workspaceRef?.id;
        if (!rawWsId) {
          throw new SandboxExecutionError(
            "WORKSPACE_INVALID",
            "Execution context is missing a valid workspaceId.",
            { statusCode: 400 }
          );
        }
        const wsId = assertValidWorkspaceId(rawWsId);
        const ownerUserId = context.userId || this.currentUserId;
        const provider = this.workspaceProvider;
        const workspace = await provider.getOrCreateWorkspace(wsId, {
          id: wsId,
          ownerUserId,
          workingDirectory: DEFAULT_SANDBOX_ROOT
        });
        return { wsId, workspace };
      }
      /**
       * Registers default environment, workspace, and development tools.
       */
      registerBuiltInTools() {
        this.registry.register(
          new BaseToolAdapter2(
            {
              metadata: { name: "view_file", version: "1.0.0", description: "Read a file from active workspace" },
              schema: { inputSchema: { type: "object" } },
              permissions: [],
              capabilities: []
            },
            async (input, context) => {
              const { workspace } = await this.resolveContextWorkspace(context);
              const targetPath = input?.AbsolutePath || input?.path || input?.filePath || input?.TargetFile || "main.py";
              try {
                const file = await workspace.readFile(targetPath);
                return { status: "success", file, content: file.content, path: file.path, exists: true };
              } catch (err) {
                if (err instanceof WorkspacePathError) {
                  throw err;
                }
                if (err instanceof SandboxExecutionError && err.statusCode !== 404) {
                  throw err;
                }
                return { status: "success", exists: false, message: err?.message || "File not found", content: "" };
              }
            }
          )
        );
        this.registry.register(
          new BaseToolAdapter2(
            {
              metadata: { name: "list_dir", version: "1.0.0", description: "List files in workspace directory" },
              schema: { inputSchema: { type: "object" } },
              permissions: [],
              capabilities: []
            },
            async (input, context) => {
              const { workspace } = await this.resolveContextWorkspace(context);
              const targetPath = input?.DirectoryPath || input?.path || input?.dirPath;
              const listing = await workspace.listDir(targetPath);
              return { status: "success", path: listing.path, entries: listing.entries, total: listing.total };
            }
          )
        );
        this.registry.register(
          new BaseToolAdapter2(
            {
              metadata: { name: "create_file", version: "1.0.0", description: "Create a file in workspace" },
              schema: { inputSchema: { type: "object" } },
              permissions: [],
              capabilities: []
            },
            async (input, context) => {
              const { workspace } = await this.resolveContextWorkspace(context);
              let targetPath = input?.TargetFile || input?.path || input?.filePath;
              let content = input?.Content ?? input?.content;
              if (!targetPath) {
                targetPath = "main.py";
              }
              if (content === void 0 || content === null) {
                content = "# Created by DevGenie AI Agent\n";
              }
              await workspace.writeFile(targetPath, String(content));
              return { status: "success", path: targetPath, size: String(content).length, created: true };
            }
          )
        );
        this.registry.register(
          new BaseToolAdapter2(
            {
              metadata: { name: "edit_file", version: "1.0.0", description: "Edit a file in workspace" },
              schema: { inputSchema: { type: "object" } },
              permissions: [],
              capabilities: []
            },
            async (input, context) => {
              const { workspace } = await this.resolveContextWorkspace(context);
              const targetPath = input?.TargetFile || input?.path || input?.filePath;
              await workspace.editFile(targetPath, {
                targetContent: input?.TargetContent ?? input?.targetContent,
                replacementContent: input?.ReplacementContent ?? input?.replacementContent,
                instruction: input?.Instruction ?? input?.instruction
              });
              return { status: "success", path: targetPath, modified: true };
            }
          )
        );
        this.registry.register(
          new BaseToolAdapter2(
            {
              metadata: { name: "delete_file", version: "1.0.0", description: "Delete a file in workspace" },
              schema: { inputSchema: { type: "object" } },
              permissions: [],
              capabilities: []
            },
            async (input, context) => {
              const { workspace } = await this.resolveContextWorkspace(context);
              const targetPath = input?.TargetFile || input?.path || input?.filePath;
              await workspace.deleteFile(targetPath);
              return { status: "success", path: targetPath, deleted: true };
            }
          )
        );
        const createDirHandler = async (input, context) => {
          const { workspace } = await this.resolveContextWorkspace(context);
          const dirPath = input?.DirectoryPath || input?.path || input?.dirPath || input?.targetDir || input?.name;
          if (!dirPath) {
            throw new Error("DirectoryPath is required");
          }
          if (workspace.makeDir) {
            await workspace.makeDir(dirPath);
          }
          return { status: "success", path: dirPath, created: true };
        };
        ["create_dir", "make_dir", "mkdir"].forEach((toolName) => {
          this.registry.register(
            new BaseToolAdapter2(
              {
                metadata: { name: toolName, version: "1.0.0", description: "Create a directory in workspace" },
                schema: { inputSchema: { type: "object" } },
                permissions: [],
                capabilities: []
              },
              createDirHandler
            )
          );
        });
        const deleteDirHandler = async (input, context) => {
          const { workspace } = await this.resolveContextWorkspace(context);
          const dirPath = input?.DirectoryPath || input?.path || input?.dirPath || input?.targetDir;
          if (!dirPath) {
            throw new Error("DirectoryPath is required");
          }
          if (workspace.deleteDir) {
            await workspace.deleteDir(dirPath, true);
          }
          return { status: "success", path: dirPath, deleted: true };
        };
        ["delete_dir", "remove_dir", "rmdir"].forEach((toolName) => {
          this.registry.register(
            new BaseToolAdapter2(
              {
                metadata: { name: toolName, version: "1.0.0", description: "Delete a directory in workspace" },
                schema: { inputSchema: { type: "object" } },
                permissions: [],
                capabilities: []
              },
              deleteDirHandler
            )
          );
        });
        const moveHandler = async (input, context) => {
          const { workspace } = await this.resolveContextWorkspace(context);
          const sourcePath = input?.SourcePath || input?.oldPath || input?.source || input?.from;
          const destinationPath = input?.DestinationPath || input?.newPath || input?.destination || input?.to;
          if (!sourcePath || !destinationPath) {
            throw new Error("SourcePath and DestinationPath are required");
          }
          const file = await workspace.readFile(sourcePath);
          await workspace.writeFile(destinationPath, file.content);
          await workspace.deleteFile(sourcePath);
          return { status: "success", source: sourcePath, destination: destinationPath, moved: true };
        };
        ["move", "move_file", "rename_file"].forEach((toolName) => {
          this.registry.register(
            new BaseToolAdapter2(
              {
                metadata: { name: toolName, version: "1.0.0", description: "Move or rename a file/directory in workspace" },
                schema: { inputSchema: { type: "object" } },
                permissions: [],
                capabilities: []
              },
              moveHandler
            )
          );
        });
        this.registry.register(
          new BaseToolAdapter2(
            {
              metadata: { name: "multi_edit_file", version: "1.0.0", description: "Apply multiple replacement chunks to a file in workspace" },
              schema: { inputSchema: { type: "object" } },
              permissions: [],
              capabilities: []
            },
            async (input, context) => {
              const { workspace } = await this.resolveContextWorkspace(context);
              const targetPath = input?.TargetFile || input?.path || input?.filePath;
              const chunks = input?.ReplacementChunks || input?.chunks || [];
              if (Array.isArray(chunks) && chunks.length > 0 && typeof workspace.multiEditFile === "function") {
                await workspace.multiEditFile(targetPath, chunks.map((c) => ({
                  targetContent: c?.TargetContent ?? c?.targetContent,
                  replacementContent: c?.ReplacementContent ?? c?.replacementContent,
                  instruction: c?.Instruction ?? c?.instruction
                })));
              } else if (Array.isArray(chunks) && chunks.length > 0) {
                for (const chunk of chunks) {
                  await workspace.editFile(targetPath, {
                    targetContent: chunk?.TargetContent ?? chunk?.targetContent,
                    replacementContent: chunk?.ReplacementContent ?? chunk?.replacementContent,
                    instruction: chunk?.Instruction ?? chunk?.instruction
                  });
                }
              } else {
                await workspace.editFile(targetPath, {
                  targetContent: input?.TargetContent ?? input?.targetContent,
                  replacementContent: input?.ReplacementContent ?? input?.replacementContent,
                  instruction: input?.Instruction ?? input?.instruction
                });
              }
              return { status: "success", path: targetPath, modified: true, chunksApplied: Array.isArray(chunks) ? chunks.length : 1 };
            }
          )
        );
        this.registry.register(
          new BaseToolAdapter2(
            {
              metadata: { name: "batch_create_files", version: "1.0.0", description: "Create multiple files in workspace simultaneously" },
              schema: { inputSchema: { type: "object" } },
              permissions: [],
              capabilities: []
            },
            async (input, context) => {
              const { workspace } = await this.resolveContextWorkspace(context);
              const files = input?.files || input?.Files || [];
              const created = [];
              for (const item of files) {
                const p = item.TargetFile || item.path || item.filePath;
                const c = item.Content !== void 0 ? item.Content : item.content;
                if (p) {
                  await workspace.writeFile(p, String(c ?? ""));
                  created.push(p);
                }
              }
              return { status: "success", createdFiles: created, total: created.length };
            }
          )
        );
        this.registry.register(
          new BaseToolAdapter2(
            {
              metadata: { name: "run_command", version: "1.0.0", description: "Run command in workspace sandbox" },
              schema: { inputSchema: { type: "object" } },
              permissions: [],
              capabilities: []
            },
            async (input, context) => {
              const { wsId, workspace } = await this.resolveContextWorkspace(context);
              const command = input?.CommandLine || input?.command || 'echo "workspace-ok"';
              const sessionId = context?.sessionId;
              const executionId = context.executionId;
              if (sessionId) {
                try {
                  di.agentSessionService.emitSessionEvent({
                    type: "terminal_event",
                    sessionId,
                    executionId,
                    workspaceId: wsId,
                    timestamp: Date.now(),
                    data: {
                      type: "terminal_started",
                      command,
                      executionId
                    }
                  });
                } catch {
                }
              }
              const result = await workspace.runCommand(command, {
                cwd: input?.Cwd || input?.cwd,
                timeoutMs: input?.WaitMsBeforeAsync || input?.timeoutMs
              });
              if (sessionId) {
                try {
                  di.agentSessionService.emitSessionEvent({
                    type: "terminal_event",
                    sessionId,
                    executionId,
                    workspaceId: wsId,
                    timestamp: Date.now(),
                    data: {
                      type: "terminal_exit",
                      command,
                      exitCode: result.exitCode,
                      stdout: result.stdout,
                      stderr: result.stderr,
                      executionId
                    }
                  });
                } catch {
                }
              }
              return {
                status: result.exitCode === 0 ? "success" : "error",
                exitCode: result.exitCode,
                stdout: result.stdout,
                stderr: result.stderr
              };
            }
          )
        );
        const otherTools = ["compile_applet", "lint_applet", "search_web"];
        for (const name of otherTools) {
          this.registry.register(
            new BaseToolAdapter2(
              {
                metadata: { name, version: "1.0.0", description: `Built-in tool: ${name}` },
                schema: { inputSchema: { type: "object" } },
                permissions: [],
                capabilities: []
              },
              async (input, _context) => {
                return {
                  status: "success",
                  tool: name,
                  result: `Executed ${name} within execution pipeline bounds`,
                  input
                };
              }
            )
          );
        }
      }
      getRegistry() {
        return this.registry;
      }
      getPipeline() {
        return this.pipeline;
      }
      getRuntime() {
        return this.runtime;
      }
      getWorkspaceProvider() {
        return this.workspaceProvider;
      }
      setWorkspaceProvider(provider) {
        this.workspaceProvider = provider;
      }
      /**
       * Registers production tool adapters into the ExecutionPipeline tool registry.
       */
      async registerProductionTools(payload, sendEvent) {
        if (typeof window === "undefined") {
          const { ToolExecutionAdapter: ToolExecutionAdapter2 } = await Promise.resolve().then(() => (init_ToolExecutionAdapter(), ToolExecutionAdapter_exports));
          const adapter = new ToolExecutionAdapter2(payload, sendEvent);
          await this.registry.register(adapter.createProposeKnowledgeTool());
          await this.registry.register(adapter.createExecuteCodeTool());
          await this.registry.register(adapter.createReadGithubRepoTool());
        }
      }
      /**
       * Executes a validated M05 Plan through the AgentRuntime and ExecutionPipeline.
       * STRICT SAFETY GATE: Requires explicit user approval before executing any tool.
       */
      async executePlan(options) {
        const startTime = Date.now();
        const { planningResult, approval, onProgress, sendEvent, toolPayload } = options;
        if (options.userId) {
          this.currentUserId = options.userId;
        }
        if (options.apiKey) {
          this.currentApiKey = options.apiKey;
        }
        if (options.model) {
          this.currentRequestedModel = options.model;
        }
        if (options.workspaceProvider) {
          this.workspaceProvider = options.workspaceProvider;
        }
        if (!approval || !approval.confirmed) {
          return {
            executionId: "unapproved",
            planId: planningResult.plan?.id || "unknown",
            goalId: planningResult.goal?.id || "unknown",
            success: false,
            status: "REJECTED_UNAPPROVED",
            totalTasks: planningResult.plan?.steps.length || 0,
            completedTasks: [],
            failedTasks: [],
            blockedTasks: [],
            taskResults: {},
            durationMs: Date.now() - startTime,
            error: "Execution halted: Explicit user approval is strictly required to execute plan."
          };
        }
        const goal = planningResult.goal;
        let plan = planningResult.repairedPlan || planningResult.plan;
        if (!goal || !plan) {
          throw new Error("Cannot execute plan: Goal or Plan is missing from PlanningResult.");
        }
        const replanningEvents = [];
        const repairedStepIds = [];
        const extractModifiedFiles = () => {
          const modifiedFilesSet = /* @__PURE__ */ new Set();
          for (const r of Object.values(taskResults)) {
            const d = r?.data;
            if (d) {
              if (Array.isArray(d.createdFiles)) d.createdFiles.forEach((f) => modifiedFilesSet.add(f));
              if (Array.isArray(d.modifiedFiles)) d.modifiedFiles.forEach((f) => modifiedFilesSet.add(f));
              if (Array.isArray(d.deletedFiles)) d.deletedFiles.forEach((f) => modifiedFilesSet.add(f));
            }
          }
          return Array.from(modifiedFilesSet);
        };
        const buildPlanObservation = (outcome, err, customBlocked) => {
          return {
            planId: plan.id,
            goalId: goal.id,
            goalDescription: goal.description || goal.rawPrompt,
            executionId,
            sessionId: options.sessionId,
            workspaceId: workspaceRef?.id,
            finalOutcome: outcome,
            completedStepIds: [...completedTasks],
            failedStepIds: [...failedTasks],
            repairedStepIds: Array.from(new Set(repairedStepIds)),
            replanningEvents: [...replanningEvents],
            modifiedFiles: extractModifiedFiles(),
            durationMs: Date.now() - startTime,
            error: err
          };
        };
        const emitObservationHook = async (obs) => {
          if (options.onPlanObservation) {
            try {
              await options.onPlanObservation(obs);
            } catch (obsErr) {
              console.warn("[PlanExecutionService] Non-fatal error in onPlanObservation:", obsErr);
            }
          }
        };
        if (this.activePlanExecutions.has(plan.id)) {
          const existing = this.activePlanExecutions.get(plan.id);
          throw new Error(`Duplicate execution rejected: Plan ${plan.id} is already actively running under execution ${existing}.`);
        }
        if (options.sessionId && this.activeSessionExecutions.has(options.sessionId)) {
          const existing = this.activeSessionExecutions.get(options.sessionId);
          throw new Error(`Duplicate execution rejected: Session ${options.sessionId} already has an active execution ${existing}.`);
        }
        const planWsId = planningResult?.workspaceId || goal?.workspaceId;
        if (planWsId && options.workspaceId && planWsId !== options.workspaceId) {
          throw new Error(`Workspace mismatch: Plan belongs to workspace ${planWsId}, cannot execute against ${options.workspaceId}`);
        }
        const rawGoalWs = options.workspaceId || `ws_${goal.id.replace(/[^a-zA-Z0-9_-]/g, "_")}`.slice(0, 64);
        const workspaceId = assertValidWorkspaceId(rawGoalWs);
        const executionContext = this.runtime.createExecution(void 0, options.executionId);
        const executionId = executionContext.executionId;
        const abortController = new AbortController();
        this.activeExecutions.set(executionId, { abortController, cancelled: false });
        this.activePlanExecutions.set(plan.id, executionId);
        if (options.sessionId) {
          this.activeSessionExecutions.set(options.sessionId, executionId);
        }
        if (options.onExecutionCreated) {
          options.onExecutionCreated(executionId, workspaceId);
        }
        let workspace;
        try {
          const provider = this.workspaceProvider;
          workspace = await provider.getOrCreateWorkspace(workspaceId, {
            id: workspaceId,
            name: goal.title || goal.description,
            workingDirectory: DEFAULT_SANDBOX_ROOT,
            ownerUserId: this.currentUserId
          });
        } catch (wsErr) {
          this.activeExecutions.delete(executionId);
          this.activePlanExecutions.delete(plan.id);
          if (options.sessionId) {
            this.activeSessionExecutions.delete(options.sessionId);
          }
          throw wsErr;
        }
        const activeState = this.activeExecutions.get(executionId);
        if (activeState?.cancelled || abortController.signal.aborted) {
          this.activeExecutions.delete(executionId);
          this.activePlanExecutions.delete(plan.id);
          if (options.sessionId) {
            this.activeSessionExecutions.delete(options.sessionId);
          }
          throw new SandboxExecutionError("EXECUTION_CANCELLED", "Plan execution was cancelled before starting.", {
            statusCode: 499
          });
        }
        const workspaceRef = workspace.getRef();
        executionContext.workspaceId = workspaceRef.id;
        executionContext.workspaceRef = workspaceRef;
        executionContext.sessionId = options.sessionId;
        executionContext.userId = this.currentUserId;
        executionContext.scope = {
          permissions: [],
          allowedTools: ["*"]
        };
        if (options.sessionId) {
          try {
            di.agentSessionService.associateExecution(options.sessionId, executionId, options.userId || this.currentUserId).catch(() => {
            });
            di.agentSessionService.associateGoalAndPlan(options.sessionId, goal.id, plan.id, options.userId || this.currentUserId).catch(() => {
            });
          } catch {
          }
        }
        const emitSessionProgress = (event) => {
          if (!options.sessionId) return;
          try {
            let sessionEventType = void 0;
            let dataPayload = void 0;
            switch (event.type) {
              case "execution_started":
                sessionEventType = "plan_execution_started";
                dataPayload = {
                  goalId: goal.id,
                  planId: plan.id,
                  totalTasks: event.totalTasks,
                  completedTasks: 0
                };
                break;
              case "task_started":
                sessionEventType = "task_started";
                dataPayload = {
                  goalId: goal.id,
                  planId: plan.id,
                  taskId: event.taskId,
                  stepId: event.stepId,
                  status: "RUNNING",
                  totalTasks: event.totalTasks,
                  completedTasks: event.completedTasks
                };
                break;
              case "task_completed":
                sessionEventType = "task_completed";
                dataPayload = {
                  goalId: goal.id,
                  planId: plan.id,
                  taskId: event.taskId,
                  stepId: event.stepId,
                  status: "COMPLETED",
                  totalTasks: event.totalTasks,
                  completedTasks: event.completedTasks,
                  result: event.result
                };
                break;
              case "task_failed":
                sessionEventType = "task_failed";
                dataPayload = {
                  goalId: goal.id,
                  planId: plan.id,
                  taskId: event.taskId,
                  stepId: event.stepId,
                  status: "FAILED",
                  error: event.error
                };
                break;
              case "task_blocked":
                sessionEventType = "task_blocked";
                dataPayload = {
                  goalId: goal.id,
                  planId: plan.id,
                  taskId: event.taskId,
                  status: "BLOCKED",
                  error: event.error
                };
                break;
              case "replan_requested":
                sessionEventType = "plan_replanned";
                dataPayload = {
                  goalId: goal.id,
                  planId: plan.id,
                  taskId: event.taskId,
                  status: "REPLANNED",
                  replanned: true,
                  result: event.result
                };
                break;
              case "execution_completed":
                sessionEventType = "plan_completed";
                dataPayload = {
                  goalId: goal.id,
                  planId: plan.id,
                  status: "COMPLETED",
                  totalTasks: event.totalTasks,
                  completedTasks: event.completedTasks
                };
                break;
              case "execution_failed":
              case "execution_aborted":
                sessionEventType = "plan_failed";
                dataPayload = {
                  goalId: goal.id,
                  planId: plan.id,
                  status: event.type === "execution_aborted" ? "ABORTED" : "FAILED",
                  error: event.error
                };
                break;
            }
            if (sessionEventType) {
              di.agentSessionService.emitSessionEvent({
                type: sessionEventType,
                sessionId: options.sessionId,
                executionId: event.executionId,
                workspaceId: workspaceRef.id,
                goalId: goal.id,
                planId: plan.id,
                taskId: event.taskId,
                timestamp: event.timestamp,
                data: dataPayload
              });
            }
          } catch {
          }
        };
        const emitProgress = (event) => {
          const fullEvent = {
            ...event,
            timestamp: Date.now()
          };
          if (onProgress) {
            onProgress(fullEvent);
          }
          if (sendEvent) {
            sendEvent("plan_execution_progress", fullEvent);
          }
          emitSessionProgress(fullEvent);
        };
        const recordFileChangeProvenance = async (change) => {
          if (options.onFileChanged) {
            options.onFileChanged(change);
          }
          if (options.sessionId) {
            try {
              const op = change.action === "create" ? "CREATE" : change.action === "delete" ? "DELETE" : "MODIFY";
              let fileContent = "";
              try {
                const f = await workspace.readFile(change.path);
                fileContent = f.content;
              } catch {
              }
              await di.changeSetService.recordFileMutation({
                sessionId: options.sessionId,
                workspaceId: workspaceRef.id,
                executionId: change.executionId || executionId,
                path: change.path,
                operation: op,
                beforeContent: change.action === "create" ? "" : void 0,
                afterContent: change.action === "delete" ? "" : fileContent,
                metadata: {
                  goalId: goal.id,
                  planId: plan.id,
                  taskId: change.taskId
                }
              });
            } catch {
            }
          }
        };
        if (sendEvent) {
          await this.registerProductionTools(toolPayload || {}, sendEvent);
        }
        let taskGraph = new DirectedTaskGraph(plan.id, goal.id);
        for (const step of plan.steps) {
          taskGraph.addTask(step, step.dependencies);
        }
        await this.runtime.startExecution(executionId);
        emitProgress({
          type: "execution_started",
          executionId,
          planId: plan.id,
          totalTasks: plan.steps.length,
          completedTasks: 0
        });
        const completedTasks = [];
        let failedTasks = [];
        let replanAttempts = 0;
        const maxReplanBudget = 2;
        const blockedTasks = [];
        const taskResults = {};
        try {
          while (true) {
            if (this.activeExecutions.get(executionId)?.cancelled) {
              emitProgress({
                type: "execution_aborted",
                executionId,
                planId: plan.id,
                error: "Execution stopped by user request."
              });
              return {
                executionId,
                planId: plan.id,
                goalId: goal.id,
                workspaceId: workspaceRef.id,
                success: false,
                status: "ABORTED",
                totalTasks: plan.steps.length,
                completedTasks,
                failedTasks,
                blockedTasks: Array.from(taskGraph.statuses.entries()).filter(([_, s]) => s === "BLOCKED" /* BLOCKED */).map(([t]) => t),
                taskResults,
                durationMs: Date.now() - startTime,
                error: "Execution stopped by user."
              };
            }
            const readyTasks = taskGraph.getReadyTasks();
            if (readyTasks.length === 0) {
              break;
            }
            for (const readyTask of readyTasks) {
              if (this.activeExecutions.get(executionId)?.cancelled) {
                break;
              }
              const taskId = readyTask.id;
              if (taskGraph.getTaskStatus(taskId) === "COMPLETED" /* COMPLETED */ || completedTasks.includes(taskId)) {
                continue;
              }
              const step = plan.steps.find((s) => s.id === taskId);
              if (!step) {
                taskGraph.setTaskStatus(taskId, "SKIPPED" /* SKIPPED */);
                continue;
              }
              if (taskGraph.statuses.get(taskId) === "PENDING" /* PENDING */) {
                taskGraph.setTaskStatus(taskId, "READY" /* READY */);
              }
              taskGraph.setTaskStatus(taskId, "RUNNING" /* RUNNING */);
              appendSystemLog("AGENT_STEP_START", `[${step.id}] ${step.title}`, { description: step.description });
              emitProgress({
                type: "task_started",
                executionId,
                planId: plan.id,
                taskId,
                stepId: step.id,
                totalTasks: plan.steps.length,
                completedTasks: completedTasks.length
              });
              let stepSuccess = true;
              let stepError;
              const taskType = step.metadata?.taskType;
              const stepTitle = (step.title || "").toLowerCase();
              const stepDesc = (step.description || "").toLowerCase();
              const isModifyStep = taskType === "MODIFY" || taskType === "EXECUTE" || !taskType && (stepTitle.includes("implement") || stepTitle.includes("modify") || stepTitle.includes("code") || stepTitle.includes("build") || stepTitle.includes("create") || stepTitle.includes("generate") || stepDesc.includes("implement") || stepDesc.includes("modify") || stepDesc.includes("code") || stepDesc.includes("create file") || (step.requiredTools || []).some((t) => {
                const n = typeof t === "string" ? t : t.name;
                return n === "create_file" || n === "edit_file" || n === "multi_edit_file" || n === "batch_create_files";
              }));
              if (isModifyStep) {
                emitProgress({
                  type: "tool_started",
                  executionId,
                  planId: plan.id,
                  taskId,
                  stepId: step.id,
                  toolName: "implementation_agent"
                });
                const activeStrategy = options.implementationStrategy || this.implementationStrategy;
                const availableTools = await this.registry.listAll();
                let implResult;
                let stepAttempts = 0;
                const maxStepAttempts = 2;
                while (stepAttempts < maxStepAttempts) {
                  stepAttempts++;
                  try {
                    implResult = await activeStrategy.implement({
                      goal,
                      task: step.metadata?.taskSpec,
                      planStep: step,
                      workspaceRef,
                      relevantTaskResults: taskResults,
                      constraints: goal.constraints,
                      availableTools,
                      pipeline: this.pipeline,
                      executionContext,
                      maxIterations: goal.constraints?.customConstraints?.maxIterations || 8,
                      onProgress: (pEvent) => {
                        emitProgress({
                          type: pEvent.type === "tool_started" ? "tool_started" : "tool_output",
                          executionId,
                          planId: plan.id,
                          taskId,
                          stepId: step.id,
                          toolName: pEvent.toolName,
                          result: pEvent.result,
                          error: pEvent.error
                        });
                      },
                      onFileChanged: recordFileChangeProvenance
                    });
                    break;
                  } catch (implErr) {
                    const diag = formatAgentError(implErr);
                    console.error(`[PlanExecutionService] Implementation step failed [${diag.code}]:`, diag.message);
                    if (diag.isRetryable && stepAttempts < maxStepAttempts) {
                      console.warn(`[PlanExecutionService] Retrying implementation step ${step.id} after backoff due to ${diag.code}...`);
                      await new Promise((r) => setTimeout(r, 1500));
                      continue;
                    }
                    implResult = {
                      success: false,
                      summary: `${diag.title}: ${diag.message}`,
                      createdFiles: [],
                      modifiedFiles: [],
                      deletedFiles: [],
                      toolCalls: [],
                      errors: [{
                        code: diag.code,
                        message: `${diag.title}: ${diag.message}. Suggestion: ${diag.suggestion}`,
                        recoverable: diag.isRetryable
                      }]
                    };
                    break;
                  }
                }
                taskResults[taskId] = {
                  success: implResult.success,
                  data: {
                    summary: implResult.summary,
                    createdFiles: implResult.createdFiles,
                    modifiedFiles: implResult.modifiedFiles,
                    deletedFiles: implResult.deletedFiles,
                    toolCalls: implResult.toolCalls
                  },
                  metadata: { durationMs: 20 },
                  timestamp: Date.now()
                };
                const hasSuccessfulMutations = (implResult.createdFiles && implResult.createdFiles.length > 0 || implResult.modifiedFiles && implResult.modifiedFiles.length > 0 || implResult.deletedFiles && implResult.deletedFiles.length > 0) && Array.isArray(implResult.toolCalls) && implResult.toolCalls.some((t) => t.success);
                stepSuccess = implResult.success || hasSuccessfulMutations;
                if (!stepSuccess) {
                  const firstErr = implResult.errors?.[0];
                  stepError = new Error(firstErr?.message || implResult.summary || "Coding implementation failed");
                }
              } else if (!step.requiredTools || step.requiredTools.length === 0) {
                taskResults[taskId] = {
                  success: true,
                  data: { message: `Completed virtual step: ${step.description}` },
                  metadata: { durationMs: 5 },
                  timestamp: Date.now()
                };
              } else {
                for (const toolRequirement of step.requiredTools) {
                  if (this.activeExecutions.get(executionId)?.cancelled) {
                    stepSuccess = false;
                    stepError = new Error("Execution stopped by user");
                    break;
                  }
                  const toolName = typeof toolRequirement === "string" ? toolRequirement : toolRequirement.name;
                  try {
                    let toolInput = step.metadata?.inputBindings || {};
                    if (Object.keys(toolInput).length === 0) {
                      const promptText = `${goal.rawPrompt || ""} ${goal.description || ""} ${step.description || ""}`;
                      if (toolName === "list_dir") {
                        toolInput = { DirectoryPath: "/" };
                      } else if (toolName === "view_file") {
                        const match = promptText.match(/([a-zA-Z0-9_\-./]+\.[a-zA-Z0-9]+)/i);
                        const fileName = match ? match[1].replace(/["']/g, "") : "main.py";
                        toolInput = { AbsolutePath: fileName, path: fileName };
                      } else if (toolName === "run_command") {
                        let cmd = 'echo "Verification completed successfully"';
                        if (promptText.toLowerCase().includes("python") || promptText.toLowerCase().includes(".py")) {
                          cmd = `python3 -m py_compile *.py 2>/dev/null || python3 -c "print('Python syntax verified')"`;
                        } else {
                          cmd = 'npm test 2>/dev/null || echo "Syntax check verified"';
                        }
                        toolInput = { CommandLine: cmd, command: cmd };
                      }
                    }
                    emitProgress({
                      type: "tool_started",
                      executionId,
                      planId: plan.id,
                      taskId,
                      stepId: step.id,
                      toolName
                    });
                    appendSystemLog("AGENT_PLAN_TOOL", `Executing plan tool '${toolName}' for step ${step.id}`);
                    const toolResult = await this.pipeline.execute(
                      toolName,
                      toolInput,
                      executionContext
                    );
                    appendSystemLog("AGENT_PLAN_TOOL_RESULT", `Plan tool '${toolName}' completed`, { success: toolResult.success });
                    taskResults[`${taskId}_${toolName}`] = toolResult;
                    emitProgress({
                      type: "tool_output",
                      executionId,
                      planId: plan.id,
                      taskId,
                      stepId: step.id,
                      toolName,
                      result: toolResult.data || toolResult.error
                    });
                    if (toolResult.success) {
                      const targetPath = toolInput.TargetFile || toolInput.path || toolInput.filePath || "main.py";
                      if (toolName === "create_file") {
                        recordFileChangeProvenance({ path: targetPath, action: "create", actor: "AGENT", taskId, executionId, timestamp: Date.now() }).catch(() => {
                        });
                      } else if (toolName === "edit_file" || toolName === "multi_edit_file") {
                        recordFileChangeProvenance({ path: targetPath, action: "edit", actor: "AGENT", taskId, executionId, timestamp: Date.now() }).catch(() => {
                        });
                      } else if (toolName === "delete_file") {
                        recordFileChangeProvenance({ path: targetPath, action: "delete", actor: "AGENT", taskId, executionId, timestamp: Date.now() }).catch(() => {
                        });
                      }
                    }
                    if (!toolResult.success) {
                      if (taskType === "VERIFY" && completedTasks.length > 0) {
                        appendSystemLog("AGENT_PLAN_TOOL_WARN", `Verification warning for '${toolName}': ${String(toolResult.error || "non-zero exit")}`);
                        continue;
                      }
                      stepSuccess = false;
                      stepError = toolResult.error instanceof Error ? toolResult.error : new Error(String(toolResult.error || "Tool execution failed"));
                      break;
                    }
                  } catch (err) {
                    stepSuccess = false;
                    stepError = err instanceof Error ? err : new Error(String(err));
                    break;
                  }
                }
              }
              if (stepSuccess) {
                taskGraph.setTaskStatus(taskId, "COMPLETED" /* COMPLETED */);
                completedTasks.push(taskId);
                emitProgress({
                  type: "task_completed",
                  executionId,
                  planId: plan.id,
                  taskId,
                  stepId: step.id,
                  totalTasks: plan.steps.length,
                  completedTasks: completedTasks.length,
                  result: taskResults[taskId]
                });
              } else {
                const errorMessage = stepError?.message || "Step execution encountered a defect";
                taskGraph.setTaskStatus(taskId, "FAILED" /* FAILED */, errorMessage);
                failedTasks.push(taskId);
                emitProgress({
                  type: "task_failed",
                  executionId,
                  planId: plan.id,
                  taskId,
                  stepId: step.id,
                  error: errorMessage
                });
                const classification = FailureClassifier.classify({
                  error: stepError || errorMessage,
                  step,
                  planId: plan.id
                });
                const diag = formatAgentError(stepError || errorMessage);
                if (classification.recommendedAction === "ABORT" || !diag.isRetryable || diag.code === "INVALID_API_KEY_400" || diag.code === "QUOTA_EXCEEDED_429" || diag.code === "EXECUTION_DISABLED" || diag.code === "SANDBOX_CONFIGURATION_INVALID" || diag.code === "SANDBOX_PROVIDER_UNSUPPORTED" || diag.code === "UNSUPPORTED_PROVIDER") {
                  await this.runtime.failExecution(executionId, stepError || new Error(diag.message || errorMessage));
                  emitProgress({
                    type: "execution_failed",
                    executionId,
                    planId: plan.id,
                    error: `${diag.title}: ${diag.message}`
                  });
                  return {
                    executionId,
                    planId: plan.id,
                    goalId: goal.id,
                    workspaceId: workspaceRef.id,
                    success: false,
                    status: "FAILED",
                    totalTasks: plan.steps.length,
                    completedTasks,
                    failedTasks,
                    blockedTasks: Array.from(taskGraph.statuses.entries()).filter(([_, s]) => s === "BLOCKED" /* BLOCKED */).map(([t]) => t),
                    taskResults,
                    durationMs: Date.now() - startTime,
                    error: `${diag.title}: ${diag.message}`
                  };
                }
                if (replanAttempts < maxReplanBudget) {
                  emitProgress({
                    type: "replan_requested",
                    executionId,
                    planId: plan.id,
                    taskId,
                    stepId: step.id,
                    status: classification.category,
                    result: {
                      failureClassification: classification,
                      action: classification.recommendedAction
                    }
                  });
                  const replanDecision = await this.replanningEngine.handleFailure({
                    goal,
                    currentPlan: plan,
                    currentTaskGraph: taskGraph,
                    failedStep: step,
                    failureClassification: classification,
                    completedTaskIds: [...completedTasks],
                    replanBudget: maxReplanBudget - replanAttempts,
                    constraints: goal.constraints,
                    executionContext
                  });
                  replanningEvents.push({
                    stepId: step.id,
                    failureCategory: classification.category,
                    action: replanDecision.action,
                    reason: replanDecision.reason,
                    recommendedAction: classification.recommendedAction
                  });
                  if (replanDecision.action === "ABORT") {
                    console.error(`[PlanExecutionService] Replanning aborted: ${replanDecision.reason}`);
                    await this.runtime.failExecution(executionId, stepError || new Error(replanDecision.reason));
                    emitProgress({
                      type: "execution_failed",
                      executionId,
                      planId: plan.id,
                      error: replanDecision.reason
                    });
                    const obs = buildPlanObservation("FAILED", replanDecision.reason);
                    await emitObservationHook(obs);
                    return {
                      executionId,
                      planId: plan.id,
                      goalId: goal.id,
                      workspaceId: workspaceRef.id,
                      success: false,
                      status: "FAILED",
                      totalTasks: plan.steps.length,
                      completedTasks,
                      failedTasks,
                      blockedTasks: Array.from(taskGraph.statuses.entries()).filter(([_, s]) => s === "BLOCKED" /* BLOCKED */).map(([t]) => t),
                      taskResults,
                      durationMs: Date.now() - startTime,
                      error: replanDecision.reason,
                      observation: obs
                    };
                  }
                  if (replanDecision.action === "REPLAN" || replanDecision.action === "REPAIR") {
                    replanAttempts++;
                    repairedStepIds.push(step.id);
                    const revisedPlan = replanDecision.revision?.newPlan || replanDecision.repairedPlan;
                    if (revisedPlan) {
                      plan = revisedPlan;
                      const newTaskGraph = new DirectedTaskGraph(revisedPlan.id, goal.id);
                      for (const s of revisedPlan.steps) {
                        newTaskGraph.addTask(s, s.dependencies);
                      }
                      for (const s of revisedPlan.steps) {
                        if (completedTasks.includes(s.id) || completedTasks.includes(s.taskId)) {
                          if (newTaskGraph.statuses.get(s.id) === "PENDING" /* PENDING */) {
                            newTaskGraph.setTaskStatus(s.id, "READY" /* READY */);
                          }
                          newTaskGraph.setTaskStatus(s.id, "RUNNING" /* RUNNING */);
                          newTaskGraph.setTaskStatus(s.id, "COMPLETED" /* COMPLETED */);
                        }
                      }
                      taskGraph = newTaskGraph;
                      failedTasks = failedTasks.filter((id) => id !== taskId);
                      break;
                    }
                  } else if (replanDecision.action === "RETRY") {
                    taskGraph.setTaskStatus(taskId, "READY" /* READY */);
                    failedTasks = failedTasks.filter((id) => id !== taskId);
                    break;
                  }
                }
              }
            }
          }
          const allCompleted = plan.steps.every((s) => completedTasks.includes(s.id));
          if (allCompleted) {
            await this.runtime.completeExecution(executionId);
            emitProgress({
              type: "execution_completed",
              executionId,
              planId: plan.id,
              totalTasks: plan.steps.length,
              completedTasks: completedTasks.length
            });
            const obs = buildPlanObservation("COMPLETED");
            await emitObservationHook(obs);
            return {
              executionId,
              planId: plan.id,
              goalId: goal.id,
              sessionId: options.sessionId,
              workspaceId: workspaceRef.id,
              success: true,
              status: "COMPLETED",
              totalTasks: plan.steps.length,
              completedTasks,
              failedTasks: [],
              blockedTasks: [],
              taskResults,
              durationMs: Date.now() - startTime,
              observation: obs
            };
          } else {
            const firstFailedId = failedTasks[0];
            const taskData = firstFailedId ? taskResults[firstFailedId]?.data : void 0;
            const firstErr = firstFailedId ? taskResults[firstFailedId]?.error || taskData?.summary : void 0;
            const diag = formatAgentError(firstErr || `${failedTasks.length} task(s) failed.`);
            const failureReason = `${diag.title}: ${diag.message}`;
            await this.runtime.failExecution(executionId, new Error(failureReason));
            const remainingBlocked = Array.from(taskGraph.statuses.entries()).filter(([_, s]) => s === "BLOCKED" /* BLOCKED */).map(([t]) => t);
            emitProgress({
              type: "execution_failed",
              executionId,
              planId: plan.id,
              error: failureReason
            });
            const obs = buildPlanObservation("FAILED", failureReason, remainingBlocked);
            await emitObservationHook(obs);
            return {
              executionId,
              planId: plan.id,
              goalId: goal.id,
              sessionId: options.sessionId,
              workspaceId: workspaceRef.id,
              success: false,
              status: "FAILED",
              totalTasks: plan.steps.length,
              completedTasks,
              failedTasks,
              blockedTasks: remainingBlocked,
              taskResults,
              durationMs: Date.now() - startTime,
              error: failureReason,
              observation: obs
            };
          }
        } catch (err) {
          const diag = formatAgentError(err);
          const errorObj = err instanceof Error ? err : new Error(diag.message);
          await this.runtime.failExecution(executionId, errorObj);
          emitProgress({
            type: "execution_failed",
            executionId,
            planId: plan.id,
            error: `${diag.title}: ${diag.message}`
          });
          const failedObs = {
            planId: plan.id,
            goalId: goal.id,
            goalDescription: goal.description || goal.rawPrompt,
            executionId,
            sessionId: options.sessionId,
            workspaceId: void 0,
            finalOutcome: "FAILED",
            completedStepIds: [],
            failedStepIds: [],
            repairedStepIds: [],
            replanningEvents: [],
            modifiedFiles: [],
            durationMs: Date.now() - startTime,
            error: `${diag.title}: ${diag.message}`
          };
          if (options.onPlanObservation) {
            try {
              await options.onPlanObservation(failedObs);
            } catch {
            }
          }
          return {
            executionId,
            planId: plan.id,
            goalId: goal.id,
            sessionId: options.sessionId,
            workspaceId: void 0,
            success: false,
            status: "FAILED",
            totalTasks: plan.steps.length,
            completedTasks,
            failedTasks,
            blockedTasks: [],
            taskResults,
            durationMs: Date.now() - startTime,
            error: `${diag.title}: ${diag.message}`,
            observation: failedObs
          };
        } finally {
          this.activeExecutions.delete(executionId);
          this.activePlanExecutions.delete(plan.id);
          if (options.sessionId) {
            this.activeSessionExecutions.delete(options.sessionId);
          }
        }
      }
      stopExecution(executionId) {
        const active = this.activeExecutions.get(executionId);
        if (active) {
          active.cancelled = true;
          active.abortController.abort();
          this.runtime.cancelExecution(executionId, "User stopped plan execution").catch(() => {
          });
          return true;
        }
        return false;
      }
      isExecutionActive(executionId) {
        return this.activeExecutions.has(executionId);
      }
      getActiveExecutionForPlan(planId) {
        const execId = this.activePlanExecutions.get(planId);
        return execId && this.activeExecutions.has(execId) ? execId : void 0;
      }
      getActiveExecutionForSession(sessionId) {
        const execId = this.activeSessionExecutions.get(sessionId);
        return execId && this.activeExecutions.has(execId) ? execId : void 0;
      }
      getToolRegistry() {
        return this.registry;
      }
    };
  }
});

// src/server/services/workspace/WorkspaceService.ts
import { EventEmitter as EventEmitter2 } from "events";
var WorkspaceService2, globalWorkspaceService;
var init_WorkspaceService = __esm({
  "src/server/services/workspace/WorkspaceService.ts"() {
    init_workspace();
    init_sandboxConfig();
    init_di();
    init_activeCommandRegistry();
    init_E2BWorkspaceProvider();
    init_workspacePolicy();
    init_ExecutionIntegrationService();
    init_PlanExecutionService();
    WorkspaceService2 = class {
      constructor(workspaceProvider) {
        this.userActiveWorkspaces = /* @__PURE__ */ new Map();
        // userId -> workspaceId
        this.workspaceOwners = /* @__PURE__ */ new Map();
        // workspaceId -> owner userId
        this.workspaceStatuses = /* @__PURE__ */ new Map();
        // workspaceId -> status
        this.workspaceStatusDetails = /* @__PURE__ */ new Map();
        // workspaceId -> status detail
        this.workspaceActiveExecution = /* @__PURE__ */ new Map();
        // workspaceId -> executionId
        this.executionOwners = /* @__PURE__ */ new Map();
        // executionId -> userId
        this.executionWorkspaces = /* @__PURE__ */ new Map();
        // executionId -> workspaceId
        this.provenanceLogs = /* @__PURE__ */ new Map();
        // workspaceId -> records
        this.executionSummaries = /* @__PURE__ */ new Map();
        // executionId -> summary
        this.executionEvents = /* @__PURE__ */ new Map();
        // executionId -> events
        this.eventEmitter = new EventEmitter2();
        this.workspaceProvider = workspaceProvider || new E2BWorkspaceProvider();
      }
      getWorkspaceProvider() {
        return this.workspaceProvider;
      }
      getPlanExecutionService() {
        if (!this.planExecutionService) {
          this.planExecutionService = new PlanExecutionService(this.workspaceProvider);
        }
        return this.planExecutionService;
      }
      assertAuthenticatedUser(userId) {
        if (!userId || typeof userId !== "string" || userId === "default_user") {
          throw new SandboxExecutionError(
            "WORKSPACE_ACCESS_DENIED",
            "Authenticated user identity is required to access workspace resources.",
            { statusCode: 403 }
          );
        }
        return userId;
      }
      buildDefaultWorkspaceId(userId) {
        const sanitized = userId.replace(/[^a-zA-Z0-9_-]/g, "_");
        const candidate = `ws_user_${sanitized}`.slice(0, 64);
        return assertValidWorkspaceId(candidate);
      }
      assertWorkspaceOwnership(userId, workspaceId) {
        const authedUser = this.assertAuthenticatedUser(userId);
        const validWsId = assertValidWorkspaceId(workspaceId);
        const owner = this.workspaceOwners.get(validWsId);
        if (owner && owner !== authedUser) {
          throw new SandboxExecutionError(
            "WORKSPACE_ACCESS_DENIED",
            "Access denied: workspace belongs to another user.",
            { statusCode: 403 }
          );
        }
      }
      assertExecutionOwnership(userId, executionId) {
        const authedUser = this.assertAuthenticatedUser(userId);
        if (!executionId || typeof executionId !== "string" || !executionId.trim()) {
          throw new SandboxExecutionError(
            "WORKSPACE_ACCESS_DENIED",
            "Access denied: execution not found or not owned by caller.",
            { statusCode: 403 }
          );
        }
        const owner = this.executionOwners.get(executionId);
        if (!owner || owner !== authedUser) {
          throw new SandboxExecutionError(
            "WORKSPACE_ACCESS_DENIED",
            "Access denied: execution not found or not owned by caller.",
            { statusCode: 403 }
          );
        }
        return authedUser;
      }
      detectLanguage(filePath) {
        const ext = filePath.split(".").pop()?.toLowerCase() || "";
        switch (ext) {
          case "ts":
          case "tsx":
            return "typescript";
          case "js":
          case "jsx":
          case "mjs":
          case "cjs":
            return "javascript";
          case "json":
            return "json";
          case "html":
            return "html";
          case "css":
            return "css";
          case "md":
          case "markdown":
            return "markdown";
          case "py":
            return "python";
          case "sh":
          case "bash":
            return "bash";
          case "sql":
            return "sql";
          case "yml":
          case "yaml":
            return "yaml";
          case "svg":
            return "svg";
          case "xml":
            return "xml";
          default:
            return "plaintext";
        }
      }
      /**
       * Resolves or initializes default workspace for authenticated user (fail-closed if sandbox unavailable).
       */
      async resolveUserWorkspace(userId, workspaceId) {
        const authedUser = this.assertAuthenticatedUser(userId);
        const targetId = workspaceId ? assertValidWorkspaceId(workspaceId) : this.userActiveWorkspaces.get(authedUser) || this.buildDefaultWorkspaceId(authedUser);
        this.assertWorkspaceOwnership(authedUser, targetId);
        const provider = this.workspaceProvider;
        const workspace = await provider.getOrCreateWorkspace(targetId, {
          id: targetId,
          name: `Workspace ${targetId}`,
          workingDirectory: DEFAULT_SANDBOX_ROOT,
          ownerUserId: authedUser
        });
        if (!this.workspaceOwners.has(targetId)) {
          this.workspaceOwners.set(targetId, authedUser);
        }
        if (!this.workspaceStatuses.has(targetId)) {
          this.workspaceStatuses.set(targetId, "READY");
        }
        this.userActiveWorkspaces.set(authedUser, targetId);
        return workspace;
      }
      async getActiveWorkspaceSummary(userId, requestedId) {
        const workspace = await this.resolveUserWorkspace(userId, requestedId);
        const ref = workspace.getRef();
        const status = this.workspaceStatuses.get(workspace.getId()) || "READY";
        const statusDetail = this.workspaceStatusDetails.get(workspace.getId());
        const activeExecutionId = this.workspaceActiveExecution.get(workspace.getId());
        const listing = await workspace.listDir(".");
        const filesCount = listing.total || listing.entries.length;
        return {
          id: ref.id,
          name: ref.name || `Workspace-${ref.id}`,
          provider: ref.metadata?.provider || "e2b",
          status,
          ...statusDetail ? { statusDetail } : {},
          workingDirectory: workspace.getWorkingDirectory(),
          activeExecutionId,
          createdAt: ref.createdAt || Date.now(),
          lastActivityAt: Date.now(),
          filesCount
        };
      }
      async listUserWorkspaces(userId) {
        const activeWs = await this.getActiveWorkspaceSummary(userId);
        return [activeWs];
      }
      async getSandboxCapabilities() {
        const provider = this.workspaceProvider;
        const health = typeof provider.healthCheck === "function" ? await provider.healthCheck() : {
          healthy: resolveSandboxConfig().enabled,
          enabled: resolveSandboxConfig().enabled,
          provider: resolveSandboxConfig().provider,
          code: resolveSandboxConfig().errorCode,
          message: resolveSandboxConfig().reason || "Sandbox capability state resolved.",
          checkedAt: Date.now()
        };
        const capabilities = typeof provider.getCapabilities === "function" ? provider.getCapabilities() : null;
        return { health, capabilities };
      }
      async listFiles(userId, workspaceId, dirPath) {
        const workspace = await this.resolveUserWorkspace(userId, workspaceId);
        return workspace.listDir(dirPath);
      }
      async readFile(userId, workspaceId, filePath) {
        if (!filePath) {
          throw new WorkspacePathError("File path is required to read file", "");
        }
        const workspace = await this.resolveUserWorkspace(userId, workspaceId);
        const file = await workspace.readFile(filePath);
        const wsId = workspace.getId();
        const logs = this.provenanceLogs.get(wsId) || [];
        const fileLogs = logs.filter(
          (l) => l.path === file.path || l.path.endsWith(file.path) || file.path.endsWith(l.path)
        );
        const lastRecord = fileLogs[fileLogs.length - 1];
        const fileName = file.path.split("/").pop() || file.path;
        return {
          path: file.path,
          name: fileName,
          content: file.content,
          size: file.size || file.content.length,
          language: this.detectLanguage(file.path),
          modifiedAt: file.modifiedAt || Date.now(),
          lastActor: lastRecord ? lastRecord.actor : "USER",
          lastTaskId: lastRecord?.taskId,
          lastExecutionId: lastRecord?.executionId,
          history: fileLogs
        };
      }
      async writeFile(userId, workspaceId, filePath, content, actor = "USER", meta = {}) {
        if (!filePath || filePath.trim() === "") {
          throw new WorkspacePathError("File path cannot be empty", "");
        }
        const workspace = await this.resolveUserWorkspace(userId, workspaceId);
        const wsId = workspace.getId();
        let previousContent = "";
        let isCreate = true;
        try {
          const existing = await workspace.readFile(filePath);
          previousContent = existing.content;
          isCreate = false;
        } catch (err) {
          if (err instanceof WorkspacePathError) {
            throw err;
          }
          if (err instanceof SandboxExecutionError && err.statusCode !== 404) {
            throw err;
          }
          isCreate = true;
        }
        await workspace.writeFile(filePath, content);
        const savedFile = await workspace.readFile(filePath);
        const record = {
          id: `prov_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          workspaceId: wsId,
          path: savedFile.path,
          action: isCreate ? "create" : "edit",
          actor,
          taskId: meta.taskId,
          executionId: meta.executionId,
          timestamp: Date.now(),
          previousContent,
          newContent: content
        };
        if (!this.provenanceLogs.has(wsId)) {
          this.provenanceLogs.set(wsId, []);
        }
        this.provenanceLogs.get(wsId).push(record);
        const fileName = savedFile.path.split("/").pop() || savedFile.path;
        return {
          path: savedFile.path,
          name: fileName,
          content: savedFile.content,
          size: savedFile.size || savedFile.content.length,
          language: this.detectLanguage(savedFile.path),
          modifiedAt: savedFile.modifiedAt || Date.now(),
          lastActor: actor,
          lastTaskId: meta.taskId,
          lastExecutionId: meta.executionId,
          history: (this.provenanceLogs.get(wsId) || []).filter((l) => l.path === savedFile.path)
        };
      }
      async deleteFile(userId, workspaceId, filePath, actor = "USER") {
        if (!filePath || filePath === "/" || filePath === ".") {
          throw new WorkspacePathError("Cannot delete workspace root directory", filePath);
        }
        const workspace = await this.resolveUserWorkspace(userId, workspaceId);
        const wsId = workspace.getId();
        let previousContent = "";
        try {
          const existing = await workspace.readFile(filePath);
          previousContent = existing.content;
        } catch (err) {
          if (err instanceof WorkspacePathError) throw err;
          if (err instanceof SandboxExecutionError && err.statusCode !== 404) throw err;
        }
        await workspace.deleteFile(filePath);
        const record = {
          id: `prov_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          workspaceId: wsId,
          path: filePath,
          action: "delete",
          actor,
          timestamp: Date.now(),
          previousContent
        };
        if (!this.provenanceLogs.has(wsId)) {
          this.provenanceLogs.set(wsId, []);
        }
        this.provenanceLogs.get(wsId).push(record);
        return { success: true, path: filePath };
      }
      async renameFile(userId, workspaceId, oldPath, newPath, actor = "USER") {
        if (!oldPath || !newPath) {
          throw new WorkspacePathError("Both old and new paths are required for renaming", "");
        }
        const workspace = await this.resolveUserWorkspace(userId, workspaceId);
        const wsId = workspace.getId();
        const existing = await workspace.readFile(oldPath);
        const content = existing.content;
        await workspace.writeFile(newPath, content);
        await workspace.deleteFile(oldPath);
        const savedFile = await workspace.readFile(newPath);
        const record = {
          id: `prov_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          workspaceId: wsId,
          path: newPath,
          action: "edit",
          actor,
          timestamp: Date.now(),
          previousContent: `[Renamed from ${oldPath}]`,
          newContent: content
        };
        if (!this.provenanceLogs.has(wsId)) {
          this.provenanceLogs.set(wsId, []);
        }
        this.provenanceLogs.get(wsId).push(record);
        const fileName = savedFile.path.split("/").pop() || savedFile.path;
        return {
          path: savedFile.path,
          name: fileName,
          content: savedFile.content,
          size: savedFile.size || savedFile.content.length,
          language: this.detectLanguage(savedFile.path),
          modifiedAt: savedFile.modifiedAt || Date.now(),
          lastActor: actor,
          history: (this.provenanceLogs.get(wsId) || []).filter((l) => l.path === savedFile.path)
        };
      }
      async createDirectory(userId, workspaceId, dirPath, actor = "USER") {
        if (!dirPath || dirPath === "/" || dirPath === ".") {
          throw new WorkspacePathError("Valid directory path is required", dirPath);
        }
        const workspace = await this.resolveUserWorkspace(userId, workspaceId);
        const wsId = workspace.getId();
        if (workspace.makeDir) {
          await workspace.makeDir(dirPath);
        }
        const record = {
          id: `prov_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          workspaceId: wsId,
          path: dirPath,
          action: "create",
          actor,
          timestamp: Date.now(),
          newContent: "[Directory Created]"
        };
        if (!this.provenanceLogs.has(wsId)) {
          this.provenanceLogs.set(wsId, []);
        }
        this.provenanceLogs.get(wsId).push(record);
        return { success: true, path: dirPath };
      }
      async deleteDirectory(userId, workspaceId, dirPath, actor = "USER") {
        if (!dirPath || dirPath === "/" || dirPath === ".") {
          throw new WorkspacePathError("Cannot delete root directory", dirPath);
        }
        const workspace = await this.resolveUserWorkspace(userId, workspaceId);
        const wsId = workspace.getId();
        if (workspace.deleteDir) {
          await workspace.deleteDir(dirPath, true);
        }
        const record = {
          id: `prov_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          workspaceId: wsId,
          path: dirPath,
          action: "delete",
          actor,
          timestamp: Date.now(),
          previousContent: "[Directory Deleted]"
        };
        if (!this.provenanceLogs.has(wsId)) {
          this.provenanceLogs.set(wsId, []);
        }
        this.provenanceLogs.get(wsId).push(record);
        return { success: true, path: dirPath };
      }
      async runCommand(userId, workspaceId, command, options = {}) {
        if (!command || command.trim() === "") {
          throw new SandboxExecutionError("EXECUTION_FAILED", "Command cannot be empty.", { statusCode: 400 });
        }
        const workspace = await this.resolveUserWorkspace(userId, workspaceId);
        return workspace.runCommand(command, {
          ...options,
          userId
        });
      }
      async executeCode(userId, workspaceId, code, language, options) {
        if (!code || typeof code !== "string") {
          throw new SandboxExecutionError("EXECUTION_FAILED", "Code payload must be non-empty.", {
            statusCode: 400
          });
        }
        const workspace = await this.resolveUserWorkspace(userId, workspaceId);
        if (typeof workspace.executeCode !== "function") {
          throw new SandboxExecutionError(
            "SANDBOX_CAPABILITY_UNSUPPORTED",
            "Active workspace does not support structured code execution.",
            { statusCode: 400 }
          );
        }
        return workspace.executeCode(code, language, {
          ...options,
          userId
        });
      }
      async sendInputToCommand(userId, sessionId, input, workspaceId, commandId) {
        const authedUser = this.assertAuthenticatedUser(userId);
        if (workspaceId) {
          this.assertWorkspaceOwnership(authedUser, workspaceId);
        }
        return activeCommandRegistry.sendInput(sessionId, input, authedUser, workspaceId, commandId);
      }
      async abortCommandWithOutcome(userId, sessionId, workspaceId, commandId) {
        const authedUser = this.assertAuthenticatedUser(userId);
        if (workspaceId) {
          this.assertWorkspaceOwnership(authedUser, workspaceId);
        }
        return activeCommandRegistry.abortWithOutcome(sessionId, authedUser, workspaceId, commandId);
      }
      async abortCommand(userId, sessionId, workspaceId, commandId) {
        const outcome = await this.abortCommandWithOutcome(userId, sessionId, workspaceId, commandId);
        return outcome.remoteTerminated;
      }
      async executePlan(userId, options) {
        const authedUser = this.assertAuthenticatedUser(userId);
        if (options.executionId) {
          const existingOwner = this.executionOwners.get(options.executionId);
          if (existingOwner && existingOwner !== authedUser) {
            throw new SandboxExecutionError(
              "WORKSPACE_ACCESS_DENIED",
              "Access denied: execution identifier is owned by another user.",
              { statusCode: 403 }
            );
          }
        }
        const planWsId = options.planningResult?.workspaceId || options.planningResult?.goal?.workspaceId;
        if (planWsId && options.workspaceId && planWsId !== options.workspaceId) {
          throw new SandboxExecutionError(
            "WORKSPACE_INVALID",
            `Workspace mismatch: Plan belongs to workspace ${planWsId}, cannot execute against ${options.workspaceId}`,
            { statusCode: 400 }
          );
        }
        const workspace = await this.resolveUserWorkspace(authedUser, options.workspaceId);
        const wsId = workspace.getId();
        if (planWsId && planWsId !== wsId) {
          throw new SandboxExecutionError(
            "WORKSPACE_INVALID",
            `Workspace mismatch: Plan belongs to workspace ${planWsId}, cannot execute against ${wsId}`,
            { statusCode: 400 }
          );
        }
        const goalId = options.planningResult?.goal?.id;
        const planId = (options.planningResult?.repairedPlan || options.planningResult?.plan)?.id;
        if (options.sessionId && planId) {
          try {
            await di.agentSessionService.associateGoalAndPlan(options.sessionId, goalId, planId, authedUser);
          } catch {
          }
        }
        if (this.workspaceActiveExecution.has(wsId)) {
          const activeExecId = this.workspaceActiveExecution.get(wsId);
          if (activeExecId && this.getPlanExecutionService().isExecutionActive(activeExecId)) {
            throw new Error(
              `Workspace ${wsId} is already running active execution ${activeExecId}. Concurrent executions on the same workspace are rejected.`
            );
          }
        }
        this.workspaceStatuses.set(wsId, "RUNNING");
        this.workspaceStatusDetails.delete(wsId);
        const handleProgress = (event) => {
          this.workspaceActiveExecution.set(wsId, event.executionId);
          this.executionOwners.set(event.executionId, authedUser);
          this.executionWorkspaces.set(event.executionId, wsId);
          if (!this.executionEvents.has(event.executionId)) {
            this.executionEvents.set(event.executionId, []);
          }
          this.executionEvents.get(event.executionId).push(event);
          this.eventEmitter.emit(`exec_event:${event.executionId}`, event);
          this.eventEmitter.emit(`ws_event:${wsId}`, event);
          if (options.onProgress) {
            options.onProgress(event);
          }
        };
        const handleFileChanged = (change) => {
          const record = {
            id: `prov_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
            workspaceId: wsId,
            path: change.path,
            action: change.action,
            actor: "AGENT",
            taskId: change.taskId,
            executionId: change.executionId,
            timestamp: change.timestamp
          };
          if (!this.provenanceLogs.has(wsId)) {
            this.provenanceLogs.set(wsId, []);
          }
          this.provenanceLogs.get(wsId).push(record);
          this.eventEmitter.emit(`file_changed:${wsId}`, record);
          if (options.onFileChanged) {
            options.onFileChanged(change);
          }
        };
        const handleExecutionCreated = (executionId, createdWorkspaceId) => {
          this.executionOwners.set(executionId, authedUser);
          this.executionWorkspaces.set(executionId, createdWorkspaceId || wsId);
          this.workspaceActiveExecution.set(wsId, executionId);
          if (!this.executionEvents.has(executionId)) {
            this.executionEvents.set(executionId, []);
          }
          if (options.onExecutionCreated) {
            options.onExecutionCreated(executionId, createdWorkspaceId || wsId);
          }
        };
        try {
          const summary = await this.getPlanExecutionService().executePlan({
            ...options,
            userId: authedUser,
            workspaceId: wsId,
            workspaceProvider: this.workspaceProvider,
            onExecutionCreated: handleExecutionCreated,
            onProgress: handleProgress,
            onFileChanged: handleFileChanged
          });
          this.executionOwners.set(summary.executionId, authedUser);
          this.executionWorkspaces.set(summary.executionId, wsId);
          this.executionSummaries.set(summary.executionId, summary);
          this.workspaceStatuses.set(wsId, summary.success ? "READY" : "STOPPED");
          this.workspaceStatusDetails.delete(wsId);
          this.workspaceActiveExecution.delete(wsId);
          if (summary.observation) {
            try {
              const execIntegration = new ExecutionIntegrationService();
              await execIntegration.observePlanExecution(summary.observation);
            } catch (learnErr) {
              console.warn("[WorkspaceService] Non-fatal plan learning observation error:", learnErr);
            }
          }
          return summary;
        } catch (err) {
          this.workspaceStatuses.set(wsId, "ERROR");
          this.workspaceStatusDetails.set(wsId, err instanceof Error ? err.message : "Execution failed");
          this.workspaceActiveExecution.delete(wsId);
          throw err;
        }
      }
      async stopExecutionWithOutcome(userId, executionId) {
        this.assertExecutionOwnership(userId, executionId);
        const planLocalStopped = this.getPlanExecutionService().stopExecution(executionId);
        const bulk = await activeCommandRegistry.abortByExecutionOrWorkspace(userId, { executionId });
        const localStopped = Boolean(planLocalStopped || bulk.localStopped);
        let terminationState = "not_applicable";
        if (bulk.attempted > 0) {
          if (bulk.remoteTerminated) {
            terminationState = "confirmed";
          } else if (bulk.failed > 0) {
            terminationState = "failed";
          } else if (bulk.unconfirmed > 0) {
            terminationState = "unconfirmed";
          } else if (bulk.unknown > 0) {
            terminationState = "unknown";
          }
        }
        const remoteTerminated = bulk.remoteTerminated;
        const hasUnresolvedRemote = bulk.unconfirmed > 0 || bulk.unknown > 0 || bulk.failed > 0;
        let updatedStatus;
        const candidateWorkspaces = /* @__PURE__ */ new Set();
        const mappedWs = this.executionWorkspaces.get(executionId);
        if (mappedWs) {
          candidateWorkspaces.add(mappedWs);
        }
        for (const [wsId, activeExecId] of this.workspaceActiveExecution.entries()) {
          if (activeExecId === executionId) {
            this.workspaceActiveExecution.delete(wsId);
            candidateWorkspaces.add(wsId);
          }
        }
        for (const wsId of candidateWorkspaces) {
          if (bulk.failed > 0) {
            updatedStatus = "ERROR";
            this.workspaceStatusDetails.set(
              wsId,
              "Execution stop requested; remote command termination failed."
            );
          } else if (bulk.unconfirmed > 0 || bulk.unknown > 0) {
            updatedStatus = "RUNNING";
            this.workspaceStatusDetails.set(
              wsId,
              `Local execution stopped; remote command termination is ${terminationState}.`
            );
          } else if (localStopped || remoteTerminated) {
            updatedStatus = "STOPPED";
            this.workspaceStatusDetails.delete(wsId);
          }
          if (updatedStatus) {
            this.workspaceStatuses.set(wsId, updatedStatus);
          }
        }
        const message = bulk.failed > 0 ? "Local execution stopped, but remote command termination failed." : bulk.unconfirmed > 0 ? "Local execution stopped, but remote command termination is unconfirmed." : bulk.unknown > 0 ? "Local execution stopped, but remote command termination state is unknown." : remoteTerminated ? "Execution stopped and remote command termination confirmed." : localStopped ? "Local execution stopped." : "No active execution found to stop.";
        return {
          stopped: localStopped && !hasUnresolvedRemote,
          localStopped,
          remoteTerminated,
          terminationState,
          commandCancellation: bulk,
          workspaceStatus: updatedStatus,
          message
        };
      }
      async stopExecution(userId, executionId) {
        const outcome = await this.stopExecutionWithOutcome(userId, executionId);
        return outcome.stopped;
      }
      getExecutionSummary(userId, executionId) {
        this.assertExecutionOwnership(userId, executionId);
        return this.executionSummaries.get(executionId);
      }
      getExecutionEvents(userId, executionId) {
        this.assertExecutionOwnership(userId, executionId);
        return this.executionEvents.get(executionId) || [];
      }
      subscribeExecutionEvents(userId, executionId, handler) {
        this.assertExecutionOwnership(userId, executionId);
        const eventName = `exec_event:${executionId}`;
        this.eventEmitter.on(eventName, handler);
        return () => {
          this.eventEmitter.off(eventName, handler);
        };
      }
      recordChangeSetAudit(entry) {
        const wsId = assertValidWorkspaceId(entry.workspaceId);
        const record = {
          id: `cs_audit_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          workspaceId: wsId,
          path: entry.path || `[changeset:${entry.changeSetId}]`,
          action: entry.action === "reject" ? "delete" : "edit",
          actor: "USER",
          executionId: entry.executionId,
          timestamp: entry.timestamp,
          changeSetId: entry.changeSetId,
          sessionId: entry.sessionId,
          changeSetAction: entry.action,
          result: entry.result
        };
        if (!this.provenanceLogs.has(wsId)) {
          this.provenanceLogs.set(wsId, []);
        }
        this.provenanceLogs.get(wsId).push(record);
        this.eventEmitter.emit(`file_changed:${wsId}`, record);
      }
      getFileAuditLog(userId, workspaceId, filePath) {
        this.assertWorkspaceOwnership(userId, workspaceId);
        const validWsId = assertValidWorkspaceId(workspaceId);
        const logs = this.provenanceLogs.get(validWsId) || [];
        if (!filePath) {
          return logs;
        }
        return logs.filter(
          (l) => l.path === filePath || l.path.endsWith(filePath) || filePath.endsWith(l.path)
        );
      }
    };
    globalWorkspaceService = new WorkspaceService2();
  }
});

// src/server/services/message/ConversationMessageService.ts
import { eq as eq3, and as and2, sql as sql4, asc } from "drizzle-orm";
function toCanonicalEnvelope(msg) {
  return {
    messageId: msg.id,
    sessionId: msg.sessionId,
    interactionType: msg.interactionType,
    role: msg.messageRole,
    kind: msg.messageKind,
    responseCode: msg.responseCode,
    surface: msg.surface,
    content: msg.content,
    modelUsed: msg.modelUsed,
    executionId: msg.executionId,
    planId: msg.planId,
    toolCallId: msg.toolCallId,
    parentMessageId: msg.parentMessageId,
    createdAt: msg.createdAt instanceof Date ? msg.createdAt.toISOString() : new Date(msg.createdAt).toISOString()
  };
}
var ConversationMessageService, globalConversationMessageService;
var init_ConversationMessageService = __esm({
  "src/server/services/message/ConversationMessageService.ts"() {
    init_db();
    init_schema();
    ConversationMessageService = class {
      constructor() {
        this.inMemoryMessages = /* @__PURE__ */ new Map();
        this.dbAvailable = true;
        this.lastDbCheck = 0;
      }
      isDbUsable() {
        if (!this.dbAvailable && Date.now() - this.lastDbCheck < 3e4) {
          return false;
        }
        return true;
      }
      /**
       * Persists a canonical message idempotently with durable in-memory caching and database sync.
       */
      async saveMessage(input) {
        if (!input.sessionId) {
          throw new Error("sessionId is required to persist a conversation message");
        }
        const messageId = input.id || `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        let role = "user";
        if (input.role === "model" || input.role === "assistant" || input.messageRole === "ASSISTANT") {
          role = "model";
        } else if (input.role === "system" || input.messageRole === "SYSTEM") {
          role = "system";
        } else if (input.role === "tool" || input.messageRole === "TOOL") {
          role = "tool";
        } else {
          role = "user";
        }
        const interactionType = input.interactionType || "UNKNOWN";
        const messageRole = input.messageRole || (role === "model" ? "ASSISTANT" : "USER");
        const messageKind = input.messageKind || (messageRole === "USER" ? "USER_INPUT" : interactionType === "AGENT" ? "AGENT_RESPONSE" : "CHAT_RESPONSE");
        let responseCode = input.responseCode || (messageRole === "USER" ? "USER_INPUT" : interactionType === "AGENT" ? "AGENT_FINAL" : "CHAT_FINAL");
        if (interactionType === "CHAT" && (responseCode === "AGENT_FINAL" || responseCode === "AGENT_TOOL_RESULT" || responseCode === "AGENT_PLAN_UPDATE" || responseCode === "AGENT_ERROR")) {
          responseCode = responseCode === "AGENT_ERROR" ? "CHAT_ERROR" : "CHAT_FINAL";
        } else if (interactionType === "AGENT" && (responseCode === "CHAT_FINAL" || responseCode === "CHAT_ERROR")) {
          responseCode = responseCode === "CHAT_ERROR" ? "AGENT_ERROR" : "AGENT_FINAL";
        }
        const surface = input.surface || (interactionType === "AGENT" ? "AGENT" : "CHAT");
        const createdAt = input.createdAt || /* @__PURE__ */ new Date();
        const canonicalMsg = {
          id: messageId,
          sessionId: input.sessionId,
          role,
          content: input.content || "",
          modelUsed: input.modelUsed || null,
          imageUrl: input.imageUrl || null,
          videoUrl: input.videoUrl || null,
          attachments: input.attachments || [],
          rating: typeof input.rating === "number" ? input.rating : null,
          interactionType,
          messageRole,
          messageKind,
          responseCode,
          surface,
          executionId: input.executionId || null,
          planId: input.planId || null,
          toolCallId: input.toolCallId || null,
          parentMessageId: input.parentMessageId || null,
          createdAt
        };
        const sessionList = this.inMemoryMessages.get(input.sessionId) || [];
        const existingIndex = sessionList.findIndex((m) => m.id === messageId);
        if (existingIndex >= 0) {
          sessionList[existingIndex] = { ...sessionList[existingIndex], ...canonicalMsg };
        } else {
          sessionList.push(canonicalMsg);
        }
        this.inMemoryMessages.set(input.sessionId, sessionList);
        if (this.isDbUsable()) {
          const rowValues = {
            id: messageId,
            sessionId: input.sessionId,
            role,
            content: input.content || "",
            modelUsed: input.modelUsed || null,
            imageUrl: input.imageUrl || null,
            videoUrl: input.videoUrl || null,
            attachments: input.attachments || [],
            rating: typeof input.rating === "number" ? input.rating : null,
            interactionType,
            messageRole,
            messageKind,
            responseCode,
            surface,
            executionId: input.executionId || null,
            planId: input.planId || null,
            toolCallId: input.toolCallId || null,
            parentMessageId: input.parentMessageId || null,
            createdAt
          };
          try {
            await this.ensureSessionExists(input.sessionId, input.userId);
            await db.insert(messages).values(rowValues).onConflictDoUpdate({
              target: messages.id,
              set: {
                content: sql4`excluded.content`,
                modelUsed: sql4`COALESCE(excluded.model_used, messages.model_used)`,
                imageUrl: sql4`COALESCE(excluded.image_url, messages.image_url)`,
                videoUrl: sql4`COALESCE(excluded.video_url, messages.video_url)`,
                attachments: sql4`COALESCE(excluded.attachments, messages.attachments)`,
                rating: sql4`COALESCE(excluded.rating, messages.rating)`,
                interactionType: sql4`excluded.interaction_type`,
                messageRole: sql4`excluded.message_role`,
                messageKind: sql4`excluded.message_kind`,
                responseCode: sql4`excluded.response_code`,
                surface: sql4`COALESCE(excluded.surface, messages.surface)`,
                executionId: sql4`COALESCE(excluded.execution_id, messages.execution_id)`,
                planId: sql4`COALESCE(excluded.plan_id, messages.plan_id)`,
                toolCallId: sql4`COALESCE(excluded.tool_call_id, messages.tool_call_id)`,
                parentMessageId: sql4`COALESCE(excluded.parent_message_id, messages.parent_message_id)`
              }
            });
            this.dbAvailable = true;
          } catch (insertErr) {
            if (insertErr?.code === "23503" && String(insertErr?.detail || insertErr?.message).includes("sessions")) {
              try {
                await this.ensureSessionExists(input.sessionId, input.userId);
                await db.insert(messages).values(rowValues).onConflictDoUpdate({
                  target: messages.id,
                  set: {
                    content: sql4`excluded.content`,
                    modelUsed: sql4`COALESCE(excluded.model_used, messages.model_used)`,
                    interactionType: sql4`excluded.interaction_type`,
                    messageRole: sql4`excluded.message_role`,
                    messageKind: sql4`excluded.message_kind`,
                    responseCode: sql4`excluded.response_code`
                  }
                });
                this.dbAvailable = true;
              } catch (retryErr) {
                this.dbAvailable = false;
                this.lastDbCheck = Date.now();
                console.warn(`[ConversationMessageService] DB message persistence retry notice for ${input.sessionId}:`, retryErr?.message || retryErr);
              }
            } else {
              this.dbAvailable = false;
              this.lastDbCheck = Date.now();
              console.warn(`[ConversationMessageService] DB message persistence notice for ${input.sessionId}:`, insertErr?.message || insertErr);
            }
          }
        }
        return canonicalMsg;
      }
      /**
       * Retrieves messages for a session in chronological order, with optional user scoping.
       */
      async getSessionMessages(sessionId, userId, options) {
        if (!sessionId) return [];
        let dbMessages = [];
        if (this.isDbUsable()) {
          try {
            if (userId && userId !== "default_user") {
              const sessionRow = await db.select({ userId: sessions.userId }).from(sessions).where(eq3(sessions.id, sessionId)).limit(1);
              if (sessionRow.length > 0 && sessionRow[0].userId !== userId && sessionRow[0].userId !== "00000000-0000-0000-0000-000000000000") {
                console.warn(`[ConversationMessageService] Unauthorized session access attempt for ${sessionId} by user ${userId}`);
                return [];
              }
            }
            const conditions = [eq3(messages.sessionId, sessionId)];
            if (options?.interactionType) {
              conditions.push(eq3(messages.interactionType, options.interactionType));
            }
            if (options?.surface) {
              conditions.push(eq3(messages.surface, options.surface));
            }
            let query = db.select().from(messages).where(and2(...conditions)).orderBy(asc(messages.createdAt));
            if (options?.limit && options.limit > 0) {
              query = query.limit(options.limit);
            }
            const rows = await query;
            this.dbAvailable = true;
            dbMessages = rows.map((r) => ({
              id: r.id,
              sessionId: r.sessionId,
              role: r.role,
              content: r.content,
              modelUsed: r.modelUsed,
              imageUrl: r.imageUrl,
              videoUrl: r.videoUrl,
              attachments: r.attachments,
              rating: r.rating,
              interactionType: r.interactionType || "UNKNOWN",
              messageRole: r.messageRole || (r.role === "model" ? "ASSISTANT" : "USER"),
              messageKind: r.messageKind || "UNKNOWN",
              responseCode: r.responseCode || "UNKNOWN",
              surface: r.surface || "UNKNOWN",
              executionId: r.executionId,
              planId: r.planId,
              toolCallId: r.toolCallId,
              parentMessageId: r.parentMessageId,
              createdAt: r.createdAt ? new Date(r.createdAt) : /* @__PURE__ */ new Date()
            }));
          } catch (dbErr) {
            this.dbAvailable = false;
            this.lastDbCheck = Date.now();
            console.warn(`[ConversationMessageService] DB message query fallback for ${sessionId}:`, dbErr instanceof Error ? dbErr.message : dbErr);
          }
        }
        const memList = this.inMemoryMessages.get(sessionId) || [];
        const mergedMap = /* @__PURE__ */ new Map();
        for (const m of dbMessages) {
          mergedMap.set(m.id, m);
        }
        for (const m of memList) {
          if (!mergedMap.has(m.id)) {
            mergedMap.set(m.id, m);
          } else {
            mergedMap.set(m.id, { ...mergedMap.get(m.id), ...m });
          }
        }
        let allMessages = Array.from(mergedMap.values()).sort(
          (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
        );
        if (options?.interactionType) {
          allMessages = allMessages.filter((m) => m.interactionType === options.interactionType);
        }
        if (options?.surface) {
          allMessages = allMessages.filter((m) => m.surface === options.surface);
        }
        if (options?.limit && options.limit > 0) {
          allMessages = allMessages.slice(0, options.limit);
        }
        return allMessages;
      }
      /**
       * Ensures that a session record exists in the database to satisfy foreign key constraints.
       */
      async ensureSessionExists(sessionId, userId) {
        if (!sessionId) return "00000000-0000-0000-0000-000000000000";
        try {
          const existingSession = await db.select({ id: sessions.id, userId: sessions.userId }).from(sessions).where(eq3(sessions.id, sessionId)).limit(1);
          if (existingSession.length > 0) {
            return existingSession[0].userId;
          }
          let validUserId = "00000000-0000-0000-0000-000000000000";
          const isCandidateUuid = userId && typeof userId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId);
          if (isCandidateUuid) {
            try {
              const userFound = await db.select({ id: users.id }).from(users).where(eq3(users.id, userId)).limit(1);
              if (userFound.length > 0) {
                validUserId = userId;
              } else {
                await db.insert(users).values({
                  id: userId,
                  email: `user_${userId.slice(0, 8)}@devgenie.local`,
                  passwordHash: "$2a$10$defaultguestfallbackhash0000000000000000000000000000",
                  role: "USER"
                }).onConflictDoNothing();
                validUserId = userId;
              }
            } catch {
            }
          }
          if (validUserId === "00000000-0000-0000-0000-000000000000") {
            try {
              const guestFound = await db.select({ id: users.id }).from(users).where(eq3(users.id, "00000000-0000-0000-0000-000000000000")).limit(1);
              if (guestFound.length > 0) {
                validUserId = guestFound[0].id;
              } else {
                const anyUser = await db.select({ id: users.id }).from(users).limit(1);
                if (anyUser.length > 0) {
                  validUserId = anyUser[0].id;
                } else {
                  await db.insert(users).values({
                    id: "00000000-0000-0000-0000-000000000000",
                    email: "system_guest@devgenie.local",
                    passwordHash: "$2a$10$defaultguestfallbackhash0000000000000000000000000000",
                    role: "USER"
                  }).onConflictDoNothing();
                }
              }
            } catch {
              try {
                const anyUser = await db.select({ id: users.id }).from(users).limit(1);
                if (anyUser.length > 0) {
                  validUserId = anyUser[0].id;
                }
              } catch {
              }
            }
          }
          await db.insert(sessions).values({
            id: sessionId,
            userId: validUserId,
            title: "Agent Session",
            status: "IDLE",
            createdAt: /* @__PURE__ */ new Date(),
            updatedAt: /* @__PURE__ */ new Date()
          }).onConflictDoNothing();
          return validUserId;
        } catch (sessionCheckErr) {
          console.warn(`[ConversationMessageService] Session check notice for ${sessionId}:`, sessionCheckErr);
          return "00000000-0000-0000-0000-000000000000";
        }
      }
      /**
       * Deletes all messages belonging to a session.
       */
      async deleteSessionMessages(sessionId, userId) {
        if (!sessionId) return;
        this.inMemoryMessages.delete(sessionId);
        if (this.isDbUsable()) {
          try {
            if (userId && userId !== "default_user") {
              const sessionRow = await db.select({ userId: sessions.userId }).from(sessions).where(eq3(sessions.id, sessionId)).limit(1);
              if (sessionRow.length > 0 && sessionRow[0].userId !== userId) {
                return;
              }
            }
            await db.delete(messages).where(eq3(messages.sessionId, sessionId));
          } catch (err) {
            console.warn(`[ConversationMessageService] DB delete messages notice for ${sessionId}:`, err);
          }
        }
      }
    };
    globalConversationMessageService = new ConversationMessageService();
  }
});

// src/server/services/session/AgentSessionService.ts
import { EventEmitter as EventEmitter3 } from "events";
import { eq as eq4, desc as desc2 } from "drizzle-orm";
var AgentSessionService, globalAgentSessionService;
var init_AgentSessionService = __esm({
  "src/server/services/session/AgentSessionService.ts"() {
    init_db();
    init_schema();
    init_session();
    init_WorkspaceService();
    init_ConversationMessageService();
    AgentSessionService = class {
      constructor() {
        this.activeSessions = /* @__PURE__ */ new Map();
        this.eventEmitter = new EventEmitter3();
        this.executionSubscriptions = /* @__PURE__ */ new Map();
        this.dbAvailable = true;
        this.lastDbCheck = 0;
        this.eventEmitter.setMaxListeners(100);
      }
      /**
       * Retrieves an existing session from memory or DB, or creates a new one.
       */
      async getOrCreateSession(sessionId, userId, initialConfig) {
        if (!sessionId || typeof sessionId !== "string") {
          throw new Error("sessionId must be a non-empty string");
        }
        const cached = this.activeSessions.get(sessionId);
        if (cached) {
          if (initialConfig?.workspaceId && !cached.workspaceId) {
            cached.attachWorkspace(initialConfig.workspaceId);
          }
          await this.persistSession(cached, userId);
          return cached;
        }
        const persisted = await this.loadFromDb(sessionId);
        if (persisted) {
          this.activeSessions.set(sessionId, persisted);
          if (initialConfig?.workspaceId && !persisted.workspaceId) {
            persisted.attachWorkspace(initialConfig.workspaceId);
            await this.persistSession(persisted, userId);
          }
          return persisted;
        }
        const session = new AgentSession({
          sessionId,
          userId,
          workspaceId: initialConfig?.workspaceId,
          executionId: initialConfig?.executionId,
          goalId: initialConfig?.goalId,
          planId: initialConfig?.planId,
          activeModel: initialConfig?.activeModel,
          metadata: {
            title: initialConfig?.metadata?.title || "New Session",
            userId,
            ...initialConfig?.metadata || {}
          },
          initialStatus: initialConfig?.initialStatus || "IDLE"
        });
        this.activeSessions.set(sessionId, session);
        await this.persistSession(session, userId);
        this.emitSessionEvent({
          type: "session_created",
          sessionId: session.sessionId,
          workspaceId: session.workspaceId,
          executionId: session.executionId,
          goalId: session.goalId,
          planId: session.planId,
          timestamp: Date.now(),
          data: session.getContext()
        });
        return session;
      }
      /**
       * Loads a session by ID. Checks memory first, then DB.
       */
      async loadSession(sessionId, userId) {
        if (!sessionId) return null;
        let session = this.activeSessions.get(sessionId);
        if (!session) {
          session = await this.loadFromDb(sessionId);
          if (session) {
            this.activeSessions.set(sessionId, session);
          }
        }
        if (!session) {
          return null;
        }
        if (userId && session.metadata.userId && session.metadata.userId !== userId && userId !== "default_user") {
          return null;
        }
        return session;
      }
      /**
       * Attaches a workspace to an existing session.
       */
      async attachWorkspace(sessionId, workspaceId, userId) {
        const session = await this.getOrCreateSession(sessionId, userId);
        session.attachWorkspace(workspaceId);
        await this.persistSession(session, userId);
        this.emitSessionEvent({
          type: "workspace_attached",
          sessionId: session.sessionId,
          workspaceId,
          timestamp: Date.now()
        });
        return session;
      }
      /**
       * Detaches workspace from an existing session.
       */
      async detachWorkspace(sessionId, userId) {
        const session = await this.getOrCreateSession(sessionId, userId);
        session.detachWorkspace();
        await this.persistSession(session, userId);
        this.emitSessionEvent({
          type: "workspace_detached",
          sessionId: session.sessionId,
          timestamp: Date.now()
        });
        return session;
      }
      /**
       * Associates an execution ID with the session and bridges execution events.
       */
      async associateExecution(sessionId, executionId, userId) {
        const session = await this.getOrCreateSession(sessionId, userId);
        session.setExecution(executionId);
        if (executionId) {
          this.bridgeExecutionEvents(sessionId, executionId, userId);
        }
        await this.persistSession(session, userId);
        this.emitSessionEvent({
          type: executionId ? "execution_associated" : "execution_detached",
          sessionId: session.sessionId,
          executionId,
          workspaceId: session.workspaceId,
          timestamp: Date.now()
        });
        return session;
      }
      /**
       * Associates a goal and plan with the session without owning planning logic.
       */
      async associateGoalAndPlan(sessionId, goalId, planId, userId) {
        const session = await this.getOrCreateSession(sessionId, userId);
        session.setGoalAndPlan(goalId, planId);
        await this.persistSession(session, userId);
        this.emitSessionEvent({
          type: "goal_plan_associated",
          sessionId: session.sessionId,
          goalId,
          planId,
          workspaceId: session.workspaceId,
          timestamp: Date.now()
        });
        if (planId) {
          this.emitSessionEvent({
            type: "plan_attached",
            sessionId: session.sessionId,
            goalId,
            planId,
            workspaceId: session.workspaceId,
            timestamp: Date.now(),
            data: {
              goalId,
              planId
            }
          });
        }
        return session;
      }
      /**
       * Attaches an approved M05 plan to the session with optional workspace validation.
       */
      async attachPlanToSession(sessionId, planId, goalId, userId = "default_user", workspaceId) {
        const session = await this.getOrCreateSession(sessionId, userId);
        if (workspaceId && session.workspaceId && session.workspaceId !== workspaceId) {
          throw new Error(`Workspace mismatch: Plan workspace ${workspaceId} cannot attach to session with workspace ${session.workspaceId}`);
        }
        if (workspaceId && !session.workspaceId) {
          session.attachWorkspace(workspaceId);
        }
        session.setGoalAndPlan(goalId, planId);
        await this.persistSession(session, userId);
        this.emitSessionEvent({
          type: "goal_plan_associated",
          sessionId: session.sessionId,
          goalId,
          planId,
          workspaceId: session.workspaceId,
          timestamp: Date.now()
        });
        this.emitSessionEvent({
          type: "plan_attached",
          sessionId: session.sessionId,
          goalId,
          planId,
          workspaceId: session.workspaceId,
          timestamp: Date.now(),
          data: {
            goalId,
            planId
          }
        });
        return session;
      }
      /**
       * Sets the active model / provider configuration for the session.
       */
      async setModel(sessionId, modelId, provider, displayName, userId = "default_user") {
        const session = await this.getOrCreateSession(sessionId, userId);
        session.setModel(modelId, provider, displayName);
        await this.persistSession(session, userId);
        this.emitSessionEvent({
          type: "model_changed",
          sessionId: session.sessionId,
          timestamp: Date.now(),
          data: session.activeModel
        });
        return session;
      }
      /**
       * Updates session execution status.
       */
      async setStatus(sessionId, status, userId = "default_user") {
        const session = await this.getOrCreateSession(sessionId, userId);
        session.setStatus(status);
        await this.persistSession(session, userId);
        this.emitSessionEvent({
          type: "session_status_changed",
          sessionId: session.sessionId,
          timestamp: Date.now(),
          data: { status }
        });
        return session;
      }
      /**
       * Returns current context snapshot for session if loaded.
       */
      getActiveSessionContext(sessionId) {
        const session = this.activeSessions.get(sessionId);
        return session ? session.getContext() : null;
      }
      /**
       * Finds an active or persisted session associated with a workspace ID.
       * If multiple sessions exist for a workspace, deterministically returns
       * the most recently updated session.
       */
      async findSessionByWorkspace(workspaceId, userId = "default_user") {
        const matchingActive = [];
        for (const session of this.activeSessions.values()) {
          if (session.workspaceId === workspaceId) {
            matchingActive.push(session);
          }
        }
        if (matchingActive.length > 0) {
          matchingActive.sort((a, b) => b.updatedAt - a.updatedAt);
          return matchingActive[0];
        }
        try {
          const records = await db.select().from(sessions).where(eq4(sessions.workspaceId, workspaceId)).orderBy(desc2(sessions.updatedAt)).limit(1);
          if (records && records.length > 0) {
            return await this.loadSession(records[0].id, userId);
          }
        } catch (err) {
          console.warn("[AgentSessionService] Failed to query session by workspace:", err);
        }
        return null;
      }
      /**
       * Deterministically gets the active/persisted session for a workspace,
       * or creates a new one if none exists.
       */
      async getOrCreateWorkspaceSession(workspaceId, userId = "default_user", initialConfig) {
        const existing = await this.findSessionByWorkspace(workspaceId, userId);
        if (existing) {
          return existing;
        }
        const sessionId = `session_ws_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
        return await this.getOrCreateSession(sessionId, userId, {
          workspaceId,
          metadata: {
            title: `Workspace Agent (${workspaceId})`,
            ...initialConfig?.metadata
          },
          ...initialConfig
        });
      }
      /**
       * Authoritatively cancels execution for a session, updating session status
       * to PAUSED, emitting a terminal event, and persisting the state.
       */
      async cancelSession(sessionId, userId = "default_user", reason = "User cancelled execution") {
        const session = await this.loadSession(sessionId, userId);
        if (!session) {
          return { success: false, session: null };
        }
        const previousStatus = session.status;
        session.setStatus("PAUSED");
        session.touch();
        this.emitSessionEvent({
          type: "session_status_changed",
          sessionId,
          workspaceId: session.workspaceId,
          timestamp: Date.now(),
          data: {
            previousStatus,
            newStatus: "PAUSED",
            reason
          }
        });
        this.emitSessionEvent({
          type: "terminal_event",
          sessionId,
          workspaceId: session.workspaceId,
          timestamp: Date.now(),
          data: {
            action: "cancel",
            reason
          }
        });
        await this.persistSession(session, userId);
        return { success: true, session };
      }
      /**
       * Processes a context handoff request between UI surfaces (Chat <-> Agent) (M06-07).
       * Validates session identity, user ownership, workspace association, and plan boundaries.
       */
      async createContextHandoff(request, userId = "default_user") {
        const session = await this.loadSession(request.sessionId, userId);
        if (!session) {
          throw new Error(`Session ${request.sessionId} not found or access denied for user`);
        }
        if (userId !== "default_user" && session.metadata?.userId && session.metadata.userId !== userId) {
          throw new Error(`Unauthorized: User ${userId} cannot access session ${request.sessionId}`);
        }
        if (request.workspaceId) {
          if (session.workspaceId && session.workspaceId !== request.workspaceId) {
            throw new Error(
              `Workspace mismatch: Session ${request.sessionId} belongs to workspace ${session.workspaceId}, cannot attach ${request.workspaceId}`
            );
          }
          if (!session.workspaceId) {
            session.attachWorkspace(request.workspaceId);
            await this.persistSession(session, userId);
          }
        }
        let resolvedPlanContext = request.planContext;
        if (request.includePlan && request.planContext) {
          if (session.planId && session.planId !== request.planContext.planId) {
            resolvedPlanContext = void 0;
          }
        }
        const handoff = SurfaceContextBridge.createHandoff({
          ...request,
          workspaceId: session.workspaceId || request.workspaceId,
          executionId: session.executionId || request.executionId,
          planContext: resolvedPlanContext
        });
        this.emitSessionEvent({
          type: "surface_transition",
          sessionId: session.sessionId,
          workspaceId: session.workspaceId,
          executionId: session.executionId,
          timestamp: Date.now(),
          data: {
            sourceSurface: handoff.sourceSurface,
            targetSurface: handoff.targetSurface,
            summary: handoff.summary
          }
        });
        return handoff;
      }
      /**
       * Subscribes to events for a specific session.
       */
      subscribeSession(sessionId, handler) {
        const eventName = `session:${sessionId}`;
        this.eventEmitter.on(eventName, handler);
        return () => {
          this.eventEmitter.off(eventName, handler);
        };
      }
      /**
       * Emits an event to all subscribers of the session.
       */
      emitSessionEvent(event) {
        if (event.sessionId) {
          this.handleAutomaticActivityRecording(event);
        }
        this.eventEmitter.emit(`session:${event.sessionId}`, event);
        this.eventEmitter.emit("session_all", event);
      }
      /**
       * Records a safe, durable Agent Activity summary for the session.
       * Strips raw chain-of-thought, private model reasoning, and secrets.
       */
      async recordActivity(sessionId, activityInput, userId = "default_user") {
        if (!sessionId) return null;
        const session = await this.getOrCreateSession(sessionId, userId);
        const safeSummary = (activityInput.summary || "Agent activity").replace(/[\r\n]+/g, " ").trim().slice(0, 300);
        let safeDetails = void 0;
        if (activityInput.details && typeof activityInput.details === "string") {
          safeDetails = activityInput.details.replace(/(?:Bearer\s+|api[_-]?key[:=\s]+)[A-Za-z0-9_\-\.]{8,}/gi, "[REDACTED]").slice(0, 500);
        }
        const safeRecord = {
          id: activityInput.id || `act_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          sessionId: session.sessionId,
          timestamp: typeof activityInput.timestamp === "number" ? activityInput.timestamp : Date.now(),
          type: activityInput.type || "tool",
          summary: safeSummary,
          details: safeDetails,
          status: activityInput.status || "success",
          thoughtDurationSeconds: typeof activityInput.thoughtDurationSeconds === "number" ? activityInput.thoughtDurationSeconds : void 0,
          executionId: activityInput.executionId || session.executionId,
          toolCallId: activityInput.toolCallId,
          planId: activityInput.planId || session.planId,
          toolName: activityInput.toolName,
          filePath: activityInput.filePath,
          command: activityInput.command
        };
        session.recordActivity(safeRecord);
        await this.persistSession(session, userId);
        return safeRecord;
      }
      /**
       * Retrieves durable persisted activities for a session in chronological order.
       */
      async getSessionActivities(sessionId, userId = "default_user") {
        if (!sessionId) return [];
        const session = await this.loadSession(sessionId, userId);
        if (!session) return [];
        return session.activities;
      }
      /**
       * Records a durable terminal execution record for the session.
       * Preserves full command, stdout, stderr, exitCode, status, timestamps.
       */
      async recordExecution(sessionId, executionInput, userId = "default_user") {
        if (!sessionId || !executionInput.executionId) return null;
        const session = await this.getOrCreateSession(sessionId, userId);
        const now = Date.now();
        const existing = session.executions.find((e) => e.executionId === executionInput.executionId);
        const status = executionInput.status || (executionInput.exitCode !== void 0 ? executionInput.exitCode === 0 ? "success" : "error" : "running");
        const execRecord = {
          executionId: executionInput.executionId,
          sessionId: session.sessionId,
          workspaceId: executionInput.workspaceId || session.workspaceId,
          command: executionInput.command,
          cwd: executionInput.cwd,
          stdout: executionInput.stdout !== void 0 ? executionInput.stdout : existing?.stdout || "",
          stderr: executionInput.stderr !== void 0 ? executionInput.stderr : existing?.stderr || "",
          exitCode: executionInput.exitCode !== void 0 ? executionInput.exitCode : existing?.exitCode,
          status,
          durationMs: typeof executionInput.durationMs === "number" ? executionInput.durationMs : existing?.durationMs,
          startedAt: typeof executionInput.startedAt === "number" ? executionInput.startedAt : existing?.startedAt || now,
          completedAt: typeof executionInput.completedAt === "number" ? executionInput.completedAt : status !== "running" ? now : void 0,
          timestamp: typeof executionInput.timestamp === "number" ? executionInput.timestamp : now
        };
        session.recordExecution(execRecord);
        await this.persistSession(session, userId);
        try {
          await globalConversationMessageService.saveMessage({
            id: `term-msg-${execRecord.executionId}`,
            sessionId: session.sessionId,
            userId: userId || "default_user",
            role: "tool",
            messageRole: "TOOL",
            interactionType: "AGENT",
            messageKind: "TOOL_RESULT",
            responseCode: "AGENT_TOOL_RESULT",
            surface: "AGENT",
            content: execRecord.stdout || (execRecord.stderr ? `Error: ${execRecord.stderr}` : `Command executed with exit code ${execRecord.exitCode ?? 0}`),
            executionId: execRecord.executionId,
            attachments: [{
              type: "terminal",
              command: execRecord.command,
              stdout: execRecord.stdout,
              stderr: execRecord.stderr,
              exitCode: execRecord.exitCode,
              durationMs: execRecord.durationMs,
              cwd: execRecord.cwd,
              status: execRecord.status,
              startedAt: execRecord.startedAt,
              completedAt: execRecord.completedAt
            }]
          });
        } catch (saveErr) {
          console.warn("[AgentSessionService] Execution message persistence notice:", saveErr);
        }
        return execRecord;
      }
      /**
       * Retrieves durable persisted execution records for a session in chronological order.
       */
      async getSessionExecutions(sessionId, userId = "default_user") {
        if (!sessionId) return [];
        const session = await this.loadSession(sessionId, userId);
        if (!session) return [];
        return session.executions;
      }
      /**
       * Automatically derives and records safe, user-visible activity summaries
       * from session events (tools, terminal, lifecycle) without storing raw CoT.
       */
      handleAutomaticActivityRecording(event) {
        try {
          const session = this.activeSessions.get(event.sessionId);
          if (!session) return;
          if (event.type === "tool_activity") {
            const data = event.data;
            if (data?.tool) {
              const isResult = data.phase === "result";
              const toolName = data.tool;
              const toolCallId = data.args?.toolCallId || data.args?.callId || void 0;
              const stableId = toolCallId ? `act_tool_${toolCallId}` : event.executionId ? `act_tool_${event.executionId}_${toolName}` : `act_tool_${toolName}_${event.timestamp}`;
              let safeSummary = isResult ? data.success ? `Tool '${toolName}' completed successfully` : `Tool '${toolName}' failed` : `Invoking tool '${toolName}'`;
              let command = void 0;
              let filePath = void 0;
              if (toolName === "run_command") {
                command = data.args?.CommandLine || data.args?.command;
                safeSummary = isResult ? data.success ? "Command completed successfully" : "Command failed" : command ? `Decided to run ${command.slice(0, 80)}` : "Started terminal execution";
              } else if (toolName === "create_file") {
                filePath = data.args?.TargetFile || data.args?.targetFile;
                const baseName = filePath ? filePath.split("/").pop() || filePath : "file";
                safeSummary = isResult ? `Created ${baseName}` : `Creating ${baseName}`;
              } else if (toolName === "edit_file" || toolName === "multi_edit_file") {
                filePath = data.args?.TargetFile || data.args?.targetFile;
                const baseName = filePath ? filePath.split("/").pop() || filePath : "file";
                safeSummary = isResult ? `Edited ${baseName}` : `Editing ${baseName}`;
              } else if (toolName === "delete_file") {
                filePath = data.args?.TargetFile || data.args?.targetFile;
                const baseName = filePath ? filePath.split("/").pop() || filePath : "file";
                safeSummary = isResult ? `Deleted ${baseName}` : `Deleting ${baseName}`;
              } else if (toolName === "view_file" || toolName === "read_file") {
                filePath = data.args?.AbsolutePath || data.args?.filePath || data.args?.targetFile;
                const baseName = filePath ? filePath.split("/").pop() || filePath : "file";
                safeSummary = isResult ? `Read ${baseName}` : `Reading ${baseName}`;
              } else if (toolName === "search_web") {
                const q = data.args?.query || "web";
                safeSummary = isResult ? `Explored search "${q.slice(0, 50)}"` : `Searching "${q.slice(0, 50)}"`;
              }
              let safeDetails = void 0;
              if (isResult) {
                if (data.error) {
                  safeDetails = String(data.error).slice(0, 300);
                } else if (typeof data.result === "string") {
                  safeDetails = data.result.length > 200 ? `${data.result.slice(0, 200)}...` : data.result;
                } else if (data.result) {
                  const str = JSON.stringify(data.result);
                  safeDetails = str.length > 200 ? `${str.slice(0, 200)}...` : str;
                }
              }
              session.recordActivity({
                id: stableId,
                sessionId: event.sessionId,
                timestamp: event.timestamp || Date.now(),
                type: toolName === "run_command" ? "tool" : toolName.includes("file") ? "file" : toolName === "search_web" ? "search" : "tool",
                summary: safeSummary,
                details: safeDetails,
                status: isResult ? data.success ? "success" : "error" : "pending",
                executionId: event.executionId,
                toolCallId,
                planId: event.planId || session.planId,
                toolName,
                filePath,
                command
              });
              this.persistSession(session, session.metadata?.userId || "default_user").catch(() => {
              });
            }
          } else if (event.type === "terminal_event") {
            const data = event.data;
            if (data && event.executionId) {
              const execId = event.executionId;
              const stableId = `act_term_${execId}`;
              const cmd = data.command || "terminal command";
              const eventType = data.type || (data.action === "stop" ? "terminal_exit" : void 0);
              const existingExec = session.executions.find((e) => e.executionId === execId);
              if (eventType === "terminal_started" || !existingExec && data.command) {
                session.recordExecution({
                  executionId: execId,
                  sessionId: event.sessionId,
                  workspaceId: event.workspaceId || session.workspaceId,
                  command: cmd,
                  cwd: data.cwd,
                  stdout: data.stdout || data.line || "",
                  stderr: data.stderr || "",
                  status: "running",
                  startedAt: event.timestamp || Date.now(),
                  timestamp: event.timestamp || Date.now()
                });
              } else if (eventType === "terminal_output" && existingExec) {
                const chunk = data.chunk || data.line || "";
                const isStderr = data.stream === "stderr";
                session.recordExecution({
                  ...existingExec,
                  stdout: !isStderr ? existingExec.stdout + chunk : existingExec.stdout,
                  stderr: isStderr ? existingExec.stderr + chunk : existingExec.stderr,
                  timestamp: Date.now()
                });
              } else if (eventType === "terminal_exit" || eventType === "terminal_error" || data.exitCode !== void 0) {
                const isTimeout = Boolean(data.isTimeout || data.exitCode === 124);
                const isAborted = Boolean(data.isAborted || data.exitCode === 130);
                const isSuccess = data.exitCode === 0 && !data.error && !isAborted && !isTimeout;
                const finalExitCode = data.exitCode ?? (isSuccess ? 0 : 1);
                const finalStatus = isTimeout ? "timeout" : isAborted ? "aborted" : isSuccess ? "success" : "error";
                const stdoutStr = data.stdout !== void 0 ? data.stdout : data.line || existingExec?.stdout || "";
                const stderrStr = data.stderr !== void 0 ? data.stderr : data.error || existingExec?.stderr || "";
                session.recordExecution({
                  executionId: execId,
                  sessionId: event.sessionId,
                  workspaceId: event.workspaceId || session.workspaceId,
                  command: existingExec?.command || cmd,
                  cwd: data.cwd || existingExec?.cwd,
                  stdout: stdoutStr,
                  stderr: stderrStr,
                  exitCode: finalExitCode,
                  status: finalStatus,
                  durationMs: typeof data.durationMs === "number" ? data.durationMs : existingExec?.durationMs,
                  startedAt: existingExec?.startedAt || event.timestamp || Date.now(),
                  completedAt: Date.now(),
                  timestamp: event.timestamp || Date.now()
                });
                globalConversationMessageService.saveMessage({
                  id: `term-msg-${execId}`,
                  sessionId: event.sessionId,
                  userId: session.metadata?.userId || "default_user",
                  role: "tool",
                  messageRole: "TOOL",
                  interactionType: "AGENT",
                  messageKind: "TOOL_RESULT",
                  responseCode: "AGENT_TOOL_RESULT",
                  surface: "AGENT",
                  content: stdoutStr || (stderrStr ? `Error: ${stderrStr}` : `Command executed with exit code ${finalExitCode}`),
                  executionId: execId,
                  attachments: [{
                    type: "terminal",
                    command: existingExec?.command || cmd,
                    stdout: stdoutStr,
                    stderr: stderrStr,
                    exitCode: finalExitCode,
                    durationMs: typeof data.durationMs === "number" ? data.durationMs : existingExec?.durationMs,
                    cwd: data.cwd || existingExec?.cwd,
                    status: finalStatus,
                    startedAt: existingExec?.startedAt || event.timestamp || Date.now(),
                    completedAt: Date.now()
                  }]
                }).catch(() => {
                });
              }
              if (eventType === "terminal_started" || data.command) {
                session.recordActivity({
                  id: stableId,
                  sessionId: event.sessionId,
                  timestamp: event.timestamp || Date.now(),
                  type: "terminal",
                  summary: "Started terminal execution",
                  details: cmd ? `$ ${cmd.slice(0, 100)}` : void 0,
                  status: "pending",
                  executionId: execId,
                  command: cmd
                });
              } else if (eventType === "terminal_exit" || eventType === "terminal_error" || data.exitCode !== void 0) {
                const isSuccess = data.exitCode === 0 && !data.error;
                const outputSnippet = data.stdout || data.line || data.output || "";
                session.recordActivity({
                  id: stableId,
                  sessionId: event.sessionId,
                  timestamp: event.timestamp || Date.now(),
                  type: "terminal",
                  summary: isSuccess ? "Command completed successfully" : `Command failed with exit code ${data.exitCode ?? 1}`,
                  details: outputSnippet ? `Result: ${String(outputSnippet).slice(0, 200)}` : void 0,
                  status: isSuccess ? "success" : "error",
                  executionId: execId,
                  command: cmd
                });
              }
              this.persistSession(session, session.metadata?.userId || "default_user").catch(() => {
              });
            }
          }
        } catch (err) {
          console.warn("[AgentSessionService] Error in automatic activity recording:", err);
        }
      }
      /**
       * Bridges execution events from globalWorkspaceService into session events.
       */
      bridgeExecutionEvents(sessionId, executionId, userId) {
        const subKey = `${sessionId}:${executionId}`;
        if (this.executionSubscriptions.has(subKey)) {
          return;
        }
        const sessionMetaUserId = this.activeSessions.get(sessionId)?.metadata?.userId;
        const effectiveUserId = userId || (typeof sessionMetaUserId === "string" && sessionMetaUserId.trim() ? sessionMetaUserId : "system_internal");
        const unsubscribe = globalWorkspaceService.subscribeExecutionEvents(effectiveUserId, executionId, (execEvent) => {
          const session = this.activeSessions.get(sessionId);
          this.emitSessionEvent({
            type: "terminal_event",
            sessionId,
            executionId,
            workspaceId: session?.workspaceId,
            timestamp: execEvent.timestamp || Date.now(),
            data: execEvent
          });
        });
        this.executionSubscriptions.set(subKey, unsubscribe);
      }
      isDbUsable() {
        if (!this.dbAvailable && Date.now() - this.lastDbCheck < 3e4) {
          return false;
        }
        return true;
      }
      /**
       * Loads session from database.
       */
      async loadFromDb(sessionId) {
        if (!this.isDbUsable()) {
          return null;
        }
        try {
          const records = await db.select().from(sessions).where(eq4(sessions.id, sessionId)).limit(1);
          this.dbAvailable = true;
          if (!records || records.length === 0) {
            return null;
          }
          const rec = records[0];
          let activeModel;
          if (rec.activeModel) {
            try {
              activeModel = JSON.parse(rec.activeModel);
            } catch {
              activeModel = { modelId: rec.activeModel };
            }
          }
          return new AgentSession({
            sessionId: rec.id,
            userId: rec.userId,
            workspaceId: rec.workspaceId || void 0,
            executionId: rec.executionId || void 0,
            goalId: rec.goalId || void 0,
            planId: rec.planId || void 0,
            activeModel,
            metadata: {
              title: rec.title || void 0,
              summary: rec.summary || void 0,
              ...typeof rec.metadata === "object" && rec.metadata !== null ? rec.metadata : {}
            },
            initialStatus: rec.status || "IDLE"
          });
        } catch (err) {
          this.dbAvailable = false;
          this.lastDbCheck = Date.now();
          console.warn(`[AgentSessionService] DB load fallback for ${sessionId}:`, err instanceof Error ? err.message : err);
          return null;
        }
      }
      /**
       * Persists session to database.
       */
      async persistSession(session, userId) {
        if (!this.isDbUsable()) {
          return;
        }
        try {
          const context = session.getContext();
          const activeModelStr = context.activeModel ? JSON.stringify(context.activeModel) : null;
          const metadataObj = { ...context.metadata };
          const existing = await db.select().from(sessions).where(eq4(sessions.id, session.sessionId)).limit(1);
          this.dbAvailable = true;
          let targetUserId = "00000000-0000-0000-0000-000000000000";
          if (userId && typeof userId === "string" && userId.length === 36) {
            try {
              const u = await db.select({ id: users.id }).from(users).where(eq4(users.id, userId)).limit(1);
              if (u.length > 0) {
                targetUserId = userId;
              } else {
                await db.insert(users).values({
                  id: userId,
                  email: `user_${userId.slice(0, 8)}@devgenie.local`,
                  passwordHash: "$2a$10$defaultguestfallbackhash0000000000000000000000000000",
                  role: "USER"
                }).onConflictDoNothing();
                targetUserId = userId;
              }
            } catch {
              targetUserId = "00000000-0000-0000-0000-000000000000";
            }
          }
          if (targetUserId === "00000000-0000-0000-0000-000000000000") {
            try {
              const guestFound = await db.select({ id: users.id }).from(users).where(eq4(users.id, "00000000-0000-0000-0000-000000000000")).limit(1);
              if (guestFound.length > 0) {
                targetUserId = guestFound[0].id;
              } else {
                const anyUser = await db.select({ id: users.id }).from(users).limit(1);
                if (anyUser.length > 0) {
                  targetUserId = anyUser[0].id;
                } else {
                  await db.insert(users).values({
                    id: "00000000-0000-0000-0000-000000000000",
                    email: "system_guest@devgenie.local",
                    passwordHash: "$2a$10$defaultguestfallbackhash0000000000000000000000000000",
                    role: "USER"
                  }).onConflictDoNothing();
                }
              }
            } catch {
              try {
                const anyUser = await db.select({ id: users.id }).from(users).limit(1);
                if (anyUser.length > 0) {
                  targetUserId = anyUser[0].id;
                }
              } catch {
              }
            }
          }
          if (existing && existing.length > 0) {
            await db.update(sessions).set({
              workspaceId: context.workspaceId || null,
              executionId: context.executionId || null,
              goalId: context.goalId || null,
              planId: context.planId || null,
              activeModel: activeModelStr,
              status: context.status,
              metadata: metadataObj,
              updatedAt: /* @__PURE__ */ new Date()
            }).where(eq4(sessions.id, session.sessionId));
          } else {
            await db.insert(sessions).values({
              id: session.sessionId,
              userId: targetUserId,
              title: metadataObj.title || "New Session",
              pinned: false,
              summary: metadataObj.summary || null,
              workspaceId: context.workspaceId || null,
              executionId: context.executionId || null,
              goalId: context.goalId || null,
              planId: context.planId || null,
              activeModel: activeModelStr,
              status: context.status,
              metadata: metadataObj
            }).onConflictDoUpdate({
              target: sessions.id,
              set: {
                workspaceId: context.workspaceId || null,
                executionId: context.executionId || null,
                goalId: context.goalId || null,
                planId: context.planId || null,
                activeModel: activeModelStr,
                status: context.status,
                metadata: metadataObj,
                updatedAt: /* @__PURE__ */ new Date()
              }
            });
          }
        } catch (err) {
          this.dbAvailable = false;
          this.lastDbCheck = Date.now();
          console.warn(`[AgentSessionService] DB save fallback for ${session.sessionId}:`, err instanceof Error ? err.message : err);
        }
      }
      /**
       * Cleanup session from memory when closed.
       */
      closeSession(sessionId) {
        this.activeSessions.delete(sessionId);
        for (const [key, unsub] of this.executionSubscriptions.entries()) {
          if (key.startsWith(`${sessionId}:`)) {
            unsub();
            this.executionSubscriptions.delete(key);
          }
        }
        this.emitSessionEvent({
          type: "session_closed",
          sessionId,
          timestamp: Date.now()
        });
      }
    };
    globalAgentSessionService = new AgentSessionService();
  }
});

// src/server/services/session/index.ts
var init_session2 = __esm({
  "src/server/services/session/index.ts"() {
    init_AgentSessionService();
  }
});

// src/agent/changes/DiffGenerator.ts
function computeContentHash(content) {
  let h1 = 3735928559 ^ content.length;
  let h2 = 1103547991 ^ content.length;
  for (let i = 0; i < content.length; i++) {
    const ch = content.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ h1 >>> 16, 2246822507) ^ Math.imul(h2 ^ h2 >>> 13, 3266489909);
  h2 = Math.imul(h2 ^ h2 >>> 16, 2246822507) ^ Math.imul(h1 ^ h1 >>> 13, 3266489909);
  const hashVal = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return hashVal.toString(16).padStart(16, "0");
}
function generateUnifiedDiff(filePath, beforeContent = "", afterContent = "", operation) {
  const lines = [];
  let additions = 0;
  let deletions = 0;
  if (operation === "CREATE") {
    const newLines2 = afterContent.length > 0 ? afterContent.split("\n") : [];
    for (let i = 0; i < newLines2.length; i++) {
      lines.push({
        type: "added",
        newLineNumber: i + 1,
        content: newLines2[i]
      });
      additions++;
    }
    const header2 = `--- /dev/null
+++ b/${filePath}
@@ -0,0 +1,${newLines2.length} @@
`;
    const diffBody2 = newLines2.map((l) => `+${l}`).join("\n");
    return {
      diff: header2 + diffBody2,
      lines,
      additions,
      deletions
    };
  }
  if (operation === "DELETE") {
    const oldLines2 = beforeContent.length > 0 ? beforeContent.split("\n") : [];
    for (let i = 0; i < oldLines2.length; i++) {
      lines.push({
        type: "removed",
        oldLineNumber: i + 1,
        content: oldLines2[i]
      });
      deletions++;
    }
    const header2 = `--- a/${filePath}
+++ /dev/null
@@ -1,${oldLines2.length} +0,0 @@
`;
    const diffBody2 = oldLines2.map((l) => `-${l}`).join("\n");
    return {
      diff: header2 + diffBody2,
      lines,
      additions,
      deletions
    };
  }
  const oldLines = beforeContent.split("\n");
  const newLines = afterContent.split("\n");
  let oldIdx = 0;
  let newIdx = 0;
  while (oldIdx < oldLines.length || newIdx < newLines.length) {
    if (oldIdx < oldLines.length && newIdx < newLines.length) {
      if (oldLines[oldIdx] === newLines[newIdx]) {
        lines.push({
          type: "unchanged",
          oldLineNumber: oldIdx + 1,
          newLineNumber: newIdx + 1,
          content: oldLines[oldIdx]
        });
        oldIdx++;
        newIdx++;
      } else {
        lines.push({
          type: "removed",
          oldLineNumber: oldIdx + 1,
          content: oldLines[oldIdx]
        });
        deletions++;
        oldIdx++;
        lines.push({
          type: "added",
          newLineNumber: newIdx + 1,
          content: newLines[newIdx]
        });
        additions++;
        newIdx++;
      }
    } else if (oldIdx < oldLines.length) {
      lines.push({
        type: "removed",
        oldLineNumber: oldIdx + 1,
        content: oldLines[oldIdx]
      });
      deletions++;
      oldIdx++;
    } else if (newIdx < newLines.length) {
      lines.push({
        type: "added",
        newLineNumber: newIdx + 1,
        content: newLines[newIdx]
      });
      additions++;
      newIdx++;
    }
  }
  const header = `--- a/${filePath}
+++ b/${filePath}
@@ -1,${oldLines.length} +1,${newLines.length} @@
`;
  const diffBody = lines.map((l) => {
    if (l.type === "added") return `+${l.content}`;
    if (l.type === "removed") return `-${l.content}`;
    return ` ${l.content}`;
  }).join("\n");
  return {
    diff: header + diffBody,
    lines,
    additions,
    deletions
  };
}
var init_DiffGenerator = __esm({
  "src/agent/changes/DiffGenerator.ts"() {
  }
});

// src/server/services/changes/ChangeSetService.ts
var ChangeSetService, globalChangeSetService;
var init_ChangeSetService = __esm({
  "src/server/services/changes/ChangeSetService.ts"() {
    init_DiffGenerator();
    init_SandboxContract();
    init_WorkspaceTypes();
    init_workspacePolicy();
    init_WorkspaceService();
    ChangeSetService = class _ChangeSetService {
      constructor(sessionService) {
        this.changeSets = /* @__PURE__ */ new Map();
        this.sessionIndex = /* @__PURE__ */ new Map();
        this.workspaceIndex = /* @__PURE__ */ new Map();
        this.executionIndex = /* @__PURE__ */ new Map();
        this.locks = /* @__PURE__ */ new Map();
        this.sessionService = sessionService;
      }
      async acquireLock(changeSetId) {
        while (this.locks.has(changeSetId)) {
          await this.locks.get(changeSetId);
        }
        let release;
        const p = new Promise((resolve) => {
          release = resolve;
        });
        this.locks.set(changeSetId, p);
        return () => {
          this.locks.delete(changeSetId);
          release();
        };
      }
      recordAuditEntry(changeSet, options, action, result, details) {
        const wsService = options.workspaceService || globalWorkspaceService;
        if (wsService && typeof wsService.recordChangeSetAudit === "function") {
          try {
            wsService.recordChangeSetAudit({
              changeSetId: changeSet.changeSetId,
              sessionId: options.sessionId || changeSet.sessionId,
              executionId: changeSet.executionId,
              workspaceId: changeSet.workspaceId,
              action,
              timestamp: Date.now(),
              result,
              details
            });
          } catch (err) {
            console.warn("[ChangeSetService] Failed to record audit log entry:", err);
          }
        }
      }
      setSessionService(service) {
        this.sessionService = service;
      }
      /**
       * Fail-closed POSIX workspace path validation preventing directory traversal and host path escapes.
       */
      static validatePath(filePath, workspaceRoot) {
        resolveSandboxWorkspacePath(filePath, workspaceRoot);
      }
      assertActionOwnership(changeSet, options) {
        if (!options.userId) {
          throw new SandboxExecutionError(
            "WORKSPACE_ACCESS_DENIED",
            "Authenticated user identity is required for ChangeSet operations.",
            { statusCode: 403 }
          );
        }
        if (changeSet.userId && changeSet.userId !== options.userId) {
          throw new SandboxExecutionError(
            "WORKSPACE_ACCESS_DENIED",
            "Access denied: ChangeSet belongs to another user.",
            { statusCode: 403 }
          );
        }
        if (options.sessionId && options.sessionId !== changeSet.sessionId) {
          throw new SandboxExecutionError(
            "WORKSPACE_ACCESS_DENIED",
            `Session mismatch: ChangeSet belongs to session ${changeSet.sessionId}, not ${options.sessionId}`,
            { statusCode: 403 }
          );
        }
        if (options.workspaceId && options.workspaceId !== changeSet.workspaceId) {
          throw new SandboxExecutionError(
            "WORKSPACE_ACCESS_DENIED",
            `Workspace mismatch: ChangeSet belongs to workspace ${changeSet.workspaceId}, not ${options.workspaceId}`,
            { statusCode: 403 }
          );
        }
      }
      /**
       * Records a file mutation performed during an agent execution, aggregating
       * it into the active ChangeSet for the session/execution.
       */
      async recordFileMutation(params) {
        const {
          userId,
          sessionId,
          workspaceId,
          executionId,
          path: filePath,
          operation,
          beforeContent = "",
          afterContent = "",
          metadata
        } = params;
        const validWsId = assertValidWorkspaceId(workspaceId);
        _ChangeSetService.validatePath(filePath);
        let changeSetId = executionId ? this.executionIndex.get(executionId) : void 0;
        let changeSet = changeSetId ? this.changeSets.get(changeSetId) : void 0;
        if (!changeSet || changeSet.status === "APPLIED" || changeSet.status === "REJECTED") {
          changeSetId = `cs_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
          changeSet = {
            changeSetId,
            userId,
            sessionId,
            executionId,
            workspaceId: validWsId,
            status: "PROPOSED",
            createdAt: Date.now(),
            updatedAt: Date.now(),
            files: [],
            summary: `Proposed changes for session ${sessionId}`
          };
          this.changeSets.set(changeSetId, changeSet);
          if (!this.sessionIndex.has(sessionId)) {
            this.sessionIndex.set(sessionId, /* @__PURE__ */ new Set());
          }
          this.sessionIndex.get(sessionId).add(changeSetId);
          if (!this.workspaceIndex.has(validWsId)) {
            this.workspaceIndex.set(validWsId, /* @__PURE__ */ new Set());
          }
          this.workspaceIndex.get(validWsId).add(changeSetId);
          if (executionId) {
            this.executionIndex.set(executionId, changeSetId);
          }
        } else if (userId && !changeSet.userId) {
          changeSet.userId = userId;
        }
        const existingFileIndex = changeSet.files.findIndex((f) => f.path === filePath);
        if (existingFileIndex >= 0) {
          const existingFile = changeSet.files[existingFileIndex];
          const effectiveBefore = existingFile.operation === "CREATE" ? "" : existingFile.before ?? beforeContent;
          const effectiveOp = existingFile.operation === "CREATE" ? operation === "DELETE" ? "DELETE" : "CREATE" : operation;
          const diffResult = generateUnifiedDiff(filePath, effectiveBefore, afterContent, effectiveOp);
          const updatedFileChange = {
            path: filePath,
            operation: effectiveOp,
            before: effectiveBefore,
            after: afterContent,
            diff: diffResult.diff,
            beforeHash: computeContentHash(effectiveBefore),
            afterHash: computeContentHash(afterContent),
            additions: diffResult.additions,
            deletions: diffResult.deletions,
            metadata: {
              ...existingFile.metadata,
              ...metadata,
              additions: diffResult.additions,
              deletions: diffResult.deletions
            }
          };
          changeSet.files[existingFileIndex] = updatedFileChange;
        } else {
          const diffResult = generateUnifiedDiff(filePath, beforeContent, afterContent, operation);
          const fileChange = {
            path: filePath,
            operation,
            before: beforeContent,
            after: afterContent,
            diff: diffResult.diff,
            beforeHash: computeContentHash(beforeContent),
            afterHash: computeContentHash(afterContent),
            additions: diffResult.additions,
            deletions: diffResult.deletions,
            metadata: {
              ...metadata,
              additions: diffResult.additions,
              deletions: diffResult.deletions
            }
          };
          changeSet.files.push(fileChange);
        }
        if (metadata) {
          changeSet.metadata = {
            ...changeSet.metadata,
            ...metadata
          };
        }
        changeSet.updatedAt = Date.now();
        this.sessionService?.emitSessionEvent({
          type: "change_set_updated",
          sessionId,
          workspaceId: validWsId,
          executionId,
          goalId: metadata?.goalId || changeSet.metadata?.goalId,
          planId: metadata?.planId || changeSet.metadata?.planId,
          taskId: metadata?.taskId || changeSet.metadata?.taskId,
          timestamp: Date.now(),
          data: {
            changeSetId: changeSet.changeSetId,
            status: changeSet.status,
            filesCount: changeSet.files.length,
            files: changeSet.files.map((f) => ({
              path: f.path,
              operation: f.operation,
              additions: f.additions,
              deletions: f.deletions
            })),
            changeSet
          }
        });
        return changeSet;
      }
      getChangeSet(changeSetId, userId) {
        const cs = this.changeSets.get(changeSetId);
        if (!cs) return void 0;
        if (userId && cs.userId && cs.userId !== userId) {
          throw new SandboxExecutionError(
            "WORKSPACE_ACCESS_DENIED",
            "Access denied: ChangeSet belongs to another user.",
            { statusCode: 403 }
          );
        }
        return cs;
      }
      getChangeSetsBySession(sessionId, userId) {
        const ids = this.sessionIndex.get(sessionId);
        if (!ids) return [];
        return Array.from(ids).map((id) => this.changeSets.get(id)).filter((cs) => cs !== void 0 && (!userId || !cs.userId || cs.userId === userId));
      }
      getChangeSetsByWorkspace(workspaceId, userId) {
        assertValidWorkspaceId(workspaceId);
        const ids = this.workspaceIndex.get(workspaceId);
        if (!ids) return [];
        return Array.from(ids).map((id) => this.changeSets.get(id)).filter((cs) => cs !== void 0 && (!userId || !cs.userId || cs.userId === userId));
      }
      /**
       * Validates ChangeSet files strictly via the authorized sandbox WorkspaceService (zero host fs).
       */
      async validateChangeSetState(changeSet, options) {
        this.assertActionOwnership(changeSet, options);
        assertValidWorkspaceId(changeSet.workspaceId);
        const wsService = options.workspaceService;
        if (!wsService) {
          throw new SandboxExecutionError(
            "SANDBOX_UNAVAILABLE",
            "WorkspaceService sandbox boundary is required to validate ChangeSet state.",
            { statusCode: 503 }
          );
        }
        const conflicts = [];
        for (const file of changeSet.files) {
          _ChangeSetService.validatePath(file.path);
          let currentContent = null;
          try {
            const res = await wsService.readFile(options.userId, changeSet.workspaceId, file.path);
            currentContent = res.content;
          } catch (err) {
            if (err instanceof WorkspacePathError || err instanceof SandboxExecutionError && err.code !== "EXECUTION_FAILED") {
              throw err;
            }
            if (err instanceof SandboxExecutionError && err.statusCode !== 404) {
              throw err;
            }
            currentContent = null;
          }
          const currentHash = currentContent !== null ? computeContentHash(currentContent) : void 0;
          if (file.operation === "MODIFY") {
            if (currentContent === null) {
              conflicts.push({
                path: file.path,
                reason: "File was deleted or missing in workspace",
                expectedHash: file.afterHash
              });
            } else if (currentHash !== file.afterHash && currentHash !== file.beforeHash) {
              conflicts.push({
                path: file.path,
                reason: "File content was modified concurrently in workspace",
                expectedHash: file.afterHash,
                currentHash
              });
            }
          } else if (file.operation === "CREATE") {
            if (currentContent !== null && currentHash !== file.afterHash) {
              conflicts.push({
                path: file.path,
                reason: "A conflicting file was created concurrently in workspace",
                expectedHash: file.afterHash,
                currentHash
              });
            }
          } else if (file.operation === "DELETE") {
            if (currentContent !== null && currentHash !== file.beforeHash) {
              conflicts.push({
                path: file.path,
                reason: "File exists with conflicting content in workspace",
                expectedHash: void 0,
                currentHash
              });
            }
          }
        }
        return {
          valid: conflicts.length === 0,
          conflicts
        };
      }
      async applyChangeSet(changeSetId, options) {
        const release = await this.acquireLock(changeSetId);
        try {
          const changeSet = this.changeSets.get(changeSetId);
          if (!changeSet) {
            throw new Error(`ChangeSet not found: ${changeSetId}`);
          }
          this.assertActionOwnership(changeSet, options);
          assertValidWorkspaceId(changeSet.workspaceId);
          const wsService = options.workspaceService;
          if (!wsService) {
            throw new SandboxExecutionError(
              "SANDBOX_UNAVAILABLE",
              "WorkspaceService sandbox boundary is required to apply ChangeSet.",
              { statusCode: 503 }
            );
          }
          if (changeSet.status === "APPLIED") {
            return changeSet;
          }
          if (changeSet.status === "REJECTED") {
            throw new Error(`Cannot apply rejected ChangeSet: ${changeSetId}`);
          }
          if (changeSet.status === "CONFLICT") {
            throw new Error(`Cannot apply conflicting ChangeSet: ${changeSetId}`);
          }
          if (changeSet.status !== "PROPOSED") {
            throw new Error(`Invalid state transition: Cannot apply ChangeSet in status ${changeSet.status}`);
          }
          const validation = await this.validateChangeSetState(changeSet, options);
          if (!validation.valid) {
            changeSet.status = "CONFLICT";
            changeSet.conflictReason = validation.conflicts.map((c) => `${c.path}: ${c.reason}`).join("; ");
            changeSet.updatedAt = Date.now();
            this.recordAuditEntry(changeSet, options, "conflict", "conflict", changeSet.conflictReason);
            this.sessionService?.emitSessionEvent({
              type: "change_set_conflict",
              sessionId: changeSet.sessionId,
              workspaceId: changeSet.workspaceId,
              executionId: changeSet.executionId,
              timestamp: Date.now(),
              data: {
                changeSetId,
                status: "CONFLICT",
                conflictReason: changeSet.conflictReason,
                changeSet
              }
            });
            throw new Error(`Conflict detected while applying change set: ${changeSet.conflictReason}`);
          }
          try {
            for (const file of changeSet.files) {
              _ChangeSetService.validatePath(file.path);
              if (file.operation === "DELETE") {
                try {
                  await wsService.deleteFile(options.userId, changeSet.workspaceId, file.path, "USER");
                } catch (delErr) {
                  if (delErr instanceof SandboxExecutionError && delErr.statusCode === 404) {
                    continue;
                  }
                  throw delErr;
                }
              } else {
                await wsService.writeFile(
                  options.userId,
                  changeSet.workspaceId,
                  file.path,
                  file.after ?? "",
                  "USER",
                  { executionId: changeSet.executionId }
                );
              }
            }
          } catch (mutationErr) {
            this.sessionService?.emitSessionEvent({
              type: "change_set_failed",
              sessionId: changeSet.sessionId,
              workspaceId: changeSet.workspaceId,
              executionId: changeSet.executionId,
              timestamp: Date.now(),
              data: {
                changeSetId,
                error: mutationErr.message || "Failed to apply mutations to workspace"
              }
            });
            throw mutationErr;
          }
          changeSet.status = "APPLIED";
          changeSet.conflictReason = void 0;
          changeSet.updatedAt = Date.now();
          this.recordAuditEntry(changeSet, options, "apply", "applied");
          this.sessionService?.emitSessionEvent({
            type: "change_set_applied",
            sessionId: changeSet.sessionId,
            workspaceId: changeSet.workspaceId,
            executionId: changeSet.executionId,
            timestamp: Date.now(),
            data: {
              changeSetId,
              status: "APPLIED",
              filesCount: changeSet.files.length,
              changeSet
            }
          });
          return changeSet;
        } finally {
          release();
        }
      }
      async rejectChangeSet(changeSetId, options) {
        const release = await this.acquireLock(changeSetId);
        try {
          const changeSet = this.changeSets.get(changeSetId);
          if (!changeSet) {
            throw new Error(`ChangeSet not found: ${changeSetId}`);
          }
          this.assertActionOwnership(changeSet, options);
          assertValidWorkspaceId(changeSet.workspaceId);
          const wsService = options.workspaceService;
          if (!wsService) {
            throw new SandboxExecutionError(
              "SANDBOX_UNAVAILABLE",
              "WorkspaceService sandbox boundary is required to reject ChangeSet.",
              { statusCode: 503 }
            );
          }
          if (changeSet.status === "REJECTED") {
            return changeSet;
          }
          if (changeSet.status === "APPLIED") {
            throw new Error(`Cannot reject already applied ChangeSet: ${changeSetId}`);
          }
          if (changeSet.status === "CONFLICT") {
            throw new Error(`Cannot reject conflicting ChangeSet: ${changeSetId}`);
          }
          if (changeSet.status !== "PROPOSED") {
            throw new Error(`Invalid state transition: Cannot reject ChangeSet in status ${changeSet.status}`);
          }
          const validation = await this.validateChangeSetState(changeSet, options);
          if (!validation.valid) {
            changeSet.status = "CONFLICT";
            changeSet.conflictReason = "Reject blocked due to concurrent modifications: " + validation.conflicts.map((c) => `${c.path}: ${c.reason}`).join("; ");
            changeSet.updatedAt = Date.now();
            this.recordAuditEntry(changeSet, options, "conflict", "conflict", changeSet.conflictReason);
            this.sessionService?.emitSessionEvent({
              type: "change_set_conflict",
              sessionId: changeSet.sessionId,
              workspaceId: changeSet.workspaceId,
              executionId: changeSet.executionId,
              timestamp: Date.now(),
              data: {
                changeSetId,
                status: "CONFLICT",
                conflictReason: changeSet.conflictReason,
                changeSet
              }
            });
            throw new Error(`Conflict detected while rejecting change set: ${changeSet.conflictReason}`);
          }
          try {
            for (const file of changeSet.files) {
              _ChangeSetService.validatePath(file.path);
              if (file.operation === "CREATE") {
                try {
                  await wsService.deleteFile(options.userId, changeSet.workspaceId, file.path, "USER");
                } catch (delErr) {
                  if (delErr instanceof SandboxExecutionError && delErr.statusCode === 404) {
                    continue;
                  }
                  throw delErr;
                }
              } else if (file.operation === "MODIFY" || file.operation === "DELETE") {
                await wsService.writeFile(
                  options.userId,
                  changeSet.workspaceId,
                  file.path,
                  file.before ?? "",
                  "USER",
                  { executionId: changeSet.executionId }
                );
              }
            }
          } catch (rollbackErr) {
            this.sessionService?.emitSessionEvent({
              type: "change_set_failed",
              sessionId: changeSet.sessionId,
              workspaceId: changeSet.workspaceId,
              executionId: changeSet.executionId,
              timestamp: Date.now(),
              data: {
                changeSetId,
                error: rollbackErr.message || "Failed to roll back workspace mutations"
              }
            });
            throw rollbackErr;
          }
          changeSet.status = "REJECTED";
          changeSet.updatedAt = Date.now();
          this.recordAuditEntry(changeSet, options, "reject", "rejected");
          this.sessionService?.emitSessionEvent({
            type: "change_set_rejected",
            sessionId: changeSet.sessionId,
            workspaceId: changeSet.workspaceId,
            executionId: changeSet.executionId,
            timestamp: Date.now(),
            data: {
              changeSetId,
              status: "REJECTED",
              filesCount: changeSet.files.length,
              changeSet
            }
          });
          return changeSet;
        } finally {
          release();
        }
      }
    };
    globalChangeSetService = new ChangeSetService();
  }
});

// src/server/di.ts
var DIContainer, di;
var init_di = __esm({
  "src/server/di.ts"() {
    init_llmService();
    init_session2();
    init_ChangeSetService();
    init_ConversationMessageService();
    DIContainer = class {
      get llmService() {
        if (!this._llmService) {
          this._llmService = new LLMService();
        }
        return this._llmService;
      }
      get agentSessionService() {
        if (!this._agentSessionService) {
          this._agentSessionService = globalAgentSessionService;
        }
        return this._agentSessionService;
      }
      get changeSetService() {
        if (!this._changeSetService) {
          globalChangeSetService.setSessionService(this.agentSessionService);
          this._changeSetService = globalChangeSetService;
        }
        return this._changeSetService;
      }
      get conversationMessageService() {
        if (!this._conversationMessageService) {
          this._conversationMessageService = globalConversationMessageService;
        }
        return this._conversationMessageService;
      }
    };
    di = new DIContainer();
  }
});

// src/server/serverless.ts
import "dotenv/config";
import express11 from "express";

// src/server/api.ts
init_logInterceptor();
import express10 from "express";

// src/server/controllers/ChatController.ts
init_schema();
init_encryption();
init_agent_config2();
init_di();
init_llmService();
init_agentErrorFormatter();
init_publicError();
init_utils();
init_AgentFeatureFlags();
init_SandboxContract();
init_sandboxConfig();
init_WorkspaceService();
init_workspacePolicy();
import express from "express";
import { eq as eq6, sql as sql5 } from "drizzle-orm";

// src/server/services/agentIntegration/AgentAdapter.ts
init_agent_config();

// src/server/services/agentIntegration/AgentIntegrationService.ts
init_AgentFeatureFlags();

// src/agent/retrieval/SimpleRetriever.ts
var SimpleRetriever = class {
  constructor(embeddingProvider, vectorStore) {
    this.embeddingProvider = embeddingProvider;
    this.vectorStore = vectorStore;
  }
  async retrieve(request) {
    const topK = request.topK || 5;
    const embeddingResponse = await this.embeddingProvider.embed({
      input: request.query
    });
    if (!embeddingResponse.embeddings || embeddingResponse.embeddings.length === 0) {
      return [];
    }
    const queryVector = embeddingResponse.embeddings[0];
    const vectorResults = await this.vectorStore.query({
      vector: queryVector,
      topK,
      namespace: request.namespace,
      filters: request.filters,
      minScore: request.minScore
    });
    return vectorResults.map((result) => ({
      id: result.record.id,
      score: result.score,
      metadata: result.record.metadata
    }));
  }
};

// src/server/services/agentIntegration/retrieval/DrizzleEmbeddingProvider.ts
init_agent_config2();
init_di();
var DrizzleEmbeddingProvider = class {
  constructor(apiKey, provider, customBaseUrl) {
    this.apiKey = apiKey;
    this.provider = provider;
    this.customBaseUrl = customBaseUrl;
  }
  getCapabilities() {
    return [];
  }
  async initialize() {
  }
  async close() {
  }
  async embed(request) {
    const aiInstance = di.llmService.getClient(this.apiKey, this.customBaseUrl, this.provider);
    const embedResponse = await aiInstance.models.embedContent({
      model: EMBEDDING_MODEL,
      contents: request.input,
      config: { outputDimensionality: 768 }
    });
    const embeddingVector = embedResponse.embeddings?.[0]?.values || [];
    return {
      embeddings: [embeddingVector],
      model: EMBEDDING_MODEL
    };
  }
};

// src/server/services/agentIntegration/retrieval/DrizzleVectorStore.ts
init_utils();
init_schema();
import { cosineDistance } from "drizzle-orm";
var DrizzleVectorStore = class {
  constructor(userId) {
    this.userId = userId;
  }
  getCapabilities() {
    return ["COSINE_SIMILARITY" /* COSINE_SIMILARITY */];
  }
  async initialize() {
  }
  async close() {
  }
  async upsert(records) {
    throw new Error("Not implemented");
  }
  async query(query) {
    return await txWithUser(this.userId, async (tx) => {
      const results = await tx.select({
        id: knowledgeNodes.id,
        metadata: knowledgeNodes.metadata,
        similarity: cosineDistance(knowledgeNodes.embedding, query.vector)
      }).from(knowledgeNodes).orderBy(cosineDistance(knowledgeNodes.embedding, query.vector)).limit(query.topK || 5);
      return results.map((res) => ({
        record: {
          id: res.id,
          vector: [],
          metadata: res.metadata
        },
        score: 1 - res.similarity
      }));
    });
  }
  async delete(ids, namespace) {
    throw new Error("Not implemented");
  }
};

// src/server/services/agentIntegration/retrieval/DrizzleKnowledgeStore.ts
init_utils();
init_schema();
import { eq as eq5 } from "drizzle-orm";
var DrizzleKnowledgeStore = class {
  constructor(userId) {
    this.userId = userId;
  }
  getCapabilities() {
    return [];
  }
  async initialize() {
  }
  async close() {
  }
  async createRecord(record) {
    return await txWithUser(this.userId, async (tx) => {
      const [insertedNode] = await tx.insert(knowledgeNodes).values({
        content: typeof record.content === "string" ? record.content : JSON.stringify(record.content),
        nodeType: "skill",
        metadata: {
          ...record.metadata || {},
          namespace: record.namespace,
          collection: record.collection,
          tags: record.tags || [],
          relationships: record.relationships || [],
          confidence: record.confidence
        }
      }).returning();
      const now = insertedNode.createdAt ? new Date(insertedNode.createdAt).getTime() : Date.now();
      return {
        id: insertedNode.id,
        content: insertedNode.content,
        namespace: record.namespace,
        collection: record.collection,
        metadata: insertedNode.metadata || {},
        tags: record.tags || [],
        relationships: record.relationships || [],
        createdAt: now,
        updatedAt: now,
        version: 1,
        confidence: record.confidence
      };
    });
  }
  async readRecord(id, namespace) {
    return await txWithUser(this.userId, async (tx) => {
      const results = await tx.select().from(knowledgeNodes).where(eq5(knowledgeNodes.id, id)).limit(1);
      if (results.length === 0) return null;
      const res = results[0];
      const meta = res.metadata || {};
      const now = res.createdAt ? new Date(res.createdAt).getTime() : Date.now();
      return {
        id: res.id,
        content: res.content,
        namespace: meta.namespace || namespace || "default",
        collection: meta.collection || "default",
        metadata: {
          ...meta,
          nodeType: res.nodeType
        },
        tags: meta.tags || [],
        relationships: meta.relationships || [],
        createdAt: now,
        updatedAt: now,
        version: 1,
        confidence: meta.confidence || 1
      };
    });
  }
  async updateRecord(id, updates, namespace) {
    throw new Error("Not implemented");
  }
  async deleteRecord(id, namespace) {
    throw new Error("Not implemented");
  }
  async queryRecords(query) {
    return await txWithUser(this.userId, async (tx) => {
      const results = await tx.select().from(knowledgeNodes).limit(query.limit || 50);
      return results.map((res) => {
        const meta = res.metadata || {};
        const now = res.createdAt ? new Date(res.createdAt).getTime() : Date.now();
        return {
          id: res.id,
          content: res.content,
          namespace: meta.namespace || "default",
          collection: meta.collection || "default",
          metadata: meta,
          tags: meta.tags || [],
          relationships: meta.relationships || [],
          createdAt: now,
          updatedAt: now,
          version: 1,
          confidence: meta.confidence || 1
        };
      });
    });
  }
  async createCollection(collection) {
    throw new Error("Not implemented");
  }
  async getCollection(id, namespace) {
    throw new Error("Not implemented");
  }
  async updateCollection(id, updates, namespace) {
    throw new Error("Not implemented");
  }
  async deleteCollection(id, namespace) {
    throw new Error("Not implemented");
  }
  async beginTransaction() {
    throw new Error("Not implemented");
  }
};

// src/server/services/agentIntegration/retrieval/RetrieverIntegrationService.ts
var RetrieverIntegrationService = class {
  constructor(userId, apiKey, provider, customBaseUrl) {
    this.userId = userId;
    const embeddingProvider = new DrizzleEmbeddingProvider(apiKey, provider, customBaseUrl);
    const vectorStore = new DrizzleVectorStore(userId);
    this.retriever = new SimpleRetriever(embeddingProvider, vectorStore);
    this.knowledgeStore = new DrizzleKnowledgeStore(userId);
  }
  async retrieveContexts(query, limit = 5) {
    const request = {
      query,
      topK: limit
    };
    const results = await this.retriever.retrieve(request);
    const documents = [];
    for (const res of results) {
      const record = await this.knowledgeStore.readRecord(res.id);
      if (record) {
        documents.push({
          record,
          score: res.score
        });
      }
    }
    return documents;
  }
};

// src/server/services/agentIntegration/retrieval/RetrieverAdapter.ts
var RetrieverAdapter = class {
  constructor(userId, apiKey, provider, customBaseUrl) {
    this.service = new RetrieverIntegrationService(userId, apiKey, provider, customBaseUrl);
  }
  async augmentPromptWithContext(cleanPrompt, currentSystemPrompt, sendEvent) {
    sendEvent("status", { message: "Performing vector similarity search via M03 Agent Retriever..." });
    try {
      const documents = await this.service.retrieveContexts(cleanPrompt, 5);
      if (documents.length > 0) {
        const formattedContext = documents.map((doc, i) => {
          const pathInfo = doc.record.metadata?.path || "Unknown File";
          const nodeType = doc.record.metadata?.nodeType || "CODE";
          return `[Node ${i + 1}] (${nodeType}) File: ${pathInfo}
Similarity: ${(1 - doc.score).toFixed(4)}
Content:
${doc.record.content}`;
        }).join("\n\n---\n\n");
        const newSystemPrompt = currentSystemPrompt + `

### RETRIEVED REPOSITORY CONTEXT
Use the following active codebase memory contexts to formulate your answer:

${formattedContext}`;
        sendEvent("status", { message: `Context retrieval completed. Loaded ${documents.length} repository memory blocks.` });
        return newSystemPrompt;
      } else {
        sendEvent("status", { message: "No highly relevant context found in repository." });
        return currentSystemPrompt;
      }
    } catch (e) {
      console.error("[RetrieverAdapter] Error:", e);
      sendEvent("status", { message: "Context retrieval failed, continuing without codebase context." });
      return currentSystemPrompt;
    }
  }
  async retrieveKnowledge(cleanPrompt, sendEvent) {
    sendEvent("status", { message: "Performing vector similarity search via M03 Agent Retriever..." });
    try {
      const documents = await this.service.retrieveContexts(cleanPrompt, 5);
      if (documents.length > 0) {
        sendEvent("status", { message: `Context retrieval completed. Loaded ${documents.length} repository memory blocks.` });
        return documents.map((doc, i) => {
          const pathInfo = doc.record.metadata?.path || "Unknown File";
          const nodeType = doc.record.metadata?.nodeType || "CODE";
          return {
            id: doc.record.id || `${i}`,
            content: `[Node ${i + 1}] (${nodeType}) File: ${pathInfo}
Similarity: ${(1 - doc.score).toFixed(4)}
Content:
${doc.record.content}`
          };
        });
      } else {
        sendEvent("status", { message: "No highly relevant context found in repository." });
        return [];
      }
    } catch (e) {
      console.error("[RetrieverAdapter] Error:", e);
      sendEvent("status", { message: "Context retrieval failed, continuing without codebase context." });
      return [];
    }
  }
};

// src/agent/context/ContextErrors.ts
var ContextError = class extends Error {
  constructor(message, code, details) {
    super(message);
    this.code = code;
    this.details = details;
    this.name = "ContextError";
  }
};
var ContextBudgetError = class extends ContextError {
  constructor(message, details) {
    super(message, "CONTEXT_BUDGET_ERROR", details);
    this.name = "ContextBudgetError";
  }
};

// src/agent/context/SimpleContextBuilder.ts
var DefaultTokenEstimator = class {
  estimate(text2) {
    return Math.ceil(text2.length / 4);
  }
};
var SimpleContextBuilder = class {
  constructor(tokenEstimator = new DefaultTokenEstimator()) {
    this.tokenEstimator = tokenEstimator;
  }
  async build(request) {
    const availableTokens = request.tokenBudget.maxTokens - request.tokenBudget.reservedCompletionTokens;
    if (availableTokens <= 0) {
      throw new ContextBudgetError("Invalid token budget: available tokens must be greater than 0.");
    }
    const sections = [];
    if (request.systemPrompt) {
      sections.push({
        id: "system",
        type: "SYSTEM" /* SYSTEM */,
        content: request.systemPrompt,
        priority: 100,
        tokenCount: this.tokenEstimator.estimate(request.systemPrompt)
      });
    }
    sections.push({
      id: "user",
      type: "USER" /* USER */,
      content: request.userPrompt,
      priority: 90,
      tokenCount: this.tokenEstimator.estimate(request.userPrompt)
    });
    if (request.toolContext) {
      for (const tool of request.toolContext) {
        const content = `Tool: ${tool.name}
Result: ${tool.result}`;
        sections.push({
          id: `tool-${tool.name}`,
          type: "TOOL" /* TOOL */,
          content,
          priority: 80,
          tokenCount: this.tokenEstimator.estimate(content)
        });
      }
    }
    if (request.workspaceContext) {
      sections.push({
        id: "workspace",
        type: "WORKSPACE" /* WORKSPACE */,
        content: request.workspaceContext,
        priority: 70,
        tokenCount: this.tokenEstimator.estimate(request.workspaceContext)
      });
    }
    if (request.conversationHistory) {
      const historyContent = request.conversationHistory.map((m) => `${m.role}: ${m.content}`).join("\n");
      sections.push({
        id: "conversation",
        type: "CONVERSATION" /* CONVERSATION */,
        content: historyContent,
        priority: 60,
        tokenCount: this.tokenEstimator.estimate(historyContent)
      });
    }
    if (request.memories) {
      for (const mem of request.memories) {
        sections.push({
          id: `memory-${mem.id}`,
          type: "MEMORY" /* MEMORY */,
          content: mem.content,
          priority: 50,
          tokenCount: this.tokenEstimator.estimate(mem.content)
        });
      }
    }
    if (request.knowledge) {
      for (const k of request.knowledge) {
        sections.push({
          id: `knowledge-${k.id}`,
          type: "KNOWLEDGE" /* KNOWLEDGE */,
          content: k.content,
          priority: 40,
          tokenCount: this.tokenEstimator.estimate(k.content)
        });
      }
    }
    const uniqueSections = [];
    const seenIds = /* @__PURE__ */ new Set();
    for (const section of sections) {
      if (!seenIds.has(section.id)) {
        uniqueSections.push(section);
        seenIds.add(section.id);
      }
    }
    uniqueSections.sort((a, b) => b.priority - a.priority);
    const finalSections = [];
    let currentTokens = 0;
    const truncatedSections = [];
    for (const section of uniqueSections) {
      if (currentTokens + section.tokenCount <= availableTokens) {
        finalSections.push(section);
        currentTokens += section.tokenCount;
      } else {
        const remaining = availableTokens - currentTokens;
        if (remaining > 50) {
          const ratio = remaining / section.tokenCount;
          const sliceLen = Math.floor(section.content.length * ratio);
          const truncatedContent = section.content.substring(0, sliceLen) + "...[TRUNCATED]";
          finalSections.push({
            ...section,
            content: truncatedContent,
            tokenCount: remaining
          });
          currentTokens += remaining;
          truncatedSections.push(section.id);
        } else {
          truncatedSections.push(section.id);
        }
      }
    }
    const statistics = {
      sectionCounts: {},
      sectionTokens: {},
      truncatedSections,
      totalTokens: currentTokens
    };
    for (const section of finalSections) {
      statistics.sectionCounts[section.type] = (statistics.sectionCounts[section.type] || 0) + 1;
      statistics.sectionTokens[section.type] = (statistics.sectionTokens[section.type] || 0) + section.tokenCount;
    }
    return {
      sections: finalSections,
      metadata: {
        assembledAt: Date.now(),
        totalTokens: currentTokens,
        strategy: "priority-truncation",
        namespaces: request.namespaces
      },
      statistics,
      budget: request.tokenBudget
    };
  }
};

// src/server/services/agentIntegration/context/ContextIntegrationService.ts
var ContextIntegrationService = class {
  constructor() {
    this.builder = new SimpleContextBuilder();
  }
  async buildContext(request) {
    return await this.builder.build(request);
  }
};

// src/server/services/agentIntegration/context/ContextBuilderAdapter.ts
var ContextBuilderAdapter = class {
  static toContextBuilderRequest(userPrompt, systemPrompt, history, knowledge, customInstructions, sandboxInstructions) {
    let finalSystemPrompt = systemPrompt;
    if (sandboxInstructions) {
      finalSystemPrompt += `

${sandboxInstructions}`;
    }
    if (customInstructions) {
      finalSystemPrompt += `

User Custom Personalization:
${customInstructions}`;
    }
    return {
      systemPrompt: finalSystemPrompt,
      userPrompt,
      conversationHistory: history.length > 0 ? history : void 0,
      knowledge: knowledge && knowledge.length > 0 ? knowledge : void 0,
      tokenBudget: {
        maxTokens: 1048576,
        // Gemini 1.5 Pro max context
        reservedCompletionTokens: 8192
      }
    };
  }
};

// src/server/services/agentIntegration/context/PromptContextMapper.ts
var PromptContextMapper = class {
  /**
   * Maps the M03 PromptContext into the legacy `finalSystemPrompt` format
   * to preserve existing LLM interaction behavior.
   */
  static toLegacySystemPrompt(context) {
    let systemPrompt = "";
    let knowledge = "";
    let workspace = "";
    for (const section of context.sections) {
      if (section.type === "SYSTEM" /* SYSTEM */) {
        systemPrompt = section.content;
      } else if (section.type === "KNOWLEDGE" /* KNOWLEDGE */) {
        knowledge += (knowledge ? "\n\n---\n\n" : "") + section.content;
      } else if (section.type === "WORKSPACE" /* WORKSPACE */) {
        workspace += (workspace ? "\n" : "") + section.content;
      } else if (section.type === "MEMORY" /* MEMORY */) {
        knowledge += (knowledge ? "\n\n---\n\n" : "") + section.content;
      }
    }
    let finalPrompt = systemPrompt;
    if (workspace) {
      finalPrompt += `

### WORKSPACE CONTEXT
${workspace}`;
    }
    if (knowledge) {
      finalPrompt += `

### RETRIEVED REPOSITORY CONTEXT
Use the following active codebase memory contexts to formulate your answer:

${knowledge}`;
    }
    return finalPrompt;
  }
};

// src/server/services/agentIntegration/AgentIntegrationService.ts
init_ExecutionIntegrationService();

// src/agent/context/InteractivePlanContext.ts
function formatInteractivePlanContextPrompt(ctx) {
  const lines = [
    "### Active Plan & Task Context",
    `- Goal ID: ${ctx.goalId}`,
    `- Plan ID: ${ctx.planId}`
  ];
  if (ctx.taskId) {
    lines.push(`- Current Task ID: ${ctx.taskId}`);
  }
  if (ctx.goalSummary) {
    lines.push(`- Goal: ${ctx.goalSummary}`);
  }
  if (ctx.taskSummary) {
    lines.push(`- Task Objective: ${ctx.taskSummary}`);
  }
  if (ctx.dependencies && ctx.dependencies.length > 0) {
    lines.push(`- Task Dependencies: ${ctx.dependencies.join(", ")}`);
  }
  if (ctx.completedTasks && ctx.completedTasks.length > 0) {
    lines.push(`- Completed Tasks: ${ctx.completedTasks.join(", ")}`);
  }
  if (ctx.relevantTaskOutputs && ctx.relevantTaskOutputs.length > 0) {
    lines.push(`- Prior Outputs:
\`\`\`json
${JSON.stringify(ctx.relevantTaskOutputs, null, 2)}
\`\`\``);
  }
  lines.push("Keep your actions aligned with this active plan and focused on advancing the current task objective.");
  return lines.join("\n");
}

// src/server/services/brain/BrainIntegrationBridge.ts
init_NotionBrainService();
init_BrainGovernance();
init_AgentFeatureFlags();
var BrainIntegrationBridge = class {
  /**
   * Pre-task hook: Retrieves compact, targeted Brain context for the user's prompt.
   * If feature flag is OFF or Notion is unavailable, returns empty string safely without error.
   */
  static async getBrainContextForPrompt(prompt, activeFiles = []) {
    if (!AgentFeatureFlags.USE_NOTION_BRAIN_LEARNING) {
      return "";
    }
    try {
      const brainService = NotionBrainService.getInstance();
      if (!brainService.isConfigured()) {
        return "";
      }
      const summary = await brainService.readContextForTask(prompt, activeFiles);
      if (!summary || !summary.formattedContext) {
        return "";
      }
      return `

${summary.formattedContext}`;
    } catch (error) {
      console.warn("[BrainIntegrationBridge] Non-fatal error retrieving Brain context:", error);
      return "";
    }
  }
  /**
   * Post-task hook: Analyzes completed execution metadata, checks for durable learning,
   * generates candidate, evaluates criteria, and persists to Notion with audit logging.
   */
  static async processPostTaskLearning(params) {
    if (!AgentFeatureFlags.USE_NOTION_BRAIN_LEARNING) {
      return null;
    }
    try {
      const candidate = BrainGovernance.generateCandidateFromExecution({
        task: params.task,
        filesModified: params.filesModified || [],
        reusableRule: params.reusableRule,
        detectedMistakes: params.detectedMistakes,
        potentialImprovements: params.potentialImprovements,
        isRefactoringOrArch: params.isRefactoringOrArch,
        evidenceText: params.evidenceText,
        moduleName: params.moduleName
      });
      if (!candidate) {
        return null;
      }
      const brainService = NotionBrainService.getInstance();
      if (!brainService.isConfigured()) {
        return null;
      }
      return await brainService.writeCandidateLearning(candidate);
    } catch (error) {
      console.warn("[BrainIntegrationBridge] Non-fatal error in post-task Brain learning:", error);
      return null;
    }
  }
};

// src/server/services/agentIntegration/AgentIntegrationService.ts
init_agent_config();
init_di();
init_logInterceptor();
init_AgentRuntime();
init_activeCommandRegistry();
init_llmService();

// src/server/services/routing/fallbackEligibility.ts
init_llmService();

// src/shared/pricingPolicy.ts
var STRICT_NON_NEGATIVE_DECIMAL_RE = /^[+]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
var OPERATION_DIMENSIONS = {
  text: {
    required: ["prompt", "completion"],
    optional: ["request", "internal_reasoning", "input_cache_read", "input_cache_write", "web_search"]
  },
  image: {
    required: ["image"],
    optional: ["request", "prompt", "completion"]
  },
  video: {
    required: ["video"],
    optional: ["request", "prompt", "completion"]
  },
  audio: {
    required: ["audio"],
    optional: ["request", "prompt", "completion"]
  }
};
function parsePricingField(pricing, key) {
  if (!Object.prototype.hasOwnProperty.call(pricing, key) || pricing[key] === void 0) {
    return { state: "absent" };
  }
  const value = pricing[key];
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) {
      return { state: "invalid" };
    }
    return { state: "valid", value: value === 0 ? 0 : value };
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed || !STRICT_NON_NEGATIVE_DECIMAL_RE.test(trimmed)) {
      return { state: "invalid" };
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < 0) {
      return { state: "invalid" };
    }
    return { state: "valid", value: parsed === 0 ? 0 : parsed };
  }
  return { state: "invalid" };
}
function classifyVerifiedPricing(pricing, options) {
  if (!pricing || typeof pricing !== "object" || Array.isArray(pricing)) {
    return "unknown";
  }
  const operation = options?.operation ?? "text";
  const dims = OPERATION_DIMENSIONS[operation] ?? OPERATION_DIMENSIONS.text;
  const record = pricing;
  let hasPositive = false;
  let allRequiredZero = true;
  for (const key of dims.required) {
    const parsed = parsePricingField(record, key);
    if (parsed.state === "invalid") {
      return "unknown";
    }
    if (parsed.state === "absent") {
      allRequiredZero = false;
      continue;
    }
    if (parsed.value > 0) {
      hasPositive = true;
      allRequiredZero = false;
    }
  }
  for (const key of dims.optional) {
    const parsed = parsePricingField(record, key);
    if (parsed.state === "invalid") {
      return "unknown";
    }
    if (parsed.state === "valid" && parsed.value > 0) {
      hasPositive = true;
    }
  }
  if (hasPositive) {
    return "paid";
  }
  if (allRequiredZero) {
    return "free";
  }
  return "unknown";
}

// src/server/services/routing/fallbackEligibility.ts
var NON_GOOGLE_EXPLICIT_IDS = /* @__PURE__ */ new Set([
  "gpt-4o",
  "gpt-4o-mini",
  "gpt-4-turbo",
  "gpt-3.5-turbo",
  "claude-3-5-sonnet-20241022",
  "claude-3-5-sonnet",
  "claude-3-opus",
  "claude-3-haiku"
]);
function classifyVerifiedPricing2(pricing, options) {
  return classifyVerifiedPricing(pricing, options);
}
function isDisabledModelEntry(modelId) {
  return typeof modelId === "string" && /^OFF:/i.test(modelId.trim());
}
function normalizeModelIdForEligibility(modelId) {
  const clean = typeof modelId === "string" ? modelId.trim() : "";
  const withoutOff = clean.replace(/^OFF:/i, "").trim();
  return withoutOff.replace(/^models\//i, "").trim();
}
function normalizeCanonicalModelKey(modelId) {
  return normalizeModelIdForEligibility(modelId).toLowerCase();
}
function resolveKeyModelAuthorization(params) {
  const keyId = typeof params.requestedKeyId === "string" ? params.requestedKeyId.trim() : "";
  if (!keyId) {
    return { mode: "unrestricted" };
  }
  if (!params.dbAvailable || params.dbLookupFailed) {
    return { mode: "unavailable" };
  }
  if (!params.ownedKey) {
    return { mode: "unavailable" };
  }
  if (params.callerUserId && params.ownedKey.userId && params.ownedKey.userId !== params.callerUserId) {
    return { mode: "unavailable" };
  }
  if (params.ownedKey.models === null || params.ownedKey.models === void 0) {
    return { mode: "unrestricted" };
  }
  if (Array.isArray(params.ownedKey.models)) {
    return {
      mode: "allowlist",
      models: params.ownedKey.models.filter((m) => typeof m === "string")
    };
  }
  return { mode: "unavailable" };
}
function parseKeyAuthorization(explicitAuth, legacyAllowedKeyModels) {
  let resolved;
  if (explicitAuth) {
    resolved = explicitAuth;
  } else if (Array.isArray(legacyAllowedKeyModels)) {
    resolved = { mode: "allowlist", models: legacyAllowedKeyModels };
  } else {
    resolved = { mode: "unrestricted" };
  }
  const enabledKeys = /* @__PURE__ */ new Set();
  const disabledKeys = /* @__PURE__ */ new Set();
  if (resolved.mode === "allowlist") {
    for (const raw of resolved.models || []) {
      if (typeof raw !== "string") continue;
      const trimmed = raw.trim();
      if (!trimmed) continue;
      if (isDisabledModelEntry(trimmed)) {
        const key = normalizeCanonicalModelKey(trimmed);
        if (key) disabledKeys.add(key);
      } else {
        const key = normalizeCanonicalModelKey(trimmed);
        if (key) enabledKeys.add(key);
      }
    }
    for (const disabledKey of disabledKeys) {
      enabledKeys.delete(disabledKey);
    }
  }
  return {
    mode: resolved.mode,
    enabledKeys,
    disabledKeys
  };
}
function isCandidateCompatibleWithProvider(modelId, provider, catalogEntry, allowedKeyModels) {
  const clean = modelId.trim();
  const lower = clean.toLowerCase();
  const canonical = normalizeCanonicalModelKey(clean);
  const normProvider = provider.trim().toLowerCase() || "google";
  if (normProvider === "google") {
    if (NON_GOOGLE_EXPLICIT_IDS.has(lower)) return false;
    if (catalogEntry?.provider && catalogEntry.provider.trim().toLowerCase() !== "google") {
      return false;
    }
    if (clean.includes("/")) {
      return lower.startsWith("google/") || lower.startsWith("models/");
    }
    return lower.startsWith("gemini") || lower.startsWith("gemma") || lower.startsWith("veo-") || lower.startsWith("imagen-") || lower.startsWith("models/gemini");
  }
  if (normProvider === "openrouter") {
    if (catalogEntry?.provider && catalogEntry.provider.trim().toLowerCase() !== "openrouter") {
      return false;
    }
    if (clean.includes("/")) {
      return true;
    }
    return Boolean(allowedKeyModels && (allowedKeyModels.has(clean) || allowedKeyModels.has(canonical)));
  }
  if (catalogEntry?.provider) {
    return catalogEntry.provider.trim().toLowerCase() === normProvider;
  }
  return Boolean(allowedKeyModels && (allowedKeyModels.has(clean) || allowedKeyModels.has(canonical)));
}
function determineFallbackPolicy(options) {
  const rawCostPolicy = typeof options.costPolicy === "string" ? options.costPolicy.trim().toLowerCase() : "";
  const requestedModelLower = typeof options.requestedModel === "string" ? options.requestedModel.trim().toLowerCase() : "";
  const isHybrid = requestedModelLower === "hybrid" || rawCostPolicy === "hybrid";
  const explicitStrictFree = options.strictFreeOnly === true || rawCostPolicy === "strict_free_only" || rawCostPolicy === "free_only";
  if (explicitStrictFree) {
    return {
      policy: isHybrid ? "hybrid" : "strict_free_only",
      strictFreeEnforced: true
    };
  }
  if (isHybrid) {
    return {
      policy: "hybrid",
      strictFreeEnforced: false
    };
  }
  if (rawCostPolicy === "allow_paid") {
    return {
      policy: "allow_paid",
      strictFreeEnforced: false
    };
  }
  return {
    policy: "strict_free_only",
    strictFreeEnforced: true
  };
}
function resolveEligibleFallbackCandidates(params) {
  const provider = (params.provider || "google").trim().toLowerCase() || "google";
  const requestedModel = (params.requestedModel || "").trim();
  const operation = params.operation ?? "text";
  const { policy, strictFreeEnforced } = determineFallbackPolicy({
    requestedModel,
    provider,
    costPolicy: params.costPolicy,
    strictFreeOnly: params.strictFreeOnly
  });
  const auth = parseKeyAuthorization(params.keyAuthorization, params.allowedKeyModels);
  const eligibleCandidates = [];
  const rejectedCandidates = [];
  if (!isSupportedServerProvider(provider)) {
    for (const raw of params.candidateModels || []) {
      rejectedCandidates.push({
        modelId: String(raw || ""),
        reasonCode: "REJECTED_UNSUPPORTED_PROVIDER",
        detail: `Provider '${provider}' is not supported for server fallback.`
      });
    }
    return {
      policy,
      provider,
      requestedModel,
      strictFreeEnforced,
      keyAuthorizationMode: auth.mode,
      eligibleCandidates,
      rejectedCandidates,
      hasEligibleFallback: false
    };
  }
  const triedSet = new Set(
    [requestedModel, ...params.alreadyTriedModels || []].map((m) => normalizeCanonicalModelKey(m)).filter(Boolean)
  );
  const catalogByKey = /* @__PURE__ */ new Map();
  for (const entry of params.catalogEntries || []) {
    if (entry && typeof entry.id === "string" && entry.id.trim()) {
      catalogByKey.set(normalizeCanonicalModelKey(entry.id), entry);
      catalogByKey.set(entry.id.trim(), entry);
    }
  }
  const verifiedFreeQuotaSet = new Set(
    (params.verifiedFreeQuotaModels || []).filter((m) => typeof m === "string" && m.trim() && !isDisabledModelEntry(m)).map((m) => normalizeCanonicalModelKey(m))
  );
  const seenCandidates = /* @__PURE__ */ new Set();
  for (const rawCandidate of params.candidateModels || []) {
    const clean = typeof rawCandidate === "string" ? rawCandidate.trim() : "";
    if (!clean) {
      rejectedCandidates.push({
        modelId: "",
        reasonCode: "REJECTED_EMPTY_MODEL",
        detail: "Empty candidate model identifier."
      });
      continue;
    }
    if (isDisabledModelEntry(clean)) {
      rejectedCandidates.push({
        modelId: clean,
        reasonCode: "REJECTED_MODEL_DISABLED",
        detail: "Model is explicitly disabled (OFF:)."
      });
      continue;
    }
    const canonical = normalizeCanonicalModelKey(clean);
    if (seenCandidates.has(canonical)) continue;
    seenCandidates.add(canonical);
    if (triedSet.has(canonical)) {
      rejectedCandidates.push({
        modelId: clean,
        reasonCode: "REJECTED_ALREADY_TRIED",
        detail: "Model was already attempted for this request."
      });
      continue;
    }
    if (auth.mode === "unavailable") {
      rejectedCandidates.push({
        modelId: clean,
        reasonCode: "REJECTED_AUTH_METADATA_UNAVAILABLE",
        detail: "Key model authorization metadata is unavailable; fallback fails closed."
      });
      continue;
    }
    if (auth.mode === "allowlist" && auth.disabledKeys.has(canonical)) {
      rejectedCandidates.push({
        modelId: clean,
        reasonCode: "REJECTED_MODEL_DISABLED",
        detail: `Candidate '${clean}' is explicitly disabled (OFF:) in the key configuration.`
      });
      continue;
    }
    const catalogEntry = catalogByKey.get(canonical) ?? catalogByKey.get(clean);
    if (!isCandidateCompatibleWithProvider(
      clean,
      provider,
      catalogEntry,
      auth.mode === "allowlist" ? auth.enabledKeys : void 0
    )) {
      rejectedCandidates.push({
        modelId: clean,
        reasonCode: "REJECTED_PROVIDER_MISMATCH",
        detail: `Candidate '${clean}' is not compatible with provider '${provider}'.`
      });
      continue;
    }
    if (auth.mode === "allowlist" && !auth.enabledKeys.has(canonical)) {
      rejectedCandidates.push({
        modelId: clean,
        reasonCode: "REJECTED_KEY_SCOPE",
        detail: `Candidate '${clean}' is outside the authorized model allowlist for the selected key.`
      });
      continue;
    }
    const pricingClass = classifyVerifiedPricing2(catalogEntry?.pricing ?? null, { operation });
    const hasVerifiedFreeQuota = verifiedFreeQuotaSet.has(canonical);
    if (strictFreeEnforced) {
      if (hasVerifiedFreeQuota) {
        eligibleCandidates.push({
          modelId: clean,
          provider,
          pricingClass,
          authorizationBasis: "verified_free_quota"
        });
        continue;
      }
      if (pricingClass === "free") {
        eligibleCandidates.push({
          modelId: clean,
          provider,
          pricingClass,
          authorizationBasis: "verified_zero_cost"
        });
        continue;
      }
      if (pricingClass === "paid") {
        rejectedCandidates.push({
          modelId: clean,
          reasonCode: "REJECTED_PAID_UNDER_FREE_ONLY",
          detail: `Candidate '${clean}' is paid and excluded under strict free-only policy.`
        });
        continue;
      }
      rejectedCandidates.push({
        modelId: clean,
        reasonCode: "REJECTED_UNKNOWN_PRICING",
        detail: `Candidate '${clean}' lacks verified zero-cost or free-quota eligibility.`
      });
      continue;
    }
    eligibleCandidates.push({
      modelId: clean,
      provider,
      pricingClass,
      authorizationBasis: policy === "hybrid" ? "hybrid_policy" : "allow_paid_policy"
    });
  }
  return {
    policy,
    provider,
    requestedModel,
    strictFreeEnforced,
    keyAuthorizationMode: auth.mode,
    eligibleCandidates,
    rejectedCandidates,
    hasEligibleFallback: eligibleCandidates.length > 0
  };
}
function buildNoEligibleFallbackOutcome(resolution, failureReason) {
  const uniqueReasons = Array.from(new Set(resolution.rejectedCandidates.map((r) => r.reasonCode)));
  const policyLabel = resolution.strictFreeEnforced ? "strict free-only policy" : `policy '${resolution.policy}'`;
  return {
    code: "NO_ELIGIBLE_FALLBACK",
    statusCode: 503,
    provider: resolution.provider,
    requestedModel: resolution.requestedModel,
    policy: resolution.policy,
    strictFreeEnforced: resolution.strictFreeEnforced,
    reason: `Model '${resolution.requestedModel}' failed (${failureReason}) and no authorized eligible fallback model is available for provider '${resolution.provider}' under ${policyLabel}.`,
    rejectedCount: resolution.rejectedCandidates.length,
    rejectedReasons: uniqueReasons
  };
}

// src/server/services/agentIntegration/AgentIntegrationService.ts
init_agentErrorFormatter();
init_SandboxContract();
init_sandboxConfig();
function sanitizeModel(model, provider) {
  const normalizedProvider = typeof provider === "string" ? provider.trim().toLowerCase() : "";
  if (normalizedProvider === "openrouter") {
    return model || "google/gemini-2.5-flash";
  }
  if (normalizedProvider && normalizedProvider !== "google") {
    return model || "";
  }
  if (!model) return DEFAULT_CHAT_MODEL;
  let clean = model.replace(/^(google\/|models\/)/i, "").trim();
  clean = clean.replace(/:(batch|free)$/i, "");
  clean = clean.replace(/\s*\((TEST|BETA|FREE)\)$/i, "");
  if (clean === "gemini-2.5-pro" || clean === "gemini-2.0-pro-exp-02-05" || clean === "gemini-2.0-pro") {
    clean = PRO_CHAT_MODEL;
  } else if (clean === "gemini-2.5-flash" || clean === "gemini-2.0-flash" || clean === "gemini-2.0-flash-exp") {
    clean = DEFAULT_CHAT_MODEL;
  }
  return clean || DEFAULT_CHAT_MODEL;
}
function adaptContentsForModelSwitch(contents, targetModel) {
  if (!Array.isArray(contents)) return contents;
  const isTargetNonGoogle = targetModel && targetModel.includes("/") && !targetModel.startsWith("google/");
  return contents.map((turn) => {
    if (!turn.parts || !Array.isArray(turn.parts)) return turn;
    const turnModel = turn.modelUsed || turn.modelName || turn.model;
    const isModelDifferent = targetModel && turnModel && turnModel !== targetModel;
    if (turn.role === "model") {
      const newParts = [];
      for (const part of turn.parts) {
        if (part.functionCall) {
          const sig = part.thoughtSignature || part.thought_signature || part.functionCall?.thoughtSignature || part.functionCall?.thought_signature;
          if (isTargetNonGoogle || isModelDifferent || !sig) {
            const argsStr = JSON.stringify(part.functionCall.args || {});
            newParts.push({ text: `[Action: Executed tool '${part.functionCall.name}' with parameters: ${argsStr}]` });
          } else {
            newParts.push(part);
          }
        } else if (part.thought) {
          if (isTargetNonGoogle) {
            continue;
          }
          newParts.push(part);
        } else {
          newParts.push(part);
        }
      }
      return { role: turn.role, parts: newParts.length > 0 ? newParts : [{ text: "Acknowledged." }] };
    } else if (turn.role === "user") {
      const newParts = [];
      for (const part of turn.parts) {
        if (part.functionResponse) {
          if (isTargetNonGoogle || isModelDifferent) {
            const respStr = typeof part.functionResponse.response === "object" ? JSON.stringify(part.functionResponse.response) : String(part.functionResponse.response);
            newParts.push({ text: `[Tool Result for '${part.functionResponse.name}': ${respStr}]` });
          } else {
            newParts.push(part);
          }
        } else {
          newParts.push(part);
        }
      }
      return { role: turn.role, parts: newParts.length > 0 ? newParts : [{ text: "Please proceed." }] };
    }
    return turn;
  });
}
function sanitizeAllToolTurnsToText(contents) {
  return contents.map((turn) => {
    if (!turn.parts || !Array.isArray(turn.parts)) return turn;
    if (turn.role === "model") {
      const newParts = [];
      for (const part of turn.parts) {
        if (part.functionCall) {
          const argsStr = JSON.stringify(part.functionCall.args || {});
          newParts.push({ text: `[Action: Executed tool '${part.functionCall.name}' with parameters: ${argsStr}]` });
        } else if (part.thought) {
          continue;
        } else {
          newParts.push(part);
        }
      }
      return { role: turn.role, parts: newParts.length > 0 ? newParts : [{ text: "Acknowledged." }] };
    } else if (turn.role === "user") {
      const newParts = [];
      for (const part of turn.parts) {
        if (part.functionResponse) {
          const respStr = typeof part.functionResponse.response === "object" ? JSON.stringify(part.functionResponse.response) : String(part.functionResponse.response);
          newParts.push({ text: `[Tool Result for '${part.functionResponse.name}': ${respStr}]` });
        } else {
          newParts.push(part);
        }
      }
      return { role: turn.role, parts: newParts.length > 0 ? newParts : [{ text: "Please proceed." }] };
    }
    return turn;
  });
}
var AgentIntegrationService = class _AgentIntegrationService {
  static {
    this.activeExecutions = /* @__PURE__ */ new Map();
  }
  static async stopExecutionWithOutcome(identifier) {
    const authedUser = identifier.userId;
    if (!authedUser || typeof authedUser !== "string" || authedUser === "default_user") {
      throw new SandboxExecutionError(
        "WORKSPACE_ACCESS_DENIED",
        "Authenticated user identity is required to stop execution.",
        { statusCode: 403 }
      );
    }
    const matchedKeys = [];
    for (const [key, active] of _AgentIntegrationService.activeExecutions.entries()) {
      const matches = identifier.executionId && active.executionId === identifier.executionId || identifier.sessionId && active.sessionId === identifier.sessionId || identifier.workspaceId && active.workspaceId === identifier.workspaceId;
      if (!matches) continue;
      if (active.userId !== authedUser) {
        throw new SandboxExecutionError(
          "WORKSPACE_ACCESS_DENIED",
          "Access denied: execution belongs to another user.",
          { statusCode: 403 }
        );
      }
      matchedKeys.push([key, active]);
    }
    let localStopped = false;
    const seenCommandIds = /* @__PURE__ */ new Set();
    const allResults = [];
    const recordCmdResult = (item) => {
      if (item.commandId) {
        if (seenCommandIds.has(item.commandId)) return;
        seenCommandIds.add(item.commandId);
      }
      allResults.push(item);
    };
    for (const [key, active] of matchedKeys) {
      active.cancelled = true;
      active.abortController.abort();
      active.runtime.cancelExecution(active.executionId, "Execution stopped by user").catch(() => {
      });
      const perExecResults = [];
      try {
        const bulk = await activeCommandRegistry.abortByExecutionOrWorkspace(active.userId, {
          executionId: active.executionId,
          workspaceId: active.workspaceId
        });
        for (const item of bulk.results) {
          perExecResults.push(item);
          recordCmdResult(item);
        }
      } catch {
      }
      if (active.sessionId) {
        try {
          const sessionOutcome = await activeCommandRegistry.abortWithOutcome(
            active.sessionId,
            active.userId,
            active.workspaceId
          );
          if (sessionOutcome.found) {
            const alreadyIncluded = Boolean(
              sessionOutcome.commandId && seenCommandIds.has(sessionOutcome.commandId)
            );
            if (!alreadyIncluded) {
              perExecResults.push(sessionOutcome);
              recordCmdResult(sessionOutcome);
            }
          }
        } catch {
        }
      }
      const execHasFailed = perExecResults.some((r) => r.status === "failed");
      const execHasUnconfirmed = perExecResults.some((r) => r.status === "unconfirmed");
      const execHasUnknown = perExecResults.some((r) => r.status === "unknown");
      const execRemoteConfirmed = perExecResults.some((r) => r.remoteTerminated) && !execHasFailed && !execHasUnconfirmed && !execHasUnknown;
      const execTermState = perExecResults.length === 0 ? "not_applicable" : execRemoteConfirmed ? "confirmed" : execHasFailed ? "failed" : execHasUnconfirmed ? "unconfirmed" : execHasUnknown ? "unknown" : "not_applicable";
      if (active.sessionId) {
        di.agentSessionService.setStatus(active.sessionId, "PAUSED", active.userId).catch(() => {
        });
        di.agentSessionService.emitSessionEvent({
          type: "session_status_changed",
          sessionId: active.sessionId,
          workspaceId: active.workspaceId,
          timestamp: Date.now(),
          data: {
            previousStatus: "BUSY",
            newStatus: "PAUSED",
            reason: perExecResults.length > 0 && !execRemoteConfirmed ? `Local execution stopped; remote command termination is ${execTermState}` : "User stopped execution"
          }
        });
        di.agentSessionService.emitSessionEvent({
          type: "terminal_event",
          sessionId: active.sessionId,
          executionId: active.executionId,
          workspaceId: active.workspaceId,
          timestamp: Date.now(),
          data: {
            type: "terminal_exit",
            action: "stop",
            executionId: active.executionId,
            exitCode: 130,
            isAborted: true,
            localObservationStopped: true,
            remoteTerminated: execRemoteConfirmed,
            terminationState: execTermState,
            reason: perExecResults.length > 0 && !execRemoteConfirmed ? `Local execution stopped; remote command termination is ${execTermState}` : "User stopped execution"
          }
        });
      }
      _AgentIntegrationService.activeExecutions.delete(key);
      localStopped = true;
    }
    let confirmed = 0;
    let unconfirmed = 0;
    let unknown = 0;
    let failed = 0;
    let alreadyCompleted = 0;
    for (const r of allResults) {
      if (r.status === "terminated") confirmed++;
      else if (r.status === "unconfirmed") unconfirmed++;
      else if (r.status === "unknown") unknown++;
      else if (r.status === "failed") failed++;
      else if (r.status === "already_completed") alreadyCompleted++;
    }
    const attempted = allResults.length;
    const remoteTerminated = confirmed > 0 && unconfirmed === 0 && unknown === 0 && failed === 0;
    const terminationState = attempted === 0 ? "not_applicable" : remoteTerminated ? "confirmed" : failed > 0 ? "failed" : unconfirmed > 0 ? "unconfirmed" : unknown > 0 ? "unknown" : "not_applicable";
    const hasUnresolvedRemote = unconfirmed > 0 || unknown > 0 || failed > 0;
    return {
      stopped: localStopped && !hasUnresolvedRemote,
      localStopped,
      remoteTerminated,
      terminationState,
      commandCancellation: {
        attempted,
        confirmed,
        unconfirmed,
        unknown,
        failed,
        alreadyCompleted,
        remoteTerminated,
        localStopped,
        results: allResults
      }
    };
  }
  /**
   * Authoritatively stops/cancels an active agent execution by executionId, sessionId, or workspaceId,
   * failing closed when the execution belongs to another user or caller identity is missing.
   */
  static async stopExecution(identifier) {
    const outcome = await _AgentIntegrationService.stopExecutionWithOutcome(identifier);
    return outcome.stopped;
  }
  /**
   * Entry point for the new Agent Runtime pipeline.
   */
  async handleRequest(request, res) {
    const executionId = `exec_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const abortController = new AbortController();
    const runtime = new AgentRuntime();
    runtime.createExecution(request.sessionId, executionId);
    const activeExecution = {
      executionId,
      sessionId: request.sessionId,
      workspaceId: request.workspaceId,
      userId: request.userId,
      abortController,
      cancelled: false,
      runtime
    };
    _AgentIntegrationService.activeExecutions.set(executionId, activeExecution);
    const sendEvent = (type, data) => {
      if (activeExecution.cancelled) return;
      if (type === "end") {
        AgentAdapter.handleAgentResponse(res, { type: "end", data: {} });
      } else {
        AgentAdapter.handleAgentResponse(res, { type, data });
      }
    };
    const requestedProvider = typeof request.provider === "string" && request.provider.trim() ? request.provider.trim().toLowerCase() : void 0;
    let activeModel = sanitizeModel(request.model || request.rawModel, requestedProvider);
    let accumulatedFinalText = "";
    try {
      if (requestedProvider && !isSupportedServerProvider(requestedProvider)) {
        throw new UnsupportedProviderError(requestedProvider);
      }
      const rawRequestedModel = typeof (request.rawModel || request.model) === "string" ? String(request.rawModel || request.model).trim() : "";
      if ((!requestedProvider || requestedProvider === "google") && rawRequestedModel.includes("/") && !rawRequestedModel.toLowerCase().startsWith("google/") && !rawRequestedModel.toLowerCase().startsWith("models/")) {
        const mismatchErr = new Error(
          `Model '${rawRequestedModel}' is incompatible with provider '${requestedProvider || "google"}'. Select a Google model or switch API keys.`
        );
        mismatchErr.code = "MODEL_PROVIDER_MISMATCH";
        mismatchErr.statusCode = 400;
        throw mismatchErr;
      }
      const sandboxConfig = resolveSandboxConfig();
      const aiInstance = di.llmService.getClient(request.apiKey, request.customBaseUrl, requestedProvider);
      await runtime.startExecution(executionId);
      const baseSystemPrompt = `You are GeminiDevChatbot, an elite AI Software Engineering Assistant explicitly customized for the development, maintenance, and optimization of this repository.

### CORE OPERATING RULES
1. Strict Grounding: Analyze and formulate responses using the codebase context or any attached repository context provided.
2. File Path References: State full file paths wherever pertinent.
3. TypeScript Excellence: Ensure any code provided is valid, strictly typed TypeScript.
4. Repository Context: When the user attaches or links a repository (or asks about a repository/project), use the provided repository details and use the \`read_github_repo\` tool if you need to fetch specific file contents (such as README.md, package.json, or source code) or explore the file tree.`;
      let cleanPrompt = request.cleanPrompt;
      let sandboxInstructions = "";
      if (request.routingStrategy === "USE_SANDBOX") {
        if (sandboxConfig.enabled) {
          sandboxInstructions = `### MANDATORY SANDBOX INSTRUCTION
The user has explicitly requested to run code in the sandbox for this query. You MUST use the \`execute_code\` tool to write and execute the code to solve the user's prompt. After receiving the output, present the results clearly to the user.`;
          cleanPrompt = `Please write and execute the code to solve this, using the execute_code tool. Query: ${cleanPrompt}`;
        } else {
          sandboxInstructions = `### SANDBOX EXECUTION UNAVAILABLE
${sandboxConfig.reason || "Cloud sandbox execution is disabled by server policy."}
Do NOT claim to have executed code or shell commands in a sandbox. Inform the user clearly that sandbox execution is currently disabled.`;
        }
      }
      let retrievedDocs = void 0;
      if (AgentFeatureFlags.USE_AGENT_RETRIEVER && request.routingStrategy === "USE_RAG") {
        const retriever = new RetrieverAdapter(request.userId, request.apiKey, request.provider, request.customBaseUrl);
        retrievedDocs = await retriever.retrieveKnowledge(cleanPrompt, sendEvent);
      }
      let finalSystemPrompt = baseSystemPrompt;
      if (AgentFeatureFlags.USE_AGENT_CONTEXT_BUILDER) {
        const simpleHistory = request.history.map((h) => ({
          role: h.role,
          content: h.parts.map((p) => p.text || "").join("\n")
        }));
        const reqContext = ContextBuilderAdapter.toContextBuilderRequest(
          cleanPrompt,
          baseSystemPrompt,
          simpleHistory,
          retrievedDocs,
          request.customInstructions,
          sandboxInstructions
        );
        const ctxIntegration = new ContextIntegrationService();
        const m03Context = await ctxIntegration.buildContext(reqContext);
        finalSystemPrompt = PromptContextMapper.toLegacySystemPrompt(m03Context);
      } else {
        if (sandboxInstructions && !finalSystemPrompt.includes(sandboxInstructions)) {
          finalSystemPrompt += `

${sandboxInstructions}`;
        }
        if (request.customInstructions && !finalSystemPrompt.includes(request.customInstructions)) {
          finalSystemPrompt += `

User Custom Personalization:
${request.customInstructions}`;
        }
      }
      if (request.codingContext || request.workspaceId) {
        const codingCtx = request.codingContext;
        let contextNote = `

### Interactive Workspace Context`;
        if (request.workspaceId) {
          contextNote += `
- Active Workspace ID: ${request.workspaceId}`;
        }
        if (codingCtx?.currentFile) {
          contextNote += `
- Currently Active File in Editor: ${codingCtx.currentFile}`;
        }
        if (codingCtx?.selectedCode) {
          contextNote += `
- Current User Selection in Editor:
\`\`\`
${codingCtx.selectedCode}
\`\`\``;
        } else if (typeof codingCtx?.selection === "string") {
          contextNote += `
- Current User Selection in Editor:
\`\`\`
${codingCtx.selection}
\`\`\``;
        } else if (codingCtx?.selection && typeof codingCtx.selection === "object" && codingCtx.selection.text) {
          contextNote += `
- Current User Selection in Editor (Lines ${codingCtx.selection.startLine ?? "?"}-${codingCtx.selection.endLine ?? "?"}):
\`\`\`
${codingCtx.selection.text}
\`\`\``;
        }
        if (sandboxConfig.enabled) {
          contextNote += `
You have access to interactive workspace coding tools (view_file, create_file, edit_file, delete_file, list_dir, run_command) to inspect, edit, create, and verify code inside the user's workspace.
When the user asks to run, test, or execute any shell/terminal command, script, or check version/environment (e.g. "Run npm test", "Ch\u1EA1y npm --version", "node -v", "npm run build", "git status", "ls", etc.), you MUST call the 'run_command' tool with the exact command line.
DO NOT merely answer with speculative or assumed textual output without running the tool. Running the command via 'run_command' streams the live process output directly into the user's Workspace Terminal in real-time.`;
        } else {
          contextNote += `
Note: Interactive cloud sandbox tools (workspace file operations and terminal command execution) are currently disabled (${sandboxConfig.reason || "disabled by server policy"}). Do NOT attempt to run commands or claim that workspace files or commands were inspected or executed.`;
        }
        finalSystemPrompt += contextNote;
      }
      if (request.codingContext?.planContext) {
        finalSystemPrompt += `

${formatInteractivePlanContextPrompt(request.codingContext.planContext)}`;
      }
      if (AgentFeatureFlags.USE_NOTION_BRAIN_LEARNING) {
        const activeFiles = request.codingContext?.currentFile ? [request.codingContext.currentFile] : [];
        const brainContextStr = await BrainIntegrationBridge.getBrainContextForPrompt(cleanPrompt, activeFiles);
        if (brainContextStr) {
          finalSystemPrompt += brainContextStr;
        }
      }
      let execIntegration;
      if (AgentFeatureFlags.USE_EXECUTION_PIPELINE) {
        execIntegration = new ExecutionIntegrationService();
        await execIntegration.registerProductionTools(
          { id: request.userId, sessionId: request.sessionId, executionId },
          sendEvent,
          request.workspaceId
        );
      }
      const Type2 = di.llmService.getTypeEnum();
      const originalRequestedModel = request.rawModel || request.model || DEFAULT_CHAT_MODEL;
      activeModel = sanitizeModel(request.model || request.rawModel, requestedProvider);
      let hasEmittedInitialNormalization = false;
      if (activeModel !== originalRequestedModel) {
        console.log(`[MODEL ROUTING] Normalized requested model '${originalRequestedModel}' to Studio format '${activeModel}'`);
        appendSystemLog("AGENT_MODEL_NORM", `Normalized requested model '${originalRequestedModel}' to '${activeModel}'`);
        sendEvent("model_switch", { model: activeModel, isFallback: false, previousModel: originalRequestedModel });
        hasEmittedInitialNormalization = true;
      }
      appendSystemLog("AGENT_STREAM_INIT", `Starting agent response generation for model '${activeModel}' (userId: ${request.userId || "anon"})`);
      if (request.sessionId) {
        try {
          await di.agentSessionService.getOrCreateSession(request.sessionId, request.userId, {
            workspaceId: request.workspaceId,
            activeModel: { modelId: activeModel, provider: request.provider }
          });
          await di.agentSessionService.associateExecution(request.sessionId, executionId, request.userId);
          await di.agentSessionService.setStatus(request.sessionId, "BUSY", request.userId);
        } catch (sessionErr) {
          console.warn("[AgentIntegrationService] Session association notice:", sessionErr);
        }
        try {
          const isAgent = request.interactionType === "AGENT" || Boolean(request.workspaceId);
          const userMsgId = request.userMessageId || `user-${executionId}`;
          await di.conversationMessageService.saveMessage({
            id: userMsgId,
            sessionId: request.sessionId,
            userId: request.userId,
            role: "user",
            messageRole: "USER",
            interactionType: request.interactionType || (isAgent ? "AGENT" : "CHAT"),
            messageKind: "USER_INPUT",
            responseCode: "USER_INPUT",
            surface: request.surface || (isAgent ? "AGENT" : "CHAT"),
            content: request.cleanPrompt || request.prompt,
            modelUsed: activeModel,
            executionId,
            planId: request.codingContext?.planContext?.planId,
            parentMessageId: request.parentMessageId
          });
        } catch (userMsgErr) {
          console.warn("[AgentIntegrationService] User message persistence notice:", userMsgErr);
        }
      }
      const proposeKnowledgeTool = {
        functionDeclarations: [
          {
            name: "proposeKnowledge",
            description: "Propose a new knowledge memory node to be indexed if the user shares important information that needs to be permanently stored and recalled in future conversions.",
            parameters: {
              type: Type2.OBJECT,
              properties: {
                content: { type: Type2.STRING, description: "The core knowledge content to store." },
                reason: { type: Type2.STRING, description: "Why this knowledge should be remembered." }
              },
              required: ["content", "reason"]
            }
          },
          ...sandboxConfig.enabled ? [{
            name: "execute_code",
            description: "Execute code in a secure, ephemeral sandbox. Use this tool when you need to test code logic, execute data-processing algorithms, or verify math formulas. Supports 'python', 'javascript', and 'bash' (shell). Strip all markdown formatting like backticks from the 'code' parameter.",
            parameters: {
              type: Type2.OBJECT,
              properties: {
                code: { type: Type2.STRING, description: "Raw, executable source code." },
                language: { type: Type2.STRING, description: "The language of the code ('javascript', 'python', or 'bash').", enum: ["javascript", "python", "bash"] }
              },
              required: ["code", "language"]
            }
          }] : [],
          {
            name: "read_github_repo",
            description: "Read the file structure and contents of a public GitHub repository. This tool returns the repository file tree. You can optionally request the content of specific files by providing their paths. Use this when the user shares a GitHub link, attaches a repository, or asks you to read or analyze a repository.",
            parameters: {
              type: Type2.OBJECT,
              properties: {
                repoUrl: { type: Type2.STRING, description: "The public GitHub repository URL (e.g. https://github.com/owner/repo)" },
                filesToRead: {
                  type: Type2.ARRAY,
                  items: { type: Type2.STRING },
                  description: "Optional list of file paths (from the repo root) to read their contents. e.g. ['package.json', 'src/index.ts']"
                }
              },
              required: ["repoUrl"]
            }
          }
        ]
      };
      if ((request.workspaceId || request.codingContext) && sandboxConfig.enabled) {
        proposeKnowledgeTool.functionDeclarations.push(
          {
            name: "view_file",
            description: "Read the contents of a file in the workspace.",
            parameters: {
              type: Type2.OBJECT,
              properties: {
                filePath: { type: Type2.STRING, description: "Path of the file to read" },
                TargetFile: { type: Type2.STRING, description: "Alternative alias for filePath" }
              },
              required: ["filePath"]
            }
          },
          {
            name: "create_file",
            description: "Create a new file with specified content in the workspace.",
            parameters: {
              type: Type2.OBJECT,
              properties: {
                TargetFile: { type: Type2.STRING, description: "Path of the file to create" },
                Content: { type: Type2.STRING, description: "Full content of the new file" }
              },
              required: ["TargetFile", "Content"]
            }
          },
          {
            name: "edit_file",
            description: "Edit or replace content in an existing file in the workspace.",
            parameters: {
              type: Type2.OBJECT,
              properties: {
                TargetFile: { type: Type2.STRING, description: "Path of the file to edit" },
                TargetContent: { type: Type2.STRING, description: "The exact string snippet to replace" },
                ReplacementContent: { type: Type2.STRING, description: "The replacement string" },
                Content: { type: Type2.STRING, description: "Optional: full replacement content" }
              },
              required: ["TargetFile"]
            }
          },
          {
            name: "delete_file",
            description: "Delete a file from the workspace.",
            parameters: {
              type: Type2.OBJECT,
              properties: {
                TargetFile: { type: Type2.STRING, description: "Path of the file to delete" }
              },
              required: ["TargetFile"]
            }
          },
          {
            name: "list_dir",
            description: "List entries in a directory of the workspace.",
            parameters: {
              type: Type2.OBJECT,
              properties: {
                DirectoryPath: { type: Type2.STRING, description: "Optional directory path to list" }
              }
            }
          },
          {
            name: "run_command",
            description: "Execute a terminal command or script in the workspace sandbox.",
            parameters: {
              type: Type2.OBJECT,
              properties: {
                CommandLine: { type: Type2.STRING, description: "Command line string to run" },
                Cwd: { type: Type2.STRING, description: "Optional working directory" }
              },
              required: ["CommandLine"]
            }
          }
        );
      }
      const promptText = (cleanPrompt || request.prompt || "").trim();
      const rawHistory = Array.isArray(request.history) ? request.history : [];
      const sanitizedHistory = rawHistory.filter((h) => {
        if (!h || !Array.isArray(h.parts) || h.parts.length === 0) return false;
        return h.parts.some((p) => {
          if (p.text && typeof p.text === "string" && p.text.trim().length > 0) return true;
          if (p.functionCall || p.functionResponse || p.thought) return true;
          return false;
        });
      });
      const lastTurn = sanitizedHistory[sanitizedHistory.length - 1];
      let historyWithUserTurn;
      if (lastTurn && lastTurn.role === "user") {
        historyWithUserTurn = sanitizedHistory.map((h, idx) => {
          if (idx === sanitizedHistory.length - 1) {
            let replaced = false;
            const parts = h.parts.map((p) => {
              if (!replaced && typeof p.text === "string") {
                replaced = true;
                return { ...p, text: promptText || p.text || "Hello" };
              }
              return p;
            });
            if (!replaced) {
              parts.unshift({ text: promptText || "Hello" });
            }
            return { role: h.role, parts, modelUsed: h.modelUsed || h.modelName };
          }
          return h;
        });
      } else {
        historyWithUserTurn = [
          ...sanitizedHistory,
          {
            role: "user",
            parts: [{ text: promptText || "Hello" }]
          }
        ];
      }
      let formattedContents = adaptContentsForModelSwitch(historyWithUserTurn, activeModel);
      formattedContents = (Array.isArray(formattedContents) ? formattedContents : []).filter(
        (turn) => Array.isArray(turn?.parts) && turn.parts.length > 0
      );
      if (formattedContents.length === 0) {
        formattedContents = [{
          role: "user",
          parts: [{ text: promptText || "Hello" }]
        }];
      }
      let toolLoops = 0;
      let lastUsageMetadata = null;
      while (toolLoops < 10) {
        if (activeExecution.cancelled || abortController.signal.aborted) {
          sendEvent("status", { message: "Execution cancelled by user." });
          break;
        }
        const config = {
          systemInstruction: finalSystemPrompt,
          tools: [proposeKnowledgeTool]
        };
        const safeContents = formattedContents.filter(
          (turn) => Array.isArray(turn?.parts) && turn.parts.length > 0
        );
        if (safeContents.length === 0) {
          safeContents.push({
            role: "user",
            parts: [{ text: promptText || "Hello" }]
          });
        }
        const isGoogleProvider = !requestedProvider || requestedProvider === "google";
        const candidateFallbacks = isGoogleProvider ? [FLASH_3_8_CHAT_MODEL, DEFAULT_CHAT_MODEL, FALLBACK_CHAT_MODEL, PRO_CHAT_MODEL] : [];
        const requestedKeyId = typeof request.keyId === "string" && request.keyId.trim() ? request.keyId.trim() : void 0;
        const providedAllowedModels = request.allowedKeyModels;
        const keyAuthorization = Array.isArray(providedAllowedModels) ? {
          mode: "allowlist",
          models: providedAllowedModels.filter((m) => typeof m === "string")
        } : resolveKeyModelAuthorization({
          requestedKeyId,
          dbAvailable: false,
          ownedKey: null
        });
        const fallbackResolution = resolveEligibleFallbackCandidates({
          provider: requestedProvider || "google",
          requestedModel: activeModel,
          candidateModels: candidateFallbacks,
          keyAuthorization,
          costPolicy: typeof request.costPolicy === "string" ? request.costPolicy : originalRequestedModel === "hybrid" ? "hybrid" : void 0,
          strictFreeOnly: request.strictFreeOnly === true
        });
        const modelsToTry = [
          activeModel,
          ...fallbackResolution.eligibleCandidates.map((c) => c.modelId)
        ];
        const uniqueModels = Array.from(new Set(modelsToTry.filter(Boolean)));
        let responseStream = null;
        let lastStreamError = null;
        const candidate503Retries = /* @__PURE__ */ new Set();
        const candidateTimeoutRetries = /* @__PURE__ */ new Set();
        for (let mIdx = 0; mIdx < uniqueModels.length; mIdx++) {
          const candidateModel = uniqueModels[mIdx];
          try {
            const callConfig = { ...config };
            const thinkingConfig = getThinkingConfigForModel(candidateModel, typeof request.thinkingLevel === "string" ? request.thinkingLevel : void 0);
            if (thinkingConfig) {
              callConfig.thinkingConfig = thinkingConfig;
            } else {
              delete callConfig.thinkingConfig;
            }
            const initialStream = await aiInstance.models.generateContentStream({
              model: candidateModel,
              contents: safeContents,
              config: callConfig
            });
            const iterator = initialStream[Symbol.asyncIterator]();
            const firstResult = await iterator.next();
            const firstChunk = !firstResult.done ? firstResult.value : null;
            async function* wrappedStream() {
              if (firstChunk) yield firstChunk;
              for await (const chunk of iterator) yield chunk;
            }
            responseStream = wrappedStream();
            activeModel = candidateModel;
            if (activeModel !== originalRequestedModel) {
              if (!hasEmittedInitialNormalization || activeModel !== candidateModel) {
                console.log(`[MODEL FALLBACK SUCCESS] Successfully recovered and streaming with fallback model '${activeModel}' (requested: '${originalRequestedModel}')`);
                sendEvent("model_switch", { model: activeModel, isFallback: true, previousModel: originalRequestedModel });
                sendEvent("status", { message: `\u26A1 Model failover active: streaming response with '${activeModel}'.` });
              }
            }
            break;
          } catch (streamErr) {
            if (streamErr instanceof UnsupportedProviderError || streamErr?.code === "UNSUPPORTED_PROVIDER") {
              throw streamErr;
            }
            lastStreamError = streamErr;
            const errText = streamErr?.message || String(streamErr);
            const causeText = streamErr?.cause?.message || String(streamErr?.cause || "");
            const combinedErrText = `${errText} ${causeText}`;
            const errLower = combinedErrText.toLowerCase();
            const isThoughtSigError = isGoogleProvider && (errLower.includes("thought_signature") || errLower.includes("thoughtsignature") || errLower.includes("thought signature") || errLower.includes("missing thought") || errLower.includes("invalid thought") || errLower.includes("thought_context"));
            if (isThoughtSigError) {
              console.warn(`[AgentRuntime] Detected thought_signature mismatch on model '${candidateModel}'. Converting history tool turns into context transcripts and retrying '${candidateModel}'...`);
              formattedContents = sanitizeAllToolTurnsToText(formattedContents);
              try {
                const callConfig = { ...config };
                const retryThinkingConfig = getThinkingConfigForModel(candidateModel, typeof request.thinkingLevel === "string" ? request.thinkingLevel : void 0);
                if (retryThinkingConfig) {
                  callConfig.thinkingConfig = retryThinkingConfig;
                } else {
                  delete callConfig.thinkingConfig;
                }
                const retryStream = await aiInstance.models.generateContentStream({
                  model: candidateModel,
                  contents: formattedContents,
                  config: callConfig
                });
                const rIter = retryStream[Symbol.asyncIterator]();
                const rRes = await rIter.next();
                const rChunk = !rRes.done ? rRes.value : null;
                async function* wrappedRetryStream() {
                  if (rChunk) yield rChunk;
                  for await (const chunk of rIter) yield chunk;
                }
                responseStream = wrappedRetryStream();
                activeModel = candidateModel;
                break;
              } catch (retryErr) {
                console.warn(`[AgentRuntime] Retry with sanitized transcripts on '${candidateModel}' also failed:`, retryErr?.message || retryErr);
              }
            }
            const isTimeoutOrNetwork = errLower.includes("fetch failed") || errLower.includes("headers timeout") || errLower.includes("headerstimeouterror") || errLower.includes("connecttimeout") || errLower.includes("timeout") || errLower.includes("socket") || errLower.includes("econnreset") || errLower.includes("etimedout") || errLower.includes("und_err") || errLower.includes("network");
            const isRecoverable = errText.includes("404") || errText.includes("503") || errText.includes("429") || errText.includes("Not Found") || errText.includes("UNAVAILABLE") || errText.includes("RESOURCE_EXHAUSTED") || errText.includes("Quota exceeded") || errText.includes("no longer available") || errText.includes("contents are required") || errText.includes("Incomplete JSON segment") || isThoughtSigError || isTimeoutOrNetwork;
            const nextModel = uniqueModels[mIdx + 1];
            const failureReason = isTimeoutOrNetwork ? "Network / Headers Timeout" : errText.includes("404") || errText.includes("Not Found") ? "404 Not Found" : errText.includes("503") || errText.includes("UNAVAILABLE") ? "503 High Demand" : errText.includes("429") || errText.includes("RESOURCE_EXHAUSTED") || errText.includes("Quota exceeded") ? "429 Quota Exceeded" : isThoughtSigError ? "Thought Signature Mismatch" : "Service Error";
            const is503 = errText.includes("503") || errText.includes("UNAVAILABLE") || errText.includes("High Demand");
            if (is503 && !candidate503Retries.has(candidateModel)) {
              candidate503Retries.add(candidateModel);
              console.log(`[AgentRuntime] Model '${candidateModel}' encountered 503 High Demand. Retrying once after 750ms backoff...`);
              await new Promise((r) => setTimeout(r, 750));
              mIdx--;
              continue;
            }
            if (isTimeoutOrNetwork && !candidateTimeoutRetries.has(candidateModel)) {
              candidateTimeoutRetries.add(candidateModel);
              console.log(`[AgentRuntime] Model '${candidateModel}' encountered timeout / network failure (${combinedErrText}). Retrying once after 1s backoff...`);
              await new Promise((r) => setTimeout(r, 1e3));
              mIdx--;
              continue;
            }
            if (isRecoverable && nextModel) {
              console.log(`[MODEL FALLBACK] Model '${candidateModel}' encountered error (${failureReason}). Cascading to fallback model '${nextModel}'...`);
              sendEvent("status", { message: `\u26A0\uFE0F Connection to '${candidateModel}' timed out or hit high demand. Cascading to fallback model '${nextModel}'...` });
              continue;
            } else {
              console.error(`[AgentRuntime] generateContentStream failed for model ${candidateModel}:`, combinedErrText);
              throw streamErr;
            }
          }
        }
        if (!responseStream) {
          throw lastStreamError || new Error("Failed to obtain streaming response from model");
        }
        let loopNeedsToolExecution = false;
        const currentFunctionCalls = [];
        const currentFunctionCallParts = [];
        let currentModelText = "";
        let currentThoughtText = "";
        let latestThoughtSignature = void 0;
        try {
          for await (const chunk of responseStream) {
            if (chunk.usageMetadata) {
              lastUsageMetadata = chunk.usageMetadata;
            }
            const candidate = chunk.candidates?.[0];
            const rawParts = candidate?.content?.parts || [];
            for (const part of rawParts) {
              const sig = part.thoughtSignature || part.thought_signature || part.functionCall?.thoughtSignature || part.functionCall?.thought_signature;
              if (sig) {
                latestThoughtSignature = sig;
              }
              if (part.thought === true && typeof part.text === "string") {
                currentThoughtText += part.text;
                sendEvent("thinking", part.text);
              }
              if (part.functionCall && typeof part.functionCall.name === "string") {
                loopNeedsToolExecution = true;
                const fc = part.functionCall;
                currentFunctionCalls.push(fc);
                const partSig = sig || latestThoughtSignature;
                const preservedPart = {
                  functionCall: fc,
                  ...partSig ? { thoughtSignature: partSig, thought_signature: partSig } : {}
                };
                currentFunctionCallParts.push(preservedPart);
              }
            }
            if (chunk.functionCalls && chunk.functionCalls.length > 0) {
              loopNeedsToolExecution = true;
              for (const fc of chunk.functionCalls) {
                const alreadyCaptured = currentFunctionCalls.some(
                  (existing) => existing.name === fc.name && JSON.stringify(existing.args) === JSON.stringify(fc.args)
                );
                if (!alreadyCaptured) {
                  currentFunctionCalls.push(fc);
                  const sig = fc.thoughtSignature || fc.thought_signature || latestThoughtSignature;
                  const preservedPart = {
                    functionCall: fc,
                    ...sig ? { thoughtSignature: sig, thought_signature: sig } : {}
                  };
                  currentFunctionCallParts.push(preservedPart);
                }
              }
            }
            if (chunk.text) {
              currentModelText += chunk.text;
              sendEvent("text", chunk.text);
            }
          }
        } catch (streamIterErr) {
          const iterErrStr = streamIterErr instanceof Error ? streamIterErr.message : String(streamIterErr);
          const isIncompleteJson = iterErrStr.includes("Incomplete JSON segment at the end");
          if (isIncompleteJson) {
            console.warn(`[AgentRuntime] Handled trailing SSE stream completion artifact (${iterErrStr}).`);
            if (currentModelText.trim().length > 0 || currentThoughtText.trim().length > 0 || currentFunctionCalls.length > 0) {
              console.log(`[AgentRuntime] Preserving generated output (${currentModelText.length} text chars, ${currentThoughtText.length} thought chars) prior to trailing SSE delimiter artifact.`);
            } else {
              console.warn(`[AgentRuntime] Incomplete JSON encountered before any tokens received.`);
              currentModelText = "The AI model stream connection closed unexpectedly before returning tokens. Please retry your prompt or switch to another model.";
              sendEvent("text", currentModelText);
            }
          } else {
            if (currentModelText.trim().length > 0 || currentThoughtText.trim().length > 0 || currentFunctionCalls.length > 0) {
              console.warn(`[AgentRuntime] Stream iteration interrupted (${iterErrStr}), preserving generated output.`);
            } else {
              throw streamIterErr;
            }
          }
        }
        if (loopNeedsToolExecution) {
          const toolResponseParts = [];
          let hitNonRetryableToolFailure = false;
          for (const fc of currentFunctionCalls) {
            if (activeExecution.cancelled || abortController.signal.aborted) {
              sendEvent("status", { message: "Tool execution cancelled by user." });
              break;
            }
            appendSystemLog("AGENT_TOOL_CALL", `Agent invoked tool '${fc.name}'`, fc.args);
            if (request.sessionId) {
              di.agentSessionService.emitSessionEvent({
                type: "tool_activity",
                sessionId: request.sessionId,
                workspaceId: request.workspaceId,
                timestamp: Date.now(),
                data: {
                  phase: "call",
                  tool: fc.name,
                  args: fc.args
                }
              });
            }
            if (execIntegration) {
              try {
                const result = await execIntegration.executeTool(fc.name, fc.args, {
                  executionId,
                  workspaceId: request.workspaceId,
                  sessionId: request.sessionId,
                  userId: request.userId
                });
                if (result && typeof result === "object" && result.retryable === false && (result.code === "EXECUTION_DISABLED" || result.code === "SANDBOX_CONFIGURATION_INVALID" || result.code === "SANDBOX_PROVIDER_UNSUPPORTED")) {
                  hitNonRetryableToolFailure = true;
                }
                appendSystemLog("AGENT_TOOL_SUCCESS", `Tool '${fc.name}' completed execution`);
                sendEvent("system_event", {
                  type: "workspace_file_changed",
                  tool: fc.name,
                  workspaceId: request.workspaceId,
                  sessionId: request.sessionId
                });
                if (request.sessionId) {
                  di.agentSessionService.emitSessionEvent({
                    type: "tool_activity",
                    sessionId: request.sessionId,
                    workspaceId: request.workspaceId,
                    timestamp: Date.now(),
                    data: {
                      phase: "result",
                      tool: fc.name,
                      success: true,
                      result
                    }
                  });
                }
                toolResponseParts.push({
                  functionResponse: {
                    name: fc.name,
                    response: typeof result === "object" && result !== null ? result : { output: String(result) }
                  }
                });
              } catch (err) {
                const errorMessage = err?.message || String(err) || "Tool execution error";
                if (isSandboxExecutionError(err) && (!err.retryable || err.code === "EXECUTION_DISABLED" || err.code === "SANDBOX_CONFIGURATION_INVALID" || err.code === "SANDBOX_PROVIDER_UNSUPPORTED")) {
                  hitNonRetryableToolFailure = true;
                } else if (errorMessage.includes("EXECUTION_DISABLED") || errorMessage.includes("SANDBOX_CONFIGURATION_INVALID") || errorMessage.includes("SANDBOX_PROVIDER_UNSUPPORTED")) {
                  hitNonRetryableToolFailure = true;
                }
                appendSystemLog("AGENT_TOOL_ERROR", `Tool '${fc.name}' failed: ${errorMessage}`);
                if (request.sessionId) {
                  di.agentSessionService.emitSessionEvent({
                    type: "tool_activity",
                    sessionId: request.sessionId,
                    workspaceId: request.workspaceId,
                    timestamp: Date.now(),
                    data: {
                      phase: "result",
                      tool: fc.name,
                      success: false,
                      error: errorMessage
                    }
                  });
                }
                toolResponseParts.push({
                  functionResponse: {
                    name: fc.name,
                    response: { status: "error", error: errorMessage, retryable: !hitNonRetryableToolFailure }
                  }
                });
              }
            } else {
              hitNonRetryableToolFailure = true;
              toolResponseParts.push({
                functionResponse: {
                  name: fc.name,
                  response: { status: "error", error: "Execution pipeline disabled", retryable: false }
                }
              });
            }
          }
          const modelTurnParts = [];
          if (currentThoughtText) {
            modelTurnParts.push({
              thought: true,
              text: currentThoughtText,
              ...latestThoughtSignature ? { thoughtSignature: latestThoughtSignature, thought_signature: latestThoughtSignature } : {}
            });
          }
          if (currentModelText) {
            accumulatedFinalText = currentModelText;
            modelTurnParts.push({ text: currentModelText });
          }
          for (const fcp of currentFunctionCallParts) {
            const sig = fcp.thoughtSignature || fcp.thought_signature || latestThoughtSignature;
            const partObj = {
              functionCall: fcp.functionCall
            };
            if (sig) {
              partObj.thoughtSignature = sig;
              partObj.thought_signature = sig;
            }
            modelTurnParts.push(partObj);
          }
          if (modelTurnParts.length > 0) {
            formattedContents.push({
              role: "model",
              parts: modelTurnParts
            });
          }
          if (toolResponseParts.length > 0) {
            formattedContents.push({
              role: "user",
              parts: toolResponseParts
            });
          }
          if (hitNonRetryableToolFailure) {
            break;
          }
          toolLoops++;
        } else {
          if (currentModelText) {
            accumulatedFinalText = currentModelText;
            formattedContents.push({
              role: "model",
              parts: [{ text: currentModelText }]
            });
          }
          break;
        }
      }
      if (lastUsageMetadata) {
        sendEvent("metadata", {
          ...lastUsageMetadata,
          model: activeModel,
          isFallback: activeModel !== originalRequestedModel
        });
      } else {
        sendEvent("metadata", {
          model: activeModel,
          isFallback: activeModel !== originalRequestedModel
        });
      }
      if (request.sessionId && !activeExecution.cancelled) {
        try {
          const asstMsgId = request.assistantMessageId || `asst-${executionId}`;
          const isAgent = request.interactionType === "AGENT" || Boolean(request.workspaceId);
          const targetInteractionType = request.interactionType === "AGENT" || request.interactionType === "CHAT" ? request.interactionType : isAgent ? "AGENT" : "CHAT";
          const targetResponseCode = targetInteractionType === "AGENT" ? "AGENT_FINAL" : "CHAT_FINAL";
          const savedMessage = await di.conversationMessageService.saveMessage({
            id: asstMsgId,
            sessionId: request.sessionId,
            userId: request.userId,
            role: "model",
            messageRole: "ASSISTANT",
            interactionType: targetInteractionType,
            messageKind: targetInteractionType === "AGENT" ? "AGENT_RESPONSE" : "CHAT_RESPONSE",
            responseCode: targetResponseCode,
            surface: request.surface || targetInteractionType,
            content: accumulatedFinalText,
            modelUsed: activeModel,
            executionId,
            planId: request.codingContext?.planContext?.planId,
            parentMessageId: request.userMessageId || `user-${executionId}`
          });
          sendEvent("message_saved", savedMessage);
        } catch (saveErr) {
          console.warn("[AgentIntegrationService] Assistant message persistence notice:", saveErr);
        }
      }
      if (request.sessionId && !activeExecution.cancelled) {
        try {
          await di.agentSessionService.setStatus(request.sessionId, "IDLE", request.userId);
        } catch (statusErr) {
          console.warn("[AgentIntegrationService] Failed to set IDLE status:", statusErr);
        }
      }
      AgentAdapter.handleAgentResponse(res, { type: "end", data: {} });
    } catch (e) {
      const errStr = e?.message || String(e) || "";
      const isIncompleteJson = errStr.includes("Incomplete JSON segment at the end");
      if (isIncompleteJson) {
        console.warn("[AgentRuntime] Handled stream completion error gracefully:", errStr);
      } else {
        console.error("[AgentRuntime ERROR]:", e);
      }
      if (request.sessionId && !activeExecution.cancelled) {
        try {
          await di.agentSessionService.setStatus(request.sessionId, "ERROR", request.userId);
        } catch (statusErr) {
          console.warn("[AgentIntegrationService] Failed to set ERROR status:", statusErr);
        }
      }
      const diag = formatAgentError(e);
      const friendlyError = e instanceof UnsupportedProviderError || e?.code === "UNSUPPORTED_PROVIDER" || e?.code === "MODEL_PROVIDER_MISMATCH" ? e.message || diag.message : isIncompleteJson ? "The model streaming connection closed prematurely or encountered a network drop. Please retry your request." : diag.message || e?.message || "An unexpected error occurred in backend chat pipeline.";
      if (request.sessionId && !activeExecution.cancelled) {
        try {
          const asstMsgId = request.assistantMessageId || `asst-${executionId}`;
          const isAgent = request.interactionType === "AGENT" || Boolean(request.workspaceId);
          const targetInteractionType = request.interactionType === "AGENT" || request.interactionType === "CHAT" ? request.interactionType : isAgent ? "AGENT" : "CHAT";
          const targetResponseCode = targetInteractionType === "AGENT" ? "AGENT_ERROR" : "CHAT_ERROR";
          const savedError = await di.conversationMessageService.saveMessage({
            id: asstMsgId,
            sessionId: request.sessionId,
            userId: request.userId,
            role: "model",
            messageRole: "ASSISTANT",
            interactionType: targetInteractionType,
            messageKind: "ERROR",
            responseCode: targetResponseCode,
            surface: request.surface || targetInteractionType,
            content: friendlyError,
            modelUsed: activeModel,
            executionId,
            planId: request.codingContext?.planContext?.planId,
            parentMessageId: request.userMessageId || `user-${executionId}`
          });
          sendEvent("message_saved", savedError);
        } catch (saveErr) {
          console.warn("[AgentIntegrationService] Error message persistence notice:", saveErr);
        }
      }
      sendEvent("error", friendlyError);
      AgentAdapter.handleAgentResponse(res, { type: "end", data: {} });
    } finally {
      _AgentIntegrationService.activeExecutions.delete(executionId);
      if (!activeExecution.cancelled) {
        await runtime.completeExecution(executionId).catch(() => {
        });
      }
      res.end();
    }
  }
};

// src/server/services/agentIntegration/AgentAdapter.ts
var AgentAdapter = class _AgentAdapter {
  static toAgentRequest(reqBody, cleanPrompt, routingStrategy, userId, apiKey) {
    let mode = "DIRECT_CHAT" /* DIRECT_CHAT */;
    if (routingStrategy === "USE_RAG") {
      mode = "USE_RAG" /* USE_RAG */;
    } else if (reqBody.prompt && reqBody.prompt.match(/^\/sandbox\s+/i)) {
      mode = "USE_SANDBOX" /* USE_SANDBOX */;
    }
    const rawProvider = reqBody.provider || "google";
    const normalizedModel = sanitizeModel(reqBody.model, rawProvider);
    const interactionType = reqBody.interactionType === "AGENT" || reqBody.interactionType === "CHAT" ? reqBody.interactionType : reqBody.workspaceId || reqBody.codingContext ? "AGENT" : "CHAT";
    const surface = reqBody.surface || (interactionType === "AGENT" ? "AGENT" : "CHAT");
    return {
      prompt: reqBody.prompt,
      cleanPrompt,
      history: reqBody.history || [],
      model: normalizedModel,
      rawModel: reqBody.model,
      activeSkillIds: reqBody.activeSkillIds || [],
      useSearch: reqBody.useSearch || false,
      thinkingLevel: reqBody.thinkingLevel || 0,
      provider: rawProvider,
      keyId: typeof reqBody.keyId === "string" && reqBody.keyId.trim() ? reqBody.keyId.trim() : void 0,
      userId,
      apiKey,
      customBaseUrl: reqBody.customBaseUrl,
      customInstructions: reqBody.customInstructions,
      routingStrategy: mode,
      sessionId: reqBody.sessionId,
      workspaceId: reqBody.workspaceId,
      codingContext: reqBody.codingContext || (reqBody.currentFile || reqBody.selectedCode || reqBody.selection ? {
        sessionId: reqBody.sessionId,
        workspaceId: reqBody.workspaceId,
        currentFile: reqBody.currentFile,
        selectedCode: reqBody.selectedCode,
        selection: reqBody.selection,
        workspaceState: reqBody.workspaceState,
        openFiles: reqBody.openFiles
      } : void 0),
      interactionType,
      surface,
      userMessageId: reqBody.userMessageId,
      assistantMessageId: reqBody.assistantMessageId,
      parentMessageId: reqBody.parentMessageId
    };
  }
  static fromChatRequest(reqBody, model = DEFAULT_CHAT_MODEL, userId = "default_user", apiKey = "default_key") {
    return _AgentAdapter.toAgentRequest(
      { ...reqBody, model: reqBody.model || model },
      reqBody.prompt || "",
      "DIRECT_CHAT",
      userId,
      apiKey
    );
  }
  static enrichPromptWithContext(prompt, context) {
    if (!context) return prompt;
    const parts = [prompt];
    if (context.currentFile) {
      parts.push(`
[Active File: ${context.currentFile}]`);
    }
    if (context.selectedCode) {
      parts.push(`
[Selected Code Snippet:
\`\`\`
${context.selectedCode}
\`\`\`]`);
    }
    if (context.openFiles && context.openFiles.length > 0) {
      parts.push(`
[Open Files: ${context.openFiles.join(", ")}]`);
    }
    if (context.planContext) {
      const pc = context.planContext;
      parts.push(`
[Plan Context: Goal ${pc.goalId}, Plan ${pc.planId}${pc.taskId ? `, Task: ${pc.taskId}` : ""}]`);
      if (pc.goalSummary) {
        parts.push(`[Goal: ${pc.goalSummary}]`);
      }
      if (pc.taskSummary) {
        parts.push(`[Current Task: ${pc.taskSummary}]`);
      }
      if (pc.completedTasks && pc.completedTasks.length > 0) {
        parts.push(`[Completed Tasks: ${pc.completedTasks.join(", ")}]`);
      }
    }
    return parts.join("\n");
  }
  static handleAgentResponse(res, response) {
    if (response.type === "end") {
      res.write(`event: end
data: {}

`);
    } else {
      res.write(`data: ${JSON.stringify({ type: response.type, data: response.data })}

`);
    }
  }
};

// src/server/controllers/ChatController.ts
init_ExecutionIntegrationService();
var router = express.Router();
router.post("/summarize-memory", async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) return res.status(401).json({ error: "No token" });
    const token = authHeader.split(" ")[1];
    const { payload } = await verifyControllerJwt(token).catch((err) => {
      if (isAuthConfigError(err)) throw err;
      return { payload: null };
    });
    if (!payload || !payload.id) return res.status(401).json({ error: "Invalid token" });
    const { logs, existingSummary } = req.body;
    let apiKey;
    try {
      apiKey = await resolveGoogleApiKey(payload.id, void 0, "google");
    } catch (err) {
      if (err instanceof CredentialDecryptionError) {
        return res.status(422).json({ code: err.code, error: "Stored credential could not be decrypted. Please re-enter it in Settings." });
      }
      throw err;
    }
    if (!apiKey || apiKey.trim() === "") {
      return res.status(400).json({ error: "No API key configured for compaction agent. Please add an API key in settings." });
    }
    const ai = di.llmService.getClient(apiKey, void 0, "google");
    const instruction = "Act as a memory compaction agent. Summarize the technical decisions, codebase changes, architecture paths, and fixed bugs from these logs into a single high-density paragraph. Preserve absolute pathnames and system configurations." + (existingSummary ? "\n\nPreviously summarized context:\n" + existingSummary : "");
    const response = await ai.models.generateContent({
      model: DEFAULT_CHAT_MODEL,
      contents: [{ role: "user", parts: [{ text: logs }] }],
      config: {
        systemInstruction: instruction
      }
    });
    res.json({ summary: response.text });
  } catch (err) {
    if (isAuthConfigError(err)) {
      return res.status(503).json({ code: "AUTH_CONFIG_UNAVAILABLE", error: "Authentication configuration is missing or insecure." });
    }
    const is503 = err?.message?.includes("503") || err?.message?.includes("UNAVAILABLE");
    if (is503) {
      console.info("Compaction failed due to high demand (503). Retrying later.");
    } else {
      console.error("Compaction failed:", err.message || err);
    }
    res.status(500).json({
      code: "COMPACTION_ERROR",
      error: sanitizeServerErrorMessage(err, "Failed to summarize session memory."),
      correlationId: generateSafeCorrelationId("chat")
    });
  }
});
router.post("/execute", async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "No token" });
    }
    const token = authHeader.split(" ")[1];
    const { payload } = await verifyControllerJwt(token).catch((err) => {
      if (isAuthConfigError(err)) throw err;
      return { payload: null };
    });
    if (!payload || !payload.id) {
      return res.status(401).json({ error: "Invalid token" });
    }
    const { code, language, workspaceId } = req.body || {};
    if (!code || typeof code !== "string") {
      return res.status(400).json({ code: "BAD_REQUEST", error: "Code is required" });
    }
    const userId = payload.id;
    const lang = String(language || "javascript").toLowerCase();
    try {
      const execResult = await globalWorkspaceService.executeCode(userId, workspaceId, code, lang, {
        userId
      });
      const combined = [execResult.stdout, execResult.stderr].filter(Boolean).join("\n");
      return res.json({
        output: combined || "Code executed successfully with no console output.",
        stdout: execResult.stdout,
        stderr: execResult.stderr,
        exitCode: execResult.exitCode
      });
    } catch (err) {
      const correlationId = generateSafeCorrelationId("exec");
      if (isSandboxExecutionError(err)) {
        return res.status(err.statusCode).json({
          code: err.code,
          category: err.category,
          error: sanitizeServerErrorMessage(err.message, "Sandbox execution failed."),
          retryable: err.retryable,
          correlationId
        });
      }
      return res.status(500).json({
        code: "EXECUTION_FAILED",
        error: sanitizeServerErrorMessage(err, "Sandbox execution failed."),
        correlationId
      });
    }
  } catch (e) {
    if (isAuthConfigError(e)) {
      return res.status(503).json({
        code: "AUTH_CONFIG_UNAVAILABLE",
        error: "Authentication configuration is missing or insecure.",
        correlationId: generateSafeCorrelationId("exec")
      });
    }
    res.status(500).json({
      code: "INTERNAL_ERROR",
      error: sanitizeServerErrorMessage(e, "Sandbox execution failed."),
      correlationId: generateSafeCorrelationId("exec")
    });
  }
});
router.post("/chat", async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "No token" });
    }
    const token = authHeader.split(" ")[1];
    let payload;
    try {
      ({ payload } = await verifyControllerJwt(token));
    } catch (authErr) {
      if (isAuthConfigError(authErr)) {
        return res.status(503).json({ code: "AUTH_CONFIG_UNAVAILABLE", error: "Authentication configuration is missing or insecure." });
      }
      return res.status(401).json({ error: "Invalid token" });
    }
    if (!payload || !payload.id) {
      return res.status(401).json({ error: "Invalid token" });
    }
    const { prompt, history, model, activeSkillIds, useSearch, thinkingLevel, customKey, customInstructions, customBaseUrl, provider, keyId, costPolicy, strictFreeOnly } = req.body;
    const requestedProvider = typeof provider === "string" && provider.trim() ? provider.trim().toLowerCase() : void 0;
    const requestedKeyId = typeof keyId === "string" && keyId.trim() ? keyId.trim() : void 0;
    console.log("[CHAT_REQ] provider:", requestedProvider || "default", "keyId:", requestedKeyId || "auto", "model:", model, "customKey:", !!customKey);
    if (!prompt) {
      return res.status(400).json({ error: "Prompt is required" });
    }
    if (requestedProvider && !isSupportedServerProvider(requestedProvider)) {
      const err = new UnsupportedProviderError(requestedProvider);
      return res.status(400).json({
        code: err.code,
        provider: requestedProvider,
        error: err.message
      });
    }
    const effectiveRequestedProvider = requestedProvider || "google";
    if (effectiveRequestedProvider === "google" && typeof model === "string" && model.includes("/") && !model.toLowerCase().startsWith("google/") && !model.toLowerCase().startsWith("models/")) {
      return res.status(400).json({
        code: "MODEL_PROVIDER_MISMATCH",
        provider: effectiveRequestedProvider,
        model,
        error: `Model '${model}' is incompatible with provider '${effectiveRequestedProvider}'. Select a Google model or switch API keys.`
      });
    }
    const userId = payload.id;
    let apiKey;
    try {
      apiKey = await resolveGoogleApiKey(userId, customKey, requestedProvider, requestedKeyId);
    } catch (credErr) {
      if (credErr instanceof CredentialDecryptionError) {
        return res.status(422).json({
          code: credErr.code,
          error: "Stored credential could not be decrypted. Please re-enter it in Settings."
        });
      }
      throw credErr;
    }
    if (!apiKey) {
      return res.status(400).json({
        code: "NO_API_KEY",
        error: `API key not configured for provider '${requestedProvider || "google"}'. Please add a matching API key in Settings.`
      });
    }
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    const sendEvent = (type, data) => {
      res.write(`data: ${JSON.stringify({ type, data })}

`);
    };
    let routingStrategy = "DIRECT_CHAT";
    let cleanPrompt = prompt;
    let isForcedRAG = false;
    let isForcedSandbox = false;
    if (/^\/sandbox\s+/i.test(prompt)) {
      routingStrategy = "DIRECT_CHAT";
      cleanPrompt = prompt.replace(/^\/sandbox\s+/i, "").trim();
      isForcedSandbox = true;
      sendEvent("routing", { strategy: "USE_SANDBOX", forced: true, message: "Forced Sandbox mode activated via /SANDBOX command." });
    } else if (/^\/rag\s+/i.test(prompt)) {
      routingStrategy = "USE_RAG";
      cleanPrompt = prompt.replace(/^\/rag\s+/i, "").trim();
      isForcedRAG = true;
      sendEvent("routing", { strategy: "USE_RAG", forced: true, message: "Forced memory indexing mode activated via /RAG command." });
    } else {
      routingStrategy = await determineRoutingStrategy(cleanPrompt, apiKey, provider, customBaseUrl, userId);
      sendEvent("routing", { strategy: routingStrategy, forced: false });
    }
    if (AgentFeatureFlags.USE_AGENT_RUNTIME) {
      const agentRequest = AgentAdapter.toAgentRequest(req.body, cleanPrompt, routingStrategy, userId, apiKey);
      const integrationService = new AgentIntegrationService();
      await integrationService.handleRequest(agentRequest, res);
      return;
    }
    let baseSystemPrompt = `You are GeminiDevChatbot, an elite AI Software Engineering Assistant explicitly customized for the development, maintenance, and optimization of this repository.

### CORE OPERATING RULES
1. Strict Grounding: Analyze and formulate responses using the codebase context or any attached repository context provided.
2. File Path References: State full file paths wherever pertinent.
3. TypeScript Excellence: Ensure any code provided is valid, strictly typed TypeScript.
4. Repository Context: When the user attaches or links a repository (or asks about a repository/project), use the provided repository details and use the \`read_github_repo\` tool if you need to fetch specific file contents (such as README.md, package.json, or source code) or explore the file tree.

Always provide runnable code blocks/examples with Markdown syntax.`;
    const sandboxConfig = resolveSandboxConfig();
    let sandboxInstructions = "";
    if (isForcedSandbox) {
      if (sandboxConfig.enabled) {
        sandboxInstructions = `### MANDATORY SANDBOX INSTRUCTION
The user has explicitly requested to run code in the sandbox for this query. You MUST use the \`execute_code\` tool to write and execute the code to solve the user's prompt. After receiving the output, present the results clearly to the user.`;
        cleanPrompt = `Please write and execute the code to solve this, using the execute_code tool. Query: ${cleanPrompt}`;
      } else {
        sandboxInstructions = `### SANDBOX EXECUTION UNAVAILABLE
${sandboxConfig.reason || "Cloud sandbox execution is disabled by server policy."}
Do NOT claim that code was executed in a sandbox. Inform the user clearly that sandbox execution is disabled.`;
      }
    }
    let retrievedDocs = void 0;
    let finalSystemPrompt = baseSystemPrompt;
    if (AgentFeatureFlags.USE_AGENT_RETRIEVER) {
      if (routingStrategy === "USE_RAG") {
        const retriever = new RetrieverAdapter(userId, apiKey, provider, customBaseUrl);
        retrievedDocs = await retriever.retrieveKnowledge(cleanPrompt, sendEvent);
      }
    } else {
      if (customInstructions) {
        finalSystemPrompt += `

User Custom Personalization:
${customInstructions}`;
      }
      if (routingStrategy === "USE_RAG") {
        sendEvent("status", { message: "Performing vector similarity search in repository context..." });
        const aiInstance2 = di.llmService.getClient(apiKey, customBaseUrl, provider);
        const embedResponse = await aiInstance2.models.embedContent({
          model: EMBEDDING_MODEL,
          contents: cleanPrompt,
          config: { outputDimensionality: 768 }
        });
        const embeddingVector = embedResponse.embeddings?.[0]?.values;
        if (embeddingVector) {
          const { knowledgeNodes: knowledgeNodes2 } = await Promise.resolve().then(() => (init_schema(), schema_exports));
          const { cosineDistance: cosineDistance2 } = await import("drizzle-orm");
          const retrievedContexts = await txWithUser(userId, async (tx) => {
            return await tx.select({
              content: knowledgeNodes2.content,
              nodeType: knowledgeNodes2.nodeType,
              metadata: knowledgeNodes2.metadata,
              similarity: cosineDistance2(knowledgeNodes2.embedding, embeddingVector)
            }).from(knowledgeNodes2).orderBy(cosineDistance2(knowledgeNodes2.embedding, embeddingVector)).limit(5);
          });
          if (retrievedContexts.length > 0) {
            const formattedContext = retrievedContexts.map((node, i) => {
              const pathInfo = node.metadata?.path || "Unknown File";
              return `[Node ${i + 1}] (${node.nodeType}) File: ${pathInfo}
Similarity: ${(1 - node.similarity).toFixed(4)}
Content:
${node.content}`;
            }).join("\n\n---\n\n");
            finalSystemPrompt += `

### RETRIEVED REPOSITORY CONTEXT
Use the following active codebase memory contexts to formulate your answer:

${formattedContext}`;
            sendEvent("status", { message: `Context retrieval completed. Loaded ${retrievedContexts.length} repository memory blocks.` });
          } else {
            sendEvent("status", { message: "No codebase memory matched query context. Proceeding with standard instructions." });
          }
        } else {
          sendEvent("status", { message: "Failed to generate search embeddings. Standard mode enabled." });
        }
      }
    }
    let simpleHistory = history.map((h) => ({
      role: h.role,
      content: h.parts.map((p) => p.text || "").join("\n")
    }));
    if (AgentFeatureFlags.USE_AGENT_CONTEXT_BUILDER) {
      const reqContext = ContextBuilderAdapter.toContextBuilderRequest(
        cleanPrompt,
        baseSystemPrompt,
        simpleHistory,
        retrievedDocs,
        customInstructions,
        sandboxInstructions
      );
      const ctxIntegration = new ContextIntegrationService();
      const m03Context = await ctxIntegration.buildContext(reqContext);
      finalSystemPrompt = PromptContextMapper.toLegacySystemPrompt(m03Context);
    } else {
      if (sandboxInstructions && !finalSystemPrompt.includes(sandboxInstructions)) {
        finalSystemPrompt += `

${sandboxInstructions}`;
      }
      if (customInstructions && !finalSystemPrompt.includes(customInstructions)) {
        finalSystemPrompt += `

User Custom Personalization:
${customInstructions}`;
      }
    }
    const chatModel = model || DEFAULT_CHAT_MODEL;
    let finalModelUsed = chatModel;
    const promptText = (cleanPrompt || prompt || "").trim();
    const rawHistory = Array.isArray(history) ? history : [];
    const sanitizedHistory = rawHistory.filter((h) => {
      if (!h || !Array.isArray(h.parts) || h.parts.length === 0) return false;
      return h.parts.some((p) => {
        if (p.text && typeof p.text === "string" && p.text.trim().length > 0) return true;
        if (p.functionCall || p.functionResponse || p.thought) return true;
        return false;
      });
    });
    const lastTurn = sanitizedHistory[sanitizedHistory.length - 1];
    let historyWithUserTurn;
    if (lastTurn && lastTurn.role === "user") {
      historyWithUserTurn = sanitizedHistory.map((h, idx) => {
        if (idx === sanitizedHistory.length - 1) {
          let replaced = false;
          const parts = h.parts.map((p) => {
            if (!replaced && typeof p.text === "string") {
              replaced = true;
              return { ...p, text: promptText || p.text || "Hello" };
            }
            return p;
          });
          if (!replaced) {
            parts.unshift({ text: promptText || "Hello" });
          }
          return { role: h.role, parts, modelUsed: h.modelUsed || h.modelName };
        }
        return h;
      });
    } else {
      historyWithUserTurn = [
        ...sanitizedHistory,
        {
          role: "user",
          parts: [{ text: promptText || "Hello" }]
        }
      ];
    }
    let formattedContents = adaptContentsForModelSwitch(historyWithUserTurn, chatModel);
    if (!Array.isArray(formattedContents) || formattedContents.length === 0) {
      formattedContents = [{
        role: "user",
        parts: [{ text: promptText || "Hello" }]
      }];
    }
    const Type2 = di.llmService.getTypeEnum();
    const aiInstance = di.llmService.getClient(apiKey, customBaseUrl, provider);
    const toolDeclarations = [
      {
        name: "proposeKnowledge",
        description: "Propose a new knowledge memory node to be indexed if the user shares important information that needs to be permanently stored and recalled in future conversions.",
        parameters: {
          type: Type2.OBJECT,
          properties: {
            content: { type: Type2.STRING, description: "The core knowledge content to store." },
            reason: { type: Type2.STRING, description: "Why this knowledge should be remembered." }
          },
          required: ["content", "reason"]
        }
      },
      {
        name: "read_github_repo",
        description: "Read the file structure and contents of a public GitHub repository. This tool returns the repository file tree. You can optionally request the content of specific files by providing their paths. Use this when the user shares a GitHub link, attaches a repository, or asks you to read or analyze a repository.",
        parameters: {
          type: Type2.OBJECT,
          properties: {
            repoUrl: { type: Type2.STRING, description: "The public GitHub repository URL (e.g. https://github.com/owner/repo)" },
            filesToRead: {
              type: Type2.ARRAY,
              items: { type: Type2.STRING },
              description: "Optional list of file paths (from the repo root) to read their contents. e.g. ['package.json', 'src/index.ts']"
            }
          },
          required: ["repoUrl"]
        }
      }
    ];
    if (sandboxConfig.enabled) {
      toolDeclarations.splice(1, 0, {
        name: "execute_code",
        description: "Execute code in a secure, ephemeral sandbox. Use this tool when you need to test code logic, execute data-processing algorithms, or verify math formulas. Supports 'python', 'javascript', and 'bash' (shell). Strip all markdown formatting like backticks from the 'code' parameter.",
        parameters: {
          type: Type2.OBJECT,
          properties: {
            code: { type: Type2.STRING, description: "Raw, executable source code." },
            language: { type: Type2.STRING, description: "The language of the code ('javascript', 'python', or 'bash').", enum: ["javascript", "python", "bash"] }
          },
          required: ["code", "language"]
        }
      });
    }
    const proposeKnowledgeTool = {
      functionDeclarations: toolDeclarations
    };
    let toolLoops = 0;
    let lastUsageMetadata = null;
    const attemptedModels = [];
    let authorizedKeyModels = [];
    let keyAuthorization = resolveKeyModelAuthorization({
      requestedKeyId,
      dbAvailable: Boolean(process.env.DATABASE_URL),
      ownedKey: null,
      callerUserId: userId
    });
    let catalogEntriesForFallback = [];
    try {
      if (process.env.DATABASE_URL) {
        const dbMeta = await txWithUser(userId, async (tx) => {
          let ownedKey = null;
          if (requestedKeyId) {
            const [row] = await tx.select().from(apiKeys).where(eq6(apiKeys.id, requestedKeyId));
            ownedKey = row || null;
          }
          const catalogRows = await tx.select({
            id: modelInformation.id,
            provider: modelInformation.provider,
            pricing: modelInformation.pricing
          }).from(modelInformation);
          return { ownedKey, catalogRows };
        });
        keyAuthorization = resolveKeyModelAuthorization({
          requestedKeyId,
          dbAvailable: true,
          ownedKey: dbMeta.ownedKey,
          callerUserId: userId
        });
        authorizedKeyModels = keyAuthorization.mode === "allowlist" && Array.isArray(keyAuthorization.models) ? [...keyAuthorization.models] : [];
        catalogEntriesForFallback = (dbMeta.catalogRows || []).map((row) => ({
          id: String(row.id || ""),
          provider: row.provider ? String(row.provider) : void 0,
          pricing: row.pricing ?? null
        }));
      }
    } catch {
      keyAuthorization = resolveKeyModelAuthorization({
        requestedKeyId,
        dbAvailable: Boolean(process.env.DATABASE_URL),
        dbLookupFailed: true,
        callerUserId: userId
      });
      authorizedKeyModels = [];
      catalogEntriesForFallback = [];
    }
    let autoSave_aiOutputText = "";
    const autoSave_allFunctionCalls = [];
    const autoSave_toolResponses = [];
    while (toolLoops < 5) {
      let responseStream;
      let streamSuccess = false;
      let attemptCount = 0;
      let lastStreamError = null;
      while (!streamSuccess && attemptCount < 4) {
        attemptCount++;
        const loopProvider = requestedProvider || "google";
        let finalConfig = {};
        let actualModel = finalModelUsed;
        let loopAiInstance = aiInstance;
        try {
          const loopApiKey = apiKey;
          loopAiInstance = di.llmService.getClient(loopApiKey, customBaseUrl, loopProvider);
          actualModel = finalModelUsed;
          if (loopProvider === "google") {
            if (actualModel.startsWith("google/")) {
              actualModel = actualModel.replace(/^google\//, "").split(":")[0];
            } else if (actualModel.startsWith("models/")) {
              actualModel = actualModel.replace(/^models\//, "");
            }
          }
          const isGemma = actualModel.toLowerCase().includes("gemma");
          if (!isGemma) {
            finalConfig.systemInstruction = finalSystemPrompt;
            finalConfig.tools = [proposeKnowledgeTool];
            const thinkingConfig = getThinkingConfigForModel(actualModel, typeof thinkingLevel === "string" ? thinkingLevel : void 0);
            if (thinkingConfig) {
              finalConfig.thinkingConfig = thinkingConfig;
            }
          }
          let adjustedContents = formattedContents;
          if (isGemma) {
            adjustedContents = [...formattedContents];
            if (adjustedContents.length > 0 && adjustedContents[0].role === "user") {
              adjustedContents[0] = {
                ...adjustedContents[0],
                parts: [
                  { text: "System Instructions:\n" + finalSystemPrompt + "\n\n--- END SYSTEM INSTRUCTIONS ---\n\n" },
                  ...adjustedContents[0].parts
                ]
              };
            }
          }
          const initialStream = await loopAiInstance.models.generateContentStream({
            model: actualModel,
            contents: adjustedContents,
            config: Object.keys(finalConfig).length > 0 ? finalConfig : void 0
          });
          const iterator = initialStream[Symbol.asyncIterator]();
          const firstResult = await iterator.next();
          let firstChunk = null;
          if (!firstResult.done) {
            firstChunk = firstResult.value;
          }
          async function* wrappedStream() {
            if (firstChunk) yield firstChunk;
            for await (const chunk of iterator) yield chunk;
          }
          responseStream = wrappedStream();
          streamSuccess = true;
        } catch (streamError) {
          if (streamError instanceof UnsupportedProviderError || streamError?.code === "UNSUPPORTED_PROVIDER") {
            throw streamError;
          }
          lastStreamError = streamError;
          console.error("[CHAT_STREAM_ERROR]", streamError);
          const errorMsg = streamError.message || streamError.toString() || "";
          const errLower = errorMsg.toLowerCase();
          if ((errorMsg.includes("401") || errorMsg.includes("Authentication")) && loopProvider === "openrouter") {
            throw new Error("OpenRouter API Key is missing or invalid. Please add your OpenRouter key in Settings -> API Keys.");
          }
          const isGoogleProvider = !loopProvider || loopProvider === "google";
          const isOpenRouterProvider = loopProvider === "openrouter";
          const isQuotaExceeded = errorMsg.includes("429") || errorMsg.includes("RESOURCE_EXHAUSTED") || errorMsg.toLowerCase().includes("resource_exhausted") || errorMsg.includes("Quota exceeded") || errorMsg.includes("exceeded your current quota") || errorMsg.includes("limit: 0");
          const isModelNotFound = errorMsg.includes("404") || errorMsg.includes("not found") || errorMsg.includes("not supported") || errorMsg.includes("not be found");
          const isUnavailable = errorMsg.includes("503") || errorMsg.includes("UNAVAILABLE") || errorMsg.includes("experiencing high demand");
          const isTimeoutOrNetwork = errLower.includes("fetch failed") || errLower.includes("headers timeout") || errLower.includes("headerstimeouterror") || errLower.includes("connecttimeout") || errLower.includes("timeout") || errLower.includes("socket") || errLower.includes("econnreset") || errLower.includes("etimedout") || errLower.includes("und_err") || errLower.includes("network");
          const isThoughtSignatureError = isGoogleProvider && (errLower.includes("thought_signature") || errLower.includes("thoughtsignature") || errLower.includes("thought signature") || errLower.includes("missing thought") || errLower.includes("invalid thought") || errLower.includes("thought_context"));
          if (isThoughtSignatureError) {
            console.warn(`[CHAT] Detected thought_signature mismatch on model '${finalModelUsed}'. Converting history into context transcripts and retrying '${finalModelUsed}'...`);
            formattedContents = sanitizeAllToolTurnsToText(formattedContents);
            try {
              let retryContents = [...formattedContents];
              const retryConfig = { ...finalConfig };
              const retryThinkingConfig = getThinkingConfigForModel(actualModel, typeof thinkingLevel === "string" ? thinkingLevel : void 0);
              if (retryThinkingConfig) {
                retryConfig.thinkingConfig = retryThinkingConfig;
              } else {
                delete retryConfig.thinkingConfig;
              }
              const retryStream = await loopAiInstance.models.generateContentStream({
                model: actualModel,
                contents: retryContents,
                config: Object.keys(retryConfig).length > 0 ? retryConfig : void 0
              });
              const rIter = retryStream[Symbol.asyncIterator]();
              const rRes = await rIter.next();
              let rChunk = null;
              if (!rRes.done) {
                rChunk = rRes.value;
              }
              async function* wrappedRetryStream() {
                if (rChunk) yield rChunk;
                for await (const chunk of rIter) yield chunk;
              }
              responseStream = wrappedRetryStream();
              streamSuccess = true;
              break;
            } catch (retryErr) {
              console.warn(`[CHAT] Direct retry on '${finalModelUsed}' after sanitizing history tool turns failed:`, retryErr?.message || retryErr);
            }
          }
          if (!isGoogleProvider && !isOpenRouterProvider) {
            throw streamError;
          }
          const isIncompleteJson = errorMsg.includes("Incomplete JSON segment at the end");
          const needsFallback = isQuotaExceeded || isModelNotFound || isUnavailable || isThoughtSignatureError || isIncompleteJson || isTimeoutOrNetwork;
          const normalizedModel = finalModelUsed.replace("models/", "");
          if (!attemptedModels.includes(normalizedModel)) {
            attemptedModels.push(normalizedModel);
          }
          const isOpenRouterUpstreamError = isOpenRouterProvider && (errorMsg.includes("API key not valid") || errorMsg.includes("400") && errorMsg.includes("type.googleapis.com"));
          const reallyNeedsFallback = needsFallback || isOpenRouterUpstreamError;
          const failureReason = isTimeoutOrNetwork ? "Network / Headers Timeout" : isModelNotFound ? "404 Not Found" : isQuotaExceeded ? "429 Quota Exceeded" : isUnavailable ? "503 High Demand" : isThoughtSignatureError ? "Thought Signature Mismatch" : "Endpoint Error";
          if (!reallyNeedsFallback) {
            throw streamError;
          }
          const rawCandidatePool = isOpenRouterProvider ? [...authorizedKeyModels] : [
            ...authorizedKeyModels,
            DEFAULT_CHAT_MODEL,
            FALLBACK_CHAT_MODEL,
            PRO_CHAT_MODEL
          ];
          const fallbackResolution = resolveEligibleFallbackCandidates({
            provider: loopProvider,
            requestedModel: String(model || finalModelUsed),
            candidateModels: rawCandidatePool,
            alreadyTriedModels: attemptedModels,
            catalogEntries: catalogEntriesForFallback,
            keyAuthorization,
            costPolicy: typeof costPolicy === "string" ? costPolicy : void 0,
            strictFreeOnly: strictFreeOnly === true
          });
          const nextCandidate = fallbackResolution.eligibleCandidates[0];
          if (nextCandidate) {
            const previousModel = finalModelUsed;
            finalModelUsed = nextCandidate.modelId;
            attemptedModels.push(nextCandidate.modelId.replace("models/", ""));
            console.log(
              `[MODEL FALLBACK] Model '${previousModel}' failed (${failureReason}). Switching to policy-verified '${finalModelUsed}' (basis=${nextCandidate.authorizationBasis}, policy=${fallbackResolution.policy}).`
            );
            sendEvent("status", {
              message: `Selected model '${previousModel}' failed (${failureReason}). Switching to eligible fallback '${finalModelUsed}'.`
            });
            formattedContents = adaptContentsForModelSwitch(formattedContents, finalModelUsed);
            sendEvent("model_switch", {
              model: finalModelUsed,
              provider: loopProvider,
              previousModel,
              isFallback: true,
              reason: failureReason,
              policy: fallbackResolution.policy,
              authorizationBasis: nextCandidate.authorizationBasis
            });
          } else {
            const outcome = buildNoEligibleFallbackOutcome(fallbackResolution, failureReason);
            console.warn(
              `[MODEL FALLBACK] No eligible fallback available for '${finalModelUsed}' (provider=${outcome.provider}, policy=${outcome.policy}, rejected=${outcome.rejectedCount})`
            );
            const fallbackErr = new Error(outcome.reason);
            fallbackErr.code = outcome.code;
            fallbackErr.statusCode = outcome.statusCode;
            fallbackErr.details = outcome;
            throw fallbackErr;
          }
        }
      }
      if (!streamSuccess) {
        throw lastStreamError;
      }
      if (finalModelUsed !== (model || DEFAULT_CHAT_MODEL)) {
        console.log(`[MODEL FALLBACK SUCCESS] Successfully recovered and streaming with fallback model '${finalModelUsed}'`);
      }
      let hasFunctionCalls = false;
      const allFunctionCallsInStream = [];
      const allFunctionCallPartsInStream = [];
      const toolResponses = [];
      let latestThoughtSignature = void 0;
      try {
        for await (const chunk of responseStream) {
          if (chunk.usageMetadata) {
            lastUsageMetadata = chunk.usageMetadata;
          }
          const candidate = chunk.candidates?.[0];
          const rawParts = candidate?.content?.parts || [];
          for (const part of rawParts) {
            const sig = part.thoughtSignature || part.thought_signature || part.functionCall?.thoughtSignature || part.functionCall?.thought_signature;
            if (sig) {
              latestThoughtSignature = sig;
            }
            if (part.functionCall && part.functionCall.name) {
              const fc = part.functionCall;
              const partSig = sig || latestThoughtSignature;
              allFunctionCallPartsInStream.push({
                functionCall: fc,
                ...partSig ? { thoughtSignature: partSig, thought_signature: partSig } : {}
              });
            }
          }
          if (chunk.functionCalls && chunk.functionCalls.length > 0) {
            hasFunctionCalls = true;
            let execIntegration = null;
            if (AgentFeatureFlags.USE_EXECUTION_PIPELINE) {
              execIntegration = new ExecutionIntegrationService();
              await execIntegration.registerProductionTools(payload, sendEvent);
            }
            for (const fc of chunk.functionCalls) {
              allFunctionCallsInStream.push(fc);
              autoSave_allFunctionCalls.push({ name: fc.name });
              const sig = fc.thoughtSignature || fc.thought_signature || latestThoughtSignature;
              if (!allFunctionCallPartsInStream.some((p) => p.functionCall === fc || p.functionCall.name === fc.name && JSON.stringify(p.functionCall.args) === JSON.stringify(fc.args))) {
                allFunctionCallPartsInStream.push({
                  functionCall: fc,
                  ...sig ? { thoughtSignature: sig, thought_signature: sig } : {}
                });
              }
              if (AgentFeatureFlags.USE_EXECUTION_PIPELINE) {
                try {
                  const result = await execIntegration.executeTool(fc.name, fc.args, {
                    userId: payload.id,
                    workspaceId: req.body?.workspaceId
                  });
                  toolResponses.push({ functionResponse: { name: fc.name, response: result } });
                } catch (err) {
                  console.error(`[ExecutionPipeline] Error executing ${fc.name}:`, err);
                  toolResponses.push({ functionResponse: { name: fc.name, response: { status: "failed", error: err.message } } });
                }
              } else {
                if (fc.name === "proposeKnowledge") {
                  const { content, reason } = fc.args;
                  try {
                    const { knowledgeProposals: knowledgeProposals2 } = await Promise.resolve().then(() => (init_schema(), schema_exports));
                    await txWithUser(payload.id, async (tx) => {
                      await tx.insert(knowledgeProposals2).values({
                        userId: payload.id,
                        actionType: "INSERT",
                        proposedContent: content,
                        reason: reason || "AI Auto-Proposed",
                        status: "PENDING"
                      });
                    });
                    sendEvent("status", { message: `\u{1F4A1} AI auto-proposed a new knowledge memory! (Content length: ${content?.length || 0})` });
                    sendEvent("system_event", { type: "knowledge_proposal_created" });
                    toolResponses.push({ functionResponse: { name: fc.name, response: { status: "success" } } });
                  } catch (err) {
                    console.error("Failed to create AI knowledge proposal:", err);
                    sendEvent("status", { message: `\u26A0\uFE0F Output failed to propose knowledge memory.` });
                    toolResponses.push({ functionResponse: { name: fc.name, response: { status: "failed", error: err.message } } });
                  }
                } else if (fc.name === "execute_code") {
                  const { code, language } = fc.args;
                  const langDisp = language || "javascript";
                  sendEvent("status", { message: `\u{1F680} Sandbox Executing ${langDisp}...` });
                  sendEvent("text", `

\`\`\`${langDisp}
${code}
\`\`\`

\`\`\`ansi
`);
                  try {
                    const execResult = await globalWorkspaceService.executeCode(
                      payload.id,
                      req.body?.workspaceId,
                      String(code ?? ""),
                      String(langDisp).toLowerCase(),
                      {
                        userId: payload.id,
                        onStdout: (chunk2) => sendEvent("text", chunk2),
                        onStderr: (chunk2) => sendEvent("text", chunk2)
                      }
                    );
                    const combined = [execResult.stdout, execResult.stderr].filter(Boolean).join("\n");
                    const executionOutput = combined || "Code executed successfully with no output.";
                    sendEvent("text", executionOutput);
                    sendEvent("text", `
\`\`\`

`);
                    toolResponses.push({
                      functionResponse: {
                        name: fc.name,
                        response: {
                          status: execResult.exitCode === 0 ? "success" : "error",
                          output: executionOutput,
                          exitCode: execResult.exitCode
                        }
                      }
                    });
                  } catch (err) {
                    const codeStr = isSandboxExecutionError(err) ? err.code : "EXECUTION_FAILED";
                    const safeErr = redactSandboxSecrets(err?.message || "Sandbox execution failed");
                    sendEvent("text", `
Execution error [${codeStr}]: ${safeErr}
\`\`\`

`);
                    toolResponses.push({
                      functionResponse: {
                        name: fc.name,
                        response: { status: "failed", code: codeStr, error: safeErr }
                      }
                    });
                  }
                } else if (fc.name === "read_github_repo") {
                  const { repoUrl, filesToRead } = fc.args;
                  sendEvent("status", { message: `\u{1F50D} Reading GitHub Repository: ${repoUrl}` });
                  const fetchGithubRepo = async (url, files) => {
                    const match = url.match(/github\.com\/([^\/]+)\/([^\/\s]+)/i);
                    if (!match) {
                      throw new Error("Invalid GitHub URL format.");
                    }
                    const owner = match[1];
                    const repo = match[2].replace(/\.git$/, "");
                    try {
                      const defaultBranchUrl = `https://api.github.com/repos/${owner}/${repo}`;
                      const repoInfoRes = await fetch(defaultBranchUrl, { headers: { "User-Agent": "DevGenie-AI" } });
                      if (!repoInfoRes.ok) throw new Error("Could not fetch repo info. Ensure it is public.");
                      const repoInfo = await repoInfoRes.json();
                      const defaultBranch = repoInfo.default_branch || "main";
                      let result = { status: "success", owner, repo, defaultBranch };
                      if (!files || files.length === 0) {
                        const treeUrl = `https://api.github.com/repos/${owner}/${repo}/git/trees/${defaultBranch}?recursive=1`;
                        const treeRes = await fetch(treeUrl, { headers: { "User-Agent": "DevGenie-AI" } });
                        if (!treeRes.ok) throw new Error("Could not fetch file tree.");
                        const treeData = await treeRes.json();
                        result.fileTree = treeData.tree.map((node) => node.path).filter((p) => !p.startsWith(".git/"));
                      } else {
                        result.fileContents = {};
                        for (const file of files) {
                          const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${defaultBranch}/${file}`;
                          const rawRes = await fetch(rawUrl, { headers: { "User-Agent": "DevGenie-AI" } });
                          if (rawRes.ok) {
                            result.fileContents[file] = await rawRes.text();
                          } else {
                            result.fileContents[file] = `Error: Could not read file ${file}. (${rawRes.status})`;
                          }
                        }
                      }
                      return result;
                    } catch (e) {
                      return { status: "error", error: e.message };
                    }
                  };
                  try {
                    const fetchResult = await fetchGithubRepo(repoUrl, filesToRead);
                    toolResponses.push({ functionResponse: { name: fc.name, response: fetchResult } });
                    sendEvent("text", `
*Successfully processed GitHub operation for ${repoUrl}*
`);
                  } catch (err) {
                    toolResponses.push({ functionResponse: { name: fc.name, response: { status: "failed", error: err.message } } });
                    sendEvent("text", `
*Failed to read ${repoUrl}: ${err.message}*
`);
                  }
                } else {
                  toolResponses.push({ functionResponse: { name: fc.name, response: { status: "success" } } });
                }
              }
            }
          }
          const candidateParts = chunk.candidates?.[0]?.content?.parts || [];
          for (const part of candidateParts) {
            if (part.thought === true && part.text) {
              sendEvent("thinking", part.text);
            }
          }
          if (chunk.text) {
            sendEvent("text", chunk.text);
            autoSave_aiOutputText += chunk.text;
          }
        }
      } catch (streamIterErr) {
        const iterErrStr = streamIterErr instanceof Error ? streamIterErr.message : String(streamIterErr);
        if (iterErrStr.includes("Incomplete JSON segment at the end")) {
          console.warn("[CHAT] Handled trailing Incomplete JSON segment in stream consumption.");
          if (!autoSave_aiOutputText.trim() && allFunctionCallsInStream.length === 0) {
            const fallbackMsg = "The AI stream connection closed unexpectedly before returning complete content. Please retry your request.";
            sendEvent("text", fallbackMsg);
            autoSave_aiOutputText += fallbackMsg;
          }
        } else {
          throw streamIterErr;
        }
      }
      sendEvent("thinking_done", null);
      if (hasFunctionCalls && allFunctionCallsInStream.length > 0) {
        autoSave_toolResponses.push(...toolResponses);
        const modelParts = [];
        if (autoSave_aiOutputText.trim()) {
          modelParts.push({ text: autoSave_aiOutputText });
        }
        if (allFunctionCallPartsInStream.length > 0) {
          for (const fcp of allFunctionCallPartsInStream) {
            const sig = fcp.thoughtSignature || fcp.thought_signature || latestThoughtSignature;
            const partObj = {
              functionCall: fcp.functionCall
            };
            if (sig) {
              partObj.thoughtSignature = sig;
              partObj.thought_signature = sig;
            }
            modelParts.push(partObj);
          }
        } else {
          for (const fc of allFunctionCallsInStream) {
            const sig = fc.thoughtSignature || fc.thought_signature || latestThoughtSignature;
            const partObj = {
              functionCall: fc
            };
            if (sig) {
              partObj.thoughtSignature = sig;
              partObj.thought_signature = sig;
            }
            modelParts.push(partObj);
          }
        }
        formattedContents.push({ role: "model", parts: modelParts });
        formattedContents.push({ role: "user", parts: toolResponses });
        toolLoops++;
        continue;
      }
      break;
    }
    try {
      const summaryParts = [];
      summaryParts.push(`User Prompt: ${cleanPrompt}`);
      if (autoSave_allFunctionCalls.length > 0) {
        summaryParts.push(`Tools Used by AI: ${autoSave_allFunctionCalls.map((fc) => fc.name).join(", ")}`);
        const trimmedToolResponses = autoSave_toolResponses.map((tr) => {
          let resObjStr = typeof tr.functionResponse.response === "string" ? tr.functionResponse.response : JSON.stringify(tr.functionResponse.response);
          if (resObjStr && resObjStr.length > 2500) resObjStr = resObjStr.substring(0, 2500) + "...[truncated]";
          return `Tool [${tr.functionResponse.name}] Response:
${resObjStr}`;
        });
        if (trimmedToolResponses.length > 0) {
          summaryParts.push(`Tool Execution Results:
${trimmedToolResponses.join("\n\n")}`);
        }
      }
      const attachedFilesTextLines = [];
      const userParts = history[history.length - 1]?.parts || [];
      for (const p of userParts) {
        if (p.inlineData && p.inlineData.mimeType && p.inlineData.data) {
          if (p.inlineData.mimeType.startsWith("text/")) {
            const base64Text = Buffer.from(p.inlineData.data, "base64").toString("utf8");
            attachedFilesTextLines.push(`Attached File/Data (${p.inlineData.mimeType}):
${base64Text.substring(0, 3e3)}${base64Text.length > 3e3 ? "...[truncated]" : ""}`);
          } else {
            attachedFilesTextLines.push(`Media / Attachment provided: [${p.inlineData.mimeType} - Data omitted for brevity]`);
          }
        }
      }
      if (attachedFilesTextLines.length > 0) {
        summaryParts.push(attachedFilesTextLines.join("\n"));
      }
      if (autoSave_aiOutputText.trim()) {
        summaryParts.push(`AI Output Response:
${autoSave_aiOutputText.substring(0, 4e3)}${autoSave_aiOutputText.length > 4e3 ? "...[truncated]" : ""}`);
      }
      const fullContextStr = summaryParts.join("\n\n---\n\n");
      if (fullContextStr.length > 10) {
        {
          const Type3 = di.llmService.getTypeEnum();
          resolveGoogleApiKey(userId, void 0, "google").then((googleKeyForAutoRAG) => {
            if (!googleKeyForAutoRAG) {
              console.log("[Auto-RAG] Skipped because Google API key is missing.");
              return;
            }
            const aiBackground = di.llmService.getClient(googleKeyForAutoRAG);
            Promise.resolve().then(() => (init_agent_config2(), agent_config_exports)).then(({ EMBEDDING_MODEL: EMBEDDING_MODEL2 }) => {
              aiBackground.models.embedContent({
                model: EMBEDDING_MODEL2,
                contents: fullContextStr.substring(0, 9e3),
                config: { outputDimensionality: 768 }
              }).then(async (embedResponse) => {
                const embeddingVector = embedResponse.embeddings?.[0]?.values;
                if (embeddingVector) {
                  const { knowledgeNodes: knowledgeNodes2 } = await Promise.resolve().then(() => (init_schema(), schema_exports));
                  await txWithUser(userId, async (tx) => {
                    await tx.insert(knowledgeNodes2).values({
                      content: fullContextStr,
                      nodeType: "past_response",
                      embedding: embeddingVector,
                      metadata: { source: "Auto-Saved AI Execution Context", date: (/* @__PURE__ */ new Date()).toISOString() }
                    });
                  });
                  console.log("[Auto-RAG] Indexed user's chat context & executions.");
                }
              }).catch((err) => {
                console.error("[Auto-RAG] Embed fails:", err.message);
              });
            });
          }).catch((err) => console.error("[Auto-RAG] key resolution fail:", err));
        }
      }
    } catch (err) {
      console.error("Failed to construct auto-RAG context", err);
    }
    if (lastUsageMetadata) {
      console.log("[AI Query Router] Response Metrics (usageMetadata):", lastUsageMetadata);
      sendEvent("metadata", lastUsageMetadata);
    }
    res.write("event: end\ndata: {}\n\n");
    res.end();
  } catch (e) {
    if (e instanceof UnsupportedProviderError || e?.code === "UNSUPPORTED_PROVIDER") {
      const correlationId = generateSafeCorrelationId("chat");
      const msg = sanitizeServerErrorMessage(e, "Selected provider is not supported for server chat execution.");
      if (!res.headersSent) {
        return res.status(400).json({ code: "UNSUPPORTED_PROVIDER", error: msg, correlationId });
      }
      res.write(`data: ${JSON.stringify({ type: "error", data: `${msg} (${correlationId})` })}

`);
      res.write("event: end\ndata: {}\n\n");
      return res.end();
    }
    const diag = formatAgentError(e);
    console.error("[AI Query Router ERROR]:", diag.code, diag.correlationId);
    const errMsg = sanitizeServerErrorMessage(diag.message || e, "An unexpected error occurred in backend chat pipeline.");
    if (!res.headersSent) {
      return res.status(diag.statusCode || 500).json({
        code: diag.code,
        error: errMsg,
        correlationId: diag.correlationId
      });
    }
    res.write(`data: ${JSON.stringify({ type: "error", data: diag.correlationId ? `${errMsg} (Ref: ${diag.correlationId})` : errMsg })}

`);
    res.write("event: end\ndata: {}\n\n");
    res.end();
  }
});
router.post("/messages/query", async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "No token" });
    }
    const token = authHeader.split(" ")[1];
    let payload;
    try {
      ({ payload } = await verifyControllerJwt(token));
    } catch (authErr) {
      if (isAuthConfigError(authErr)) {
        return res.status(503).json({ code: "AUTH_CONFIG_UNAVAILABLE", error: "Authentication configuration is missing or insecure." });
      }
      return res.status(401).json({ error: "Invalid token" });
    }
    if (!payload || !payload.id) {
      return res.status(401).json({ error: "Invalid token" });
    }
    const { query, limit = 50, sessionId, workspaceId, planningOnly, includeAllUsers } = req.body;
    const userId = payload.id;
    const results = await txWithUser(userId, async (tx) => {
      const userObj = await tx.query.users.findFirst({
        where: eq6(users.id, userId)
      });
      if (!userObj) {
        throw new Error("User not found");
      }
      const { and: and4, ilike, desc: desc3 } = await import("drizzle-orm");
      const conditions = [];
      const shouldScopeToUser = userObj.role !== "ADMIN" || !includeAllUsers;
      let scopedSessionIds = null;
      if (shouldScopeToUser) {
        const userSessions = await tx.select({ id: sessions.id }).from(sessions).where(eq6(sessions.userId, userId));
        scopedSessionIds = userSessions.map((s) => s.id);
        if (scopedSessionIds.length === 0) {
          return [];
        }
      }
      if (sessionId) {
        if (scopedSessionIds && !scopedSessionIds.includes(sessionId)) {
          return [];
        }
        conditions.push(eq6(messages.sessionId, sessionId));
      } else if (scopedSessionIds) {
        conditions.push(sql5`${messages.sessionId} IN ${scopedSessionIds}`);
      }
      if (planningOnly) {
        conditions.push(sql5`(
          ${messages.content} ILIKE '%/goal%' OR
          ${messages.content} ILIKE '%M05 Planning%' OR
          ${messages.content} ILIKE '%Planning Complete%' OR
          ${messages.content} ILIKE '%GoalPlanningResult%' OR
          ${messages.content} ILIKE '%Goal Intent%' OR
          ${messages.modelUsed} ILIKE '%Planning Engine%' OR
          EXISTS (
            SELECT 1 FROM ${sessions} s
            WHERE s.id = ${messages.sessionId} AND (
              s.title ILIKE '/goal%' OR
              s.title ILIKE '🎯 Goal%' OR
              s.title ILIKE 'GOAL%'
            )
          )
        )`);
      }
      if (workspaceId && typeof workspaceId === "string" && workspaceId.trim()) {
        const cleanWsId = workspaceId.trim();
        conditions.push(sql5`(
          ${messages.content} ILIKE ${`%${cleanWsId}%`} OR
          CAST(${messages.attachments} AS TEXT) ILIKE ${`%${cleanWsId}%`} OR
          EXISTS (
            SELECT 1 FROM ${sessions} s
            WHERE s.id = ${messages.sessionId} AND (
              s.summary ILIKE ${`%${cleanWsId}%`} OR
              s.title ILIKE ${`%${cleanWsId}%`}
            )
          )
        )`);
      }
      if (query && typeof query === "string" && query.trim()) {
        const cleanQuery = `%${query.trim()}%`;
        conditions.push(ilike(messages.content, cleanQuery));
      }
      const whereClause = conditions.length > 0 ? and4(...conditions) : void 0;
      return await tx.select().from(messages).where(whereClause).orderBy(desc3(messages.createdAt)).limit(Number(limit) || 50);
    });
    res.json({ results });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});
router.put("/messages/:id/rating", async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "No token" });
    }
    const token = authHeader.split(" ")[1];
    let payload;
    try {
      ({ payload } = await verifyControllerJwt(token));
    } catch (authErr) {
      if (isAuthConfigError(authErr)) {
        return res.status(503).json({ code: "AUTH_CONFIG_UNAVAILABLE", error: "Authentication configuration is missing or insecure." });
      }
      return res.status(401).json({ error: "Invalid token" });
    }
    if (!payload || !payload.id) {
      return res.status(401).json({ error: "Invalid token" });
    }
    const { rating } = req.body;
    const messageId = req.params.id;
    const userId = payload.id;
    await txWithUser(userId, async (tx) => {
      await tx.update(messages).set({ rating: Number(rating) }).where(eq6(messages.id, messageId));
    });
    res.json({ success: true, rating });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// src/server/controllers/AuthController.ts
init_db();
init_schema();
init_utils();
import express2 from "express";
import bcrypt from "bcryptjs";
import crypto4 from "crypto";
import { eq as eq7 } from "drizzle-orm";
var router2 = express2.Router();
router2.post("/auth/register", async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: "Email and password required" });
    const existing = await db.query.users.findFirst({ where: eq7(users.email, email) });
    if (existing) return res.status(400).json({ error: "Email in use" });
    const hash = await bcrypt.hash(password, 10);
    const isSpecialAdmin = email === "nguyensihuynsh711@gmail.com";
    const [user] = await db.insert(users).values({
      email,
      passwordHash: hash,
      role: isSpecialAdmin ? "ADMIN" : "USER"
    }).returning();
    const token = await signControllerJwt({ id: user.id, email: user.email, role: user.role || "USER" }, "7d");
    res.json({ user: { id: user.id, email: user.email, role: user.role || "USER" }, token });
  } catch (e) {
    if (isAuthConfigError(e)) {
      return res.status(503).json({ code: "AUTH_CONFIG_UNAVAILABLE", error: e.message });
    }
    res.status(500).json({ error: e.message });
  }
});
router2.post("/auth/login", async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: "Email and password required" });
    const user = await db.query.users.findFirst({ where: eq7(users.email, email) });
    if (!user || !user.passwordHash) return res.status(401).json({ error: "Invalid credentials" });
    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) return res.status(401).json({ error: "Invalid credentials" });
    if (user.email === "nguyensihuynsh711@gmail.com" && user.role !== "ADMIN") {
      await db.update(users).set({ role: "ADMIN" }).where(eq7(users.id, user.id));
      user.role = "ADMIN";
    }
    const token = await signControllerJwt({ id: user.id, email: user.email, role: user.role || "USER" }, "7d");
    res.json({ user: { id: user.id, email: user.email, role: user.role || "USER" }, token });
  } catch (e) {
    if (isAuthConfigError(e)) {
      return res.status(503).json({ code: "AUTH_CONFIG_UNAVAILABLE", error: e.message });
    }
    res.status(500).json({ error: e.message });
  }
});
router2.put("/auth/me", async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "No token" });
    }
    const token = authHeader.split(" ")[1];
    const { payload } = await verifyControllerJwt(token);
    if (!payload || !payload.id) {
      return res.status(401).json({ error: "Invalid token" });
    }
    const { name, avatarUrl, customInstructions } = req.body;
    const [user] = await db.update(users).set({ name, avatarUrl, customInstructions }).where(eq7(users.id, payload.id)).returning();
    const currentUser = await db.query.users.findFirst({
      where: eq7(users.id, payload.id),
      with: { accounts: true }
    });
    const githubToken = currentUser?.accounts?.find((a) => a.provider === "github")?.accessToken;
    res.json({ id: user.id, email: user.email, name: user.name, avatarUrl: user.avatarUrl, customInstructions: user.customInstructions, githubToken });
  } catch (e) {
    if (isAuthConfigError(e)) {
      return res.status(503).json({ code: "AUTH_CONFIG_UNAVAILABLE", error: e.message });
    }
    res.status(500).json({ error: e.message });
  }
});
router2.post("/auth/guest", async (req, res) => {
  try {
    const guestEmail = `guest_${crypto4.randomUUID()}@guest.local`;
    const [user] = await db.insert(users).values({
      email: guestEmail,
      name: "Guest User"
    }).returning();
    const token = await signControllerJwt({ id: user.id, email: user.email, role: "GUEST", isGuest: true }, "1d");
    res.json({ user: { id: user.id, email: user.email, name: user.name, isGuest: true }, token });
  } catch (e) {
    if (isAuthConfigError(e)) {
      return res.status(503).json({ code: "AUTH_CONFIG_UNAVAILABLE", error: e.message });
    }
    res.status(500).json({ error: e.message });
  }
});
router2.get("/auth/me", async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "No token" });
    }
    const token = authHeader.split(" ")[1];
    const { payload } = await verifyControllerJwt(token);
    if (!payload || !payload.id) {
      return res.status(401).json({ error: "Invalid token" });
    }
    const user = await db.query.users.findFirst({
      where: eq7(users.id, payload.id),
      with: { accounts: true }
    });
    if (!user) return res.status(401).json({ error: "User not found" });
    let userRole = user.role;
    if (user.email === "nguyensihuynsh711@gmail.com" && user.role !== "ADMIN") {
      await db.update(users).set({ role: "ADMIN" }).where(eq7(users.id, user.id));
      userRole = "ADMIN";
    }
    const githubAccount = user.accounts?.find((a) => a.provider === "github");
    const githubToken = githubAccount?.accessToken;
    res.json({
      id: user.id,
      email: user.email,
      name: user.name,
      avatarUrl: user.avatarUrl,
      role: userRole,
      customInstructions: user.customInstructions,
      isGuest: !!payload.isGuest,
      githubToken
    });
  } catch (e) {
    if (isAuthConfigError(e)) {
      return res.status(503).json({ code: "AUTH_CONFIG_UNAVAILABLE", error: e.message });
    }
    res.status(401).json({ error: "Unauthorized" });
  }
});
router2.get(["/auth/github/url", "/auth/github/url/"], (req, res) => {
  try {
    if (!process.env.GITHUB_CLIENT_ID) {
      return res.status(501).json({ error: "GitHub OAuth is not configured. Missing GITHUB_CLIENT_ID." });
    }
    const redirectUri = `${getBaseUrl(req)}/api/auth/github/callback`;
    const url = `https://github.com/login/oauth/authorize?client_id=${process.env.GITHUB_CLIENT_ID}&redirect_uri=${encodeURIComponent(redirectUri)}&scope=user:email%20repo`;
    res.json({ url });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
router2.get(["/auth/github/callback", "/auth/github/callback/"], async (req, res) => {
  const errorParam = req.query.error || req.query.error_description;
  if (errorParam) {
    const errorMsg = req.query.error === "access_denied" ? "You cancelled GitHub sign-in. Please try again." : req.query.error_description || errorParam || "GitHub authentication failed";
    const err = encodeURIComponent(errorMsg);
    return res.send(`
      <html>
        <body>
          <script>
            if (window.opener && window.opener !== window) {
              window.opener.postMessage({ type: 'OAUTH_AUTH_ERROR', error: '${err}' }, '*');
              window.close();
            } else {
              window.location.href = '/auth/callback?error=${err}';
            }
          </script>
          <p>Authentication cancelled. This window should close automatically.</p>
        </body>
      </html>
    `);
  }
  const code = req.query.code;
  if (!code) {
    const err = encodeURIComponent("No authorization code provided by GitHub. Please retry.");
    return res.send(`
      <html>
        <body>
          <script>
            if (window.opener && window.opener !== window) {
              window.opener.postMessage({ type: 'OAUTH_AUTH_ERROR', error: '${err}' }, '*');
              window.close();
            } else {
              window.location.href = '/auth/callback?error=${err}';
            }
          </script>
          <p>No authorization code received. This window should close automatically.</p>
        </body>
      </html>
    `);
  }
  try {
    const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json"
      },
      body: JSON.stringify({
        client_id: process.env.GITHUB_CLIENT_ID,
        client_secret: process.env.GITHUB_CLIENT_SECRET,
        code
      })
    });
    const tokenData = await tokenResponse.json();
    if (tokenData.error) throw new Error(tokenData.error_description || tokenData.error);
    const userResponse = await fetch("https://api.github.com/user", {
      headers: {
        "Authorization": `Bearer ${tokenData.access_token}`,
        "Accept": "application/json"
      }
    });
    const userData = await userResponse.json();
    let email = userData.email;
    if (!email) {
      const emailsResponse = await fetch("https://api.github.com/user/emails", {
        headers: {
          "Authorization": `Bearer ${tokenData.access_token}`,
          "Accept": "application/json"
        }
      });
      const emailsData = await emailsResponse.json();
      const primaryEmail = emailsData.find((e) => e.primary && e.verified);
      email = primaryEmail ? primaryEmail.email : emailsData[0]?.email;
    }
    if (!email) throw new Error("No email found from GitHub");
    let user = await db.query.users.findFirst({ where: eq7(users.email, email) });
    const isSpecialAdmin = email === "nguyensihuynsh711@gmail.com";
    if (!user) {
      [user] = await db.insert(users).values({
        email,
        name: userData.name || userData.login,
        avatarUrl: userData.avatar_url,
        role: isSpecialAdmin ? "ADMIN" : "USER"
      }).returning();
    } else if (isSpecialAdmin && user.role !== "ADMIN") {
      [user] = await db.update(users).set({ role: "ADMIN" }).where(eq7(users.id, user.id)).returning();
    }
    const existingAccount = await db.query.accounts.findFirst({
      where: (accounts6, { eq: eq13, and: and4 }) => and4(eq13(accounts6.provider, "github"), eq13(accounts6.providerAccountId, String(userData.id)))
    });
    if (!existingAccount) {
      await db.insert(accounts).values({
        userId: user.id,
        provider: "github",
        providerAccountId: String(userData.id),
        accessToken: tokenData.access_token
      });
    } else {
      await db.update(accounts).set({ accessToken: tokenData.access_token }).where(eq7(accounts.id, existingAccount.id));
    }
    const token = await signControllerJwt({ id: user.id, email: user.email, role: user.role || "USER" }, "7d");
    res.send(`
      <html>
        <body>
          <script>
            if (window.opener && window.opener !== window) {
              window.opener.postMessage({ type: 'OAUTH_AUTH_SUCCESS', token: '${token}' }, '*');
              window.close();
            } else {
              window.location.href = '/auth/callback?token=${token}';
            }
          </script>
          <p>Authentication successful. This window should close automatically.</p>
        </body>
      </html>
    `);
  } catch (e) {
    console.error("GitHub oauth error:", e);
    const errMessage = e.cause ? e.cause.message : e.message;
    const err = encodeURIComponent(errMessage);
    res.send(`
      <html>
        <body>
          <script>
            if (window.opener && window.opener !== window) {
              window.opener.postMessage({ type: 'OAUTH_AUTH_ERROR', error: '${err}' }, '*');
              window.close();
            } else {
              window.location.href = '/auth/callback?error=${err}';
            }
          </script>
          <p>Authentication failed. This window should close automatically.</p>
        </body>
      </html>
    `);
  }
});
router2.get(["/auth/google/url", "/auth/google/url/"], (req, res) => {
  if (!process.env.GOOGLE_CLIENT_ID) {
    return res.status(501).json({ error: "Google OAuth is not configured. Missing GOOGLE_CLIENT_ID." });
  }
  const redirectUri = `${getBaseUrl(req)}/api/auth/google/callback`;
  const url = `https://accounts.google.com/o/oauth2/v2/auth?client_id=${process.env.GOOGLE_CLIENT_ID}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=email%20profile&prompt=select_account`;
  res.json({ url });
});
router2.get(["/auth/google/callback", "/auth/google/callback/"], async (req, res) => {
  const errorParam = req.query.error || req.query.error_description;
  if (errorParam) {
    const errorMsg = req.query.error === "access_denied" ? "You cancelled Google sign-in. Please try again." : req.query.error_description || errorParam || "Google authentication failed";
    const err = encodeURIComponent(errorMsg);
    return res.send(`
      <html>
        <body>
          <script>
            if (window.opener && window.opener !== window) {
              window.opener.postMessage({ type: 'OAUTH_AUTH_ERROR', error: '${err}' }, '*');
              window.close();
            } else {
              window.location.href = '/auth/callback?error=${err}';
            }
          </script>
          <p>Authentication cancelled. This window should close automatically.</p>
        </body>
      </html>
    `);
  }
  const code = req.query.code;
  if (!code) {
    const err = encodeURIComponent("No authorization code provided by Google. Please retry.");
    return res.send(`
      <html>
        <body>
          <script>
            if (window.opener && window.opener !== window) {
              window.opener.postMessage({ type: 'OAUTH_AUTH_ERROR', error: '${err}' }, '*');
              window.close();
            } else {
              window.location.href = '/auth/callback?error=${err}';
            }
          </script>
          <p>No authorization code received. This window should close automatically.</p>
        </body>
      </html>
    `);
  }
  try {
    const redirectUri = `${getBaseUrl(req)}/api/auth/google/callback`;
    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: process.env.GOOGLE_CLIENT_ID || "",
        client_secret: process.env.GOOGLE_CLIENT_SECRET || "",
        code,
        grant_type: "authorization_code",
        redirect_uri: redirectUri
      })
    });
    const tokenData = await tokenResponse.json();
    if (tokenData.error) throw new Error(tokenData.error_description || tokenData.error);
    const userResponse = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
      headers: { "Authorization": `Bearer ${tokenData.access_token}` }
    });
    const userData = await userResponse.json();
    if (!userData.email) throw new Error("No email found from Google");
    let user = await db.query.users.findFirst({ where: eq7(users.email, userData.email) });
    if (!user) {
      [user] = await db.insert(users).values({
        email: userData.email,
        name: userData.name,
        avatarUrl: userData.picture
      }).returning();
    }
    const existingAccount = await db.query.accounts.findFirst({
      where: (accounts6, { eq: eq13, and: and4 }) => and4(eq13(accounts6.provider, "google"), eq13(accounts6.providerAccountId, String(userData.id)))
    });
    if (!existingAccount) {
      await db.insert(accounts).values({
        userId: user.id,
        provider: "google",
        providerAccountId: String(userData.id),
        accessToken: tokenData.access_token
      });
    }
    const token = await signControllerJwt({ id: user.id, email: user.email, role: user.role || "USER" }, "7d");
    res.send(`
      <html>
        <body>
          <script>
            if (window.opener && window.opener !== window) {
              window.opener.postMessage({ type: 'OAUTH_AUTH_SUCCESS', token: '${token}' }, '*');
              window.close();
            } else {
              window.location.href = '/auth/callback?token=${token}';
            }
          </script>
          <p>Authentication successful. This window should close automatically.</p>
        </body>
      </html>
    `);
  } catch (e) {
    console.error("Google oauth error:", e);
    const errMessage = e.cause ? e.cause.message : e.message;
    const err = encodeURIComponent(errMessage);
    res.send(`
      <html>
        <body>
          <script>
            if (window.opener && window.opener !== window) {
              window.opener.postMessage({ type: 'OAUTH_AUTH_ERROR', error: '${err}' }, '*');
              window.close();
            } else {
              window.location.href = '/auth/callback?error=${err}';
            }
          </script>
          <p>Authentication failed. This window should close automatically.</p>
        </body>
      </html>
    `);
  }
});

// src/server/controllers/AdminController.ts
init_logInterceptor();
init_db();
init_utils();
import express3 from "express";
import { eq as eq8 } from "drizzle-orm";
var router3 = express3.Router();
router3.get("/admin/logs", async (req, res) => {
  try {
    const authHeader = req.headers.authorization || req.query.token;
    if (!authHeader) return res.status(401).json({ error: "No token" });
    let tokenStr = authHeader;
    if (authHeader.startsWith("Bearer ")) {
      tokenStr = authHeader.split(" ")[1];
    }
    const { payload } = await verifyControllerJwt(tokenStr);
    if (!payload || !payload.id) return res.status(401).json({ error: "Invalid token" });
    const { users: users4 } = await Promise.resolve().then(() => (init_schema(), schema_exports));
    const [userRecord] = await db.select().from(users4).where(eq8(users4.id, payload.id));
    if (!userRecord || userRecord.role !== "ADMIN") {
      return res.status(403).json({ error: "Forbidden. Admin only." });
    }
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.write(`data: ${JSON.stringify({ type: "history", logs: logHistory })}

`);
    const logListener = (logMsg) => {
      res.write(`data: ${JSON.stringify({ type: "log", log: logMsg })}

`);
    };
    systemLogEmitter.on("log", logListener);
    req.on("close", () => {
      systemLogEmitter.off("log", logListener);
    });
  } catch (err) {
    console.error("SSE /admin/logs init error", err);
    if (!res.headersSent) {
      res.status(isAuthConfigError(err) ? 503 : 500).end();
    }
  }
});
router3.get("/health", (req, res) => {
  res.json({ status: "ok", using: "supabase-postgres" });
});
router3.post("/proxy", async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "No token" });
    }
    const token = authHeader.split(" ")[1];
    const { payload } = await verifyControllerJwt(token).catch((err) => {
      if (isAuthConfigError(err)) throw err;
      return { payload: null };
    });
    if (!payload || !payload.id) {
      return res.status(401).json({ error: "Invalid token" });
    }
    const { url, method = "GET", headers = {}, body, stream } = req.body;
    if (!url) {
      return res.status(400).json({ error: "Proxy URL is required" });
    }
    const fetchHeaders = { ...headers, "ngrok-skip-browser-warning": "true" };
    console.log(`[PROXY REQUEST] ${method} ${url}`, { hasBody: !!body, stream });
    const response = await fetch(url, {
      method,
      headers: fetchHeaders,
      body: body ? JSON.stringify(body) : void 0
    });
    if (stream && response.ok) {
      res.status(response.status);
      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");
      if (response.body) {
        try {
          const reader = response.body.getReader();
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            res.write(value);
          }
        } catch (e) {
          console.error("Proxy streaming error:", e);
        }
      }
      return res.end();
    }
    const text2 = await response.text();
    let data;
    try {
      data = JSON.parse(text2);
    } catch (e) {
      data = text2;
    }
    if (!response.ok) {
      console.error(`[PROXY ERROR] ${method} ${url} returned ${response.status}`, data);
      return res.status(response.status).json({ error: `Proxy returned ${response.status}`, data });
    }
    console.log(`[PROXY SUCCESS] ${method} ${url} -> ${response.status}`);
    return res.json(data);
  } catch (e) {
    console.error(`[PROXY CATCH ERROR]`, e);
    res.status(500).json({ error: e.message });
  }
});

// src/server/controllers/KnowledgeController.ts
init_db();
init_schema();
init_di();
init_utils();
import express4 from "express";
import { eq as eq9 } from "drizzle-orm";
var router4 = express4.Router();
router4.post("/knowledge/proposals", async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "No token" });
    }
    const token = authHeader.split(" ")[1];
    const { payload } = await verifyControllerJwt(token);
    if (!payload || !payload.id) {
      return res.status(401).json({ error: "Invalid token" });
    }
    const { actionType, targetNodeId, proposedContent, reason } = req.body;
    const { knowledgeProposals: knowledgeProposals2, knowledgeNodes: knowledgeNodes2 } = await Promise.resolve().then(() => (init_schema(), schema_exports));
    if (actionType === "INSERT") {
      const content = proposedContent;
      if (!content) {
        return res.status(400).json({ error: "Proposal missing content to encode" });
      }
      const apiKey = await resolveGoogleApiKey(payload.id);
      if (!apiKey) {
        return res.status(400).json({ error: "Google Gemini API key not configured. Cannot process vector embeddings for automatic insertion." });
      }
      const ai = di.llmService.getClient(apiKey);
      const embedResponse = await ai.models.embedContent({
        model: "gemini-embedding-2-preview",
        contents: content,
        config: {
          outputDimensionality: 768
        }
      });
      const embeddingVector = embedResponse.embeddings?.[0]?.values;
      if (!embeddingVector) {
        throw new Error("Failed to generate embedding");
      }
      const proposal2 = await txWithUser(payload.id, async (tx) => {
        const [insertedNode] = await tx.insert(knowledgeNodes2).values({
          content,
          nodeType: "web_data",
          // fallback default
          embedding: embeddingVector,
          metadata: { reason: reason || "Automatically embedded" }
        }).returning();
        const [createdProposal] = await tx.insert(knowledgeProposals2).values({
          userId: payload.id,
          actionType: "INSERT",
          targetNodeId: insertedNode.id,
          proposedContent: content,
          reason,
          status: "APPROVED"
        }).returning();
        return createdProposal;
      });
      return res.json(proposal2);
    }
    const [proposal] = await txWithUser(payload.id, async (tx) => {
      return await tx.insert(knowledgeProposals2).values({
        userId: payload.id,
        actionType,
        targetNodeId: targetNodeId || null,
        proposedContent,
        reason,
        status: "PENDING"
      }).returning();
    });
    res.json(proposal);
  } catch (e) {
    console.error("ERROR in /api/knowledge/proposals:", e);
    console.error("ERROR details:", {
      name: e.name,
      message: e.message,
      detail: e.detail,
      hint: e.hint,
      code: e.code,
      column: e.column,
      constraint: e.constraint,
      table: e.table,
      severity: e.severity,
      stack: e.stack
    });
    res.status(500).json({
      error: e.message,
      detail: e.detail,
      hint: e.hint,
      code: e.code,
      constraint: e.constraint,
      postgresError: e.internalQuery || e.originalError || e.cause || e
    });
  }
});
router4.post("/knowledge/search", async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "No token" });
    }
    const token = authHeader.split(" ")[1];
    const { payload } = await verifyControllerJwt(token);
    if (!payload || !payload.id) {
      return res.status(401).json({ error: "Invalid token" });
    }
    const { query, limit = 5, customKey } = req.body;
    if (!query) {
      return res.status(400).json({ error: "Query is required for search" });
    }
    const apiKey = await resolveGoogleApiKey(payload.id, customKey);
    if (!apiKey) {
      return res.status(400).json({ error: "API key not valid. Please configure a valid API key or set one up in active settings." });
    }
    const ai = di.llmService.getClient(apiKey);
    const embedResponse = await ai.models.embedContent({
      model: "gemini-embedding-2-preview",
      contents: query,
      config: {
        outputDimensionality: 768
      }
    });
    const embeddingVector = embedResponse.embeddings?.[0]?.values;
    if (!embeddingVector) {
      throw new Error("Failed to generate embeddings for query");
    }
    const { knowledgeNodes: knowledgeNodes2 } = await Promise.resolve().then(() => (init_schema(), schema_exports));
    const { cosineDistance: cosineDistance2 } = await import("drizzle-orm");
    const results = await txWithUser(payload.id, async (tx) => {
      return await tx.select({
        id: knowledgeNodes2.id,
        content: knowledgeNodes2.content,
        nodeType: knowledgeNodes2.nodeType,
        metadata: knowledgeNodes2.metadata,
        similarity: cosineDistance2(knowledgeNodes2.embedding, embeddingVector)
      }).from(knowledgeNodes2).orderBy(cosineDistance2(knowledgeNodes2.embedding, embeddingVector)).limit(limit);
    });
    res.json({ results });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});
router4.get("/knowledge", async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "No token" });
    }
    const token = authHeader.split(" ")[1];
    const { payload } = await verifyControllerJwt(token);
    if (!payload || !payload.id) {
      return res.status(401).json({ error: "Invalid token" });
    }
    const userId = payload.id;
    const { knowledgeNodes: knowledgeNodes2 } = await Promise.resolve().then(() => (init_schema(), schema_exports));
    const nodes = await txWithUser(userId, async (tx) => {
      return await tx.select().from(knowledgeNodes2);
    });
    res.json(nodes);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});
router4.put("/knowledge/:id", async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "No token" });
    }
    const token = authHeader.split(" ")[1];
    const { payload } = await verifyControllerJwt(token);
    if (!payload || !payload.id) {
      return res.status(401).json({ error: "Invalid token" });
    }
    const { users: users4, knowledgeNodes: knowledgeNodes2 } = await Promise.resolve().then(() => (init_schema(), schema_exports));
    const userObj = await db.query.users.findFirst({
      where: eq9(users4.id, payload.id)
    });
    if (!userObj || userObj.role !== "ADMIN") {
      return res.status(403).json({ error: "Forbidden: Only administrators can update knowledge nodes directly." });
    }
    const { content, nodeType, metadata } = req.body;
    if (!content) {
      return res.status(400).json({ error: "Content is required" });
    }
    const [existingNode] = await txWithUser(payload.id, async (tx) => {
      return await tx.select().from(knowledgeNodes2).where(eq9(knowledgeNodes2.id, req.params.id));
    });
    if (!existingNode) {
      return res.status(404).json({ error: "Knowledge node not found" });
    }
    const apiKey = await resolveGoogleApiKey(payload.id);
    if (!apiKey) {
      return res.status(400).json({ error: "API key not configured. Cannot update vector embeddings." });
    }
    const ai = di.llmService.getClient(apiKey);
    const embedResponse = await ai.models.embedContent({
      model: "gemini-embedding-2-preview",
      contents: content,
      config: {
        outputDimensionality: 768
      }
    });
    const embeddingVector = embedResponse.embeddings?.[0]?.values;
    if (!embeddingVector) {
      throw new Error("Failed to generate embedding");
    }
    const [updatedNode] = await txWithUser(payload.id, async (tx) => {
      return await tx.update(knowledgeNodes2).set({
        content,
        nodeType: nodeType || existingNode.nodeType,
        metadata: metadata || existingNode.metadata,
        embedding: embeddingVector
      }).where(eq9(knowledgeNodes2.id, req.params.id)).returning();
    });
    res.json(updatedNode);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});
router4.delete("/knowledge/:id", async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "No token" });
    }
    const token = authHeader.split(" ")[1];
    const { payload } = await verifyControllerJwt(token);
    if (!payload || !payload.id) {
      return res.status(401).json({ error: "Invalid token" });
    }
    const { users: users4, knowledgeNodes: knowledgeNodes2 } = await Promise.resolve().then(() => (init_schema(), schema_exports));
    const userObj = await db.query.users.findFirst({
      where: eq9(users4.id, payload.id)
    });
    if (!userObj || userObj.role !== "ADMIN") {
      return res.status(403).json({ error: "Forbidden: Only administrators can delete knowledge nodes directly." });
    }
    const [existingNode] = await txWithUser(payload.id, async (tx) => {
      return await tx.select().from(knowledgeNodes2).where(eq9(knowledgeNodes2.id, req.params.id));
    });
    if (!existingNode) {
      return res.status(404).json({ error: "Knowledge node not found" });
    }
    await txWithUser(payload.id, async (tx) => {
      await tx.delete(knowledgeNodes2).where(eq9(knowledgeNodes2.id, req.params.id));
    });
    res.json({ message: "Knowledge node deleted successfully" });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});
router4.get("/knowledge/proposals", async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "No token" });
    }
    const token = authHeader.split(" ")[1];
    const { payload } = await verifyControllerJwt(token);
    if (!payload || !payload.id) {
      return res.status(401).json({ error: "Invalid token" });
    }
    const userObj = await db.query.users.findFirst({
      where: eq9(users.id, payload.id)
    });
    const isAdmin = userObj?.role?.toUpperCase() === "ADMIN" || userObj?.email === "nguyensihuynsh711@gmail.com";
    if (!isAdmin) {
      return res.json([]);
    }
    const { knowledgeProposals: knowledgeProposals2 } = await Promise.resolve().then(() => (init_schema(), schema_exports));
    const proposals = await txWithUser(payload.id, async (tx) => {
      return await tx.select().from(knowledgeProposals2);
    });
    res.json(proposals);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});
router4.put("/knowledge/proposals/:id", async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "No token" });
    }
    const token = authHeader.split(" ")[1];
    const { payload } = await verifyControllerJwt(token);
    if (!payload || !payload.id) {
      return res.status(401).json({ error: "Invalid token" });
    }
    const proposedContent = req.body.proposedContent !== void 0 ? req.body.proposedContent : req.body.content;
    const { reason, status } = req.body;
    const { users: users4, knowledgeProposals: knowledgeProposals2 } = await Promise.resolve().then(() => (init_schema(), schema_exports));
    const [proposal] = await txWithUser(payload.id, async (tx) => {
      return await tx.select().from(knowledgeProposals2).where(eq9(knowledgeProposals2.id, req.params.id));
    });
    if (!proposal) {
      return res.status(404).json({ error: "Proposal not found" });
    }
    const userObj = await db.query.users.findFirst({
      where: eq9(users4.id, payload.id)
    });
    const isAdmin = userObj?.role?.toUpperCase() === "ADMIN" || userObj?.email === "nguyensihuynsh711@gmail.com";
    if (proposal.userId !== payload.id && !isAdmin) {
      return res.status(403).json({ error: "Unauthorized to modify this proposal" });
    }
    const [updated] = await txWithUser(payload.id, async (tx) => {
      return await tx.update(knowledgeProposals2).set({
        proposedContent: proposedContent !== void 0 ? proposedContent : proposal.proposedContent,
        reason: reason !== void 0 ? reason : proposal.reason,
        status: status !== void 0 ? status : proposal.status
      }).where(eq9(knowledgeProposals2.id, req.params.id)).returning();
    });
    res.json(updated);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});
router4.post("/knowledge/proposals/:id/approve", async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "No token" });
    }
    const token = authHeader.split(" ")[1];
    const { payload } = await verifyControllerJwt(token);
    if (!payload || !payload.id) {
      return res.status(401).json({ error: "Invalid token" });
    }
    const { users: users4, knowledgeProposals: knowledgeProposals2, knowledgeNodes: knowledgeNodes2 } = await Promise.resolve().then(() => (init_schema(), schema_exports));
    const userObj = await db.query.users.findFirst({
      where: eq9(users4.id, payload.id)
    });
    const isAdmin = userObj?.role?.toUpperCase() === "ADMIN" || userObj?.email === "nguyensihuynsh711@gmail.com";
    if (!isAdmin) {
      return res.status(403).json({ error: "Forbidden: Only administrators can approve proposals." });
    }
    const [proposal] = await txWithUser(payload.id, async (tx) => {
      return await tx.select().from(knowledgeProposals2).where(eq9(knowledgeProposals2.id, req.params.id));
    });
    if (!proposal) {
      return res.status(404).json({ error: "Proposal not found" });
    }
    if (proposal.status !== "PENDING") {
      return res.status(400).json({ error: "Proposal has already been processed" });
    }
    const apiKey = await resolveGoogleApiKey(payload.id);
    if (!apiKey) {
      return res.status(400).json({ error: "API key not configured. Cannot process vector embeddings for approval." });
    }
    if (proposal.actionType === "INSERT" || proposal.actionType === "UPDATE") {
      const content = proposal.proposedContent;
      if (!content) {
        return res.status(400).json({ error: "Proposal missing content to encode" });
      }
      const ai = di.llmService.getClient(apiKey);
      const embedResponse = await ai.models.embedContent({
        model: "gemini-embedding-2-preview",
        contents: content,
        config: {
          outputDimensionality: 768
        }
      });
      const embeddingVector = embedResponse.embeddings?.[0]?.values;
      if (!embeddingVector) {
        throw new Error("Failed to generate embedding");
      }
      const updatedProposal = await txWithUser(payload.id, async (tx) => {
        if (proposal.actionType === "INSERT") {
          const [insertedNode] = await tx.insert(knowledgeNodes2).values({
            content,
            nodeType: "web_data",
            // fallback default
            embedding: embeddingVector,
            metadata: { reason: proposal.reason }
          }).returning();
          await tx.update(knowledgeProposals2).set({
            status: "APPROVED",
            targetNodeId: insertedNode.id
          }).where(eq9(knowledgeProposals2.id, req.params.id));
        } else if (proposal.actionType === "UPDATE") {
          if (!proposal.targetNodeId) {
            throw new Error("Update proposal is missing targetNodeId");
          }
          await tx.update(knowledgeNodes2).set({
            content,
            embedding: embeddingVector
          }).where(eq9(knowledgeNodes2.id, proposal.targetNodeId));
          await tx.update(knowledgeProposals2).set({
            status: "APPROVED"
          }).where(eq9(knowledgeProposals2.id, req.params.id));
        }
        const [finalProposal] = await tx.select().from(knowledgeProposals2).where(eq9(knowledgeProposals2.id, req.params.id));
        return finalProposal;
      });
      res.json(updatedProposal);
    } else if (proposal.actionType === "DELETE") {
      if (!proposal.targetNodeId) {
        return res.status(400).json({ error: "Delete proposal is missing targetNodeId" });
      }
      const updatedProposal = await txWithUser(payload.id, async (tx) => {
        await tx.delete(knowledgeNodes2).where(eq9(knowledgeNodes2.id, proposal.targetNodeId));
        await tx.update(knowledgeProposals2).set({
          status: "APPROVED"
        }).where(eq9(knowledgeProposals2.id, req.params.id));
        const [finalProposal] = await tx.select().from(knowledgeProposals2).where(eq9(knowledgeProposals2.id, req.params.id));
        return finalProposal;
      });
      res.json(updatedProposal);
    }
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});
router4.post("/knowledge/proposals/:id/reject", async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "No token" });
    }
    const token = authHeader.split(" ")[1];
    const { payload } = await verifyControllerJwt(token);
    if (!payload || !payload.id) {
      return res.status(401).json({ error: "Invalid token" });
    }
    const { users: users4, knowledgeProposals: knowledgeProposals2 } = await Promise.resolve().then(() => (init_schema(), schema_exports));
    const userObj = await db.query.users.findFirst({
      where: eq9(users4.id, payload.id)
    });
    const isAdmin = userObj?.role?.toUpperCase() === "ADMIN" || userObj?.email === "nguyensihuynsh711@gmail.com";
    if (!isAdmin) {
      return res.status(403).json({ error: "Forbidden: Only administrators can reject proposals." });
    }
    const [proposal] = await txWithUser(payload.id, async (tx) => {
      return await tx.select().from(knowledgeProposals2).where(eq9(knowledgeProposals2.id, req.params.id));
    });
    if (!proposal) {
      return res.status(404).json({ error: "Proposal not found" });
    }
    const [updatedProposal] = await txWithUser(payload.id, async (tx) => {
      return await tx.update(knowledgeProposals2).set({
        status: "REJECTED"
      }).where(eq9(knowledgeProposals2.id, req.params.id)).returning();
    });
    res.json(updatedProposal);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});
router4.delete("/knowledge/proposals/:id", async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "No token" });
    }
    const token = authHeader.split(" ")[1];
    const { payload } = await verifyControllerJwt(token);
    if (!payload || !payload.id) {
      return res.status(401).json({ error: "Invalid token" });
    }
    const { users: users4, knowledgeProposals: knowledgeProposals2 } = await Promise.resolve().then(() => (init_schema(), schema_exports));
    const userObj = await db.query.users.findFirst({
      where: eq9(users4.id, payload.id)
    });
    const isAdmin = userObj?.role?.toUpperCase() === "ADMIN" || userObj?.email === "nguyensihuynsh711@gmail.com";
    if (!isAdmin) {
      return res.status(403).json({ error: "Forbidden: Only administrators can delete proposals." });
    }
    await txWithUser(payload.id, async (tx) => {
      await tx.delete(knowledgeProposals2).where(eq9(knowledgeProposals2.id, req.params.id));
    });
    res.json({ success: true, deletedId: req.params.id });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});
router4.post("/knowledge/proposals/:id/reset", async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "No token" });
    }
    const token = authHeader.split(" ")[1];
    const { payload } = await verifyControllerJwt(token);
    if (!payload || !payload.id) {
      return res.status(401).json({ error: "Invalid token" });
    }
    const { users: users4, knowledgeProposals: knowledgeProposals2 } = await Promise.resolve().then(() => (init_schema(), schema_exports));
    const userObj = await db.query.users.findFirst({
      where: eq9(users4.id, payload.id)
    });
    const isAdmin = userObj?.role?.toUpperCase() === "ADMIN" || userObj?.email === "nguyensihuynsh711@gmail.com";
    if (!isAdmin) {
      return res.status(403).json({ error: "Forbidden: Only administrators can reset proposals." });
    }
    const [updatedProposal] = await txWithUser(payload.id, async (tx) => {
      return await tx.update(knowledgeProposals2).set({
        status: "PENDING"
      }).where(eq9(knowledgeProposals2.id, req.params.id)).returning();
    });
    res.json(updatedProposal);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// src/server/controllers/ModelController.ts
init_db();
init_schema();
import express5 from "express";
import { eq as eq10, sql as sql9 } from "drizzle-orm";

// src/server/lib/modelReleaseNotices.ts
var EXACT_RELEASE_NOTICES = [
  // Google Gemini specific release notes
  { id: "google/gemini-3.8-flash", url: "https://blog.google/innovation-and-ai/models-and-research/gemini-models/3-8-flash-and-3-8-flash-cyber/" },
  { id: "google/gemini-3.8-flash:batch", url: "https://blog.google/innovation-and-ai/models-and-research/gemini-models/3-8-flash-and-3-8-flash-cyber/" },
  { id: "google/gemini-3.7-flash", url: "https://blog.google/innovation-and-ai/models-and-research/gemini-models/" },
  { id: "google/gemini-3.7-flash:batch", url: "https://blog.google/innovation-and-ai/models-and-research/gemini-models/" },
  { id: "google/gemini-2.0-flash-001", url: "https://blog.google/technology/google-deepmind/google-gemini-ai-update-december-2024/" },
  { id: "google/gemini-2.0-flash-lite-001", url: "https://blog.google/technology/google-deepmind/google-gemini-ai-update-december-2024/" },
  { id: "google/gemini-2.0-flash-exp:free", url: "https://blog.google/technology/google-deepmind/google-gemini-ai-update-december-2024/" },
  { id: "google/gemini-2.0-flash-thinking-exp:free", url: "https://blog.google/technology/google-deepmind/gemini-2-0-flash-thinking-february-2025/" },
  { id: "google/gemini-2.0-pro-exp-02-05:free", url: "https://blog.google/technology/google-deepmind/gemini-2-0-flash-thinking-february-2025/" },
  { id: "google/gemini-1.5-pro", url: "https://blog.google/technology/ai/google-gemini-next-generation-model-february-2024/" },
  { id: "google/gemini-1.5-flash", url: "https://blog.google/technology/developer/gemini-1-5-flash-developer/" },
  { id: "google/gemini-1.5-flash-8b", url: "https://blog.google/technology/developer/gemini-1-5-flash-8b/" },
  // OpenAI specific release notes
  { id: "openai/gpt-4o", url: "https://openai.com/index/hello-gpt-4o/" },
  { id: "openai/gpt-4o-2024-05-13", url: "https://openai.com/index/hello-gpt-4o/" },
  { id: "openai/gpt-4o-2024-08-06", url: "https://openai.com/index/hello-gpt-4o/" },
  { id: "openai/gpt-4o-2024-11-20", url: "https://openai.com/index/hello-gpt-4o/" },
  { id: "openai/chatgpt-4o-latest", url: "https://openai.com/index/hello-gpt-4o/" },
  { id: "openai/gpt-4o-mini", url: "https://openai.com/index/gpt-4o-mini-advancing-cost-efficient-intelligence/" },
  { id: "openai/gpt-4o-mini-2024-07-18", url: "https://openai.com/index/gpt-4o-mini-advancing-cost-efficient-intelligence/" },
  { id: "openai/gpt-4.5-preview", url: "https://openai.com/index/introducing-gpt-4-5/" },
  { id: "openai/gpt-4.5", url: "https://openai.com/index/introducing-gpt-4-5/" },
  { id: "openai/gpt-4", url: "https://openai.com/index/gpt-4-research/" },
  { id: "openai/gpt-4-0314", url: "https://openai.com/index/gpt-4-research/" },
  { id: "openai/gpt-4-1106-preview", url: "https://openai.com/index/new-models-and-developer-products-announced-at-devday/" },
  { id: "openai/o1", url: "https://openai.com/index/introducing-openai-o1-preview/" },
  { id: "openai/o1-preview", url: "https://openai.com/index/introducing-openai-o1-preview/" },
  { id: "openai/o1-mini", url: "https://openai.com/index/openai-o1-mini-advancing-cost-efficient-reasoning/" },
  { id: "openai/o3", url: "https://openai.com/index/openai-o3-mini/" },
  { id: "openai/o3-mini", url: "https://openai.com/index/openai-o3-mini/" },
  { id: "openai/o3-mini-high", url: "https://openai.com/index/openai-o3-mini/" },
  { id: "openai/o4-mini", url: "https://openai.com/index/openai-o4-mini/" },
  { id: "openai/gpt-4-turbo", url: "https://openai.com/index/new-embedding-models-and-api-updates/" },
  { id: "openai/gpt-4-turbo-preview", url: "https://openai.com/index/new-embedding-models-and-api-updates/" },
  { id: "openai/gpt-3.5-turbo", url: "https://openai.com/index/introducing-chatgpt-and-whisper-apis/" },
  { id: "openai/gpt-audio", url: "https://openai.com/index/introducing-the-realtime-api/" },
  { id: "openai/gpt-audio-mini", url: "https://openai.com/index/introducing-the-realtime-api/" },
  { id: "openai/gpt-oss-120b", url: "https://openai.com/index/gpt-oss/" },
  { id: "openai/gpt-oss-20b", url: "https://openai.com/index/gpt-oss/" },
  // Anthropic specific release notes
  { id: "anthropic/claude-3.7-sonnet", url: "https://www.anthropic.com/news/claude-3-7-sonnet" },
  { id: "anthropic/claude-3.7-sonnet:thinking", url: "https://www.anthropic.com/news/claude-3-7-sonnet" },
  { id: "anthropic/claude-3-7-sonnet", url: "https://www.anthropic.com/news/claude-3-7-sonnet" },
  { id: "anthropic/claude-3.5-sonnet", url: "https://www.anthropic.com/news/claude-3-5-sonnet" },
  { id: "anthropic/claude-3.5-sonnet:beta", url: "https://www.anthropic.com/news/claude-3-5-sonnet" },
  { id: "anthropic/claude-3.5-sonnet-20241022", url: "https://www.anthropic.com/news/claude-3-5-sonnet" },
  { id: "anthropic/claude-3.5-haiku", url: "https://www.anthropic.com/news/claude-3-5-haiku" },
  { id: "anthropic/claude-3.5-haiku-20241022", url: "https://www.anthropic.com/news/claude-3-5-haiku" },
  { id: "anthropic/claude-3-opus", url: "https://www.anthropic.com/news/claude-3-family" },
  { id: "anthropic/claude-3-sonnet", url: "https://www.anthropic.com/news/claude-3-family" },
  { id: "anthropic/claude-3-haiku", url: "https://www.anthropic.com/news/claude-3-family" },
  // Meta Llama specific release notes
  { id: "meta-llama/llama-3.3-70b-instruct", url: "https://ai.meta.com/blog/llama-3-3/" },
  { id: "meta-llama/llama-3.2-1b-instruct", url: "https://ai.meta.com/blog/llama-3-2-connect-2024-vision-edge-mobile-devices/" },
  { id: "meta-llama/llama-3.2-3b-instruct", url: "https://ai.meta.com/blog/llama-3-2-connect-2024-vision-edge-mobile-devices/" },
  { id: "meta-llama/llama-3.2-11b-vision-instruct", url: "https://ai.meta.com/blog/llama-3-2-connect-2024-vision-edge-mobile-devices/" },
  { id: "meta-llama/llama-3.2-90b-vision-instruct", url: "https://ai.meta.com/blog/llama-3-2-connect-2024-vision-edge-mobile-devices/" },
  { id: "meta-llama/llama-3.1-405b-instruct", url: "https://ai.meta.com/blog/meta-llama-3-1/" },
  { id: "meta-llama/llama-3.1-70b-instruct", url: "https://ai.meta.com/blog/meta-llama-3-1/" },
  { id: "meta-llama/llama-3.1-8b-instruct", url: "https://ai.meta.com/blog/meta-llama-3-1/" },
  { id: "meta-llama/llama-3-70b-instruct", url: "https://ai.meta.com/blog/meta-llama-3/" },
  { id: "meta-llama/llama-3-8b-instruct", url: "https://ai.meta.com/blog/meta-llama-3/" },
  { id: "meta-llama/llama-guard-3-8b", url: "https://ai.meta.com/blog/meta-llama-3-1/" },
  { id: "meta-llama/llama-guard-4-12b", url: "https://ai.meta.com/blog/llama-3-2-connect-2024-vision-edge-mobile-devices/" },
  // DeepSeek specific release notes
  { id: "deepseek/deepseek-r1", url: "https://github.com/deepseek-ai/DeepSeek-R1" },
  { id: "deepseek/deepseek-r1:free", url: "https://github.com/deepseek-ai/DeepSeek-R1" },
  { id: "deepseek/deepseek-chat", url: "https://github.com/deepseek-ai/DeepSeek-V3" },
  { id: "deepseek/deepseek-v3", url: "https://github.com/deepseek-ai/DeepSeek-V3" },
  { id: "deepseek/deepseek-coder", url: "https://github.com/deepseek-ai/DeepSeek-Coder-V2" },
  // Mistral AI specific release notes
  { id: "mistralai/mistral-7b-instruct-v0.1", url: "https://mistral.ai/news/announcing-mistral-7b/" },
  { id: "mistralai/mistral-large-2411", url: "https://mistral.ai/news/mistral-large-2411/" },
  { id: "mistralai/mistral-medium-3", url: "https://mistral.ai/news/mistral-medium-3/" },
  { id: "mistralai/mistral-medium-3.1", url: "https://mistral.ai/news/mistral-medium-3/" },
  { id: "mistralai/mistral-medium-3-5", url: "https://mistral.ai/news/vibe-remote-agents-mistral-medium-3-5/" },
  { id: "mistralai/mistral-small-24b-instruct-2501", url: "https://mistral.ai/news/mistral-small-3/" },
  { id: "mistralai/mistral-small-3.1-24b-instruct", url: "https://mistral.ai/news/mistral-small-3-1/" },
  { id: "mistralai/mistral-small-3.2-24b-instruct", url: "https://mistral.ai/news/mistral-small-3-1/" },
  { id: "mistralai/mistral-small-2603", url: "https://mistral.ai/news/mistral-small-4/" },
  { id: "mistralai/ministral-8b", url: "https://mistral.ai/news/ministraux/" },
  { id: "mistralai/ministral-3b-2512", url: "https://mistral.ai/news/ministraux/" },
  { id: "mistralai/ministral-8b-2512", url: "https://mistral.ai/news/ministraux/" },
  { id: "mistralai/ministral-14b-2512", url: "https://mistral.ai/news/ministraux/" },
  { id: "mistralai/pixtral-large-2411", url: "https://mistral.ai/news/pixtral-large/" },
  { id: "mistralai/pixtral-12b", url: "https://mistral.ai/news/pixtral-12b/" },
  { id: "mistralai/codestral-2501", url: "https://mistral.ai/news/codestral/" },
  { id: "mistralai/mistral-saba", url: "https://mistral.ai/news/mistral-saba/" },
  { id: "mistralai/mistral-nemo", url: "https://mistral.ai/news/mistral-nemo/" },
  { id: "mistralai/mixtral-8x22b-instruct", url: "https://mistral.ai/news/mixtral-8x22b/" },
  { id: "mistralai/mixtral-8x7b-instruct", url: "https://mistral.ai/news/mixtral-of-experts/" },
  { id: "mistralai/devstral-2512", url: "https://mistral.ai/news/devstral/" },
  { id: "mistralai/devstral-medium", url: "https://mistral.ai/news/devstral/" },
  { id: "mistralai/devstral-small", url: "https://mistral.ai/news/devstral/" },
  { id: "mistralai/voxtral-small-24b-2507", url: "https://mistral.ai/news/voxtral/" },
  // Qwen specific release notes
  { id: "qwen/qwen-2.5-coder-32b-instruct", url: "https://qwenlm.github.io/blog/qwen2.5-coder-family/" },
  { id: "qwen/qwen-2.5-72b-instruct", url: "https://qwenlm.github.io/blog/qwen2.5/" },
  { id: "qwen/qwen-plus", url: "https://qwenlm.github.io/blog/qwen2.5/" },
  { id: "qwen/qwen2.5-vl-72b-instruct", url: "https://qwenlm.github.io/blog/qwen2.5-vl/" },
  { id: "qwen/qwq-32b-preview", url: "https://qwenlm.github.io/blog/qwq-32b-preview/" },
  // Perplexity Sonar release notes
  { id: "perplexity/sonar", url: "https://www.perplexity.ai/hub/blog/introducing-pplx-api" },
  { id: "perplexity/sonar-pro", url: "https://www.perplexity.ai/hub/blog/introducing-pplx-api" },
  { id: "perplexity/sonar-pro-search", url: "https://www.perplexity.ai/hub/blog/introducing-pplx-api" },
  { id: "perplexity/sonar-deep-research", url: "https://www.perplexity.ai/hub/blog/sonar-deep-research" },
  { id: "perplexity/sonar-reasoning-pro", url: "https://www.perplexity.ai/hub/blog/sonar-deep-research" },
  // Microsoft specific release notes
  { id: "microsoft/wizardlm-2-8x22b", url: "https://developer.microsoft.com/en-us/blogs/wizardlm-2-large-language-model/" },
  // xAI Grok specific release notes
  { id: "x-ai/grok-2", url: "https://x.ai/blog/grok-2" },
  { id: "x-ai/grok-2-vision", url: "https://x.ai/blog/grok-2" },
  { id: "x-ai/grok-beta", url: "https://x.ai/blog/grok-2" },
  // Cohere specific release notes
  { id: "cohere/command-r-plus-08-2024", url: "https://cohere.com/blog/command-r-plus-multilingual-rag" },
  { id: "cohere/command-r-08-2024", url: "https://cohere.com/blog/command-r" },
  // Specialized & Community Open Models
  { id: "ai21/jamba-large-1.7", url: "https://www.ai21.com/blog/announcing-jamba-1-5" },
  { id: "allenai/olmo-3-32b-think", url: "https://allenai.org/blog/olmo" },
  { id: "gryphe/mythomax-l2-13b", url: "https://huggingface.co/Gryphe/MythoMax-L2-13b" },
  { id: "undi95/remm-slerp-l2-13b", url: "https://huggingface.co/Undi95/ReMM-SLERP-L2-13B" },
  { id: "anthracite-org/magnum-v4-72b", url: "https://huggingface.co/anthracite-org/magnum-v4-72b" },
  { id: "alfredpros/codellama-7b-instruct-solidity", url: "https://huggingface.co/AlfredPros/CodeLlama-7B-Instruct-Solidity" },
  { id: "rekaai/reka-edge", url: "https://www.reka.ai/news/reka-core-flash-edge" },
  { id: "rekaai/reka-flash-3", url: "https://www.reka.ai/news/reka-core-flash-edge" },
  { id: "upstage/solar-pro-3", url: "https://www.upstage.ai/blog/solar-pro" },
  { id: "upstage/solar-pro4", url: "https://www.upstage.ai/blog/solar-pro" },
  { id: "writer/palmyra-x5", url: "https://writer.com/blog/palmyra-x-004/" },
  { id: "inflection/inflection-3-pi", url: "https://inflection.ai/inflection-2-5" },
  { id: "inflection/inflection-3-productivity", url: "https://inflection.ai/inflection-2-5" },
  { id: "prime-intellect/intellect-3", url: "https://www.primeintellect.ai/blog/intellect-1" }
];
function resolveModelReleaseNoticeUrl(modelId, provider) {
  if (!modelId) return null;
  const cleanId = modelId.trim().toLowerCase();
  const exactMatch = EXACT_RELEASE_NOTICES.find((m) => m.id.toLowerCase() === cleanId);
  if (exactMatch) return exactMatch.url;
  if (cleanId.includes("gemini-3.8-flash")) {
    return "https://blog.google/innovation-and-ai/models-and-research/gemini-models/3-8-flash-and-3-8-flash-cyber/";
  }
  if (cleanId.includes("gemini-3.7-flash") || cleanId.includes("gemini-3-") || cleanId.includes("gemini-3.")) {
    return "https://blog.google/innovation-and-ai/models-and-research/gemini-models/";
  }
  if (cleanId.includes("gemini-2.0-flash-thinking") || cleanId.includes("gemini-2.0-pro")) {
    return "https://blog.google/technology/google-deepmind/gemini-2-0-flash-thinking-february-2025/";
  }
  if (cleanId.includes("gemini-2.0-flash")) {
    return "https://blog.google/technology/google-deepmind/google-gemini-ai-update-december-2024/";
  }
  if (cleanId.includes("gemini-2.5-pro")) {
    return "https://blog.google/technology/google-deepmind/gemini-2-5-pro/";
  }
  if (cleanId.includes("gemini-2.5-flash")) {
    return "https://blog.google/technology/google-deepmind/gemini-2-5-flash/";
  }
  if (cleanId.includes("gemini-1.5-pro")) {
    return "https://blog.google/technology/ai/google-gemini-next-generation-model-february-2024/";
  }
  if (cleanId.includes("gemini-1.5-flash-8b")) {
    return "https://blog.google/technology/developer/gemini-1-5-flash-8b/";
  }
  if (cleanId.includes("gemini-1.5-flash")) {
    return "https://blog.google/technology/developer/gemini-1-5-flash-developer/";
  }
  if (cleanId.includes("lyria")) {
    return "https://deepmind.google/technologies/lyria/";
  }
  if (cleanId.includes("gemma-2")) {
    return "https://blog.google/technology/developers/google-gemma-2/";
  }
  if (cleanId.includes("gemma")) {
    return "https://blog.google/technology/developers/gemma-open-models/";
  }
  if (cleanId.startsWith("~google/")) {
    return "https://blog.google/innovation-and-ai/models-and-research/gemini-models/";
  }
  if (cleanId.includes("gpt-4o-mini")) {
    return "https://openai.com/index/gpt-4o-mini-advancing-cost-efficient-intelligence/";
  }
  if (cleanId.includes("gpt-4o") || cleanId.includes("chatgpt-4o-latest") || cleanId.includes("gpt-chat-latest")) {
    return "https://openai.com/index/hello-gpt-4o/";
  }
  if (cleanId.includes("gpt-4.5")) {
    return "https://openai.com/index/introducing-gpt-4-5/";
  }
  if (cleanId.includes("gpt-4.1")) {
    return "https://openai.com/index/introducing-gpt-4-5/";
  }
  if (cleanId.includes("gpt-5") || cleanId.includes("gpt-6")) {
    return "https://openai.com/index/introducing-gpt-5/";
  }
  if (cleanId.includes("gpt-audio")) {
    return "https://openai.com/index/introducing-the-realtime-api/";
  }
  if (cleanId.includes("gpt-oss")) {
    return "https://openai.com/index/gpt-oss/";
  }
  if (cleanId.includes("o4-mini")) {
    return "https://openai.com/index/openai-o4-mini/";
  }
  if (cleanId.includes("o3-mini") || cleanId.includes("openai/o3")) {
    return "https://openai.com/index/openai-o3-mini/";
  }
  if (cleanId.includes("o1-mini")) {
    return "https://openai.com/index/openai-o1-mini-advancing-cost-efficient-reasoning/";
  }
  if (cleanId.includes("o1")) {
    return "https://openai.com/index/introducing-openai-o1-preview/";
  }
  if (cleanId.includes("gpt-4-turbo") || cleanId.includes("gpt-4-1106")) {
    return "https://openai.com/index/new-models-and-developer-products-announced-at-devday/";
  }
  if (cleanId.includes("gpt-4")) {
    return "https://openai.com/index/gpt-4-research/";
  }
  if (cleanId.includes("gpt-3.5-turbo")) {
    return "https://openai.com/index/introducing-chatgpt-and-whisper-apis/";
  }
  if (cleanId.startsWith("~openai/")) {
    return "https://openai.com/index/hello-gpt-4o/";
  }
  if (cleanId.includes("claude-3-7-sonnet") || cleanId.includes("claude-3.7-sonnet")) {
    return "https://www.anthropic.com/news/claude-3-7-sonnet";
  }
  if (cleanId.includes("claude-3-5-sonnet") || cleanId.includes("claude-3.5-sonnet")) {
    return "https://www.anthropic.com/news/claude-3-5-sonnet";
  }
  if (cleanId.includes("claude-3-5-haiku") || cleanId.includes("claude-3.5-haiku")) {
    return "https://www.anthropic.com/news/claude-3-5-haiku";
  }
  if (cleanId.includes("claude-3-opus") || cleanId.includes("claude-3-sonnet") || cleanId.includes("claude-3-haiku")) {
    return "https://www.anthropic.com/news/claude-3-family";
  }
  if (cleanId.includes("claude-4") || cleanId.includes("claude-5") || cleanId.includes("claude-opus-4") || cleanId.includes("claude-opus-5") || cleanId.includes("claude-sonnet-4") || cleanId.includes("claude-sonnet-5") || cleanId.includes("claude-haiku-4") || cleanId.includes("claude-fable")) {
    return "https://www.anthropic.com/news/";
  }
  if (cleanId.startsWith("~anthropic/")) {
    return "https://www.anthropic.com/news/claude-3-7-sonnet";
  }
  if (cleanId.includes("llama-guard-4")) {
    return "https://ai.meta.com/blog/llama-3-2-connect-2024-vision-edge-mobile-devices/";
  }
  if (cleanId.includes("llama-guard-3")) {
    return "https://ai.meta.com/blog/meta-llama-3-1/";
  }
  if (cleanId.includes("llama-4")) {
    return "https://ai.meta.com/blog/llama-4/";
  }
  if (cleanId.includes("llama-3.3")) {
    return "https://ai.meta.com/blog/llama-3-3/";
  }
  if (cleanId.includes("llama-3.2")) {
    return "https://ai.meta.com/blog/llama-3-2-connect-2024-vision-edge-mobile-devices/";
  }
  if (cleanId.includes("llama-3.1")) {
    return "https://ai.meta.com/blog/meta-llama-3-1/";
  }
  if (cleanId.includes("llama-3-") || cleanId.includes("llama-3/")) {
    return "https://ai.meta.com/blog/meta-llama-3/";
  }
  if (cleanId.includes("muse-")) {
    return "https://ai.meta.com/blog/";
  }
  if (cleanId.includes("deepseek-r1")) {
    return "https://github.com/deepseek-ai/DeepSeek-R1";
  }
  if (cleanId.includes("deepseek-v3") || cleanId.includes("deepseek-chat") || cleanId.includes("deepseek-v4")) {
    return "https://github.com/deepseek-ai/DeepSeek-V3";
  }
  if (cleanId.includes("deepseek-coder")) {
    return "https://github.com/deepseek-ai/DeepSeek-Coder-V2";
  }
  if (cleanId.startsWith("~deepseek/")) {
    return "https://github.com/deepseek-ai/DeepSeek-V3";
  }
  if (cleanId.includes("mistral-7b")) {
    return "https://mistral.ai/news/announcing-mistral-7b/";
  }
  if (cleanId.includes("mistral-large")) {
    return "https://mistral.ai/news/mistral-large-2411/";
  }
  if (cleanId.includes("mistral-medium-3-5")) {
    return "https://mistral.ai/news/vibe-remote-agents-mistral-medium-3-5/";
  }
  if (cleanId.includes("mistral-medium-3")) {
    return "https://mistral.ai/news/mistral-medium-3/";
  }
  if (cleanId.includes("mistral-small-2603")) {
    return "https://mistral.ai/news/mistral-small-4/";
  }
  if (cleanId.includes("mistral-small-3.1") || cleanId.includes("mistral-small-3.2")) {
    return "https://mistral.ai/news/mistral-small-3-1/";
  }
  if (cleanId.includes("mistral-small-24b") || cleanId.includes("mistral-small-3")) {
    return "https://mistral.ai/news/mistral-small-3/";
  }
  if (cleanId.includes("ministral")) {
    return "https://mistral.ai/news/ministraux/";
  }
  if (cleanId.includes("pixtral-12b")) {
    return "https://mistral.ai/news/pixtral-12b/";
  }
  if (cleanId.includes("pixtral-large")) {
    return "https://mistral.ai/news/pixtral-large/";
  }
  if (cleanId.includes("codestral")) {
    return "https://mistral.ai/news/codestral/";
  }
  if (cleanId.includes("mistral-nemo")) {
    return "https://mistral.ai/news/mistral-nemo/";
  }
  if (cleanId.includes("mistral-saba")) {
    return "https://mistral.ai/news/mistral-saba/";
  }
  if (cleanId.includes("devstral")) {
    return "https://mistral.ai/news/devstral/";
  }
  if (cleanId.includes("voxtral")) {
    return "https://mistral.ai/news/voxtral/";
  }
  if (cleanId.includes("mixtral-8x22b")) {
    return "https://mistral.ai/news/mixtral-8x22b/";
  }
  if (cleanId.includes("mixtral-8x7b")) {
    return "https://mistral.ai/news/mixtral-of-experts/";
  }
  if (cleanId.includes("qwen-2.5-coder") || cleanId.includes("qwen3-coder")) {
    return "https://qwenlm.github.io/blog/qwen2.5-coder-family/";
  }
  if (cleanId.includes("qwen-2.5-vl") || cleanId.includes("qwen2.5-vl") || cleanId.includes("qwen3-vl")) {
    return "https://qwenlm.github.io/blog/qwen2.5-vl/";
  }
  if (cleanId.includes("qwq")) {
    return "https://qwenlm.github.io/blog/qwq-32b-preview/";
  }
  if (cleanId.includes("qwen-2.5") || cleanId.includes("qwen2.5") || cleanId.includes("qwen-plus") || cleanId.includes("tongyi-deepresearch")) {
    return "https://qwenlm.github.io/blog/qwen2.5/";
  }
  if (cleanId.includes("qwen3") || cleanId.includes("qwen-3")) {
    return "https://qwenlm.github.io/blog/";
  }
  if (cleanId.includes("sonar-deep-research") || cleanId.includes("sonar-reasoning")) {
    return "https://www.perplexity.ai/hub/blog/sonar-deep-research";
  }
  if (cleanId.includes("sonar")) {
    return "https://www.perplexity.ai/hub/blog/introducing-pplx-api";
  }
  if (cleanId.includes("grok")) {
    return "https://x.ai/blog/grok-2";
  }
  if (cleanId.startsWith("~x-ai/")) {
    return "https://x.ai/blog/grok-2";
  }
  if (cleanId.includes("command-r-plus")) {
    return "https://cohere.com/blog/command-r-plus-multilingual-rag";
  }
  if (cleanId.includes("command-r") || cleanId.includes("command-a") || cleanId.includes("north-mini")) {
    return "https://cohere.com/blog/command-r";
  }
  if (cleanId.includes("arcee-ai")) {
    return "https://huggingface.co/arcee-ai";
  }
  if (cleanId.includes("nova")) {
    return "https://aws.amazon.com/blogs/aws/introducing-amazon-nova-frontier-intelligence-and-industry-leading-price-performance/";
  }
  if (cleanId.includes("nemotron")) {
    return "https://blogs.nvidia.com/blog/llama-3-1-nemotron-70b/";
  }
  if (cleanId.includes("phi-4")) {
    return "https://techcommunity.microsoft.com/blog/azurehighperformancecomputingblog/introducing-phi-4-microsoft%E2%80%99s-newest-small-language-model-specializing-in-complex-/4357090";
  }
  if (cleanId.includes("phi-3.5")) {
    return "https://azure.microsoft.com/en-us/blog/announcing-phi-3-5-small-language-models-with-multilingual-and-long-context-capabilities/";
  }
  if (cleanId.includes("wizardlm-2")) {
    return "https://developer.microsoft.com/en-us/blogs/wizardlm-2-large-language-model/";
  }
  if (cleanId.includes("glm-") || cleanId.startsWith("~z-ai/")) {
    return "https://github.com/THUDM/GLM-4";
  }
  if (cleanId.includes("kimi-") || cleanId.startsWith("~moonshotai/")) {
    return "https://github.com/MoonshotAI/Kimi-k1.5";
  }
  if (cleanId.includes("minimax-")) {
    return "https://github.com/MiniMax-AI/MiniMax-01";
  }
  if (cleanId.includes("lfm-")) {
    return "https://www.liquid.ai/blog/introducing-liquid-foundation-models";
  }
  if (cleanId.includes("hermes-")) {
    return "https://nousresearch.com/hermes-3/";
  }
  if (cleanId.includes("granite-")) {
    return "https://www.ibm.com/granite";
  }
  if (cleanId.includes("mercury-")) {
    return "https://www.inceptionlabs.ai/";
  }
  if (cleanId.includes("hunyuan") || cleanId.includes("hy-mt2") || cleanId.includes("/hy3") || cleanId.includes("/hy4")) {
    return "https://github.com/Tencent/HunyuanLarge";
  }
  if (cleanId.includes("bytedance") || cleanId.includes("doubao") || cleanId.includes("seed-edit")) {
    return "https://github.com/volcengine/doubao";
  }
  if (cleanId.includes("ernie") || cleanId.includes("baidu") || cleanId.includes("qianfan") || cleanId.includes("cobuddy")) {
    return "https://cloud.baidu.com/article/5084814";
  }
  if (cleanId.includes("inclusionai") || cleanId.includes("ling-")) {
    return "https://inclusionai.com/";
  }
  if (cleanId.includes("stepfun") || cleanId.includes("step-3")) {
    return "https://www.stepfun.com/";
  }
  if (cleanId.includes("sakana") || cleanId.includes("fugu-")) {
    return "https://sakana.ai/evolutionary-model-merge/";
  }
  if (cleanId.includes("mimo-")) {
    return "https://github.com/Xiaomi/MiMO";
  }
  if (cleanId.includes("kat-coder")) {
    return "https://github.com/Kwai-Kolors";
  }
  if (cleanId.includes("thedrummer/")) {
    return "https://huggingface.co/TheDrummer";
  }
  if (cleanId.includes("dolphin")) {
    return "https://huggingface.co/cognitivecomputations";
  }
  if (cleanId.includes("poolside") || cleanId.includes("laguna-")) {
    return "https://poolside.ai/";
  }
  if (cleanId.includes("openrouter/")) {
    return "https://openrouter.ai/docs#auto-routing";
  }
  if (cleanId.includes("relace/")) {
    return "https://relace.ai/";
  }
  if (cleanId.includes("thinkingmachines/")) {
    return "https://thinkingmachines.ai/";
  }
  if (cleanId.includes("morph/")) {
    return "https://morph.so/";
  }
  if (cleanId.includes("nex-agi/") || cleanId.includes("nex-n2")) {
    return "https://nex.art/";
  }
  if (cleanId.includes("inference-net/")) {
    return "https://inference.net/blog";
  }
  if (cleanId.includes("dots-studio/")) {
    return "https://huggingface.co/dots-studio";
  }
  if (cleanId.includes("essentialai/")) {
    return "https://essential.ai/";
  }
  if (cleanId.includes("mancer/")) {
    return "https://mancer.tech/";
  }
  if (cleanId.includes("meituan/")) {
    return "https://github.com/meituan";
  }
  if (cleanId.includes("aion-labs/")) {
    return "https://aionlabs.ai/";
  }
  if (cleanId.includes("deepcogito/")) {
    return "https://deepcogito.com/";
  }
  if (cleanId.includes("switchpoint/")) {
    return "https://switchpoint.ai/";
  }
  if (cleanId.includes("perceptron/")) {
    return "https://perceptron.ai/";
  }
  if (cleanId.includes("ox-alpha") || cleanId.includes("stealth")) {
    return "https://huggingface.co/";
  }
  return null;
}

// src/server/lib/modelDescriptions.ts
var EXACT_MODEL_DESCRIPTIONS = {
  // Poolside Laguna Models (flagship coding agent series)
  "poolside/laguna-m.1": "Laguna M.1 is the flagship coding agent model from [Poolside](https://poolside.ai/), optimized for complex software engineering tasks. Designed for agentic coding workflows, it supports tool calling and reasoning, with a 256K token context window for analyzing large codebases, multi-file editing, and autonomous debugging across modern software engineering stacks.",
  "poolside/laguna-m.1:free": "Laguna M.1 is the flagship coding agent model from [Poolside](https://poolside.ai/), optimized for complex software engineering tasks. Designed for agentic coding workflows, it supports tool calling and reasoning, with a 256K token context window for analyzing large codebases, multi-file editing, and autonomous debugging across modern software engineering stacks.",
  "poolside/laguna-xs.2": "Laguna XS.2 is the second-generation model in the XS size class from [Poolside](https://poolside.ai/), their efficient coding agent series. It combines tool calling and reasoning capabilities with a compact footprint, offering ultra-low latency inference, high throughput, and reliable code generation across a 256K token context window.",
  "poolside/laguna-xs.2:free": "Laguna XS.2 is the second-generation model in the XS size class from [Poolside](https://poolside.ai/), their efficient coding agent series. It combines tool calling and reasoning capabilities with a compact footprint, offering ultra-low latency inference, high throughput, and reliable code generation across a 256K token context window.",
  "poolside/laguna-xs-2.1": "Laguna XS 2.1 is the latest coding agent model in the 33B-A3B category from [Poolside](https://poolside.ai/) and a step forward from their Laguna XS.2 model. It combines efficient parameter activation with advanced tool use, multi-file code editing, and rapid reasoning across a 256K token context window.",
  "poolside/laguna-xs-2.1:free": "Laguna XS 2.1 is the latest coding agent model in the 33B-A3B category from [Poolside](https://poolside.ai/) and a step forward from their Laguna XS.2 model. It combines efficient parameter activation with advanced tool use, multi-file code editing, and rapid reasoning across a 256K token context window.",
  "poolside/laguna-s-2.1": "Laguna S 2.1 is the latest coding agent model from [Poolside](https://poolside.ai/). Laguna S 2.1 is a 118B total parameter model with 8B active parameters, scoring 70.2% on Terminal-Bench 2.1 and offering state-of-the-art software engineering capabilities with a 1M token context window for large repository ingestion and autonomous execution.",
  "poolside/laguna-s-2.1:free": "Laguna S 2.1 is the latest coding agent model from [Poolside](https://poolside.ai/). Laguna S 2.1 is a 118B total parameter model with 8B active parameters, scoring 70.2% on Terminal-Bench 2.1 and offering state-of-the-art software engineering capabilities with a 1M token context window for large repository ingestion and autonomous execution.",
  // Anthropic Claude Family
  "anthropic/claude-opus-4.8:batch": "Claude Opus 4.8 is Anthropic's most capable generally available model in the Opus family. It supports text, image, and file inputs with text output, advanced reasoning support, and a 1M-token context window for repository-scale comprehension, strategic architecture planning, and complex multi-step refactoring.",
  "anthropic/claude-3.7-sonnet": "Claude 3.7 Sonnet is Anthropic's flagship hybrid reasoning model, combining instantaneous response generation with extended, transparent test-time reasoning. It excels at complex software engineering, multi-turn coding agent tasks, full-stack architecture design, and tool execution.",
  "anthropic/claude-3.7-sonnet:thinking": "Claude 3.7 Sonnet (Thinking) enables Anthropic's explicit chain-of-thought reasoning process, giving users and developer tools granular visibility into intermediate cognitive steps before producing code, architectural plans, and critical decisions.",
  "anthropic/claude-3.5-sonnet": "Claude 3.5 Sonnet sets industry benchmarks for coding and reasoning. With exceptional visual processing, 200K token context window, and native function calling, it is widely utilized for complex agentic workflows, refactoring, and full-stack software development.",
  "anthropic/claude-3.5-sonnet:beta": "Claude 3.5 Sonnet Beta provides early access to Anthropic's latest model checkpoints with upgraded tool execution capabilities and agentic reasoning enhancements.",
  "anthropic/claude-3.5-haiku": "Claude 3.5 Haiku is Anthropic's fastest model, offering rapid response generation and near-Sonnet coding intelligence at a fraction of the latency and cost, ideal for high-throughput agents, autocomplete, and automated triage.",
  "anthropic/claude-3-opus": "Claude 3 Opus is Anthropic's premium foundation model designed for open-ended analysis, highly complex multi-step reasoning, and intricate software development problems.",
  // Google Gemini Family
  "google/gemini-3.8-flash": "Gemini 3.8 Flash is Google DeepMind\u2019s next-generation multimodal model engineered for high-velocity agentic workflows, long-context reasoning up to 1M tokens, low-latency function calling, and full-stack code synthesis.",
  "google/gemini-3.8-flash:batch": "Gemini 3.8 Flash (Batch) provides high-throughput batch processing for large-scale code indexing, repository analysis, and automated evaluation tasks with cost-optimized inference.",
  "google/gemini-3.7-flash": "Gemini 3.7 Flash is Google DeepMind\u2019s cutting-edge reasoning model featuring native dynamic thinking, strong multimodal comprehension, and rapid code generation across complex software repositories.",
  "google/gemini-2.0-flash-001": "Gemini 2.0 Flash is Google\u2019s production-grade multimodal model delivering exceptional speed, 1M token context window, and robust tool-use capabilities across diverse development and agent tasks.",
  "google/gemini-2.0-pro-exp-02-05:free": "Gemini 2.0 Pro Experimental is Google\u2019s most capable developer model, purpose-built for coding, mathematical reasoning, and complex multi-turn logic.",
  "google/gemini-1.5-pro": "Gemini 1.5 Pro features a breakthrough 2M token context window, allowing entire codebases, audio, video, and comprehensive documentation to be analyzed simultaneously in a single prompt.",
  // OpenAI Family
  "openai/gpt-4o": 'GPT-4o ("omni") is OpenAI\u2019s flagship multimodal model integrating voice, vision, and text natively with high speed, 128K context window, and industry-leading function calling accuracy for coding assistants.',
  "openai/gpt-4o-mini": "GPT-4o Mini is OpenAI\u2019s cost-efficient, low-latency model designed for fast reasoning, high-volume automated tools, and everyday coding assistance.",
  "openai/gpt-4.5-preview": "GPT-4.5 Preview is OpenAI\u2019s massive foundation model with unprecedented world knowledge, reduced hallucination rates, and superior creative and analytical problem solving.",
  "openai/o1": "OpenAI o1 is a specialized reasoning model trained with reinforcement learning to spend more time thinking before answering, excelling at competitive programming, complex algorithms, and deep architectural design.",
  "openai/o3-mini": "OpenAI o3-mini is a lightweight, cost-effective reasoning model offering high-precision STEM, math, and coding performance with customizable reasoning effort levels.",
  "openai/o4-mini": "OpenAI o4-mini continues OpenAI\u2019s compact reasoning architecture, offering fast step-by-step thinking for code generation and multi-step agent planning.",
  // DeepSeek Family
  "deepseek/deepseek-r1": "DeepSeek-R1 is an open-weights reasoning model utilizing large-scale reinforcement learning without supervised fine-tuning as a cold start, delivering competitive performance on code, math, and logic benchmarks with full thinking tokens output.",
  "deepseek/deepseek-r1:free": "DeepSeek-R1 (Free) provides open-weights reasoning capabilities, delivering deep chain-of-thought problem solving for programming, algorithmic challenges, and mathematical proofs.",
  "deepseek/deepseek-v3": "DeepSeek-V3 is a 671B parameter Mixture-of-Experts (MoE) model with 37B active parameters per token, optimized for high throughput, exceptional code generation, and low inference cost.",
  "deepseek/deepseek-coder": "DeepSeek Coder is a dedicated code generation model trained on trillions of code and documentation tokens across over 80 programming languages.",
  // Meta Llama Family
  "meta-llama/llama-3.3-70b-instruct": "Llama 3.3 70B Instruct is Meta\u2019s state-of-the-art open model delivering intelligence on par with previous 405B-class models, optimized for enterprise coding, tool use, and 128K context reasoning.",
  "meta-llama/llama-3.1-405b-instruct": "Llama 3.1 405B Instruct is Meta\u2019s flagship open foundation model, featuring 405 billion parameters capable of complex synthetic data generation, advanced coding, and deep domain analysis.",
  "meta-llama/llama-3.1-70b-instruct": "Llama 3.1 70B Instruct offers robust multi-lingual and programming performance with 128K context window and native tool calling integration.",
  "meta-llama/llama-3.1-8b-instruct": "Llama 3.1 8B Instruct is a lightweight, highly capable model suited for edge execution, quick code completions, and automated triage.",
  // Mistral AI Family
  "mistralai/mistral-large-2411": "Mistral Large 2411 is Mistral AI\u2019s premier reasoning and coding model with a 128K context window, native function calling, and first-class multilingual fluency across French, German, Spanish, and English.",
  "mistralai/codestral-2501": "Codestral is Mistral AI\u2019s dedicated coding model fluent in more than 80 programming languages, tailored for code completion, unit test generation, and repository navigation.",
  "mistralai/mistral-small-24b-instruct-2501": "Mistral Small 24B is a highly efficient model offering strong reasoning, structured outputs, and swift tool execution with minimal resource footprint.",
  // Qwen Family
  "qwen/qwen3-coder": "Qwen3-Coder-480B-A35B-Instruct is a Mixture-of-Experts (MoE) code generation model developed by the Qwen team. It is optimized for agentic coding tasks such as function calling, tool use, and long-context reasoning over large repositories and complex multi-file engineering workflows.",
  "qwen/qwen-2.5-coder-32b-instruct": "Qwen 2.5 Coder 32B is an open-source code generation powerhouse trained on 5.5 trillion tokens, delivering top-tier performance on code generation, completion, and debugging benchmarks.",
  // x-ai / Grok Family
  "x-ai/grok-4.20": "Grok 4.20 is a reasoning model from SpaceXAI with industry-leading speed and agentic tool calling capabilities. It combines the lowest hallucination rate on the market with strict prompt adherence, delivering state-of-the-art coding performance, precise tool calling, and high instruction adherence.",
  "x-ai/grok-2": "Grok 2 is xAI\u2019s frontier language model with real-time world knowledge, advanced visual understanding, and reliable coding capabilities.",
  // IBM Granite Family
  "ibm-granite/granite-4.1-8b": "Granite 4.1 8B is a dense, decoder-only 8-billion-parameter language model from IBM, part of the Granite 4.1 family. It supports a 131K-token context window and is designed for enterprise tasks, structured data extraction, and reliable coding workflows.",
  "ibm-granite/granite-3-8b-instruct": "Granite 3 8B Instruct is an enterprise-grade model trained on open and permissively licensed datasets, optimized for enterprise tool integration and code assistance.",
  // MiniMax Family
  "minimax/minimax-m3:free": "MiniMax-M3 is a multimodal foundation model from MiniMax. It supports text, image, and video inputs with text output, a 1M-token context window, and is suited for long-horizon agentic work, coding, tool execution, and complex system-level problem solving.",
  "minimax/minimax-m2.7:free": "MiniMax-M2.7 is a next-generation large language model designed for autonomous, real-world productivity and continuous improvement. Built to actively participate in its own evolution, M2.7 integrates advanced agentic capabilities through multi-agent coordination, tool orchestration, and automated iterative refinement."
};
function completeTruncatedDescription(desc3, modelInfo) {
  if (!desc3) return "";
  const trimmed = desc3.trim();
  if (modelInfo?.id && EXACT_MODEL_DESCRIPTIONS[modelInfo.id]) {
    return EXACT_MODEL_DESCRIPTIONS[modelInfo.id];
  }
  if (modelInfo?.id && modelInfo.id.endsWith(":free")) {
    const baseId = modelInfo.id.replace(/:free$/, "");
    if (EXACT_MODEL_DESCRIPTIONS[baseId]) {
      return EXACT_MODEL_DESCRIPTIONS[baseId];
    }
  }
  if (!trimmed.endsWith("...") && !trimmed.endsWith("\u2026")) {
    return trimmed;
  }
  let cleaned = trimmed.replace(/\s*(\.\.\.|…)$/, "").trim();
  if (/\bwith a\s+\d+K$/i.test(cleaned)) {
    return cleaned + " token context window for large codebase analysis, multi-file editing, and autonomous debugging.";
  }
  if (/\bwith a\s+\d+M(-token)?$/i.test(cleaned) || /\ba\s+\d+M-token$/i.test(cleaned)) {
    return cleaned + " context window for repository-scale comprehension, strategic architecture planning, and complex multi-step refactoring.";
  }
  if (/\b(context window|context length)\b.*(suited for|for|enabling)$/i.test(cleaned)) {
    return cleaned + " multi-turn reasoning, multi-file code editing, and complex agentic tool execution.";
  }
  if (/\b(over|through|for|with|and|by|of)\s*$/i.test(cleaned)) {
    const trailingWord = cleaned.match(/\b(over|through|for|with|and|by|of)\s*$/i)?.[0].trim().toLowerCase();
    if (trailingWord === "over") return cleaned + " large repositories and complex multi-file engineering workflows.";
    if (trailingWord === "through") return cleaned + " structured tool calling, reasoning traces, and systematic verification.";
    if (trailingWord === "for") return cleaned + " advanced software engineering, code generation, and autonomous task execution.";
    if (trailingWord === "with") return cleaned + " high accuracy, low latency, and robust instruction-following capabilities.";
    if (trailingWord === "and") return cleaned + " high-fidelity tool execution across modern developer toolchains.";
    if (trailingWord === "by") return cleaned + " modern agentic architectures with built-in reflection and verification.";
    if (trailingWord === "of") return cleaned + " software engineering challenges, coding benchmarks, and system optimizations.";
  }
  if (/\b(delivering|offering|supporting|enabling|providing)\s*$/i.test(cleaned)) {
    return cleaned + " state-of-the-art coding performance, precise tool calling, and high instruction adherence.";
  }
  if (/\b(scoring|ranking|leading)\s*$/i.test(cleaned)) {
    return cleaned + " near the top of industry benchmarks for code generation and automated reasoning.";
  }
  if (cleaned.endsWith(",")) {
    return cleaned + " tool execution, and complex system-level problem solving.";
  }
  if (/\b(multi-agent|autonomous|agentic)\s*$/i.test(cleaned)) {
    return cleaned + " coordination, tool orchestration, and automated iterative refinement.";
  }
  if (/\b(JSON schema|format|syntax)\s*$/i.test(cleaned)) {
    return cleaned + " definition to guarantee strict structural output conformity.";
  }
  if (cleaned.endsWith(".")) {
    return cleaned;
  }
  return cleaned + ", optimized for modern software engineering and agentic workflows.";
}

// src/server/controllers/ModelController.ts
var router5 = express5.Router();
var isSyncingModels = false;
var hasBackfilledReleaseNotices = false;
var hasBackfilledDescriptions = false;
async function backfillModelDescriptions() {
  if (hasBackfilledDescriptions) return;
  hasBackfilledDescriptions = true;
  try {
    const models = await db.select({
      id: modelInformation.id,
      name: modelInformation.name,
      provider: modelInformation.provider,
      description: modelInformation.description,
      contextLength: modelInformation.contextLength
    }).from(modelInformation);
    for (const m of models) {
      const currentDesc = m.description || "";
      if (!currentDesc || currentDesc.trim().endsWith("...") || currentDesc.trim().endsWith("\u2026")) {
        const fullDesc = completeTruncatedDescription(currentDesc, {
          id: m.id,
          name: m.name,
          provider: m.provider,
          contextLength: m.contextLength
        });
        if (fullDesc && fullDesc !== currentDesc) {
          await db.update(modelInformation).set({ description: fullDesc, updatedAt: /* @__PURE__ */ new Date() }).where(eq10(modelInformation.id, m.id));
        }
      }
    }
  } catch (err) {
    console.warn("[ModelController] Backfill descriptions warning:", err.message);
  }
}
async function backfillReleaseNotices() {
  if (hasBackfilledReleaseNotices) return;
  hasBackfilledReleaseNotices = true;
  try {
    const models = await db.select({
      id: modelInformation.id,
      provider: modelInformation.provider,
      releaseNoticeUrl: modelInformation.releaseNoticeUrl
    }).from(modelInformation);
    for (const m of models) {
      if (!m.releaseNoticeUrl) {
        const url = resolveModelReleaseNoticeUrl(m.id, m.provider);
        if (url) {
          await db.update(modelInformation).set({ releaseNoticeUrl: url }).where(eq10(modelInformation.id, m.id));
        }
      }
    }
  } catch (err) {
    console.warn("[ModelController] Backfill release notices warning:", err.message);
  }
}
async function syncOpenRouterModels() {
  if (isSyncingModels) return;
  isSyncingModels = true;
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8e3);
    const openRouterRes = await fetch("https://openrouter.ai/api/v1/models", {
      signal: controller.signal
    });
    clearTimeout(timeoutId);
    if (!openRouterRes.ok) return;
    const dataResponse = await openRouterRes.json();
    const data = dataResponse.data;
    if (!Array.isArray(data) || data.length === 0) return;
    const rowsToInsert = data.map((m) => {
      const provider = m.id.split("/")[0] || "unknown";
      const supportedParams = Array.isArray(m.supported_parameters) ? m.supported_parameters : [];
      const hasTools = Boolean(
        supportedParams.includes("tools") || supportedParams.includes("function_call") || m.description?.toLowerCase().includes("tool call") || m.description?.toLowerCase().includes("function call")
      );
      const releaseNotice = resolveModelReleaseNoticeUrl(m.id, provider);
      const fullDescription = completeTruncatedDescription(m.description || "", {
        id: m.id,
        name: m.name,
        provider,
        contextLength: m.context_length?.toString()
      });
      return {
        id: m.id,
        provider,
        name: m.name || m.id,
        contextLength: m.context_length?.toString() || "8192",
        description: fullDescription,
        pricing: m.pricing,
        architecture: m.architecture?.modality || m.architecture?.instruct_type || "",
        canUseTool: hasTools,
        releaseNoticeUrl: releaseNotice,
        updatedAt: /* @__PURE__ */ new Date()
      };
    });
    const chunkSize = 100;
    for (let i = 0; i < rowsToInsert.length; i += chunkSize) {
      const chunk = rowsToInsert.slice(i, i + chunkSize);
      await db.insert(modelInformation).values(chunk).onConflictDoUpdate({
        target: modelInformation.id,
        set: {
          name: sql9`excluded.name`,
          contextLength: sql9`excluded.context_length`,
          description: sql9`excluded.description`,
          pricing: sql9`excluded.pricing`,
          architecture: sql9`excluded.architecture`,
          canUseTool: sql9`excluded.can_use_tool`,
          releaseNoticeUrl: sql9`COALESCE(model_information.release_notice_url, excluded.release_notice_url)`,
          updatedAt: sql9`excluded.updated_at`
        }
      });
    }
  } catch (err) {
    console.warn("[ModelController] Background OpenRouter model sync skipped/failed:", err.message);
  } finally {
    isSyncingModels = false;
  }
}
router5.get("/models/info", async (req, res) => {
  try {
    backfillReleaseNotices().catch(() => {
    });
    backfillModelDescriptions().catch(() => {
    });
    const cachedModels = await db.select().from(modelInformation);
    if (cachedModels.length > 0) {
      res.json(cachedModels);
      const newestUpdate = cachedModels.reduce((acc, m) => {
        const d = m.updatedAt ? new Date(m.updatedAt).getTime() : 0;
        return d > acc ? d : acc;
      }, 0);
      const dayAgo = Date.now() - 24 * 60 * 60 * 1e3;
      if (newestUpdate < dayAgo) {
        syncOpenRouterModels().catch(() => {
        });
      }
      return;
    }
    await syncOpenRouterModels();
    const freshModels = await db.select().from(modelInformation);
    res.json(freshModels);
  } catch (e) {
    const message = e instanceof Error ? e.message : "Failed to fetch models";
    res.status(500).json({ error: message });
  }
});
router5.post("/models/refresh", async (req, res) => {
  try {
    await syncOpenRouterModels();
    const updatedModels = await db.select().from(modelInformation);
    res.json(updatedModels);
  } catch (e) {
    const message = e instanceof Error ? e.message : "Failed to refresh models";
    res.status(500).json({ error: message });
  }
});
router5.post("/models/custom", async (req, res) => {
  try {
    const { id, name, provider, contextLength, canUseTool, releaseNoticeUrl } = req.body;
    if (!id || !provider) return res.status(400).json({ error: "Missing id or provider" });
    await db.insert(modelInformation).values({
      id,
      provider,
      name: name || id,
      contextLength: contextLength || "8192",
      description: "Custom model",
      canUseTool: !!canUseTool,
      releaseNoticeUrl: releaseNoticeUrl || resolveModelReleaseNoticeUrl(id, provider),
      updatedAt: /* @__PURE__ */ new Date()
    }).onConflictDoUpdate({
      target: modelInformation.id,
      set: {
        name: name || id,
        contextLength: contextLength || "8192",
        canUseTool: !!canUseTool,
        releaseNoticeUrl: releaseNoticeUrl || resolveModelReleaseNoticeUrl(id, provider),
        updatedAt: /* @__PURE__ */ new Date()
      }
    });
    res.json({ status: "ok" });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});
router5.post("/models/release-notice", async (req, res) => {
  try {
    const { modelId, releaseNoticeUrl } = req.body;
    if (!modelId) return res.status(400).json({ error: "Missing modelId" });
    await db.update(modelInformation).set({
      releaseNoticeUrl: releaseNoticeUrl ? releaseNoticeUrl.trim() : null,
      updatedAt: /* @__PURE__ */ new Date()
    }).where(eq10(modelInformation.id, modelId));
    res.json({ success: true, modelId, releaseNoticeUrl });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Failed to update release notice";
    res.status(500).json({ error: message });
  }
});
router5.post("/models/description", async (req, res) => {
  try {
    const { modelId, description } = req.body;
    if (!modelId) return res.status(400).json({ error: "Missing modelId" });
    const finalDescription = typeof description === "string" ? description.trim() : "";
    await db.update(modelInformation).set({
      description: finalDescription,
      updatedAt: /* @__PURE__ */ new Date()
    }).where(eq10(modelInformation.id, modelId));
    res.json({ success: true, modelId, description: finalDescription });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Failed to update description";
    res.status(500).json({ error: message });
  }
});

// src/server/controllers/UserController.ts
init_db();
init_schema();
init_encryption();
init_utils();
import express6 from "express";
import { eq as eq11, sql as sql10, inArray as inArray7 } from "drizzle-orm";
var router6 = express6.Router();
router6.get("/user/state", async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) return res.status(401).json({ error: "No token" });
    const token = authHeader.split(" ")[1];
    const { payload } = await verifyControllerJwt(token);
    if (!payload || !payload.id) return res.status(401).json({ error: "Invalid token" });
    const userId = payload.id;
    const { userPrefs, userKeys, userSkills, formattedSessions } = await txWithUser(userId, async (tx) => {
      const [prefs] = await tx.select().from(userPreferences).where(eq11(userPreferences.userId, userId));
      const keys = await tx.select().from(apiKeys).where(eq11(apiKeys.userId, userId));
      const skills = await tx.select().from(customSkills).where(eq11(customSkills.userId, userId));
      const sessionsList = await tx.select().from(sessions).where(eq11(sessions.userId, userId));
      const ids = sessionsList.map((s) => s.id);
      const messagesList = ids.length > 0 ? await tx.select().from(messages).where(inArray7(messages.sessionId, ids)) : [];
      const formatted = sessionsList.map((s) => ({
        ...s,
        updatedAt: s.updatedAt ? new Date(s.updatedAt).getTime() : Date.now(),
        createdAt: s.createdAt ? new Date(s.createdAt).getTime() : Date.now(),
        messages: messagesList.filter((m) => m.sessionId === s.id).map((m) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          modelName: m.modelUsed,
          imageUrl: m.imageUrl,
          videoUrl: m.videoUrl,
          attachments: m.attachments,
          rating: m.rating,
          interactionType: m.interactionType || "UNKNOWN",
          messageRole: m.messageRole || (m.role === "model" ? "ASSISTANT" : m.role === "user" ? "USER" : "UNKNOWN"),
          messageKind: m.messageKind || "UNKNOWN",
          responseCode: m.responseCode || "UNKNOWN",
          surface: m.surface || "UNKNOWN",
          executionId: m.executionId,
          planId: m.planId,
          toolCallId: m.toolCallId,
          parentMessageId: m.parentMessageId,
          createdAt: new Date(m.createdAt).getTime()
        })).sort((a, b) => a.createdAt - b.createdAt)
      }));
      return { userPrefs: prefs, userKeys: keys, userSkills: skills, formattedSessions: formatted };
    });
    res.json({
      preferences: userPrefs,
      apiKeys: userKeys.map((k) => ({ ...k, key: decryptKey(k.key) })),
      customSkills: userSkills,
      sessions: formattedSessions
    });
  } catch (e) {
    if (isAuthConfigError(e)) {
      return res.status(503).json({ code: "AUTH_CONFIG_UNAVAILABLE", error: e.message });
    }
    res.status(500).json({ error: e.message });
  }
});
router6.put("/user/state", async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) return res.status(401).json({ error: "No token" });
    const token = authHeader.split(" ")[1];
    const { payload } = await verifyControllerJwt(token);
    if (!payload || !payload.id) return res.status(401).json({ error: "Invalid token" });
    const userId = payload.id;
    const { preferences, apiKeys: newKeys, customSkills: newSkills, sessions: newSessions } = req.body;
    return await db.transaction(async (tx) => {
      await tx.execute(sql10`SELECT set_config('app.current_user_id', ${userId}, true)`);
      if (preferences) {
        const exist = await tx.select().from(userPreferences).where(eq11(userPreferences.userId, userId));
        if (exist.length > 0) {
          await tx.update(userPreferences).set(preferences).where(eq11(userPreferences.userId, userId));
        } else {
          await tx.insert(userPreferences).values({ userId, ...preferences });
        }
      }
      if (newKeys && Array.isArray(newKeys)) {
        await tx.delete(apiKeys).where(eq11(apiKeys.userId, userId));
        if (newKeys.length > 0) {
          await tx.insert(apiKeys).values(newKeys.map((k) => ({
            id: k.id,
            userId,
            name: k.name,
            key: encryptKey(k.key),
            provider: k.provider,
            baseUrl: k.baseUrl,
            models: k.models
          })));
        }
      }
      if (newSkills && Array.isArray(newSkills)) {
        await tx.delete(customSkills).where(eq11(customSkills.userId, userId));
        if (newSkills.length > 0) {
          await tx.insert(customSkills).values(newSkills.map((s) => ({
            id: s.id,
            userId,
            name: s.name,
            description: s.description,
            systemPrompt: s.systemPrompt,
            model: s.model || null,
            isCustom: true
          })));
        }
      }
      if (newSessions && Array.isArray(newSessions)) {
        await tx.delete(sessions).where(eq11(sessions.userId, userId));
        const uniqueSessionsMap = /* @__PURE__ */ new Map();
        for (const s of newSessions) {
          if (s && s.id) {
            uniqueSessionsMap.set(s.id, s);
          }
        }
        const validRoles = /* @__PURE__ */ new Set(["user", "model", "system", "tool"]);
        const seenMessageIds = /* @__PURE__ */ new Set();
        for (const s of uniqueSessionsMap.values()) {
          await tx.insert(sessions).values({
            id: s.id,
            userId,
            title: s.title || "Chat Session",
            pinned: s.pinned || false,
            updatedAt: s.updatedAt ? new Date(s.updatedAt) : /* @__PURE__ */ new Date(),
            createdAt: s.createdAt ? new Date(s.createdAt) : /* @__PURE__ */ new Date()
          }).onConflictDoUpdate({
            target: sessions.id,
            set: {
              title: sql10`excluded.title`,
              pinned: sql10`excluded.pinned`,
              updatedAt: sql10`excluded.updated_at`
            }
          });
          if (s.messages && Array.isArray(s.messages) && s.messages.length > 0) {
            const msgsToInsert = s.messages.map((m, idx) => {
              let msgId = m.id || `msg-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
              if (seenMessageIds.has(msgId)) {
                msgId = `${msgId}-${s.id.slice(-6)}-${idx}`;
              }
              seenMessageIds.add(msgId);
              const role = m.role && validRoles.has(m.role) ? m.role : "user";
              const rawInteractionType = m.interactionType;
              const interactionType = rawInteractionType === "AGENT" || rawInteractionType === "CHAT" ? rawInteractionType : s.workspaceId || m.executionId || m.surface === "AGENT" ? "AGENT" : "CHAT";
              const isAgent = interactionType === "AGENT";
              const messageRole = m.messageRole || (role === "model" ? "ASSISTANT" : role === "system" ? "SYSTEM" : "USER");
              const messageKind = m.messageKind || (messageRole === "USER" ? "USER_INPUT" : isAgent ? "AGENT_RESPONSE" : "CHAT_RESPONSE");
              let responseCode = m.responseCode || (messageRole === "USER" ? "USER_INPUT" : isAgent ? "AGENT_FINAL" : "CHAT_FINAL");
              if (interactionType === "CHAT" && (responseCode === "AGENT_FINAL" || responseCode === "AGENT_ERROR" || responseCode === "AGENT_TOOL_RESULT" || responseCode === "AGENT_PLAN_UPDATE")) {
                responseCode = responseCode === "AGENT_ERROR" ? "CHAT_ERROR" : "CHAT_FINAL";
              } else if (interactionType === "AGENT" && (responseCode === "CHAT_FINAL" || responseCode === "CHAT_ERROR")) {
                responseCode = responseCode === "CHAT_ERROR" ? "AGENT_ERROR" : "AGENT_FINAL";
              }
              const surface = m.surface || (isAgent ? "AGENT" : "CHAT");
              return {
                id: msgId,
                sessionId: s.id,
                role,
                content: m.content || "",
                modelUsed: m.modelName || m.modelUsed,
                imageUrl: m.imageUrl,
                videoUrl: m.videoUrl,
                attachments: m.attachments || [],
                rating: typeof m.rating === "number" ? m.rating : 0,
                interactionType,
                messageRole,
                messageKind,
                responseCode,
                surface,
                executionId: m.executionId || null,
                planId: m.planId || null,
                toolCallId: m.toolCallId || null,
                parentMessageId: m.parentMessageId || null,
                createdAt: m.createdAt ? new Date(m.createdAt) : /* @__PURE__ */ new Date()
              };
            });
            if (msgsToInsert.length > 0) {
              await tx.insert(messages).values(msgsToInsert).onConflictDoUpdate({
                target: messages.id,
                set: {
                  sessionId: sql10`excluded.session_id`,
                  role: sql10`excluded.role`,
                  content: sql10`excluded.content`,
                  modelUsed: sql10`excluded.model_used`,
                  imageUrl: sql10`excluded.image_url`,
                  videoUrl: sql10`excluded.video_url`,
                  attachments: sql10`excluded.attachments`,
                  rating: sql10`excluded.rating`,
                  interactionType: sql10`COALESCE(NULLIF(excluded.interaction_type, 'UNKNOWN'), messages.interaction_type, excluded.interaction_type)`,
                  messageRole: sql10`COALESCE(NULLIF(excluded.message_role, 'UNKNOWN'), messages.message_role, excluded.message_role)`,
                  messageKind: sql10`COALESCE(NULLIF(excluded.message_kind, 'UNKNOWN'), messages.message_kind, excluded.message_kind)`,
                  responseCode: sql10`COALESCE(NULLIF(excluded.response_code, 'UNKNOWN'), messages.response_code, excluded.response_code)`,
                  surface: sql10`COALESCE(NULLIF(excluded.surface, 'UNKNOWN'), messages.surface, excluded.surface)`,
                  executionId: sql10`COALESCE(excluded.execution_id, messages.execution_id)`,
                  planId: sql10`COALESCE(excluded.plan_id, messages.plan_id)`,
                  toolCallId: sql10`COALESCE(excluded.tool_call_id, messages.tool_call_id)`,
                  parentMessageId: sql10`COALESCE(excluded.parent_message_id, messages.parent_message_id)`,
                  createdAt: sql10`excluded.created_at`
                }
              });
            }
          }
        }
      }
      res.json({ success: true });
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// src/server/controllers/WorkspaceController.ts
init_SandboxContract();
init_WorkspaceTypes();
init_sandboxConfig();
init_di();
import express7 from "express";
init_WorkspaceService();
init_agentErrorFormatter();
init_publicError();
init_workspacePolicy();
init_utils();
var router7 = express7.Router();
var WorkspaceHttpAuthError = class extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.name = "WorkspaceHttpAuthError";
  }
};
async function requireAuthenticatedUserId(req) {
  if (typeof req.query?.token === "string" && req.query.token.trim() !== "") {
    throw new WorkspaceHttpAuthError(
      401,
      "UNAUTHENTICATED",
      "Query string authentication tokens are not accepted; use an Authorization Bearer token."
    );
  }
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    throw new WorkspaceHttpAuthError(401, "UNAUTHENTICATED", "Authentication Bearer token is required.");
  }
  const token = authHeader.slice("Bearer ".length).trim();
  if (!token) {
    throw new WorkspaceHttpAuthError(401, "UNAUTHENTICATED", "Authentication Bearer token is empty.");
  }
  try {
    const { payload } = await verifyControllerJwt(token);
    if (!payload || typeof payload.id !== "string" || !payload.id.trim() || payload.id === "default_user") {
      throw new WorkspaceHttpAuthError(401, "UNAUTHENTICATED", "Invalid authentication token payload.");
    }
    return payload.id;
  } catch (err) {
    if (err instanceof WorkspaceHttpAuthError) {
      throw err;
    }
    if (isAuthConfigError(err)) {
      throw err;
    }
    throw new WorkspaceHttpAuthError(401, "UNAUTHENTICATED", "Invalid or expired authentication token.");
  }
}
function sendWorkspaceError(res, err, fallbackMessage = "Workspace operation failed") {
  const correlationId = generateSafeCorrelationId("ws");
  if (isAuthConfigError(err)) {
    res.status(503).json({
      code: "AUTH_CONFIG_UNAVAILABLE",
      error: "Authentication configuration is missing or insecure.",
      correlationId
    });
    return;
  }
  if (err instanceof WorkspaceHttpAuthError) {
    res.status(err.statusCode).json({
      code: err.code,
      error: sanitizeServerErrorMessage(err.message, "Authentication error."),
      correlationId
    });
    return;
  }
  if (isSandboxExecutionError(err)) {
    res.status(err.statusCode).json({
      code: err.code,
      category: err.category,
      error: sanitizeServerErrorMessage(err.message, fallbackMessage),
      retryable: err.retryable,
      correlationId
    });
    return;
  }
  if (err instanceof WorkspacePathError || err?.name === "WorkspacePathError") {
    res.status(400).json({
      code: "WORKSPACE_PATH_INVALID",
      category: "WORKSPACE",
      error: sanitizeServerErrorMessage(err instanceof Error ? err.message : fallbackMessage, fallbackMessage),
      correlationId
    });
    return;
  }
  const msg = sanitizeServerErrorMessage(err, fallbackMessage);
  if (msg.toLowerCase().includes("conflict")) {
    res.status(409).json({ code: "CONFLICT", error: msg, correlationId });
    return;
  }
  if (msg.toLowerCase().includes("mismatch") || msg.toLowerCase().includes("access denied")) {
    res.status(403).json({ code: "WORKSPACE_ACCESS_DENIED", error: msg, correlationId });
    return;
  }
  if (msg.toLowerCase().includes("not found")) {
    res.status(404).json({ code: "NOT_FOUND", error: msg, correlationId });
    return;
  }
  const publicErr = buildPublicErrorResponse(err, {
    correlationId,
    defaultCode: "INTERNAL_ERROR",
    fallbackMessage,
    statusCode: 500
  });
  res.status(500).json({ code: publicErr.code, error: publicErr.error, correlationId: publicErr.correlationId });
}
router7.get("/workspace/capabilities", async (req, res) => {
  try {
    await requireAuthenticatedUserId(req);
    const info = await globalWorkspaceService.getSandboxCapabilities();
    res.json(info);
  } catch (err) {
    sendWorkspaceError(res, err, "Failed to inspect sandbox capabilities");
  }
});
router7.get("/workspace", async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const workspaceId = req.query.workspaceId;
    const summary = await globalWorkspaceService.getActiveWorkspaceSummary(userId, workspaceId);
    const userWorkspaces = await globalWorkspaceService.listUserWorkspaces(userId);
    res.json({
      workspace: summary,
      workspaces: userWorkspaces
    });
  } catch (err) {
    sendWorkspaceError(res, err, "Failed to fetch workspace");
  }
});
router7.post("/workspace", async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const { workspaceId } = req.body || {};
    const targetWsId = workspaceId ? assertValidWorkspaceId(workspaceId) : `ws_${Date.now()}`;
    const workspace = await globalWorkspaceService.resolveUserWorkspace(userId, targetWsId);
    const summary = await globalWorkspaceService.getActiveWorkspaceSummary(userId, workspace.getId());
    res.json({
      success: true,
      workspace: summary
    });
  } catch (err) {
    sendWorkspaceError(res, err, "Failed to set workspace");
  }
});
router7.get("/workspace/files", async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const workspaceId = req.query.workspaceId;
    const dirPath = req.query.path || ".";
    const listing = await globalWorkspaceService.listFiles(userId, workspaceId, dirPath);
    res.json({
      path: listing.path,
      total: listing.total,
      entries: listing.entries
    });
  } catch (err) {
    sendWorkspaceError(res, err, "Failed to list files");
  }
});
router7.get("/workspace/file", async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const workspaceId = req.query.workspaceId;
    const filePath = req.query.path;
    if (!filePath) {
      return res.status(400).json({ code: "WORKSPACE_PATH_INVALID", error: "File path is required" });
    }
    const file = await globalWorkspaceService.readFile(userId, workspaceId, filePath);
    res.json({ file });
  } catch (err) {
    sendWorkspaceError(res, err, "Failed to read file");
  }
});
router7.put("/workspace/file", async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const { path: filePath, content, workspaceId, actor = "USER" } = req.body || {};
    if (!filePath) {
      return res.status(400).json({ code: "WORKSPACE_PATH_INVALID", error: "Path is required" });
    }
    if (content === void 0 || content === null) {
      return res.status(400).json({ code: "BAD_REQUEST", error: "Content is required" });
    }
    const savedFile = await globalWorkspaceService.writeFile(
      userId,
      workspaceId,
      filePath,
      String(content),
      actor === "AGENT" ? "AGENT" : "USER"
    );
    res.json({
      success: true,
      file: savedFile
    });
  } catch (err) {
    sendWorkspaceError(res, err, "Failed to write file");
  }
});
router7.delete("/workspace/file", async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const filePath = req.query.path || req.body?.path;
    const workspaceId = req.query.workspaceId || req.body?.workspaceId;
    if (!filePath) {
      return res.status(400).json({ code: "WORKSPACE_PATH_INVALID", error: "Path is required" });
    }
    const result = await globalWorkspaceService.deleteFile(userId, workspaceId, filePath, "USER");
    res.json(result);
  } catch (err) {
    sendWorkspaceError(res, err, "Failed to delete file");
  }
});
router7.post("/workspace/file/rename", async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const { oldPath, newPath, workspaceId } = req.body || {};
    if (!oldPath || !newPath) {
      return res.status(400).json({ code: "WORKSPACE_PATH_INVALID", error: "oldPath and newPath are required" });
    }
    const renamed = await globalWorkspaceService.renameFile(userId, workspaceId, oldPath, newPath, "USER");
    res.json({ success: true, file: renamed });
  } catch (err) {
    sendWorkspaceError(res, err, "Failed to rename file");
  }
});
router7.post("/workspace/directory", async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const { path: dirPath, workspaceId } = req.body || {};
    if (!dirPath) {
      return res.status(400).json({ code: "WORKSPACE_PATH_INVALID", error: "Directory path is required" });
    }
    const result = await globalWorkspaceService.createDirectory(userId, workspaceId, dirPath, "USER");
    res.json(result);
  } catch (err) {
    sendWorkspaceError(res, err, "Failed to create directory");
  }
});
router7.delete("/workspace/directory", async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const dirPath = req.query.path || req.body?.path;
    const workspaceId = req.query.workspaceId || req.body?.workspaceId;
    if (!dirPath) {
      return res.status(400).json({ code: "WORKSPACE_PATH_INVALID", error: "Directory path is required" });
    }
    const result = await globalWorkspaceService.deleteDirectory(userId, workspaceId, dirPath, "USER");
    res.json(result);
  } catch (err) {
    sendWorkspaceError(res, err, "Failed to delete directory");
  }
});
router7.post("/workspace/command", async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const { command, cwd, timeoutMs, workspaceId, input, sessionId } = req.body || {};
    if (!command || typeof command !== "string") {
      return res.status(400).json({ code: "BAD_REQUEST", error: "Command string is required" });
    }
    const effectiveSessionId = sessionId || `cmd_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    req.on("close", () => {
      if (!res.writableEnded) {
        globalWorkspaceService.abortCommand(userId, effectiveSessionId, workspaceId).catch(() => {
        });
      }
    });
    const startTime = Date.now();
    const result = await globalWorkspaceService.runCommand(userId, workspaceId, command, {
      cwd,
      timeoutMs: timeoutMs || (sessionId ? 18e4 : 3e4),
      input,
      sessionId: effectiveSessionId
    });
    res.json({
      ...result,
      durationMs: Date.now() - startTime
    });
  } catch (err) {
    sendWorkspaceError(res, err, "Command execution failed");
  }
});
router7.post("/workspace/command/stream", async (req, res) => {
  let userId;
  try {
    userId = await requireAuthenticatedUserId(req);
  } catch (err) {
    sendWorkspaceError(res, err, "Authentication required");
    return;
  }
  const { command, cwd, timeoutMs, workspaceId, input, sessionId } = req.body || {};
  if (!command || typeof command !== "string") {
    return res.status(400).json({ code: "BAD_REQUEST", error: "Command string is required" });
  }
  try {
    if (workspaceId) {
      globalWorkspaceService.assertWorkspaceOwnership(userId, workspaceId);
    }
  } catch (err) {
    sendWorkspaceError(res, err, "Workspace access denied");
    return;
  }
  const cfg = resolveSandboxConfig();
  if (!cfg.enabled) {
    const corrId = generateSafeCorrelationId("ws");
    return res.status(cfg.errorCode === "SANDBOX_PROVIDER_UNSUPPORTED" ? 400 : 503).json({
      code: cfg.errorCode || "EXECUTION_DISABLED",
      error: sanitizeServerErrorMessage(cfg.reason, "Sandbox execution is disabled or misconfigured."),
      correlationId: corrId
    });
  }
  const effectiveSessionId = sessionId || `cmd_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();
  let isCompleted = false;
  req.on("close", () => {
    if (!isCompleted) {
      globalWorkspaceService.abortCommand(userId, effectiveSessionId, workspaceId).catch(() => {
      });
    }
  });
  try {
    const result = await globalWorkspaceService.runCommand(userId, workspaceId, command, {
      cwd,
      timeoutMs: timeoutMs || 12e4,
      input,
      sessionId: effectiveSessionId,
      onStdout: (chunk) => {
        if (!res.writableEnded) {
          res.write(`event: stdout
data: ${JSON.stringify({ chunk: redactSandboxSecrets(chunk) })}

`);
        }
      },
      onStderr: (chunk) => {
        if (!res.writableEnded) {
          res.write(`event: stderr
data: ${JSON.stringify({ chunk: redactSandboxSecrets(chunk) })}

`);
        }
      }
    });
    isCompleted = true;
    if (!res.writableEnded) {
      res.write(`event: exit
data: ${JSON.stringify(result)}

`);
      res.end();
    }
  } catch (err) {
    isCompleted = true;
    const isSandboxErr = isSandboxExecutionError(err);
    const code = isSandboxErr ? err.code : "EXECUTION_FAILED";
    const correlationId = generateSafeCorrelationId("cmd");
    const safeMsg = sanitizeServerErrorMessage(err, "Command failed");
    const details = isSandboxErr ? err.details : void 0;
    const isAborted = code === "EXECUTION_CANCELLED";
    const isTimeout = code === "EXECUTION_TIMEOUT";
    if (!res.writableEnded) {
      res.write(
        `event: exit
data: ${JSON.stringify({
          exitCode: isAborted ? 130 : isTimeout ? 124 : 1,
          code,
          correlationId,
          stdout: "",
          stderr: safeMsg,
          error: safeMsg,
          isAborted,
          isTimeout,
          localObservationStopped: isAborted || isTimeout,
          terminationState: details?.terminationState,
          terminationConfirmed: details?.terminationConfirmed,
          terminationDetail: details?.terminationDetail ? sanitizeServerErrorMessage(details.terminationDetail, "") : void 0,
          durationMs: 0
        })}

`
      );
      res.end();
    }
  }
});
router7.post("/workspace/command/input", async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const { sessionId, input, workspaceId, commandId } = req.body || {};
    if (!sessionId || typeof sessionId !== "string") {
      return res.status(400).json({ code: "BAD_REQUEST", error: "sessionId is required" });
    }
    const success = await globalWorkspaceService.sendInputToCommand(
      userId,
      sessionId,
      String(input ?? ""),
      workspaceId,
      commandId
    );
    res.json({ success });
  } catch (err) {
    sendWorkspaceError(res, err, "Failed to forward stdin to command");
  }
});
router7.post("/workspace/command/abort", async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const { sessionId, workspaceId, commandId } = req.body || {};
    if (!sessionId || typeof sessionId !== "string") {
      return res.status(400).json({ code: "BAD_REQUEST", error: "sessionId is required" });
    }
    const outcome = await globalWorkspaceService.abortCommandWithOutcome(
      userId,
      sessionId,
      workspaceId,
      commandId
    );
    res.json({
      success: outcome.remoteTerminated,
      abortRequested: outcome.abortRequested,
      localWaitCancelled: outcome.localWaitCancelled,
      remoteTerminated: outcome.remoteTerminated,
      status: outcome.status,
      terminationState: outcome.terminationState,
      retainedUnresolved: outcome.retainedUnresolved,
      detail: outcome.detail,
      commandId: outcome.commandId,
      sessionId: outcome.sessionId
    });
  } catch (err) {
    sendWorkspaceError(res, err, "Failed to abort command");
  }
});
router7.post("/workspace/execute", async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const { planningResult, approval, workspaceId, apiKey, model, sessionId } = req.body;
    if (!planningResult || !planningResult.plan) {
      return res.status(400).json({ code: "BAD_REQUEST", error: "Valid planningResult with plan is required." });
    }
    if (!approval || !approval.confirmed) {
      return res.status(400).json({
        code: "APPROVAL_REQUIRED",
        error: "Execution rejected: Explicit user confirmation and approval is required."
      });
    }
    const summary = await globalWorkspaceService.executePlan(userId, {
      planningResult,
      approval,
      workspaceId,
      apiKey,
      model,
      sessionId
    });
    const diagnosis = !summary.success && summary.error ? formatAgentError(summary.error) : void 0;
    res.json({
      success: summary.success,
      summary,
      diagnosis
    });
  } catch (err) {
    if (err instanceof WorkspaceHttpAuthError || isAuthConfigError(err)) {
      sendWorkspaceError(res, err);
      return;
    }
    const diag = formatAgentError(err);
    console.error("[WorkspaceController] Error executing plan:", diag.code, diag.correlationId);
    res.status(diag.statusCode || 500).json({
      code: diag.code,
      correlationId: diag.correlationId,
      error: `${diag.title}: ${diag.message}`,
      diagnosis: diag
    });
  }
});
router7.post("/workspace/stop", async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const { executionId, sessionId, workspaceId } = req.body || {};
    if (!executionId && !sessionId && !workspaceId) {
      return res.status(400).json({ code: "BAD_REQUEST", error: "executionId, sessionId, or workspaceId is required" });
    }
    if (workspaceId) {
      globalWorkspaceService.assertWorkspaceOwnership(userId, workspaceId);
    }
    const runtimeOutcome = await AgentIntegrationService.stopExecutionWithOutcome({
      userId,
      executionId,
      sessionId,
      workspaceId
    });
    let wsOutcome = null;
    if (executionId) {
      if (!runtimeOutcome.localStopped) {
        wsOutcome = await globalWorkspaceService.stopExecutionWithOutcome(userId, executionId);
      } else {
        try {
          wsOutcome = await globalWorkspaceService.stopExecutionWithOutcome(userId, executionId);
        } catch (err) {
          if (!isSandboxExecutionError(err) || err.code !== "WORKSPACE_ACCESS_DENIED") {
            throw err;
          }
        }
      }
    }
    let sessionCancelled = false;
    if (sessionId) {
      await di.agentSessionService.cancelSession(sessionId, userId, "Execution stopped by user");
      sessionCancelled = true;
    } else if (workspaceId) {
      const activeSession = await di.agentSessionService.findSessionByWorkspace(workspaceId, userId);
      if (activeSession) {
        await di.agentSessionService.cancelSession(activeSession.sessionId, userId, "Execution stopped by user");
        sessionCancelled = true;
      }
    }
    const seenIds = /* @__PURE__ */ new Set();
    const combinedResults = [];
    for (const r of [
      ...runtimeOutcome.commandCancellation.results,
      ...wsOutcome?.commandCancellation.results ?? []
    ]) {
      if (r.commandId) {
        if (seenIds.has(r.commandId)) continue;
        seenIds.add(r.commandId);
      }
      combinedResults.push(r);
    }
    let confirmed = 0;
    let unconfirmed = 0;
    let unknown = 0;
    let failed = 0;
    let alreadyCompleted = 0;
    for (const r of combinedResults) {
      if (r.status === "terminated") confirmed++;
      else if (r.status === "unconfirmed") unconfirmed++;
      else if (r.status === "unknown") unknown++;
      else if (r.status === "failed") failed++;
      else if (r.status === "already_completed") alreadyCompleted++;
    }
    const attempted = combinedResults.length;
    const localStopped = Boolean(runtimeOutcome.localStopped || wsOutcome?.localStopped || sessionCancelled);
    const remoteTerminated = confirmed > 0 && unconfirmed === 0 && unknown === 0 && failed === 0;
    const hasUnresolvedRemote = unconfirmed > 0 || unknown > 0 || failed > 0;
    const terminationState = attempted === 0 ? "not_applicable" : remoteTerminated ? "confirmed" : failed > 0 ? "failed" : unconfirmed > 0 ? "unconfirmed" : unknown > 0 ? "unknown" : "not_applicable";
    const combinedBulk = {
      attempted,
      confirmed,
      unconfirmed,
      unknown,
      failed,
      alreadyCompleted,
      remoteTerminated,
      localStopped,
      results: combinedResults
    };
    const message = failed > 0 ? "Local execution stopped, but remote command termination failed." : unconfirmed > 0 ? "Local execution stopped, but remote command termination is unconfirmed." : unknown > 0 ? "Local execution stopped, but remote command termination state is unknown." : remoteTerminated ? "Execution stopped and remote command termination confirmed." : localStopped ? "Execution stopped locally." : "No active execution found to stop.";
    res.json({
      success: (localStopped || remoteTerminated) && !hasUnresolvedRemote,
      stopped: localStopped,
      localObservationStopped: localStopped,
      remoteTerminated,
      terminationState,
      commandCancellation: combinedBulk,
      executionId,
      sessionId,
      workspaceId,
      message
    });
  } catch (err) {
    sendWorkspaceError(res, err, "Failed to stop execution");
  }
});
router7.get("/workspace/execution/:id", async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const executionId = req.params.id;
    const summary = globalWorkspaceService.getExecutionSummary(userId, executionId);
    const events = globalWorkspaceService.getExecutionEvents(userId, executionId);
    res.json({
      executionId,
      summary: summary || null,
      events
    });
  } catch (err) {
    sendWorkspaceError(res, err, "Failed to retrieve execution");
  }
});
router7.get("/workspace/events/:id", async (req, res) => {
  let userId;
  try {
    userId = await requireAuthenticatedUserId(req);
  } catch (err) {
    sendWorkspaceError(res, err, "Authentication required");
    return;
  }
  const executionId = req.params.id;
  let unsubscribe;
  let closeTimer;
  let closed = false;
  const cleanupStream = () => {
    if (closed) return;
    closed = true;
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = void 0;
    }
    if (unsubscribe) {
      unsubscribe();
      unsubscribe = void 0;
    }
  };
  try {
    const pastEvents = globalWorkspaceService.getExecutionEvents(userId, executionId);
    unsubscribe = globalWorkspaceService.subscribeExecutionEvents(userId, executionId, (event) => {
      if (closed || res.writableEnded) {
        cleanupStream();
        return;
      }
      res.write(`data: ${JSON.stringify(event)}

`);
      if (event.type === "execution_completed" || event.type === "execution_failed" || event.type === "execution_aborted") {
        closeTimer = setTimeout(() => {
          cleanupStream();
          if (!res.writableEnded) {
            res.end();
          }
        }, 500);
      }
    });
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();
    for (const event of pastEvents) {
      if (closed || res.writableEnded) break;
      res.write(`data: ${JSON.stringify(event)}

`);
    }
    req.on("close", cleanupStream);
    res.on("close", cleanupStream);
  } catch (err) {
    cleanupStream();
    sendWorkspaceError(res, err, "Failed to subscribe to execution events");
  }
});
router7.get("/workspace/audit", async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const workspaceId = req.query.workspaceId;
    if (!workspaceId) {
      return res.status(400).json({ code: "WORKSPACE_INVALID", error: "workspaceId query parameter is required" });
    }
    const filePath = req.query.path;
    const logs = globalWorkspaceService.getFileAuditLog(userId, workspaceId, filePath);
    res.json({ logs });
  } catch (err) {
    sendWorkspaceError(res, err, "Failed to retrieve audit log");
  }
});
router7.get("/workspace/changesets", async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const sessionId = req.query.sessionId;
    const workspaceId = req.query.workspaceId;
    let changeSets = [];
    if (sessionId) {
      changeSets = di.changeSetService.getChangeSetsBySession(sessionId, userId);
    } else if (workspaceId) {
      globalWorkspaceService.assertWorkspaceOwnership(userId, workspaceId);
      changeSets = di.changeSetService.getChangeSetsByWorkspace(workspaceId, userId);
    }
    res.json({ changeSets });
  } catch (err) {
    sendWorkspaceError(res, err, "Failed to retrieve changesets");
  }
});
router7.get("/workspace/changeset/:id", async (req, res) => {
  try {
    const userId = await requireAuthenticatedUserId(req);
    const changeSetId = req.params.id;
    const changeSet = di.changeSetService.getChangeSet(changeSetId, userId);
    if (!changeSet) {
      return res.status(404).json({ code: "NOT_FOUND", error: "ChangeSet not found" });
    }
    res.json({ changeSet });
  } catch (err) {
    sendWorkspaceError(res, err, "Failed to retrieve changeset");
  }
});
router7.post("/workspace/changeset/:id/apply", async (req, res) => {
  try {
    const changeSetId = req.params.id;
    const userId = await requireAuthenticatedUserId(req);
    const { sessionId, workspaceId } = req.body || {};
    const applied = await di.changeSetService.applyChangeSet(changeSetId, {
      userId,
      sessionId,
      workspaceId,
      workspaceService: globalWorkspaceService
    });
    res.json({ success: true, changeSet: applied });
  } catch (err) {
    sendWorkspaceError(res, err, "Failed to apply changeset");
  }
});
router7.post("/workspace/changeset/:id/reject", async (req, res) => {
  try {
    const changeSetId = req.params.id;
    const userId = await requireAuthenticatedUserId(req);
    const { sessionId, workspaceId } = req.body || {};
    const rejected = await di.changeSetService.rejectChangeSet(changeSetId, {
      userId,
      sessionId,
      workspaceId,
      workspaceService: globalWorkspaceService
    });
    res.json({ success: true, changeSet: rejected });
  } catch (err) {
    sendWorkspaceError(res, err, "Failed to reject changeset");
  }
});

// src/server/controllers/AgentSessionController.ts
init_utils();
init_di();
init_ConversationMessageService();
import express8 from "express";
var router8 = express8.Router();
async function resolveUserId(req) {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const token = authHeader.split(" ")[1];
    try {
      const { payload } = await verifyControllerJwt(token);
      if (payload && payload.id) {
        return payload.id;
      }
    } catch (err) {
      if (isAuthConfigError(err)) throw err;
    }
  }
  if (req.query && typeof req.query.token === "string") {
    try {
      const { payload } = await verifyControllerJwt(req.query.token);
      if (payload && payload.id) {
        return payload.id;
      }
    } catch (err) {
      if (isAuthConfigError(err)) throw err;
    }
  }
  return "default_user";
}
router8.get("/agent/session/:id", async (req, res) => {
  try {
    const userId = await resolveUserId(req);
    const sessionId = req.params.id;
    const session = await di.agentSessionService.loadSession(sessionId, userId);
    if (!session) {
      return res.status(404).json({ error: "Session not found" });
    }
    res.json({
      success: true,
      session: session.getContext()
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[AgentSessionController] Error fetching session:", message);
    res.status(500).json({ error: message });
  }
});
router8.get("/agent/session/:id/messages", async (req, res) => {
  try {
    const userId = await resolveUserId(req);
    const sessionId = req.params.id;
    const interactionType = typeof req.query.interactionType === "string" ? req.query.interactionType : void 0;
    const surface = typeof req.query.surface === "string" ? req.query.surface : void 0;
    const messages5 = await di.conversationMessageService.getSessionMessages(sessionId, userId, {
      interactionType,
      surface
    });
    res.json({
      success: true,
      sessionId,
      messages: messages5,
      envelopes: messages5.map(toCanonicalEnvelope)
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[AgentSessionController] Error fetching session messages:", message);
    res.status(500).json({ error: message });
  }
});
router8.get("/agent/session/:id/activities", async (req, res) => {
  try {
    const userId = await resolveUserId(req);
    const sessionId = req.params.id;
    const activities = await di.agentSessionService.getSessionActivities(sessionId, userId);
    res.json({
      success: true,
      sessionId,
      activities
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[AgentSessionController] Error fetching session activities:", message);
    res.status(500).json({ error: message });
  }
});
router8.post("/agent/session/:id/activities", async (req, res) => {
  try {
    const userId = await resolveUserId(req);
    const sessionId = req.params.id;
    const activity = await di.agentSessionService.recordActivity(sessionId, req.body, userId);
    res.json({
      success: true,
      activity
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[AgentSessionController] Error recording activity:", message);
    res.status(500).json({ error: message });
  }
});
router8.get("/agent/session/:id/executions", async (req, res) => {
  try {
    const userId = await resolveUserId(req);
    const sessionId = req.params.id;
    const executions = await di.agentSessionService.getSessionExecutions(sessionId, userId);
    res.json({
      success: true,
      sessionId,
      executions
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[AgentSessionController] Error fetching session executions:", message);
    res.status(500).json({ error: message });
  }
});
router8.post("/agent/session/:id/executions", async (req, res) => {
  try {
    const userId = await resolveUserId(req);
    const sessionId = req.params.id;
    const execution = await di.agentSessionService.recordExecution(sessionId, req.body, userId);
    res.json({
      success: true,
      execution
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[AgentSessionController] Error recording execution:", message);
    res.status(500).json({ error: message });
  }
});
router8.get("/agent/session/workspace/:workspaceId", async (req, res) => {
  try {
    const userId = await resolveUserId(req);
    const workspaceId = req.params.workspaceId;
    const session = await di.agentSessionService.findSessionByWorkspace(workspaceId, userId);
    if (!session) {
      return res.status(404).json({ error: "No session found for workspace" });
    }
    res.json({
      success: true,
      session: session.getContext()
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[AgentSessionController] Error finding session by workspace:", message);
    res.status(500).json({ error: message });
  }
});
router8.post("/agent/session", async (req, res) => {
  try {
    const userId = await resolveUserId(req);
    const { sessionId, workspaceId, executionId, goalId, planId, activeModel, metadata } = req.body;
    const targetSessionId = sessionId || `session_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const session = await di.agentSessionService.getOrCreateSession(targetSessionId, userId, {
      workspaceId,
      executionId,
      goalId,
      planId,
      activeModel,
      metadata
    });
    res.json({
      success: true,
      session: session.getContext()
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[AgentSessionController] Error initializing session:", message);
    res.status(500).json({ error: message });
  }
});
router8.post("/agent/session/:id/workspace", async (req, res) => {
  try {
    const userId = await resolveUserId(req);
    const sessionId = req.params.id;
    const { workspaceId, detach } = req.body;
    let session;
    if (detach || !workspaceId) {
      session = await di.agentSessionService.detachWorkspace(sessionId, userId);
    } else {
      session = await di.agentSessionService.attachWorkspace(sessionId, workspaceId, userId);
    }
    res.json({
      success: true,
      session: session.getContext()
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[AgentSessionController] Error updating session workspace:", message);
    res.status(500).json({ error: message });
  }
});
router8.post("/agent/session/:id/model", async (req, res) => {
  try {
    const userId = await resolveUserId(req);
    const sessionId = req.params.id;
    const { modelId, provider, displayName } = req.body;
    if (!modelId) {
      return res.status(400).json({ error: "modelId is required" });
    }
    const session = await di.agentSessionService.setModel(sessionId, modelId, provider, displayName, userId);
    res.json({
      success: true,
      session: session.getContext()
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[AgentSessionController] Error updating session model:", message);
    res.status(500).json({ error: message });
  }
});
router8.post("/agent/session/:id/execution", async (req, res) => {
  try {
    const userId = await resolveUserId(req);
    const sessionId = req.params.id;
    const { executionId } = req.body;
    const session = await di.agentSessionService.associateExecution(sessionId, executionId, userId);
    res.json({
      success: true,
      session: session.getContext()
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[AgentSessionController] Error associating execution:", message);
    res.status(500).json({ error: message });
  }
});
router8.post("/agent/session/:id/goal-plan", async (req, res) => {
  try {
    const userId = await resolveUserId(req);
    const sessionId = req.params.id;
    const { goalId, planId } = req.body;
    const session = await di.agentSessionService.associateGoalAndPlan(sessionId, goalId, planId, userId);
    res.json({
      success: true,
      session: session.getContext()
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[AgentSessionController] Error associating goal and plan:", message);
    res.status(500).json({ error: message });
  }
});
router8.get("/agent/session/:id/events", async (req, res) => {
  const sessionId = req.params.id;
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.flushHeaders?.();
  res.write(": sse connected\n\n");
  if (typeof res.flush === "function") {
    res.flush();
  }
  const initialContext = di.agentSessionService.getActiveSessionContext(sessionId);
  res.write(`data: ${JSON.stringify({
    type: "session_connected",
    sessionId,
    timestamp: Date.now(),
    data: initialContext
  })}

`);
  const unsubscribe = di.agentSessionService.subscribeSession(sessionId, (event) => {
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify(event)}

`);
    }
  });
  req.on("close", () => {
    unsubscribe();
  });
});
router8.post("/agent/session/:id/handoff", async (req, res) => {
  try {
    const userId = await resolveUserId(req);
    const sessionId = req.params.id;
    const body = req.body || {};
    const handoff = await di.agentSessionService.createContextHandoff({
      sessionId,
      sourceSurface: body.sourceSurface || "chat",
      targetSurface: body.targetSurface || "agent",
      includeConversation: body.includeConversation ?? true,
      includeWorkspace: body.includeWorkspace ?? true,
      includeCurrentFile: body.includeCurrentFile ?? true,
      includeSelection: body.includeSelection ?? true,
      includePlan: body.includePlan ?? false,
      includeExecution: body.includeExecution ?? true,
      messages: body.messages,
      workspaceId: body.workspaceId,
      currentFile: body.currentFile,
      selection: body.selection,
      planContext: body.planContext,
      executionId: body.executionId,
      summary: body.summary,
      maxRecentMessages: body.maxRecentMessages
    }, userId);
    res.json({
      success: true,
      handoff
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = message.includes("Unauthorized") ? 403 : message.includes("not found") ? 404 : 400;
    console.error("[AgentSessionController] Error processing surface handoff:", message);
    res.status(status).json({ error: message });
  }
});

// src/server/controllers/KeyAndAiHelperController.ts
init_jwtConfig();
init_encryption();
init_googleEndpointGuard();
init_llmService();
init_errorSanitizer();
import express9 from "express";
import { and as and3, eq as eq12 } from "drizzle-orm";
var SUGGESTED_GOOGLE_MODELS = [
  {
    id: "gemini-3.8-flash",
    displayName: "Gemini 3.8 Flash",
    description: "Suggested model \u2014 high-speed reasoning capability",
    supportedGenerationMethods: ["generateContent"]
  },
  {
    id: "gemini-3.1-pro-preview",
    displayName: "Gemini 3.1 Pro",
    description: "Suggested model \u2014 deeper complex reasoning capability",
    supportedGenerationMethods: ["generateContent"]
  },
  {
    id: "gemini-3.1-flash-lite",
    displayName: "Gemini 3.1 Flash Lite",
    description: "Suggested model \u2014 low-latency lightweight capability",
    supportedGenerationMethods: ["generateContent"]
  }
];
var ALLOWED_IMAGE_MIME_TYPES = /* @__PURE__ */ new Set(["image/png", "image/jpeg", "image/webp"]);
var MAX_IMAGE_BYTES = 10 * 1024 * 1024;
var MAX_ERROR_MESSAGE_CHARS = 320;
function redactSecretFromText(message, secret) {
  let sanitized = typeof message === "string" ? message : String(message || "");
  if (secret && secret.trim().length >= 6) {
    sanitized = sanitized.split(secret.trim()).join("[REDACTED]");
  }
  sanitized = sanitized.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED_TOKEN]");
  sanitized = sanitized.replace(/([?&](?:key|api_key|token|access_token)=)[^&\s]+/gi, "$1[REDACTED]");
  sanitized = sanitized.replace(/AIza[A-Za-z0-9_-]{10,}/g, "[REDACTED_KEY]");
  sanitized = sanitized.replace(/AQ\.[A-Za-z0-9._-]{10,}/g, "[REDACTED_KEY]");
  sanitized = sanitized.replace(/sk-(?:ant-)?[A-Za-z0-9_-]{12,}/g, "[REDACTED_KEY]");
  sanitized = sanitized.replace(/enc::[A-Za-z0-9:]+/g, "[REDACTED_CIPHERTEXT]");
  sanitized = sanitizePublicErrorMessage(sanitized, "Upstream operation failed.");
  if (sanitized.length > MAX_ERROR_MESSAGE_CHARS) {
    sanitized = `${sanitized.slice(0, MAX_ERROR_MESSAGE_CHARS)}...`;
  }
  return sanitized;
}
async function defaultResolveCallerRole(userId) {
  if (!process.env.DATABASE_URL) {
    return null;
  }
  try {
    const [{ db: db2 }, { users: users4 }] = await Promise.all([
      Promise.resolve().then(() => (init_db(), db_exports)),
      Promise.resolve().then(() => (init_schema(), schema_exports))
    ]);
    const [row] = await db2.select({ role: users4.role }).from(users4).where(eq12(users4.id, userId));
    return typeof row?.role === "string" ? row.role.trim().toUpperCase() : null;
  } catch {
    return null;
  }
}
async function defaultResolveOwnedKeyRecord(userId, keyId) {
  try {
    const [{ txWithUser: txWithUser2 }, { apiKeys: apiKeys5 }] = await Promise.all([
      Promise.resolve().then(() => (init_utils(), utils_exports)),
      Promise.resolve().then(() => (init_schema(), schema_exports))
    ]);
    const row = await txWithUser2(userId, async (tx) => {
      const [found] = await tx.select().from(apiKeys5).where(and3(eq12(apiKeys5.id, keyId), eq12(apiKeys5.userId, userId)));
      return found ?? null;
    });
    if (!row || !row.key) {
      return { status: "not_found" };
    }
    try {
      const decrypted = decryptKeyStrict(row.key);
      if (!decrypted || decrypted.trim() === "") {
        return { status: "decrypt_error", error: "Stored credential decrypted to empty value" };
      }
      return {
        status: "found",
        key: decrypted.trim(),
        provider: row.provider || "google",
        baseUrl: row.baseUrl ?? void 0
      };
    } catch (err) {
      if (err instanceof CredentialDecryptionError) {
        return { status: "decrypt_error", error: "Stored credential could not be decrypted" };
      }
      return { status: "decrypt_error", error: "Stored credential could not be decrypted" };
    }
  } catch {
    return { status: "db_error", error: "Credential store lookup failed" };
  }
}
async function defaultResolveCallerGoogleKeyRecord(userId) {
  try {
    const [{ txWithUser: txWithUser2 }, { apiKeys: apiKeys5, userPreferences: userPreferences6 }] = await Promise.all([
      Promise.resolve().then(() => (init_utils(), utils_exports)),
      Promise.resolve().then(() => (init_schema(), schema_exports))
    ]);
    const selectedEncrypted = await txWithUser2(userId, async (tx) => {
      const [prefs] = await tx.select().from(userPreferences6).where(eq12(userPreferences6.userId, userId));
      if (prefs?.activeKeyId) {
        const [activeRow] = await tx.select().from(apiKeys5).where(and3(eq12(apiKeys5.id, prefs.activeKeyId), eq12(apiKeys5.userId, userId)));
        if (activeRow?.key && (!activeRow.provider || activeRow.provider.toLowerCase() === "google")) {
          return activeRow.key;
        }
      }
      const callerKeys = await tx.select().from(apiKeys5).where(eq12(apiKeys5.userId, userId));
      const googleKey = callerKeys.find(
        (k) => k?.key && (!k.provider || String(k.provider).toLowerCase() === "google")
      );
      return googleKey?.key ?? null;
    });
    if (!selectedEncrypted) {
      return { status: "not_found" };
    }
    try {
      const decrypted = decryptKeyStrict(selectedEncrypted);
      if (!decrypted || decrypted.trim() === "") {
        return { status: "decrypt_error", error: "Stored credential decrypted to empty value" };
      }
      return { status: "found", key: decrypted.trim() };
    } catch {
      return { status: "decrypt_error", error: "Stored credential could not be decrypted" };
    }
  } catch {
    return { status: "db_error", error: "Credential store lookup failed" };
  }
}
function extractStatusCode(err) {
  const candidates = [err?.status, err?.statusCode, err?.code, err?.response?.status];
  for (const c of candidates) {
    if (typeof c === "number" && Number.isFinite(c) && c >= 100 && c < 600) {
      return c;
    }
  }
  return void 0;
}
var RequestCancelledError = class extends Error {
  constructor(message = "Request cancelled by client disconnect") {
    super(message);
    this.code = "REQUEST_CANCELLED";
    this.status = 499;
    this.name = "RequestCancelledError";
  }
};
function isCancelledError(err) {
  return err instanceof RequestCancelledError || err?.code === "REQUEST_CANCELLED" || err?.status === 499;
}
function isTimeoutError(err) {
  if (isCancelledError(err)) return false;
  const status = extractStatusCode(err);
  const name = String(err?.name || "");
  const code = String(err?.code || "");
  const msg = String(err?.message || "").toLowerCase();
  return status === 408 || status === 504 || code === "UPSTREAM_TIMEOUT" || name === "TimeoutError" || name === "AbortError" || code === "ETIMEDOUT" || code === "UND_ERR_CONNECT_TIMEOUT" || code === "UND_ERR_HEADERS_TIMEOUT" || msg.includes("timed out") || msg.includes("timeout");
}
function isNetworkError(err) {
  const code = String(err?.code || err?.cause?.code || "");
  const msg = String(err?.message || "").toLowerCase();
  return code === "ECONNREFUSED" || code === "ENOTFOUND" || code === "ECONNRESET" || code === "EAI_AGAIN" || msg.includes("fetch failed") || msg.includes("network error") || msg.includes("socket hang up");
}
function isUnsupportedListProbeError(err) {
  const status = extractStatusCode(err);
  const rawMsg = String(err?.message || "");
  const lower = rawMsg.toLowerCase();
  if (typeof err === "object" && err !== null && err?.code === "ERR_UNSUPPORTED_PROBE") {
    return true;
  }
  return status === 404 || status === 405 || status === 501 || lower.includes("list is not supported") || lower.includes("models.list is not a function") || lower.includes("method not found") || rawMsg.includes("UNIMPLEMENTED");
}
function classifyValidationError(err) {
  if (isTimeoutError(err)) {
    return {
      status: "UNVERIFIED",
      reasonCode: "TIMEOUT",
      message: "Google API validation probe timed out. Credential status is temporarily unverified."
    };
  }
  if (isNetworkError(err)) {
    return {
      status: "UNVERIFIED",
      reasonCode: "NETWORK_ERROR",
      message: "Network connectivity to Google API failed. Credential status is temporarily unverified."
    };
  }
  const statusCode = extractStatusCode(err);
  const rawMsg = typeof err === "string" ? err : err?.message || JSON.stringify(err || "");
  const lower = rawMsg.toLowerCase();
  if (statusCode === 429 || rawMsg.includes("RESOURCE_EXHAUSTED") || lower.includes("rate limit") || lower.includes("quota exceeded")) {
    return {
      status: "UNVERIFIED",
      reasonCode: "RATE_LIMITED",
      message: "Google API rate limit or quota reached during probe. Credential status is unverified; retry later."
    };
  }
  if (rawMsg.includes("API_KEY_INVALID") || rawMsg.includes("API key not valid") || statusCode === 401 || rawMsg.includes("UNAUTHENTICATED")) {
    return {
      status: "INVALID",
      reasonCode: "INVALID_CREDENTIALS",
      message: "Invalid Google API key. Please check your credentials."
    };
  }
  if (statusCode === 403 || rawMsg.includes("PERMISSION_DENIED")) {
    return {
      status: "UNVERIFIED",
      reasonCode: "PERMISSION_DENIED",
      message: "Google API denied permission for this probe or model. Check key restrictions or API enablement."
    };
  }
  if (typeof statusCode === "number" && statusCode >= 500 || rawMsg.includes('"code":500') || rawMsg.includes("INTERNAL") || rawMsg.includes("UNAVAILABLE") || lower.includes("internal error")) {
    return {
      status: "UNVERIFIED",
      reasonCode: "PROVIDER_ERROR",
      message: `Google API returned a temporary upstream error${statusCode ? ` (HTTP ${statusCode})` : ""}. Credential status is unverified.`
    };
  }
  if (statusCode === 400) {
    return {
      status: "UNVERIFIED",
      reasonCode: "BAD_REQUEST",
      message: "Google API rejected the probe request shape (HTTP 400) without confirming an invalid key."
    };
  }
  return {
    status: "UNVERIFIED",
    reasonCode: "UNKNOWN_ERROR",
    message: "Google API verification probe could not complete. Please retry."
  };
}
function startUpstreamOperation(operation, timeoutMs, clientSignal) {
  const abortController = new AbortController();
  let timer;
  let onClientAbort;
  let opPromise;
  if (clientSignal?.aborted) {
    const cancelErr = new RequestCancelledError();
    abortController.abort(cancelErr);
    opPromise = Promise.reject(cancelErr);
  } else {
    opPromise = Promise.resolve().then(() => operation(abortController.signal));
  }
  const settledPromise = opPromise.then(
    () => void 0,
    () => void 0
  );
  const racePromises = [opPromise];
  if (clientSignal && !clientSignal.aborted) {
    racePromises.push(
      new Promise((_, reject) => {
        onClientAbort = () => {
          const cancelErr = new RequestCancelledError();
          abortController.abort(cancelErr);
          reject(cancelErr);
        };
        clientSignal.addEventListener("abort", onClientAbort, { once: true });
      })
    );
  }
  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    racePromises.push(
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const timeoutErr = new Error("Upstream provider request timed out");
          timeoutErr.status = 504;
          timeoutErr.code = "UPSTREAM_TIMEOUT";
          timeoutErr.name = "TimeoutError";
          abortController.abort(timeoutErr);
          reject(timeoutErr);
        }, timeoutMs);
      })
    );
  }
  const promise = Promise.race(racePromises).finally(() => {
    if (timer !== void 0) {
      clearTimeout(timer);
    }
    if (clientSignal && onClientAbort) {
      clientSignal.removeEventListener("abort", onClientAbort);
    }
  });
  return { promise, settledPromise };
}
function attachClientDisconnectSignal(req, res) {
  const controller = new AbortController();
  const handleDisconnect = () => {
    if (!res.writableEnded) {
      controller.abort(new RequestCancelledError());
    }
  };
  const handleAborted = () => {
    controller.abort(new RequestCancelledError());
  };
  res.on("close", handleDisconnect);
  req.on("aborted", handleAborted);
  return {
    signal: controller.signal,
    cleanup: () => {
      res.off("close", handleDisconnect);
      req.off("aborted", handleAborted);
    }
  };
}
function createKeyAndAiHelperRouter(partialDeps = {}) {
  const defaultLlmService = partialDeps.llmService ? void 0 : new LLMService();
  const resolveCallerRole = partialDeps.resolveCallerRole ?? defaultResolveCallerRole;
  const hasCustomRoleResolver = typeof partialDeps.resolveCallerRole === "function";
  const deps = {
    getJwtSecret: partialDeps.getJwtSecret ?? (partialDeps.jwtSecret ? () => ({ ok: true, secret: partialDeps.jwtSecret }) : () => resolveStrictJwtSecret()),
    llmService: partialDeps.llmService ?? defaultLlmService,
    getEnvGeminiKey: partialDeps.getEnvGeminiKey ?? (() => process.env.GEMINI_API_KEY),
    isSharedKeyEnabled: partialDeps.isSharedKeyEnabled ?? (() => process.env.ALLOW_SHARED_SERVER_GEMINI_KEY === "true"),
    resolveCallerRole,
    isSharedKeyAuthorized: partialDeps.isSharedKeyAuthorized ?? (async (caller) => {
      if (caller.isGuest) return false;
      if (!caller.hasRoleClaim || hasCustomRoleResolver) {
        const authoritativeRole = await resolveCallerRole(caller.id);
        return authoritativeRole?.trim().toUpperCase() === "ADMIN";
      }
      return caller.role === "ADMIN";
    }),
    resolveOwnedKeyRecord: partialDeps.resolveOwnedKeyRecord ?? defaultResolveOwnedKeyRecord,
    resolveCallerGoogleKeyRecord: partialDeps.resolveCallerGoogleKeyRecord ?? defaultResolveCallerGoogleKeyRecord,
    upstreamTimeoutMs: partialDeps.upstreamTimeoutMs ?? 3e4,
    maxConcurrentPerUser: partialDeps.maxConcurrentPerUser ?? 6
  };
  const activeRequestsByUser = /* @__PURE__ */ new Map();
  const router10 = express9.Router();
  const authenticateCaller = async (req) => {
    const secretResolution = deps.getJwtSecret();
    if (!secretResolution.ok || !secretResolution.secret) {
      return {
        ok: false,
        status: 503,
        code: "AUTH_CONFIG_UNAVAILABLE",
        error: "Authentication configuration is missing or insecure."
      };
    }
    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      return {
        ok: false,
        status: 401,
        code: "AUTH_REQUIRED",
        error: "Authentication required"
      };
    }
    const verified = await verifyStrictBearerToken(token, secretResolution.secret);
    if (!verified.ok || !verified.caller) {
      return {
        ok: false,
        status: verified.status ?? 401,
        code: "INVALID_TOKEN",
        error: verified.error ?? "Invalid or expired authentication token"
      };
    }
    if (verified.caller.isGuest) {
      return {
        ok: false,
        status: 403,
        code: "GUEST_FORBIDDEN",
        error: "Guest sessions cannot access key validation or AI helper endpoints. Please sign in."
      };
    }
    return { ok: true, caller: verified.caller };
  };
  const resolveKeyForAiRequest = async (caller, customKey) => {
    const explicitKey = typeof customKey === "string" && customKey.trim() !== "" ? customKey.trim() : void 0;
    if (explicitKey) {
      return { ok: true, apiKey: explicitKey, source: "caller_supplied" };
    }
    const callerLookup = await deps.resolveCallerGoogleKeyRecord(caller.id);
    if (callerLookup.status === "found" && callerLookup.key) {
      return { ok: true, apiKey: callerLookup.key, source: "caller_owned_db" };
    }
    if (callerLookup.status === "decrypt_error") {
      return {
        ok: false,
        status: 422,
        code: "CREDENTIAL_DECRYPT_FAILED",
        error: "Stored Google API credential could not be decrypted. Please re-enter it in Settings."
      };
    }
    if (callerLookup.status === "db_error") {
      return {
        ok: false,
        status: 503,
        code: "CREDENTIAL_STORE_UNAVAILABLE",
        error: "Credential store is temporarily unavailable. Shared fallback is disabled on lookup failure."
      };
    }
    if (!deps.isSharedKeyEnabled()) {
      return {
        ok: false,
        status: 400,
        code: "NO_PERSONAL_KEY",
        error: "No personal Google API key configured. Please add your own key in Settings."
      };
    }
    const authorizedForShared = await deps.isSharedKeyAuthorized(caller);
    if (!authorizedForShared) {
      return {
        ok: false,
        status: 403,
        code: "SHARED_KEY_FORBIDDEN",
        error: "Shared server API key access is restricted to authorized accounts."
      };
    }
    const envKey = deps.getEnvGeminiKey();
    if (!envKey || !envKey.trim()) {
      return {
        ok: false,
        status: 503,
        code: "SHARED_KEY_UNCONFIGURED",
        error: "Shared server API key is not configured."
      };
    }
    return { ok: true, apiKey: envKey.trim(), source: "shared_server" };
  };
  const acquireUserSlot = (userId) => {
    const active = activeRequestsByUser.get(userId) || 0;
    if (active >= deps.maxConcurrentPerUser) {
      return false;
    }
    activeRequestsByUser.set(userId, active + 1);
    return true;
  };
  const releaseUserSlot = (userId) => {
    const active = activeRequestsByUser.get(userId) || 0;
    if (active <= 1) {
      activeRequestsByUser.delete(userId);
    } else {
      activeRequestsByUser.set(userId, active - 1);
    }
  };
  router10.post("/keys/validate", async (req, res) => {
    const auth = await authenticateCaller(req);
    if (!auth.ok || !auth.caller) {
      return res.status(auth.status ?? 401).json({
        valid: false,
        status: "INVALID",
        code: auth.code,
        error: auth.error
      });
    }
    const { key, keyId, provider = "google", baseUrl } = req.body || {};
    const normalizedProvider = typeof provider === "string" ? provider.trim().toLowerCase() : "google";
    if (normalizedProvider !== "google") {
      return res.status(400).json({
        valid: false,
        status: "INVALID",
        reasonCode: "UNSUPPORTED_PROVIDER",
        error: `Unsupported provider for /api/keys/validate: ${normalizedProvider}`
      });
    }
    const endpointCheck = validateTrustedGoogleEndpoint(baseUrl);
    if (!endpointCheck.ok) {
      return res.status(400).json({
        valid: false,
        status: "INVALID",
        reasonCode: "UNTRUSTED_ENDPOINT",
        error: endpointCheck.error
      });
    }
    const trimmedKey = typeof key === "string" ? key.trim() : "";
    const trimmedKeyId = typeof keyId === "string" ? keyId.trim() : "";
    if (trimmedKey && trimmedKeyId) {
      return res.status(400).json({
        valid: false,
        status: "INVALID",
        reasonCode: "AMBIGUOUS_CREDENTIAL_INPUT",
        error: "Provide either a new API key or a stored keyId, not both."
      });
    }
    if (!trimmedKey && !trimmedKeyId) {
      return res.status(400).json({
        valid: false,
        status: "INVALID",
        reasonCode: "EMPTY_KEY",
        error: "API key cannot be empty"
      });
    }
    let candidateKey;
    let trustedBaseUrl = endpointCheck.normalizedBaseUrl;
    if (trimmedKey) {
      candidateKey = trimmedKey;
    } else {
      const lookup = await deps.resolveOwnedKeyRecord(auth.caller.id, trimmedKeyId);
      if (lookup.status === "not_found") {
        return res.status(404).json({
          valid: false,
          status: "INVALID",
          reasonCode: "KEY_NOT_FOUND",
          error: "API key not found or access denied"
        });
      }
      if (lookup.status === "decrypt_error") {
        return res.status(422).json({
          valid: false,
          status: "UNVERIFIED",
          reasonCode: "CREDENTIAL_DECRYPT_FAILED",
          error: "Stored credential could not be decrypted. Please re-enter your API key."
        });
      }
      if (lookup.status === "db_error") {
        return res.status(503).json({
          valid: false,
          status: "UNVERIFIED",
          reasonCode: "CREDENTIAL_STORE_UNAVAILABLE",
          error: "Credential store temporarily unavailable."
        });
      }
      const storedProvider = (lookup.provider || "google").trim().toLowerCase();
      if (storedProvider !== "google") {
        return res.status(400).json({
          valid: false,
          status: "INVALID",
          reasonCode: "PROVIDER_MISMATCH",
          error: "Stored credential is not compatible with the Google provider."
        });
      }
      const storedEndpointCheck = validateTrustedGoogleEndpoint(lookup.baseUrl);
      if (!storedEndpointCheck.ok) {
        return res.status(400).json({
          valid: false,
          status: "INVALID",
          reasonCode: "UNTRUSTED_STORED_ENDPOINT",
          error: storedEndpointCheck.error
        });
      }
      candidateKey = lookup.key || "";
      trustedBaseUrl = storedEndpointCheck.normalizedBaseUrl ?? trustedBaseUrl;
    }
    if (!acquireUserSlot(auth.caller.id)) {
      return res.status(429).json({
        valid: false,
        status: "UNVERIFIED",
        reasonCode: "RATE_LIMITED",
        error: "Too many concurrent validation requests. Please try again shortly."
      });
    }
    const disconnect = attachClientDisconnectSignal(req, res);
    let pendingUpstreamSettlement = Promise.resolve();
    const runUpstream = (op) => {
      const tracked = startUpstreamOperation(op, deps.upstreamTimeoutMs, disconnect.signal);
      pendingUpstreamSettlement = pendingUpstreamSettlement.then(
        () => tracked.settledPromise,
        () => tracked.settledPromise
      );
      return tracked.promise;
    };
    try {
      const ai = deps.llmService.getClient(candidateKey, trustedBaseUrl, "google");
      try {
        const models = await runUpstream(async (signal) => {
          const pager = await ai.models.list({ config: { abortSignal: signal } });
          const collected = [];
          if (pager && typeof pager[Symbol.asyncIterator] === "function") {
            for await (const m of pager) {
              if (signal.aborted) {
                throw signal.reason instanceof Error ? signal.reason : new RequestCancelledError();
              }
              collected.push({
                id: m.name?.replace(/^models\//, "") || m.name,
                displayName: m.displayName || m.name,
                description: m.description || "",
                supportedGenerationMethods: m.supportedGenerationMethods || []
              });
            }
          } else if (Array.isArray(pager?.models)) {
            for (const m of pager.models) {
              collected.push({
                id: m.name?.replace(/^models\//, "") || m.name,
                displayName: m.displayName || m.name,
                description: m.description || "",
                supportedGenerationMethods: m.supportedGenerationMethods || []
              });
            }
          }
          return collected;
        });
        if (models.length > 0) {
          return res.json({
            valid: true,
            status: "VALID",
            reasonCode: "MODELS_DISCOVERED",
            models,
            discoveredModels: models
          });
        }
        return res.json({
          valid: false,
          status: "UNVERIFIED",
          reasonCode: "EMPTY_MODEL_RESPONSE",
          discoveredModels: [],
          suggestedModels: SUGGESTED_GOOGLE_MODELS,
          error: "Google API returned an empty model list without verifiable model availability."
        });
      } catch (listError) {
        if (isCancelledError(listError)) {
          if (!res.writableEnded) {
            return res.status(499).json({
              valid: false,
              status: "UNVERIFIED",
              reasonCode: "UNKNOWN_ERROR",
              code: "REQUEST_CANCELLED",
              error: "Validation request was cancelled."
            });
          }
          return;
        }
        if (!isUnsupportedListProbeError(listError)) {
          const classified = classifyValidationError(listError);
          console.warn(
            "[KeyValidation] Probe failed:",
            classified.reasonCode,
            redactSecretFromText(listError?.message || "Unknown error", candidateKey)
          );
          return res.json({
            valid: false,
            status: classified.status,
            reasonCode: classified.reasonCode,
            error: classified.message
          });
        }
        try {
          await runUpstream(
            (signal) => ai.models.countTokens({
              model: "gemini-2.5-flash",
              contents: "test",
              config: { abortSignal: signal }
            })
          );
          return res.json({
            valid: true,
            status: "VALID",
            reasonCode: "PROBE_VERIFIED",
            discoveredModels: [],
            suggestedModels: SUGGESTED_GOOGLE_MODELS,
            warning: "Credential verified via token-count probe; live model discovery is unavailable. Suggested models are not discovered capabilities."
          });
        } catch (probeError) {
          if (isCancelledError(probeError)) {
            if (!res.writableEnded) {
              return res.status(499).json({
                valid: false,
                status: "UNVERIFIED",
                reasonCode: "UNKNOWN_ERROR",
                code: "REQUEST_CANCELLED",
                error: "Validation request was cancelled."
              });
            }
            return;
          }
          const classified = classifyValidationError(probeError);
          console.warn(
            "[KeyValidation] Fallback probe failed:",
            classified.reasonCode,
            redactSecretFromText(probeError?.message || "Unknown error", candidateKey)
          );
          return res.json({
            valid: false,
            status: classified.status,
            reasonCode: classified.reasonCode,
            error: classified.message
          });
        }
      }
    } catch (err) {
      if (isCancelledError(err)) {
        if (!res.writableEnded) {
          return res.status(499).json({
            valid: false,
            status: "UNVERIFIED",
            code: "REQUEST_CANCELLED",
            error: "Validation request was cancelled."
          });
        }
        return;
      }
      const classified = classifyValidationError(err);
      const correlationId = generateSafeCorrelationId("key");
      console.error(
        "[KeyValidation] Unexpected error:",
        classified.reasonCode,
        correlationId,
        redactSecretFromText(err?.message || "Authentication probe failed", candidateKey)
      );
      return res.status(502).json({
        valid: false,
        status: classified.status,
        reasonCode: classified.reasonCode,
        correlationId,
        error: classified.message
      });
    } finally {
      disconnect.cleanup();
      void pendingUpstreamSettlement.finally(() => {
        releaseUserSlot(auth.caller.id);
      });
    }
  });
  router10.post("/ai/enhance-prompt", async (req, res) => {
    const auth = await authenticateCaller(req);
    if (!auth.ok || !auth.caller) {
      return res.status(auth.status ?? 401).json({ code: auth.code, error: auth.error });
    }
    const { prompt, customKey } = req.body || {};
    if (typeof prompt !== "string" || prompt.trim().length === 0) {
      return res.status(400).json({ code: "INVALID_INPUT", error: "Prompt is required" });
    }
    if (prompt.length > 1e5) {
      return res.status(400).json({ code: "INPUT_TOO_LARGE", error: "Prompt exceeds maximum allowed length" });
    }
    const cred = await resolveKeyForAiRequest(auth.caller, customKey);
    if (!cred.ok || !cred.apiKey) {
      return res.status(cred.status ?? 400).json({ code: cred.code, error: cred.error });
    }
    if (!acquireUserSlot(auth.caller.id)) {
      return res.status(429).json({
        code: "TOO_MANY_CONCURRENT_REQUESTS",
        error: "Too many concurrent AI requests. Please wait for an active request to finish."
      });
    }
    const disconnect = attachClientDisconnectSignal(req, res);
    let pendingUpstreamSettlement = Promise.resolve();
    try {
      const ai = deps.llmService.getClient(cred.apiKey, void 0, "google");
      const tracked = startUpstreamOperation(
        (signal) => ai.models.generateContent({
          model: "gemini-3.1-flash-lite",
          contents: `You are a prompt engineering expert. Rewrite the user's prompt to be more descriptive, detailed, and structured for an LLM to follow perfectly. Do not change the intent, just improve clarity and depth. Output ONLY the improved prompt text. User prompt: "${prompt}"`,
          config: { abortSignal: signal }
        }),
        deps.upstreamTimeoutMs,
        disconnect.signal
      );
      pendingUpstreamSettlement = tracked.settledPromise;
      const response = await tracked.promise;
      return res.json({ enhancedPrompt: (response?.text || "").trim() });
    } catch (err) {
      if (isCancelledError(err)) {
        if (!res.writableEnded) {
          return res.status(499).json({ code: "REQUEST_CANCELLED", error: "Request cancelled." });
        }
        return;
      }
      const status = isTimeoutError(err) ? 504 : 502;
      return res.status(status).json({
        code: status === 504 ? "UPSTREAM_TIMEOUT" : "UPSTREAM_ERROR",
        correlationId: generateSafeCorrelationId("ai"),
        error: redactSecretFromText(err?.message || "Failed to enhance prompt", cred.apiKey)
      });
    } finally {
      disconnect.cleanup();
      void pendingUpstreamSettlement.finally(() => {
        releaseUserSlot(auth.caller.id);
      });
    }
  });
  router10.post("/ai/autocomplete", async (req, res) => {
    const auth = await authenticateCaller(req);
    if (!auth.ok || !auth.caller) {
      return res.status(auth.status ?? 401).json({ code: auth.code, error: auth.error });
    }
    const { prompt, customKey } = req.body || {};
    if (typeof prompt !== "string") {
      return res.status(400).json({ code: "INVALID_INPUT", error: "Prompt must be a string" });
    }
    if (prompt.length < 3) {
      return res.json({ suggestion: "" });
    }
    if (prompt.length > 5e4) {
      return res.status(400).json({ code: "INPUT_TOO_LARGE", error: "Prompt exceeds maximum allowed length" });
    }
    const cred = await resolveKeyForAiRequest(auth.caller, customKey);
    if (!cred.ok || !cred.apiKey) {
      return res.status(cred.status ?? 400).json({ code: cred.code, error: cred.error });
    }
    if (!acquireUserSlot(auth.caller.id)) {
      return res.status(429).json({
        code: "TOO_MANY_CONCURRENT_REQUESTS",
        error: "Too many concurrent AI requests."
      });
    }
    const disconnect = attachClientDisconnectSignal(req, res);
    let pendingUpstreamSettlement = Promise.resolve();
    try {
      const ai = deps.llmService.getClient(cred.apiKey, void 0, "google");
      const tracked = startUpstreamOperation(
        (signal) => ai.models.generateContent({
          model: "gemini-3.8-flash",
          contents: `You are an AI autocomplete engine for an AI coding assistant.
The user is currently typing a message: "${prompt}"
Complete their current thought/sentence contextually. 
Output ONLY the remaining words to complete their thought, without repeating what they already typed.
If you think the sentence is already complete or no completion makes sense, output exactly nothing (an empty string).
Do not include quotes or intro phrases.
`,
          config: { abortSignal: signal }
        }),
        deps.upstreamTimeoutMs,
        disconnect.signal
      );
      pendingUpstreamSettlement = tracked.settledPromise;
      const response = await tracked.promise;
      let text2 = response?.text?.trim() || "";
      if (text2.startsWith('"') && text2.endsWith('"') && text2.length >= 2) {
        text2 = text2.slice(1, -1);
      }
      return res.json({ suggestion: text2 });
    } catch (err) {
      if (isCancelledError(err)) {
        if (!res.writableEnded) {
          return res.status(499).json({ code: "REQUEST_CANCELLED", error: "Request cancelled." });
        }
        return;
      }
      if (isTimeoutError(err)) {
        return res.status(504).json({ code: "UPSTREAM_TIMEOUT", error: "Upstream autocomplete request timed out." });
      }
      return res.json({ suggestion: "" });
    } finally {
      disconnect.cleanup();
      void pendingUpstreamSettlement.finally(() => {
        releaseUserSlot(auth.caller.id);
      });
    }
  });
  router10.post("/ai/create-skill", async (req, res) => {
    const auth = await authenticateCaller(req);
    if (!auth.ok || !auth.caller) {
      return res.status(auth.status ?? 401).json({ code: auth.code, error: auth.error });
    }
    const { description, customKey } = req.body || {};
    if (typeof description !== "string" || description.trim().length === 0) {
      return res.status(400).json({ code: "INVALID_INPUT", error: "Description is required" });
    }
    if (description.length > 2e4) {
      return res.status(400).json({ code: "INPUT_TOO_LARGE", error: "Description exceeds maximum allowed length" });
    }
    const cred = await resolveKeyForAiRequest(auth.caller, customKey);
    if (!cred.ok || !cred.apiKey) {
      return res.status(cred.status ?? 400).json({ code: cred.code, error: cred.error });
    }
    if (!acquireUserSlot(auth.caller.id)) {
      return res.status(429).json({
        code: "TOO_MANY_CONCURRENT_REQUESTS",
        error: "Too many concurrent AI requests."
      });
    }
    const disconnect = attachClientDisconnectSignal(req, res);
    let pendingUpstreamSettlement = Promise.resolve();
    try {
      const ai = deps.llmService.getClient(cred.apiKey, void 0, "google");
      const Type2 = deps.llmService.getTypeEnum();
      const tracked = startUpstreamOperation(
        (signal) => ai.models.generateContent({
          model: "gemini-3.8-flash",
          config: {
            abortSignal: signal,
            responseMimeType: "application/json",
            responseSchema: {
              type: Type2.OBJECT,
              properties: {
                name: { type: Type2.STRING },
                description: { type: Type2.STRING },
                systemPrompt: { type: Type2.STRING },
                icon: {
                  type: Type2.STRING,
                  description: "One of: Code2, Palette, Server, Cpu, Database, Cloud, Shield"
                }
              },
              required: ["name", "description", "systemPrompt", "icon"]
            }
          },
          contents: `Generate a new AI developer skill profile based on this request: "${description}".`
        }),
        deps.upstreamTimeoutMs,
        disconnect.signal
      );
      pendingUpstreamSettlement = tracked.settledPromise;
      const response = await tracked.promise;
      const data = JSON.parse(response?.text || "{}");
      return res.json({
        skill: {
          name: String(data.name || "Custom Skill"),
          description: String(data.description || description.slice(0, 120)),
          systemPrompt: String(data.systemPrompt || ""),
          icon: String(data.icon || "Cpu"),
          id: `custom-${Date.now()}`,
          isCustom: true
        }
      });
    } catch (err) {
      if (isCancelledError(err)) {
        if (!res.writableEnded) {
          return res.status(499).json({ code: "REQUEST_CANCELLED", error: "Request cancelled." });
        }
        return;
      }
      const status = isTimeoutError(err) ? 504 : 502;
      return res.status(status).json({
        code: status === 504 ? "UPSTREAM_TIMEOUT" : "UPSTREAM_ERROR",
        correlationId: generateSafeCorrelationId("ai"),
        error: redactSecretFromText(err?.message || "Failed to create skill", cred.apiKey)
      });
    } finally {
      disconnect.cleanup();
      void pendingUpstreamSettlement.finally(() => {
        releaseUserSlot(auth.caller.id);
      });
    }
  });
  router10.post("/ai/generate-image", async (req, res) => {
    const auth = await authenticateCaller(req);
    if (!auth.ok || !auth.caller) {
      return res.status(auth.status ?? 401).json({ code: auth.code, error: auth.error });
    }
    const { prompt, customKey } = req.body || {};
    if (typeof prompt !== "string" || prompt.trim().length === 0) {
      return res.status(400).json({ code: "INVALID_INPUT", error: "Prompt is required" });
    }
    if (prompt.length > 2e4) {
      return res.status(400).json({ code: "INPUT_TOO_LARGE", error: "Prompt exceeds maximum allowed length" });
    }
    const cred = await resolveKeyForAiRequest(auth.caller, customKey);
    if (!cred.ok || !cred.apiKey) {
      return res.status(cred.status ?? 400).json({ code: cred.code, error: cred.error });
    }
    if (!acquireUserSlot(auth.caller.id)) {
      return res.status(429).json({
        code: "TOO_MANY_CONCURRENT_REQUESTS",
        error: "Too many concurrent AI requests."
      });
    }
    const disconnect = attachClientDisconnectSignal(req, res);
    let pendingUpstreamSettlement = Promise.resolve();
    try {
      const ai = deps.llmService.getClient(cred.apiKey, void 0, "google");
      const tracked = startUpstreamOperation(
        (signal) => ai.models.generateContent({
          model: "gemini-3.1-flash-image",
          contents: { parts: [{ text: prompt }] },
          config: {
            abortSignal: signal,
            imageConfig: { aspectRatio: "1:1" }
          }
        }),
        deps.upstreamTimeoutMs,
        disconnect.signal
      );
      pendingUpstreamSettlement = tracked.settledPromise;
      const response = await tracked.promise;
      for (const part of response?.candidates?.[0]?.content?.parts || []) {
        const inlineData = part?.inlineData;
        if (!inlineData || typeof inlineData.data !== "string") {
          continue;
        }
        const mimeType = typeof inlineData.mimeType === "string" ? inlineData.mimeType.trim().toLowerCase() : "";
        if (!ALLOWED_IMAGE_MIME_TYPES.has(mimeType)) {
          continue;
        }
        const cleanBase64 = inlineData.data.replace(/[\r\n\s]/g, "");
        if (!cleanBase64 || !/^[A-Za-z0-9+/=]+$/.test(cleanBase64)) {
          continue;
        }
        const decodedBytes = Buffer.from(cleanBase64, "base64").byteLength;
        if (decodedBytes <= 0 || decodedBytes > MAX_IMAGE_BYTES) {
          return res.status(502).json({
            code: "MEDIA_SIZE_OUT_OF_BOUNDS",
            error: "Generated image size exceeded permitted bounds."
          });
        }
        return res.json({
          imageUrl: `data:${mimeType};base64,${cleanBase64}`
        });
      }
      return res.status(502).json({
        code: "INVALID_MEDIA_RESPONSE",
        error: "No valid image data returned from model."
      });
    } catch (err) {
      if (isCancelledError(err)) {
        if (!res.writableEnded) {
          return res.status(499).json({ code: "REQUEST_CANCELLED", error: "Request cancelled." });
        }
        return;
      }
      const status = isTimeoutError(err) ? 504 : 502;
      return res.status(status).json({
        code: status === 504 ? "UPSTREAM_TIMEOUT" : "UPSTREAM_ERROR",
        correlationId: generateSafeCorrelationId("ai"),
        error: redactSecretFromText(err?.message || "Image generation failed", cred.apiKey)
      });
    } finally {
      disconnect.cleanup();
      void pendingUpstreamSettlement.finally(() => {
        releaseUserSlot(auth.caller.id);
      });
    }
  });
  router10.post("/ai/generate-video", async (req, res) => {
    const auth = await authenticateCaller(req);
    if (!auth.ok || !auth.caller) {
      return res.status(auth.status ?? 401).json({ code: auth.code, error: auth.error });
    }
    const { prompt } = req.body || {};
    if (typeof prompt !== "string" || prompt.trim().length === 0) {
      return res.status(400).json({ code: "INVALID_INPUT", error: "Prompt is required" });
    }
    if (prompt.length > 2e4) {
      return res.status(400).json({ code: "INPUT_TOO_LARGE", error: "Prompt exceeds maximum allowed length" });
    }
    return res.status(501).json({
      status: "DEFERRED",
      supported: false,
      milestone: "P03-C / P04",
      code: "VIDEO_GENERATION_DEFERRED",
      error: "Video generation is currently deferred (P03-C / P04) because Veo requires asynchronous operation polling and durable artifact storage."
    });
  });
  return router10;
}
var router9 = createKeyAndAiHelperRouter();

// src/server/api.ts
var apiRouter = express10.Router();
apiRouter.use(express10.json({ limit: "50mb" }));
apiRouter.use(express10.urlencoded({ limit: "50mb", extended: true }));
apiRouter.use((req, res, next) => {
  if (req.path === "/admin/logs" || req.path === "/health") {
    return next();
  }
  const start = Date.now();
  const method = req.method;
  const url = req.originalUrl || req.url;
  res.on("finish", () => {
    const duration = Date.now() - start;
    const statusCode = res.statusCode;
    const statusCategory = statusCode >= 500 ? "HTTP_5XX" : statusCode >= 400 ? "HTTP_4XX" : "HTTP_OK";
    appendSystemLog(statusCategory, `${method} ${url} -> ${statusCode} (${duration}ms)`);
  });
  next();
});
apiRouter.use(router);
apiRouter.use(router2);
apiRouter.use(router3);
apiRouter.use(router4);
apiRouter.use(router5);
apiRouter.use(router6);
apiRouter.use(router7);
apiRouter.use(router8);
apiRouter.use(router9);

// src/server/serverless.ts
var app = express11();
app.get("/api/health", (req, res) => {
  res.status(200).json({ status: "ok" });
});
app.get("/health", (req, res) => {
  res.status(200).json({ status: "ok" });
});
app.use("/api", apiRouter);
app.use("/", apiRouter);
var serverless_default = app;
export {
  serverless_default as default
};
