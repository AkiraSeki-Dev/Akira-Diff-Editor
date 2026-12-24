import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import ErrorBoundary from "./components/ErrorBoundary";
import "./theme.css";
import "./app.css";

// Surface async/IPC failures in the console (helps diagnose blank screens).
window.addEventListener("unhandledrejection", (e) =>
  console.error("unhandledrejection:", e.reason)
);

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
