/**
 * Fullscreen route group layout.
 * Pages here (chat, voice, avatar) fill the viewport with no padding.
 * The route group "(fullscreen)" is invisible in URLs.
 */
export default function FullscreenLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <div className="relative z-0" style={{ height: "100%", minHeight: 0 }}>
      {children}
    </div>
  );
}
