import React from "react";
import ReactDOM from "react-dom/client";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import "./index.css";
import App from "./App";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <TooltipPrimitive.Provider delayDuration={250}>
      <App />
    </TooltipPrimitive.Provider>
  </React.StrictMode>,
);
