// Local placeholder. Add your own Supabase project details to this file.
export const SUPABASE_URL = 'https://idwejekfpymqtjxbdpst.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_kX8hKLzj-J5cGKU8Ov4ujg__dMVvU8a';
export const APP_VERSION = '0.2.0';
export const CREATOR_NAME = 'Cypher Ilerioluwa';
export const CREATOR_URL = 'https://cypherilerioluwa.netlify.app/';
export const isSupabaseConfigured = () => SUPABASE_URL.startsWith('https://') && !SUPABASE_URL.includes('YOUR-PROJECT') && SUPABASE_PUBLISHABLE_KEY !== 'YOUR_SUPABASE_PUBLISHABLE_OR_ANON_KEY';
// Web Push public key (safe to expose). Generate a pair with `npm run vapid`, put the PUBLIC key here and the
// private key in your Supabase Edge Function secrets. Leave empty to disable push (in-app notifications still work).
export const VAPID_PUBLIC_KEY = '';
