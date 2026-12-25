import { ReactNode } from "react";
import { ChannelSwitch } from "@/components/channel-switch";

/** One row that stays in view, so the channel (on phones), the page and its period or filter can always be read and changed. */
export function Topbar({ children, rightContent }: { children: ReactNode; rightContent?: ReactNode }) {
  // Above the phone menu (z-40), because the header's menus and the admin dialog open from inside it.
  return <header className="sticky top-0 z-[45] flex h-16 items-center justify-between gap-2 border-b border-border/60 bg-background px-4 sm:gap-4 sm:px-6 lg:px-10">
    <div className="flex min-w-0 items-center gap-2"><ChannelSwitch placement="header" />{children}</div>
    {rightContent && <div className="flex shrink-0 items-center">{rightContent}</div>}
  </header>;
}
