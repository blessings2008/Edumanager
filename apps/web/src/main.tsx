import React from "react";
import ReactDOM from "react-dom/client";
import AuthApp from "./AuthApp";
import ParentPortal from "./ParentPortal";

const root = ReactDOM.createRoot(document.getElementById("root")!);
if (window.location.pathname.replace(/\/$/, "") === "/parent") {
  root.render(<React.StrictMode><ParentPortal /></React.StrictMode>);
} else {
  root.render(<React.StrictMode><AuthApp /></React.StrictMode>);
}
