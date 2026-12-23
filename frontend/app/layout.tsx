import type { Metadata } from "next";
import localFont from "next/font/local";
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
  title: "BeeNoi — สถิติช่องเจออเดย์",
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
      suppressHydrationWarning
      className={`${bodyFont.variable} ${displayFont.variable} h-full antialiased`}
    >
      <head>
        <meta name="referrer" content="no-referrer" />
        <script dangerouslySetInnerHTML={{ __html: SIDEBAR_SCRIPT }} />
      </head>
      <body className="min-h-full flex flex-col bg-background text-foreground">
        <a href="#main-content" className="skip-link">ข้ามไปยังเนื้อหา</a>
        {children}
      </body>
    </html>
  );
}
