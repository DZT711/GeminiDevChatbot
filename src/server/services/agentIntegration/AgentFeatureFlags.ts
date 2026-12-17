import { resolveSandboxConfig } from '../../config/sandboxConfig.js';

export const AgentFeatureFlags = {
  USE_AGENT_RUNTIME: true,
  USE_AGENT_RETRIEVER: true,
  USE_AGENT_CONTEXT_BUILDER: true,
  USE_EXECUTION_PIPELINE: true,
  USE_REFLECTION: true,
  USE_LEARNING: true,
  USE_KNOWLEDGE_PROMOTION: true,
  USE_GOAL_PLANNING: true,
  USE_NOTION_BRAIN_LEARNING: true,
  get USE_EXECUTION_TOOLS(): boolean {
    return resolveSandboxConfig().enabled;
  },
};

export function isExecutionToolsEnabled(
  env: Record<string, string | undefined> = process.env
): boolean {
  return resolveSandboxConfig(env).enabled;
}
