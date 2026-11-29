/** Base URL of the Huddle server. Set EXPO_PUBLIC_API_URL (see .env.example). */
export const API_URL = (process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:4000').replace(/\/$/, '');
/** Web app origin, used for shareable message links. Defaults to the API origin (one host in production). */
export const WEB_URL = (process.env.EXPO_PUBLIC_WEB_URL ?? API_URL).replace(/\/$/, '');
