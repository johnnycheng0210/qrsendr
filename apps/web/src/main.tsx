import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./styles.css";

// The static "about" section in index.html is for the home page (and search engines) only.
const home = location.pathname === "/" || location.pathname === "/index.html";
if (!home) document.getElementById("about")?.remove();

createRoot(document.getElementById("root")!).render(<App />);
