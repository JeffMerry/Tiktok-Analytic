import { ReactNode } from "react";
export function Topbar({ children, rightContent }: { children?: ReactNode; rightContent?: ReactNode }) {
  return <header className="flex flex-wrap items-center justify-between gap-4 border-b border-border bg-card/60 px-4 py-6 sm:px-6 lg:px-10">
    <div className="flex min-w-0 items-center gap-3">
      {children ?? <div><h1 className="page-title">คลังวิดีโอ</h1><p className="mt-1 text-sm text-muted-foreground">เรียงตามยอดวิวสะสม</p></div>}
    </div>
    {rightContent && <div className="flex items-center gap-3">{rightContent}</div>}
  </header>;
}
