import React from "react";
import ReactDOM from "react-dom/client";
import "@fontsource-variable/inter/opsz.css";
import "@fontsource-variable/jetbrains-mono";
import { App } from "./App";
import { applyCachedAppearance } from "./appearance";
import { ErrorBoundary } from "./components/ErrorBoundary";
import "./index.css";

if (!new URLSearchParams(window.location.search).get("mode")) {
  applyCachedAppearance();
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
