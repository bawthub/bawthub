export default function NotFound() {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", minHeight: "100dvh", fontFamily: "system-ui, sans-serif", color: "#fff" }}>
      <div style={{ textAlign: "center", padding: "2rem" }}>
        <h2 style={{ fontSize: "var(--text-heading, 1.5rem)", fontWeight: 600, marginBottom: "0.5rem" }}>404</h2>
        <p style={{ color: "rgba(255,255,255,0.6)", fontSize: "var(--text-body, 0.875rem)" }}>Page not found</p>
      </div>
    </div>
  );
}
