import "./tokens.css";
import React, { lazy, Suspense } from "react";
import ReactDOM from "react-dom/client";
const AuthApp = lazy(() => import("./AuthApp"));
const ParentPortal = lazy(() => import("./ParentPortal"));

const root = ReactDOM.createRoot(document.getElementById("root")!);
const pathname = window.location.pathname.replace(/\/$/, "");
const hashRoute = window.location.hash.replace(/^#/, "").replace(/\/$/, "");
const parentEntry = new URLSearchParams(window.location.search).get("portal") === "parent";
if (parentEntry || pathname === "/parent" || hashRoute === "/parent") {
  root.render(<React.StrictMode><Suspense fallback={<div role="status">Loading EduManager…</div>}><ParentPortal /></Suspense></React.StrictMode>);
} else {
  root.render(<React.StrictMode><Suspense fallback={<div role="status">Loading EduManager…</div>}><AuthApp /></Suspense></React.StrictMode>);
}
