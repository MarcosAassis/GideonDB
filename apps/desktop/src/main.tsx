import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import "./app/styles.css";

const cachedTheme = localStorage.getItem("gideondb-theme");
if (cachedTheme === "light" || cachedTheme === "dark") {
  document.documentElement.dataset.theme = cachedTheme;
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
