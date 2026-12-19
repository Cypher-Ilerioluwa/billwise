// Copy this file to config.js and replace values with your Supabase project credentials.
// The publishable/anon key is intended for browser use; never place a service-role key here.
export const SUPABASE_URL = 'https://YOUR-PROJECT.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'YOUR_SUPABASE_PUBLISHABLE_OR_ANON_KEY';
export const APP_VERSION = '0.2.0';
export const CREATOR_NAME = 'Cypher Ilerioluwa';
export const CREATOR_URL = 'https://cypherilerioluwa.netlify.app/';
export const isSupabaseConfigured = () => SUPABASE_URL.startsWith('https://') && !SUPABASE_URL.includes('YOUR-PROJECT') && SUPABASE_PUBLISHABLE_KEY !== 'YOUR_SUPABASE_PUBLISHABLE_OR_ANON_KEY';
// Web Push public key (safe to expose). Generate a pair with `npm run vapid`, put the PUBLIC key here and the
// private key in your Supabase Edge Function secrets. Leave empty to disable push (in-app notifications still work).
export const VAPID_PUBLIC_KEY = '';
