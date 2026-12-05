/** Theme choice: "system" (default, follows the phone), "light" or "dark". Stored in this browser only. */
export type ThemeChoice = "system" | "light" | "dark";
export const THEME_KEY = "al-theme";
/** Runs in <head> before the first paint, so the page never flashes the wrong theme. */
export const THEME_HEAD_SCRIPT = `(function(){try{var t=localStorage.getItem('${THEME_KEY}');if(t==='light'||t==='dark')document.documentElement.setAttribute('data-theme',t)}catch(e){}})();`;
export const SIDEBAR_KEY = "al-sidebar";
/** The width the person stretched the menu to (72–360 px), restored before the first paint. */
export const SIDEBAR_W_KEY = "al-sidebar-w";
/** Runs in <head>: restores the theme and a collapsed sidebar before the first paint. */
export const SHELL_HEAD_SCRIPT = `(function(){try{var d=document.documentElement,t=localStorage.getItem('${THEME_KEY}');if(t==='light'||t==='dark')d.setAttribute('data-theme',t);if(localStorage.getItem('${SIDEBAR_KEY}')==='collapsed')d.setAttribute('data-sidebar','collapsed');else{var w=parseInt(localStorage.getItem('${SIDEBAR_W_KEY}')||'',10);if(w>=140&&w<=360)d.style.setProperty('--sidebar-w',w+'px')}var m=document.cookie.match(/(?:^|; )al-lang=(hi|gu)(?:;|$)/);if(m)d.lang=m[1]}catch(e){}})();`;
export function applyTheme(choice: ThemeChoice) {
  const d = document.documentElement;
  if (choice === "system") d.removeAttribute("data-theme"); else d.setAttribute("data-theme", choice);
  try { if (choice === "system") localStorage.removeItem(THEME_KEY); else localStorage.setItem(THEME_KEY, choice); } catch { /* private mode */ }
}
export function currentTheme(): ThemeChoice {
  try { const t = localStorage.getItem(THEME_KEY); return t === "light" || t === "dark" ? t : "system"; } catch { return "system"; }
}
