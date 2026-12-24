import { ReactNode } from "react";
import { ChannelSwitch } from "@/components/channel-switch";
export function Topbar({ children, rightContent }: { children: ReactNode; rightContent?: ReactNode }) {
  return <header className="flex flex-wrap items-center justify-between gap-4 border-b border-border bg-card/60 lg:bg-card px-4 py-6 sm:px-6 lg:min-h-[92px] lg:py-4 lg:px-10">
    <div className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-3 max-sm:w-full">{children}<ChannelSwitch /></div>
    {rightContent && <div className="flex items-center gap-3">{rightContent}</div>}
  </header>;
}
