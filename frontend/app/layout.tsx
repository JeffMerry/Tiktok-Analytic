import type { Metadata } from "next";
import localFont from "next/font/local";
import Link from "next/link";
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
  title: "TikTok Analytic — สถิติช่องเจออเดย์",
  description: "รายงานผู้ติดตาม ผลตอบรับของคลิป และช่วงเวลาเผยแพร่ของช่องเจออเดย์ จากข้อมูลที่บันทึกไว้",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="th"
      className={`${bodyFont.variable} ${displayFont.variable} h-full antialiased`}
    >
      <head>
        <meta name="referrer" content="no-referrer" />
      </head>
      <body className="min-h-full flex flex-col bg-background text-foreground">
        <a href="#main-content" className="skip-link">ข้ามไปยังเนื้อหา</a>
        {process.env.NEXT_PUBLIC_DATA_MODE === "staging-v2" && <p role="status" className="border-b border-border bg-card px-4 py-2 text-center text-xs text-muted-foreground">Staging · ข้อมูลสำหรับทดสอบ · ปิดการดึงข้อมูลสด</p>}
        {process.env.NEXT_PUBLIC_DATA_MODE === "staging-v2" && process.env.STAGING_FRONTEND_ENABLED === "true" &&
          process.env.STAGING_COLLECTOR_FRONTEND_ENABLED === "true" && <nav aria-label="เมนู staging" className="border-b border-border bg-card px-4 text-center">
            <Link href="/staging/platforms" className="inline-flex min-h-10 items-center text-sm text-primary hover:underline">บัญชี TikTok และ YouTube</Link>
          </nav>}
        {children}
      </body>
    </html>
  );
}
