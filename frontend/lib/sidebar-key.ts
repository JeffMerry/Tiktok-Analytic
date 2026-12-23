export const SIDEBAR_KEY = "beenoi-sidebar";
/** Runs in <head> before the first paint, so a collapsed sidebar never flashes open on reload. */
export const SIDEBAR_SCRIPT = `try{if(localStorage.getItem("${SIDEBAR_KEY}")==="collapsed")document.documentElement.dataset.sidebar="collapsed"}catch(e){}`;
