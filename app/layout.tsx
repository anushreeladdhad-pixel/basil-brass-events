import type { ReactNode } from "react";
import "./globals.css";

export const metadata = {
  title: "Basil & Brass RSVP Agent",
  description: "Upload a guest list; get a reliable final headcount.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="topbar">
          <div className="topbar-inner">
            <a className="brand" href="/">
              Basil <b>&amp;</b> Brass
            </a>
            <nav aria-label="Main">
              <a href="/">Upload</a>
              <a href="/demo">Trial demo</a>
            </nav>
          </div>
        </header>
        <main className="page">{children}</main>
      </body>
    </html>
  );
}
