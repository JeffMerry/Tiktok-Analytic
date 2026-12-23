"use client";
import { useSyncExternalStore } from "react";
import { SIDEBAR_KEY } from "@/lib/sidebar-key";

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const isCollapsed = () => document.documentElement.dataset.sidebar === "collapsed";

/** The sidebar's state lives on <html>, so it survives page changes and CSS (the `rail:` variant) can lay it out before React loads. */
export function useSidebarCollapsed(): [boolean, () => void] {
  const collapsed = useSyncExternalStore(subscribe, isCollapsed, () => false);
  const toggle = () => {
    const next = !isCollapsed();
    if (next) document.documentElement.dataset.sidebar = "collapsed"; else delete document.documentElement.dataset.sidebar;
    // Storage can be blocked; the choice then lasts until the page is reloaded.
    try { localStorage.setItem(SIDEBAR_KEY, next ? "collapsed" : "open"); } catch {}
    listeners.forEach(listener => listener());
  };
  return [collapsed, toggle];
}
