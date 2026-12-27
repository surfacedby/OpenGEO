import { createRoot } from "react-dom/client";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import "./styles.css";
import "./workspace.css";
import "./journey.css";
import "./ui/layout.css";
import "./ui/startup.css";
import { WorkspaceLock } from "./WorkspaceLock";
import { App } from "./App";
import { DesktopQuitNotice } from "./DesktopQuitNotice";
import { ErrorBoundary } from "./ErrorBoundary";
import identity from "../brand/identity.json";
createRoot(document.getElementById("root")!).render(
  <>
    <WorkspaceLock />
    <ErrorBoundary fullScreen title={identity.name + " could not open this view"}>
      <App />
      <DesktopQuitNotice />
    </ErrorBoundary>
  </>,
);
