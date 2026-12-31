import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Poinku API",
  description: "Backend API service for Poinku merchant portal, admin dashboard, and mobile app.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
