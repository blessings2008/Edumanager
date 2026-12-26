import "./tokens.css";
import React from "react";
import ReactDOM from "react-dom/client";
import AuthApp from "./AuthApp";
import ParentPortal from "./ParentPortal";

const root = ReactDOM.createRoot(document.getElementById("root")!);
const pathname = window.location.pathname.replace(/\/$/, "");
const hashRoute = window.location.hash.replace(/^#/, "").replace(/\/$/, "");
const parentEntry = new URLSearchParams(window.location.search).get("portal") === "parent";
if (parentEntry || pathname === "/parent" || hashRoute === "/parent") {
  root.render(<React.StrictMode><ParentPortal /></React.StrictMode>);
} else {
  root.render(<React.StrictMode><AuthApp /></React.StrictMode>);
}
