import type { ReactNode } from "react";

export const metadata = {
  title: "Basil & Brass RSVP Agent",
  description: "Upload a guest list; get a reliable final headcount.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body
        style={{
          fontFamily: "system-ui, sans-serif",
          margin: 0,
          background: "#faf8f3",
          color: "#1c1c1c",
        }}
      >
        <main style={{ maxWidth: 1100, margin: "0 auto", padding: "32px 16px" }}>{children}</main>
      </body>
    </html>
  );
}
