import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Loyalti API",
  description: "Backend API service for Loyalti merchant portal, admin dashboard, and mobile app.",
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
