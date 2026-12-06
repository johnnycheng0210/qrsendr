import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./styles.css";
import { disclosure, smoothDetails } from "./lib/smooth-details.ts";

// The static footer (Privacy · FAQ) in index.html is for the home page (and search engines) only.
const home = location.pathname === "/" || location.pathname === "/index.html";
const footer = document.getElementById("about");
if (!home) footer?.remove();
else if (footer) {
  disclosure(footer.querySelector<HTMLButtonElement>("#faq-toggle")!, footer.querySelector<HTMLElement>("#faq")!);
  footer.querySelectorAll("details").forEach((d) => smoothDetails(d));
}

createRoot(document.getElementById("root")!).render(<App />);
