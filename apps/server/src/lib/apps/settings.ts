import { z } from '../validate';

const Aud = z.enum(['everyone', 'admins']);

/** Workspace settings for apps (spread into the workspace SettingsPatch). */
export const appsSettingsShape = {
  whoCanCreateApps: Aud,
  whoCanInstallApps: Aud,
  appInstallsRequireApproval: z.boolean(),
};
