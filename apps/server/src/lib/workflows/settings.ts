import { isValidTimeZone } from '@huddle/shared';
import { z } from '../validate';

/** Workspace settings for workflows (spread into the workspace SettingsPatch). */
export const workflowsSettingsShape = {
  whoCanCreateWorkflows: z.enum(['everyone', 'admins']),
  workflowsTimezone: z.string().max(64).refine((v) => isValidTimeZone(v), 'unknown time zone'),
};
