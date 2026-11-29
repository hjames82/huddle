// Extends app.json. The EAS project id (needed for push notifications) can come from
// EXPO_PUBLIC_EAS_PROJECT_ID instead of being committed — see README "Push notifications".
module.exports = ({ config }) => {
  const projectId = process.env.EXPO_PUBLIC_EAS_PROJECT_ID || config.extra?.eas?.projectId;
  return {
    ...config,
    extra: { ...config.extra, ...(projectId ? { eas: { ...config.extra?.eas, projectId } } : {}) },
  };
};
