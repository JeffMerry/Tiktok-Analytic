"use client";

import { useEffect, useRef, useState } from "react";

export function AdminSyncDialog({ onAuthorize, onClose }: { onAuthorize: (token: string) => void; onClose: () => void }) {
  const [token, setToken] = useState("");
  const dialog = useRef<HTMLElement>(null);
  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialog.current?.querySelector<HTMLInputElement>("input")?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus();
    };
  }, []);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm">
      <section ref={dialog} role="dialog" aria-modal="true" aria-labelledby="admin-sync-title" onKeyDown={event => {
        if (event.key === "Escape") onClose();
        if (event.key !== "Tab") return;
        const controls = dialog.current?.querySelectorAll<HTMLElement>('input, button:not(:disabled)');
        if (!controls?.length) return;
        const first = controls[0], last = controls[controls.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }} className="w-full max-w-md rounded-[20px] border border-border bg-card p-6">
        <h2 id="admin-sync-title" className="text-lg font-semibold text-foreground">ยืนยันสิทธิ์เก็บข้อมูล</h2>
        <p className="mt-2 text-sm text-muted-foreground">กรอกรหัสผู้ดูแลเพื่อเริ่มเก็บข้อมูล รหัสจะอยู่ในหน่วยความจำของแท็บนี้และหายเมื่อโหลดหน้าใหม่</p>
        <form className="mt-5 space-y-4" onSubmit={event => { event.preventDefault(); if (token.trim().length >= 32) onAuthorize(token.trim()); }}>
          <label htmlFor="admin-sync-token" className="block text-sm text-foreground">รหัสผู้ดูแล</label>
          <input id="admin-sync-token" type="password" value={token} onChange={event => setToken(event.target.value)} required minLength={32} maxLength={256}
            autoComplete="off" spellCheck={false} className="w-full rounded-lg border border-border bg-muted p-3 text-foreground outline-none focus:border-blue-500" />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className="rounded-lg px-4 py-2 text-sm text-muted-foreground">ยกเลิก</button>
            <button type="submit" disabled={token.trim().length < 32} className="min-h-11 rounded-lg bg-action px-4 py-2 text-sm font-semibold text-white hover:bg-action/90 disabled:cursor-not-allowed disabled:opacity-40">เริ่มเก็บข้อมูล</button>
          </div>
        </form>
      </section>
    </div>
  );
}
