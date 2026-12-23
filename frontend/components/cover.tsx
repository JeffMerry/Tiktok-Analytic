"use client";

import { useState } from "react";
import { Clapperboard } from "lucide-react";

/** Tries each cover link in turn, since a platform's own links expire. */
export function Cover({ sources, className }: { sources: string[]; className: string }) {
  const [index, setIndex] = useState(0);
  return <span className={`flex shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted text-muted-foreground ${className}`}>
    {sources[index]
      /* eslint-disable-next-line @next/next/no-img-element */
      ? <img key={sources[index]} src={sources[index]} alt="" width={72} height={96} referrerPolicy="no-referrer" loading="lazy" onError={() => setIndex(value => value + 1)} className="h-full w-full object-cover" />
      : <Clapperboard size={16} aria-hidden="true" />}
  </span>;
}
