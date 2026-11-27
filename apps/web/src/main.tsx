import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// The design system's two files, used as they are. New styles go into verbatim.css, not here.
import "../../../design/tokens.css";
import "../../../design/verbatim.css";
import { App } from "./App.tsx";

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root element");

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
