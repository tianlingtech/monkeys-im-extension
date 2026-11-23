import { createRoot } from "react-dom/client";
import { PanelTransport } from "./chat/panel-transport.js";
import { PanelApp } from "./chat/panel-app.js";

const transport = new PanelTransport();
const root = document.getElementById("root");
if (!root) throw new Error("Missing side panel root.");
createRoot(root).render(<PanelApp transport={transport} />);
window.addEventListener("pagehide", () => transport.dispose());
