import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "EduMesh AI",
  description: "Trusted multi-agent network for K-12 education",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
