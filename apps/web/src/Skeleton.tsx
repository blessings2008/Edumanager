import type { CSSProperties } from "react";
import "./skeleton.css";

function Block({ className = "", style }: { className?: string; style?: CSSProperties }) {
  return <span className={`skeleton-block ${className}`} style={style} aria-hidden="true" />;
}

export function WorkspaceSkeleton() {
  return (
    <main className="skeleton-page" role="status" aria-label="Loading your EduManager workspace" aria-busy="true">
      <div className="skeleton-sidebar"><Block style={{ width: 150, height: 34 }} /><Block style={{ width: "100%", height: 44 }} />{Array.from({ length: 8 }, (_, i) => <Block key={i} style={{ width: "92%", height: 38 }} />)}</div>
      <section className="skeleton-main">
        <div className="skeleton-topbar"><Block style={{ width: 180, height: 14 }} /><Block style={{ width: 110, height: 32 }} /></div>
        <div className="skeleton-content"><Block style={{ width: 210, height: 12 }} /><Block style={{ width: 300, maxWidth: "70%", height: 32 }} /><Block style={{ width: 390, maxWidth: "90%", height: 14 }} />
          <div className="skeleton-stats">{Array.from({ length: 4 }, (_, i) => <div className="skeleton-card" key={i}><Block style={{ width: "48%", height: 12 }} /><Block style={{ width: "62%", height: 30 }} /><Block style={{ width: "75%", height: 10 }} /></div>)}</div>
          <div className="skeleton-panels"><div className="skeleton-card"><Block style={{ width: "35%", height: 16 }} /><Block style={{ width: "100%", height: 190 }} /></div><div className="skeleton-card"><Block style={{ width: "42%", height: 16 }} />{Array.from({ length: 5 }, (_, i) => <Block key={i} style={{ width: "100%", height: 25 }} />)}</div></div>
        </div>
      </section>
      <span className="skeleton-sr">Preparing your secure workspace…</span>
    </main>
  );
}

export function PortalSkeleton() {
  return (
    <main className="portal-skeleton" role="status" aria-label="Loading parent portal" aria-busy="true">
      <div className="portal-skeleton-head"><Block style={{ width: 170, height: 26 }} /><Block style={{ width: 110, height: 12 }} /></div>
      <div className="portal-skeleton-card"><Block style={{ width: 130, height: 12 }} /><Block style={{ width: 230, height: 28 }} /><Block style={{ width: "100%", height: 12 }} /><div className="portal-skeleton-grid">{Array.from({ length: 3 }, (_, i) => <Block key={i} style={{ width: "100%", height: 82 }} />)}</div><Block style={{ width: "100%", height: 180 }} /></div>
      <span className="skeleton-sr">Checking your secure parent session…</span>
    </main>
  );
}

export function WorkspaceContentSkeleton() {
  return (
    <section className="workspace-content-skeleton" role="status" aria-label="Loading school records" aria-busy="true">
      <div className="content-skeleton-heading"><Block style={{ width: 120, height: 10 }} /><Block style={{ width: 260, height: 28 }} /><Block style={{ width: 360, maxWidth: "85%", height: 12 }} /></div>
      <div className="content-skeleton-metrics">{Array.from({ length: 4 }, (_, i) => <div className="skeleton-card" key={i}><Block style={{ width: "55%", height: 11 }} /><Block style={{ width: "68%", height: 26 }} /><Block style={{ width: "82%", height: 9 }} /></div>)}</div>
      <div className="skeleton-card content-skeleton-table"><div className="content-skeleton-table-head"><Block style={{ width: 170, height: 16 }} /><Block style={{ width: 100, height: 30 }} /></div>{Array.from({ length: 7 }, (_, i) => <div className="content-skeleton-row" key={i}><Block style={{ width: "22%", height: 13 }} /><Block style={{ width: "34%", height: 13 }} /><Block style={{ width: "18%", height: 13 }} /><Block style={{ width: "12%", height: 13 }} /></div>)}</div>
      <span className="skeleton-sr">Loading school records…</span>
    </section>
  );
}
