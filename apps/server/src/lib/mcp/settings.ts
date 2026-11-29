import { MAX_ASSISTANT_PER_HOUR } from '@huddle/shared';
import { z } from '../validate';

/** Workspace settings for MCP and Ask Huddle AI (spread into the workspace SettingsPatch). */
export const mcpSettingsShape = {
  mcpAccess: z.enum(['off', 'members', 'everyone']),
  aiAssistant: z.boolean(),
  aiAssistantPerHour: z.number().int().min(1).max(MAX_ASSISTANT_PER_HOUR),
};
