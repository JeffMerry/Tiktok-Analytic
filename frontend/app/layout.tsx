import type { Metadata } from "next";
import localFont from "next/font/local";
import { cookies } from "next/headers";
import { ChannelProvider } from "@/components/channel-switch";
import { CHANNEL_COOKIE, channelSlug, readChannels } from "@/lib/channel";
import { SIDEBAR_SCRIPT } from "@/lib/sidebar-key";
import "./globals.css";

const bodyFont = localFont({
  src: "./fonts/anuphan.ttf",
  weight: "100 700",
  variable: "--font-body",
  display: "swap",
});

const displayFont = localFont({
  src: "./fonts/manrope.ttf",
  weight: "200 800",
  variable: "--font-manrope",
  display: "swap",
});

export const metadata: Metadata = {
  title: "BeeNoi — สถิติช่อง",
  description: "รายงานผู้ติดตาม ผลตอบรับของคลิป และช่วงเวลาเผยแพร่ของแต่ละช่อง จากข้อมูลที่บันทึกไว้",
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const channel = channelSlug((await cookies()).get(CHANNEL_COOKIE)?.value);
  return (
    <html
      lang="th"
      suppressHydrationWarning
      className={`${bodyFont.variable} ${displayFont.variable} h-full antialiased`}
    >
      <head>
        <meta name="referrer" content="no-referrer" />
        <script dangerouslySetInnerHTML={{ __html: SIDEBAR_SCRIPT }} />
      </head>
      <body className="min-h-full flex flex-col bg-background text-foreground">
        <a href="#main-content" className="skip-link">ข้ามไปยังเนื้อหา</a>
        <ChannelProvider initial={channel} channels={readChannels()}>{children}</ChannelProvider>
      </body>
    </html>
  );
}
