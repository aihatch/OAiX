import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { ProfileProvider } from "./config/profile";
import { initTheme } from "./config/theme";
import "./styles/theme.css";
import "./styles/oaix.css";

initTheme();

createRoot(document.getElementById("app")!).render(
  <React.StrictMode>
    <ProfileProvider>
      <App />
    </ProfileProvider>
  </React.StrictMode>
);
