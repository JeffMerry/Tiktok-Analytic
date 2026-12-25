"use client";

import { createContext, Suspense, use, useState } from "react";
import { useRouter } from "next/navigation";
import { type Channel, rememberChannel } from "@/lib/channel";
import { cn } from "@/lib/utils";

const ChannelContext = createContext<{ slug: string | null; choose: (slug: string) => void; channels: Promise<Channel[]> } | null>(null);

function useChannels() {
  const value = use(ChannelContext);
  if (!value) throw new Error("ChannelProvider is missing");
  return value;
}

/** The chosen channel, NULL for the default one. */
export const useChannel = () => useChannels().slug;

/** Holds the chosen channel for every page. `initial` comes from the cookie, `channels` streams in without holding the page back. */
export function ChannelProvider({ initial, channels, children }: { initial: string | null; channels: Promise<Channel[]>; children: React.ReactNode }) {
  const router = useRouter();
  const [seen, setSeen] = useState(initial);
  const [slug, setSlug] = useState(initial);
  // The cookie may have changed in another tab; follow what the server rendered.
  if (seen !== initial) { setSeen(initial); setSlug(initial); }
  const choose = (next: string) => {
    rememberChannel(next);
    setSlug(next);
    // The YouTube list belongs to one account, so another channel starts from its overview.
    if (new URLSearchParams(window.location.search).has("platform")) router.push("/");
    else router.refresh();
  };
  return <ChannelContext value={{ slug, choose, channels }}>{children}</ChannelContext>;
}

/** A channel's portrait in a honeycomb cell. The honey rim marks the chosen one, like every other selection. */
function ChannelCell({ channel, chosen }: { channel: Channel; chosen: boolean }) {
  const [failed, setFailed] = useState(false);
  return <span aria-hidden="true" className={cn("honeycomb flex h-10 w-[35px] shrink-0 items-center justify-center transition-colors", chosen ? "bg-honey" : "bg-input")}>
    <span className={cn("honeycomb flex h-9 w-[31px] items-center justify-center overflow-hidden bg-secondary text-sm font-semibold transition-opacity", !chosen && "opacity-70 group-hover:opacity-100")}>
      {channel.avatar_url && !failed /* eslint-disable-next-line @next/next/no-img-element */
        ? <img src={channel.avatar_url} alt="" width={36} height={36} referrerPolicy="no-referrer" onError={() => setFailed(true)} className="h-full w-full object-cover" />
        : channel.name.charAt(0)}
    </span>
  </span>;
}

function Channels({ placement }: { placement: "sidebar" | "header" }) {
  const { slug, choose, channels } = useChannels();
  const all = use(channels);
  if (all.length < 2) return null;
  const current = all.find(channel => channel.slug === slug) ?? all[0];
  const sidebar = placement === "sidebar";
  return <div role="group" aria-label="เลือกช่อง" className={sidebar ? "mb-5 space-y-1" : "-ml-1 flex shrink-0 lg:hidden"}>
    {all.map(channel => <button key={channel.slug} type="button" aria-pressed={channel === current} onClick={() => { if (channel !== current) choose(channel.slug); }}
      className={cn("group relative flex items-center rounded-xl transition-colors", sidebar
        ? "min-h-[52px] w-full gap-3 px-3 text-left text-sm hover:bg-card/60 rail:mx-auto rail:w-12 rail:justify-center rail:px-0" : "h-11 w-11 justify-center",
        channel === current ? "font-semibold text-foreground" : "font-medium text-muted-foreground hover:text-foreground")}>
      <ChannelCell channel={channel} chosen={channel === current} />
      <span className={sidebar ? "min-w-0 truncate rail-tooltip" : "sr-only"}>{channel.name}</span>
    </button>)}
  </div>;
}

/** Switches every page between channels: a list in the sidebar, portraits in the header where there is no sidebar. Hidden while there is only one. */
export function ChannelSwitch({ placement }: { placement: "sidebar" | "header" }) {
  return <Suspense><Channels placement={placement} /></Suspense>;
}
