import { forwardRef, useEffect, useId, useImperativeHandle, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, SelectHTMLAttributes } from "react";
import { createPortal } from "react-dom";
import { Check, Search, X } from "lucide-react";
import "./select-picker.css";

/*
 * Drop-in replacement for <select>.
 *
 * The real <select> stays in the page, so every existing style, form field, `required` check, `name`,
 * `value`/`defaultValue` and onChange handler keeps working unchanged. Only the thing that opens changes:
 * instead of the browser's own dialog (the dark system list on Android), a readable list with a search
 * box opens. Choosing an item sets the real select and fires its normal `change` event.
 */

type Item = { value: string; label: string; disabled: boolean; group: string; selected: boolean };

function readItems(select: HTMLSelectElement): Item[] {
  const items: Item[] = [];
  for (const option of Array.from(select.options)) {
    // A disabled empty option is only a "Select …" prompt, not a choice.
    if (option.disabled && option.value === "") continue;
    const group = option.parentElement instanceof HTMLOptGroupElement ? option.parentElement.label : "";
    items.push({ value: option.value, label: option.textContent?.trim() || option.value || "None", disabled: option.disabled, group, selected: option.selected });
  }
  return items;
}

function pickerTitle(select: HTMLSelectElement): string {
  const aria = select.getAttribute("aria-label");
  if (aria) return aria;
  const label = select.closest("label") ?? select.labels?.[0];
  if (label) {
    const copy = label.cloneNode(true) as HTMLElement;
    copy.querySelectorAll("select, option, input, textarea, button").forEach((node) => node.remove());
    const text = copy.textContent?.replace(/\*/g, "").replace(/\s+/g, " ").trim();
    if (text) return text.slice(0, 60);
  }
  return "Choose an option";
}

const normalise = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

function setNativeValue(select: HTMLSelectElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
  if (setter) setter.call(select, value); else select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

function Picker({ select, onClose }: { select: HTMLSelectElement; onClose: () => void }) {
  const items = useMemo(() => readItems(select), [select]);
  const title = useMemo(() => pickerTitle(select), [select]);
  const [query, setQuery] = useState("");
  const shown = useMemo(() => {
    const needle = normalise(query.trim());
    return needle ? items.filter((item) => normalise(item.label).includes(needle)) : items;
  }, [items, query]);
  const [active, setActive] = useState(() => Math.max(0, items.findIndex((item) => item.selected)));
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const id = useId();

  // Keep the active row valid as the search narrows the list.
  useEffect(() => {
    const selected = shown.findIndex((item) => item.selected && !item.disabled);
    const first = shown.findIndex((item) => !item.disabled);
    setActive(query ? first : selected >= 0 ? selected : first);
  }, [shown, query]);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    // On touch screens the on-screen keyboard would cover the list, so only focus the search box where there is a physical keyboard.
    if (!window.matchMedia("(pointer: coarse)").matches) inputRef.current?.focus(); else dialogRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      select.focus({ preventScroll: true });
    };
  }, [select]);

  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active, shown]);

  function choose(item: Item | undefined) {
    if (!item || item.disabled) return;
    onClose();
    if (item.value !== select.value) setNativeValue(select, item.value);
  }
  function move(step: 1 | -1) {
    if (!shown.length) return;
    let next = active;
    for (let guard = 0; guard < shown.length; guard += 1) {
      next = (next + step + shown.length) % shown.length;
      if (!shown[next]?.disabled) { setActive(next); return; }
    }
  }
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    event.stopPropagation();
    if (event.key === "Escape") { event.preventDefault(); onClose(); return; }
    if (event.key === "ArrowDown") { event.preventDefault(); move(1); return; }
    if (event.key === "ArrowUp") { event.preventDefault(); move(-1); return; }
    if (event.key === "Enter") { event.preventDefault(); choose(shown[active]); return; }
    if (event.key === "Tab") {
      const focusable = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>("button, input")  ?? []).filter((node) => !node.hasAttribute("disabled"));
      if (!focusable.length) return;
      const first = focusable[0]!; const last = focusable[focusable.length - 1]!;
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  }
  // Events from this list must not reach parent dialogs or handlers in the React tree.
  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();

  return createPortal(
    <div className="sp-layer" onMouseDown={(event) => { stop(event); if (event.target === event.currentTarget) onClose(); }} onClick={stop} onTouchStart={stop} onKeyUp={stop}>
      <div className="sp-dialog" role="dialog" aria-modal="true" aria-label={title} ref={dialogRef} tabIndex={-1} onKeyDown={onKeyDown}>
        <header className="sp-header"><h2>{title}</h2><button type="button" className="sp-close" aria-label="Close" onClick={onClose}><X size={18} aria-hidden="true" /></button></header>
        <div className="sp-search">
          <Search size={16} aria-hidden="true" />
          <input ref={inputRef} type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search…" aria-label={`Search ${title}`}
            role="combobox" aria-expanded="true" aria-controls={`${id}-list`} aria-autocomplete="list" aria-activedescendant={shown[active] ? `${id}-${active}` : undefined}
            autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} enterKeyHint="done" />
        </div>
        <ul className="sp-list" role="listbox" id={`${id}-list`} aria-label={title} ref={listRef}>
          {shown.length === 0 && <li className="sp-empty" role="presentation">No matches for “{query.trim()}”</li>}
          {shown.map((item, index) => <li key={`${item.group}|${item.value}|${index}`} role="presentation">
            {item.group && item.group !== shown[index - 1]?.group && <div className="sp-group">{item.group}</div>}
            <div id={`${id}-${index}`} role="option" aria-selected={item.selected} aria-disabled={item.disabled || undefined} data-active={index === active}
              className={`sp-option${item.selected ? " is-selected" : ""}${item.disabled ? " is-disabled" : ""}`}
              onMouseDown={(event) => event.preventDefault()} onMouseMove={() => !item.disabled && setActive(index)} onClick={() => choose(item)}>
              <span>{item.label}</span>{item.selected && <Check size={18} aria-hidden="true" />}
            </div>
          </li>)}
        </ul>
      </div>
    </div>, document.body);
}

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select(props, forwardedRef) {
  const { onMouseDown, onClick, onKeyDown, ...rest } = props;
  const ref = useRef<HTMLSelectElement>(null);
  useImperativeHandle(forwardedRef, () => ref.current as HTMLSelectElement);
  const [open, setOpen] = useState(false);
  const openPicker = () => { if (ref.current && !ref.current.disabled) setOpen(true); };
  return <>
    <select {...rest} ref={ref}
      onMouseDown={(event) => { onMouseDown?.(event); if (!event.defaultPrevented) { event.preventDefault(); ref.current?.focus(); } }}
      onClick={(event) => { onClick?.(event); if (!event.defaultPrevented) { event.preventDefault(); openPicker(); } }}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (event.defaultPrevented) return;
        if (event.key === "Enter" || event.key === " " || (event.altKey && event.key === "ArrowDown")) { event.preventDefault(); openPicker(); }
      }} />
    {open && ref.current && <Picker select={ref.current} onClose={() => setOpen(false)} />}
  </>;
});
