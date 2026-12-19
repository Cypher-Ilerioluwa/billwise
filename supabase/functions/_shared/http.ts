import { createClient } from 'npm:@supabase/supabase-js@2';

export const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
export const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
export const preflight = () => new Response('ok', { headers: corsHeaders });

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const errorResponse = err =>
  err instanceof HttpError ? json({ ok: false, message: err.message }, err.status)
    : (console.error(err), json({ ok: false, message: 'Something went wrong on the server.' }, 500));

export const serviceClient = () =>
  createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });

// Verifies the caller's JWT (functions are deployed with --no-verify-jwt so this is the single source of truth).
export async function requireUser(req) {
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) throw new HttpError(401, 'Please sign in again.');
  const asUser = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_ANON_KEY'), {
    global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false },
  });
  const { data, error } = await asUser.auth.getUser(token);
  if (error || !data?.user) throw new HttpError(401, 'Your session has expired. Please sign in again.');
  return { user: data.user, asUser, db: serviceClient() };
}

// Admin status is re-checked in the database (public.is_admin) on every call; the browser is never trusted.
export async function requireAdmin(req) {
  const ctx = await requireUser(req);
  const { data, error } = await ctx.asUser.rpc('is_admin');
  if (error || data !== true) throw new HttpError(403, 'Admin access required.');
  return ctx;
}
