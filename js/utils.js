import { icon } from './icons.js';
export const $ = (selector, root=document) => root.querySelector(selector);
export const $$ = (selector, root=document) => [...root.querySelectorAll(selector)];
export const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const TOAST_ICON={success:'check-circle',error:'alert',info:'info'};
export function toast(message,type='info',duration=3600){
  const region=$('#toast-region');if(!region)return;
  const kind=type==='error'?'error':type==='success'?'success':'info';
  const item=document.createElement('div');
  item.className=`toast ${kind}`;
  item.style.setProperty('--toast-duration',duration+'ms');
  item.setAttribute('role',kind==='error'?'alert':'status');
  item.innerHTML=`<span class="toast-icon">${icon(TOAST_ICON[kind],16)}</span><span class="toast-msg"></span><button class="toast-close" type="button" aria-label="Dismiss">${icon('x',14)}</button><span class="toast-bar"></span>`;
  item.querySelector('.toast-msg').textContent=message;
  let gone=false;
  const remove=()=>{if(gone)return;gone=true;item.classList.add('leaving');setTimeout(()=>item.remove(),280);};
  item.querySelector('.toast-close').addEventListener('click',remove);
  // Toasts live in the top layer (popover) so they stay visible above open modal dialogs.
  try{if(region.showPopover){if(!region.matches(':popover-open'))region.showPopover();else if(document.querySelector('dialog[open]')){region.hidePopover();region.showPopover();}}}catch{}
  while(region.children.length>=4)region.firstElementChild.remove();
  region.append(item);
  setTimeout(remove,duration);
}
export function dateOnly(date=new Date()){const d=new Date(date);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;}
export function safeLocale(locale){try{const c=Intl.getCanonicalLocales(String(locale||'').trim().replace(/_/g,'-'))[0];if(!c||!Intl.NumberFormat.supportedLocalesOf([c]).length)return 'en';return c;}catch{return 'en';}}
const FALLBACK_ZONES=['UTC','Africa/Lagos','Africa/Accra','Africa/Nairobi','Africa/Johannesburg','Africa/Cairo','Europe/London','Europe/Paris','Europe/Berlin','America/New_York','America/Chicago','America/Denver','America/Los_Angeles','America/Toronto','America/Sao_Paulo','Asia/Dubai','Asia/Kolkata','Asia/Singapore','Asia/Shanghai','Asia/Tokyo','Australia/Sydney','Pacific/Auckland'];
export function safeTimeZone(tz){const t=String(tz||'').trim();if(!t||/^etc\/unknown$/i.test(t))return 'UTC';try{new Intl.DateTimeFormat('en',{timeZone:t});return t;}catch{return 'UTC';}}
export function browserTimeZone(){try{return safeTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);}catch{return 'UTC';}}
export function timeZoneList(current){let list;try{list=Intl.supportedValuesOf('timeZone');}catch{list=FALLBACK_ZONES;}const set=new Set(['UTC',...list]);if(current)set.add(safeTimeZone(current));return [...set].sort((a,b)=>a==='UTC'?-1:b==='UTC'?1:a.localeCompare(b));}
export function formatDate(value, locale=navigator.language||'en'){if(!value)return '—';const d=new Date(`${String(value).slice(0,10)}T12:00:00`);return new Intl.DateTimeFormat(safeLocale(locale),{day:'numeric',month:'short',year:'numeric'}).format(d);}
export function formatMoney(value,currency='NGN',locale=navigator.language||'en'){try{return new Intl.NumberFormat(safeLocale(locale),{style:'currency',currency,maximumFractionDigits:currencyDigits(currency)}).format(Number(value||0));}catch{return `${currency} ${Number(value||0).toFixed(2)}`;}}
const zeroDecimal=new Set(['BIF','CLP','DJF','GNF','ISK','JPY','KMF','KRW','PYG','RWF','UGX','VND','VUV','XAF','XOF','XPF']);const threeDecimal=new Set(['BHD','IQD','JOD','KWD','LYD','OMR','TND']);
export function currencyDigits(currency){return zeroDecimal.has(currency)?0:threeDecimal.has(currency)?3:2;}
export function toMinorUnits(amount,currency){const digits=currencyDigits(currency);const n=Number(amount);if(!Number.isFinite(n)||n<0)throw new Error('Enter a valid non-negative amount.');return Math.round(n*10**digits);}
export function fromMinorUnits(amount,currency){return Number(amount||0)/10**currencyDigits(currency);}
export function dueStatus(dueDate,status='upcoming',paidMinor=0,expectedMinor=0){if(status==='paid'||(expectedMinor>0&&paidMinor>=expectedMinor))return 'paid';if(paidMinor>0)return 'partial';if(dueDate<dateOnly())return 'overdue';const diff=(new Date(`${dueDate}T12:00:00`)-new Date(`${dateOnly()}T12:00:00`))/86400000;return diff<=3?'due':'upcoming';}
export function addRecurrence(dateString, recurrence){const [y,m,d]=dateString.split('-').map(Number);const date=new Date(y,m-1,d,12);if(recurrence==='weekly')date.setDate(date.getDate()+7);else if(recurrence==='monthly'||recurrence==='quarterly'||recurrence==='yearly'){const targetMonth=date.getMonth()+(recurrence==='monthly'?1:recurrence==='quarterly'?3:12);const lastDay=new Date(date.getFullYear(),targetMonth+1,0).getDate();date.setDate(1);date.setMonth(targetMonth);date.setDate(Math.min(d,lastDay));}else return null;return dateOnly(date);}
export function startOfMonth(date=new Date()){return new Date(date.getFullYear(),date.getMonth(),1);}
export function monthLabel(date,locale=navigator.language||'en'){return new Intl.DateTimeFormat(safeLocale(locale),{month:'long',year:'numeric'}).format(date);}
export function initials(name='B'){return name.trim().split(/\s+/).slice(0,2).map(s=>s[0]||'').join('').toUpperCase()||'B';}
export function categorySymbol(category='Other'){return ({Housing:'⌂',Utilities:'ϟ',Internet:'⌁',Phone:'▣',Insurance:'◇',Subscriptions:'▶',Education:'▤',Transport:'↗',Health:'+',Other:'◦'})[category]||'◦';}
export function categoryClass(category=''){return ({Utilities:'amber',Housing:'',Internet:'blue',Phone:'blue',Insurance:'pink',Subscriptions:'pink',Education:'',Transport:'amber',Health:'pink'})[category]||'';}
export function csvEscape(value){const s=String(value??'');return `"${s.replace(/"/g,'""')}"`;}
