import {getClient,configured} from './database.js';
export async function signUp({email,password,name}){const c=await getClient();if(!c)throw new Error('Connect a Supabase project first. Add your project URL and publishable key to js/config.js.');const {data,error}=await c.auth.signUp({email,password,options:{data:{display_name:name||''}}});if(error)throw error;return data;}
export async function signIn({email,password}){const c=await getClient();if(!c)throw new Error('Connect a Supabase project first. Add your project URL and publishable key to js/config.js.');const {data,error}=await c.auth.signInWithPassword({email,password});if(error)throw error;return data;}
export async function signOut(){const c=await getClient();if(!c)return;const {error}=await c.auth.signOut();if(error)throw error;}
export async function sendPasswordReset(email){const c=await getClient();if(!c)throw new Error('Connect a Supabase project first.');const {error}=await c.auth.resetPasswordForEmail(email,{redirectTo:location.origin+location.pathname});if(error)throw error;}
export async function onAuthChange(callback){const c=await getClient();if(!c)return ()=>{};const {data}=c.auth.onAuthStateChange((event,session)=>callback(event,session));return ()=>data.subscription.unsubscribe();}
export {configured};
