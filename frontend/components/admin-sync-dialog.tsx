"use client";

import { useState } from "react";

export function AdminSyncDialog({ onAuthorize, onClose }: { onAuthorize: (token: string) => void; onClose: () => void }) {
  const [token, setToken] = useState("");
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <section role="dialog" aria-modal="true" aria-labelledby="admin-sync-title" className="w-full max-w-md rounded-2xl border border-zinc-700 bg-[#10131a] p-6 shadow-xl">
        <h2 id="admin-sync-title" className="text-lg font-semibold text-white">ยืนยันสิทธิ์อัปเดตข้อมูล</h2>
        <p className="mt-2 text-sm text-zinc-400">กรอกรหัสผู้ดูแลเพื่อเริ่มอัปเดต รหัสจะอยู่ในหน่วยความจำของแท็บนี้และหายเมื่อโหลดหน้าใหม่</p>
        <form className="mt-5 space-y-4" onSubmit={event => { event.preventDefault(); if (token.trim().length >= 32) onAuthorize(token.trim()); }}>
          <label htmlFor="admin-sync-token" className="block text-sm text-zinc-300">รหัสผู้ดูแล</label>
          <input id="admin-sync-token" type="password" value={token} onChange={event => setToken(event.target.value)} required minLength={32} maxLength={256}
            autoComplete="off" spellCheck={false} autoFocus className="w-full rounded-lg border border-zinc-700 bg-zinc-950 p-3 text-white outline-none focus:border-blue-500" />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className="rounded-lg px-4 py-2 text-sm text-zinc-400">ยกเลิก</button>
            <button type="submit" disabled={token.trim().length < 32} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40">เริ่มอัปเดต</button>
          </div>
        </form>
      </section>
    </div>
  );
}
