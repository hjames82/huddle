/** Base URL of the Huddle server. Set EXPO_PUBLIC_API_URL (see .env.example). */
export const API_URL = (process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:4000').replace(/\/$/, '');
