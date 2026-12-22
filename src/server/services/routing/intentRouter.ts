/**
 * Deterministic local-first intent router (R4-02 / R4-03).
 *
 * Handles ordinary English and Vietnamese requests in <1ms with ZERO remote
 * LLM classifier calls. Preserves explicit slash commands and tool/KB/repo cues.
 *
 * Security invariant: This router never authorizes prohibited operations or
 * bypasses downstream RBAC, sandbox, or allowlist checks.
 */

import { type ExecutionMode, normalizeExecutionMode } from '../../../shared/executionModes';

export type RoutingStrategy = 'DIRECT_CHAT' | 'RAG_KNOWLEDGE' | 'CODE_SANDBOX';

export type LocalRouteReason =
  | 'slash_command_rag'
  | 'slash_command_sandbox'
  | 'empty_or_whitespace'
  | 'greeting_or_smalltalk'
  | 'simple_arithmetic'
  | 'translation_request'
  | 'summarization_request'
  | 'ordinary_code_question'
  | 'general_explanation'
  | 'explicit_knowledge_cue'
  | 'explicit_repo_or_workspace_cue'
  | 'explicit_sandbox_or_execution_cue'
  | 'multi_step_agent_cue'
  | 'fast_mode_default'
  | 'ambiguous_auto_candidate'
  | 'deep_mode_default';

export interface LocalIntentRouteResult {
  strategy: RoutingStrategy;
  reason: LocalRouteReason;
  confidence: 'high' | 'medium' | 'low';
  /**
   * True ONLY when the prompt is genuinely ambiguous in AUTO/DEEP mode
   * and an optional bounded remote classifier may add value.
   * Always false in FAST mode and for all deterministic ordinary prompts.
   */
  needsRemoteClassifier: boolean;
  executionMode: ExecutionMode;
  durationMs: number;
  /** True when the prompt explicitly mentions tools, files, repos, or KB. */
  hasExplicitToolCue: boolean;
}

export interface LocalIntentRouterOptions {
  executionMode?: ExecutionMode | string;
}

const SLASH_RAG_RE = /^\/(?:rag|kb|docs|memory)\b/i;
const SLASH_SANDBOX_RE = /^\/(?:sandbox|run|exec|test|verify|code)\b/i;

// EN + VI greetings and short conversational turns
const GREETING_RE =
  /^(?:hi|hello|hey|yo|sup|hiya|good\s+(?:morning|afternoon|evening|night)|how\s+are\s+you|who\s+are\s+you|what\s+can\s+you\s+do|thanks?|thank\s+you|bye|goodbye|ok|okay|cool|nice|great|awesome|xin\s+chào(?:\s+bạn|\s+anh|\s+chị|\s+em|\s+mọi\s+người)?|chào(?:\s+bạn|\s+anh|\s+chị|\s+em)?|cảm\s+ơn(?:\s+bạn)?|tạm\s+biệt|bạn\s+là\s+ai|bạn\s+có\s+thể\s+làm\s+gì|khỏe\s+không|ổn\s+chứ)[!?.…\s]*$/i;

// Simple arithmetic / unit questions
const ARITHMETIC_RE =
  /^(?:what\s+is\s+|calculate\s+|compute\s+|tính(?:\s+giúp)?\s+|bằng\s+bao\s+nhiêu\s+)?[\d\s.,()+\-*/^%]+(?:\s*(?:=|là\s+bao\s+nhiêu|bằng\s+mấy|\?))?\s*$/i;

// Translation cues (EN + VI)
const TRANSLATION_RE =
  /^(?:translate|dịch(?:\s+giúp|\s+câu|\s+đoạn|\s+sang)?|convert\s+to\s+(?:english|vietnamese|japanese|french|spanish|german|chinese|korean))(?:\s|$|:)/i;

// Summarization cues (EN + VI)
const SUMMARIZATION_RE =
  /^(?:summarize|summarise|summary|tldr|tl;dr|give\s+(?:me\s+)?a\s+summary|tóm\s+tắt(?:\s+giúp|\s+lại|\s+ngắn)?)(?:\s|$|:)/i;

// Explicit knowledge base / memory / uploaded docs cues (EN + VI)
const EXPLICIT_KB_RE =
  /(?:knowledge\s+base|our\s+docs?|internal\s+docs?|my\s+notes?|my\s+memory|stored\s+memory|saved\s+memory|recall\s+from|according\s+to\s+(?:our|my|the)\s+(?:docs?|notes?|knowledge|kb|spec|policy|guidelines?)|search\s+(?:my|our|the)\s+(?:docs?|notes?|kb|knowledge|memory)|tài\s+liệu\s+(?:của\s+tôi|nội\s+bộ|đã\s+lưu)|bộ\s+nhớ|kho\s+tri\s+thức|trong\s+ghi\s+chú\s+của\s+tôi|theo\s+tài\s+liệu\s+nội\s+bộ)/i;

// Explicit GitHub / repository / codebase cues (EN + VI)
const EXPLICIT_REPO_RE =
  /(?:github\.com\/|read_github_repo|inspect\s+(?:the\s+|this\s+|my\s+)?repo(?:sitory)?|check\s+(?:the\s+|my\s+)?repo(?:sitory)?|search\s+(?:the\s+|my\s+)?codebase|in\s+this\s+repository|my\s+github|our\s+repo(?:sitory)?|kiểm\s+tra\s+repo|đọc\s+repo|mã\s+nguồn\s+trong\s+repo)/i;

// Explicit sandbox / execution / terminal verification cues (EN + VI)
const EXPLICIT_SANDBOX_RE =
  /(?:run\s+(?:this|the|my|these)\s+(?:code|script|command|tests?|build|snippet)|execute\s+(?:this|the|my)\s+(?:code|script|command)|verify\s+in\s+(?:the\s+)?sandbox|test\s+(?:this|it)\s+in\s+(?:a\s+)?sandbox|in\s+the\s+sandbox|chạy\s+(?:code|mã|script|lệnh|test|thử)|thực\s+thi\s+(?:code|mã|lệnh)|kiểm\s+chứng\s+trong\s+sandbox)/i;

// Multi-step engineering / agent cues (EN + VI)
const MULTI_STEP_AGENT_RE =
  /(?:end[- ]to[- ]end\s+refactor|multi[- ]step\s+plan|audit\s+and\s+fix\s+(?:the\s+)?repo|implement\s+and\s+verify|build\s+and\s+test\s+in\s+workspace|refactor\s+across\s+multiple\s+files)/i;

// Ordinary explanation / concept / Q&A (EN + VI)
const EXPLANATION_RE =
  /^(?:what\s+is|what\s+are|how\s+does|how\s+do|how\s+to|why\s+is|why\s+does|why\s+do|explain|define|compare|difference\s+between|pros?\s+and\s+cons?|list\s+|give\s+me\s+(?:an?\s+)?example|tell\s+me\s+about|can\s+you\s+explain|giải\s+thích|là\s+gì|tại\s+sao|như\s+thế\s+nào|so\s+sánh|khác\s+nhau\s+giữa|ví\s+dụ\s+về|cho\s+tôi\s+biết)(?:\s|$|:)/i;

// Ordinary code generation / explanation / snippet review (no sandbox/repo execution requested)
const ORDINARY_CODE_RE =
  /\b(?:write\s+(?:a|an|me)\s+(?:function|script|class|component|regex|sql\s+query|loop|snippet|program|code)|create\s+(?:a|an)\s+(?:function|component|class|regex|snippet)|debug\s+this\s+snippet|fix\s+this\s+code|explain\s+this\s+code|review\s+this\s+snippet|convert\s+this\s+code|in\s+(?:typescript|javascript|python|java|go|rust|c\+\+|sql|html|css|react)|viết\s+(?:hàm|code|mã|đoạn\s+mã|script|component|truy\s+vấn)|giải\s+thích\s+đoạn\s+code|sửa\s+lỗi\s+đoạn\s+code)\b/i;

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function finalize(
  startedAt: number,
  executionMode: ExecutionMode,
  strategy: RoutingStrategy,
  reason: LocalRouteReason,
  confidence: 'high' | 'medium' | 'low',
  needsRemoteClassifier: boolean,
  hasExplicitToolCue: boolean
): LocalIntentRouteResult {
  const durationMs = Math.max(0, Math.round((nowMs() - startedAt) * 100) / 100);
  return {
    strategy,
    reason,
    confidence,
    needsRemoteClassifier,
    executionMode,
    durationMs,
    hasExplicitToolCue,
  };
}

/**
 * Classifies user intent locally without making any network or LLM call.
 */
export function routeIntentLocally(
  rawPrompt: string,
  options: LocalIntentRouterOptions = {}
): LocalIntentRouteResult {
  const startedAt = nowMs();
  const executionMode = normalizeExecutionMode(options.executionMode);
  const prompt = (rawPrompt || '').trim();

  if (!prompt) {
    return finalize(startedAt, executionMode, 'DIRECT_CHAT', 'empty_or_whitespace', 'high', false, false);
  }

  // Explicit slash overrides always win deterministically.
  if (SLASH_RAG_RE.test(prompt)) {
    return finalize(startedAt, executionMode, 'RAG_KNOWLEDGE', 'slash_command_rag', 'high', false, true);
  }
  if (SLASH_SANDBOX_RE.test(prompt)) {
    return finalize(startedAt, executionMode, 'CODE_SANDBOX', 'slash_command_sandbox', 'high', false, true);
  }

  // Explicit sandbox execution cue
  if (EXPLICIT_SANDBOX_RE.test(prompt)) {
    return finalize(startedAt, executionMode, 'CODE_SANDBOX', 'explicit_sandbox_or_execution_cue', 'high', false, true);
  }

  // Explicit multi-step agent cue
  if (MULTI_STEP_AGENT_RE.test(prompt)) {
    return finalize(startedAt, executionMode, 'CODE_SANDBOX', 'multi_step_agent_cue', 'medium', false, true);
  }

  // Explicit KB / memory / internal doc cue
  if (EXPLICIT_KB_RE.test(prompt)) {
    return finalize(startedAt, executionMode, 'RAG_KNOWLEDGE', 'explicit_knowledge_cue', 'high', false, true);
  }

  // Explicit repo / GitHub cue -> DIRECT_CHAT with tools kept enabled!
  if (EXPLICIT_REPO_RE.test(prompt)) {
    return finalize(startedAt, executionMode, 'DIRECT_CHAT', 'explicit_repo_or_workspace_cue', 'high', false, true);
  }

  // Ordinary deterministic direct-chat patterns (zero classifier calls in ALL modes)
  if (GREETING_RE.test(prompt)) {
    return finalize(startedAt, executionMode, 'DIRECT_CHAT', 'greeting_or_smalltalk', 'high', false, false);
  }
  if (ARITHMETIC_RE.test(prompt) && /\d/.test(prompt) && /[+\-*/^%]/.test(prompt)) {
    return finalize(startedAt, executionMode, 'DIRECT_CHAT', 'simple_arithmetic', 'high', false, false);
  }
  if (TRANSLATION_RE.test(prompt)) {
    return finalize(startedAt, executionMode, 'DIRECT_CHAT', 'translation_request', 'high', false, false);
  }
  if (SUMMARIZATION_RE.test(prompt)) {
    return finalize(startedAt, executionMode, 'DIRECT_CHAT', 'summarization_request', 'high', false, false);
  }
  if (ORDINARY_CODE_RE.test(prompt)) {
    return finalize(startedAt, executionMode, 'DIRECT_CHAT', 'ordinary_code_question', 'high', false, false);
  }
  if (EXPLANATION_RE.test(prompt)) {
    return finalize(startedAt, executionMode, 'DIRECT_CHAT', 'general_explanation', 'high', false, false);
  }

  // FAST mode NEVER calls a remote classifier — start generation immediately.
  if (executionMode === 'FAST') {
    return finalize(startedAt, executionMode, 'DIRECT_CHAT', 'fast_mode_default', 'medium', false, false);
  }

  // DEEP mode defaults directly to DIRECT_CHAT with higher reasoning depth (no wasted pre-call).
  if (executionMode === 'DEEP') {
    return finalize(startedAt, executionMode, 'DIRECT_CHAT', 'deep_mode_default', 'medium', false, false);
  }

  // AUTO mode: only genuinely ambiguous medium/long prompts mentioning project/file/data terms
  // are eligible for a single bounded remote classification call.
  const ambiguousToolHint =
    /\b(?:document|docs?|spec|architecture|guideline|policy|workspace|file|folder|project|pipeline|database|migration|deploy|build|test|debug|error|issue|log|trace|endpoint|api|tài\s+liệu|dự\s+án|lỗi|kiểm\s+tra|phân\s+tích)\b/i.test(
      prompt
    );
  if (prompt.length >= 24 && ambiguousToolHint) {
    return finalize(startedAt, executionMode, 'DIRECT_CHAT', 'ambiguous_auto_candidate', 'low', true, false);
  }

  return finalize(startedAt, executionMode, 'DIRECT_CHAT', 'fast_mode_default', 'medium', false, false);
}
