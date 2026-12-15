import type { Metadata } from "next";
import { Anuphan, Manrope } from "next/font/google";
import "./globals.css";

const bodyFont = Anuphan({
  variable: "--font-body",
  subsets: ["thai", "latin"],
  display: "swap",
});

const displayFont = Manrope({
  variable: "--font-manrope",
  subsets: ["latin"],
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
        {children}
      </body>
    </html>
  );
}

