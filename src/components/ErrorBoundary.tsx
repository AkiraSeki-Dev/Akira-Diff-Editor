import { Component, type ReactNode } from "react";

interface State {
  error: Error | null;
}

/**
 * Top-level crash guard: a render error unmounts the whole React tree,
 * leaving a black window. This catches it and shows the actual error
 * with a reload button instead.
 */
export default class ErrorBoundary extends Component<
  { children: ReactNode },
  State
> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div
        style={{
          height: "100vh",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 12,
          padding: 24,
          textAlign: "center",
          background: "var(--color-base, #111)",
          color: "var(--color-text-primary, #eee)",
          fontFamily: "system-ui, sans-serif",
        }}
      >
        <div style={{ fontSize: 16, fontWeight: 500 }}>
          Something crashed — the app hit an unexpected error
        </div>
        <pre
          style={{
            margin: 0,
            padding: 12,
            maxWidth: "80vw",
            overflow: "auto",
            fontSize: 12,
            textAlign: "left",
            background: "rgba(128,128,128,0.15)",
            borderRadius: 8,
            whiteSpace: "pre-wrap",
          }}
        >
          {this.state.error.message}
          {"\n"}
          {this.state.error.stack?.split("\n").slice(0, 6).join("\n")}
        </pre>
        <button
          onClick={() => window.location.reload()}
          style={{
            padding: "8px 20px",
            fontSize: 13,
            cursor: "pointer",
            borderRadius: 6,
            border: "1px solid rgba(128,128,128,0.4)",
            background: "transparent",
            color: "inherit",
          }}
        >
          Reload app
        </button>
      </div>
    );
  }
}
