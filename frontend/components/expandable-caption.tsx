"use client";

import { useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";

export function ExpandableCaption({ text, href, as: Heading = "p" }: {
  text: string;
  href?: string;
  as?: "h2" | "h3" | "p";
}) {
  const id = useId();
  const content = useRef<HTMLHeadingElement & HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);

  useEffect(() => {
    const element = content.current;
    if (!element || expanded) return;
    // Observe the actual two-line slot, including changes in width and font loading.
    const observer = new ResizeObserver(() => {
      setOverflowing(element.scrollHeight > element.clientHeight + 1);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [text, expanded]);

  return <div className="min-w-0">
    <Heading ref={content} id={id} className={cn(
      "whitespace-pre-wrap break-words text-sm font-medium leading-relaxed [overflow-wrap:anywhere]",
      !expanded && "line-clamp-2",
    )}>
      {href ? <a href={href} target="_blank" rel="noopener noreferrer" className="underline-offset-4 hover:underline">{text}</a> : text}
    </Heading>
    {(overflowing || expanded) && <button type="button" aria-expanded={expanded} aria-controls={id}
      aria-label={`${expanded ? "ย่อคำบรรยาย" : "ดูคำบรรยายเต็ม"}: ${text.slice(0, 50)}`}
      onClick={() => setExpanded(value => !value)}
      className="mt-1 inline-flex min-h-11 items-center rounded px-1 text-xs font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
      {expanded ? "ย่อคำบรรยาย" : "ดูคำบรรยายเต็ม"}
    </button>}
  </div>;
}
