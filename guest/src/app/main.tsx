import { createRoot } from "react-dom/client";
import { StrictMode } from "react";
import { TryPage } from "./App.tsx";

// Refuse to run inside another site's frame (GitHub Pages can't send frame-ancestors).
if (window.top !== window.self) {
  document.body.textContent = "TAXXY can't be shown inside another website. Open it directly.";
} else {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <TryPage />
    </StrictMode>,
  );
}
