"use client";

import { createContext, Suspense, use, useState } from "react";
import { useRouter } from "next/navigation";
import { type Channel, rememberChannel } from "@/lib/channel";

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

function Avatar({ channel }: { channel: Channel }) {
  const [failed, setFailed] = useState(false);
  return <span aria-hidden="true" className="flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-full bg-secondary text-xs font-semibold">
    {channel.avatar_url && !failed /* eslint-disable-next-line @next/next/no-img-element */
      ? <img src={channel.avatar_url} alt="" width={28} height={28} referrerPolicy="no-referrer" onError={() => setFailed(true)} className="h-full w-full object-cover" />
      : channel.name.charAt(0)}
  </span>;
}

function Buttons() {
  const { slug, choose, channels } = useChannels();
  const all = use(channels);
  if (all.length < 2) return null;
  const current = all.find(channel => channel.slug === slug) ?? all[0];
  return <div role="group" aria-label="เลือกช่อง" className="flex max-w-full flex-wrap rounded-3xl border border-border bg-card p-1 max-sm:w-full">
    {all.map(channel => <button key={channel.slug} type="button" aria-pressed={channel === current} onClick={() => { if (channel !== current) choose(channel.slug); }}
      className="honey-tab inline-flex min-w-0 items-center justify-center gap-2 max-sm:flex-1 max-sm:px-2">
      <Avatar channel={channel} /><span className="min-w-0 truncate">{channel.name}</span>
    </button>)}
  </div>;
}

/** Switches every page between channels. Hidden while there is only one. */
export function ChannelSwitch() {
  return <Suspense><Buttons /></Suspense>;
}
