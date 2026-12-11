import { PanelBottom, PanelLeft, Search } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, MouseEvent as ReactMouseEvent } from "react";
import markUrl from "../assets/mark.png";
import type { MenuAction, MenuId, MenuSections } from "./menuCommands";
import { startWindowDrag, toggleWindowMaximize, WindowControls } from "./WindowControls";

const MENUS = [
  { id: "file", label: "Arquivo" },
  { id: "edit", label: "Editar" },
  { id: "view", label: "Ver" },
  { id: "help", label: "Ajuda" },
] as const;

const normalize = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export function TopMenu({
  sections, extra = [], paletteOpen, onPalette, connectionsOpen, onConnections, resultsOpen, onResults,
}: {
  sections: MenuSections;
  extra?: { action: MenuAction; label: string }[];
  paletteOpen: boolean;
  onPalette: (open: boolean) => void;
  connectionsOpen: boolean;
  onConnections: () => void;
  resultsOpen?: boolean;
  onResults: () => void;
}) {
  const [menu, setMenu] = useState<MenuId | null>(null);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const id = useId();
  const header = useRef<HTMLElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const labels = useRef<Partial<Record<MenuId, HTMLButtonElement>>>({});
  const words = normalize(query.trim()).split(/\s+/);
  const matches = paletteOpen ? [
    ...MENUS.flatMap(({ id: key, label }) => sections[key].flatMap((action) =>
      action && action.id !== "palette" && words.every((word) => normalize(`${action.label} ${label} ${action.shortcut ?? ""}`).includes(word))
        ? [{ action, label }] : [],
    )),
    ...extra.flatMap(({ action, label }) =>
      words.every((word) => normalize(`${action.label} ${label} ${action.shortcut ?? ""}`).includes(word))
        ? [{ action, label }] : []),
  ] : [];
  const selected = Math.min(cursor, matches.length - 1);
  const optionId = (index: number) => `${id}-option-${index}`;

  useLayoutEffect(() => {
    if (paletteOpen) {
      input.current?.focus();
    } else if (menu) {
      const first = popup.current?.querySelector<HTMLButtonElement>("button:not(:disabled)");
      (first ?? labels.current[menu])?.focus();
    }
  }, [menu, paletteOpen]);

  useLayoutEffect(() => {
    if (!paletteOpen) {
      setQuery("");
      setCursor(0);
    }
  }, [paletteOpen]);

  useLayoutEffect(() => {
    if (paletteOpen && selected >= 0) document.getElementById(optionId(selected))?.scrollIntoView({ block: "nearest" });
  }, [selected, paletteOpen, id]);

  useLayoutEffect(() => {
    if (!menu && !paletteOpen) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !header.current?.contains(event.target)) {
        setMenu(null);
        onPalette(false);
      }
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [menu, paletteOpen, onPalette]);

  function choose(action: MenuAction, origin: MenuId | "palette") {
    if (action.disabled) return;
    setMenu(null);
    onPalette(false);
    (origin === "palette" ? search.current : labels.current[origin])?.focus();
    action.run();
  }

  function onDragRegion(event: ReactMouseEvent<HTMLElement>) {
    if (event.button !== 0) return;
    const target = event.target;
    if (!(target instanceof Element) || target.closest("button, input, a, [role='menu']")) return;
    if (event.detail >= 2) {
      toggleWindowMaximize();
      return;
    }
    const startX = event.screenX;
    const startY = event.screenY;
    const onMove = (move: MouseEvent) => {
      if (Math.abs(move.screenX - startX) < 4 && Math.abs(move.screenY - startY) < 4) return;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      startWindowDrag();
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }

  function onMenuKeys(event: KeyboardEvent, key: MenuId) {
    if (event.key === "Escape" || (event.key === "Tab" && menu)) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
      }
      setMenu(null);
      labels.current[key]?.focus();
    } else if (["ArrowLeft", "ArrowRight"].includes(event.key)) {
      event.preventDefault();
      const index = MENUS.findIndex((entry) => entry.id === key);
      const next = MENUS[(index + (event.key === "ArrowRight" ? 1 : -1) + MENUS.length) % MENUS.length].id;
      if (menu) setMenu(next);
      else labels.current[next]?.focus();
    } else if (["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      if (!menu) {
        setMenu(key);
        return;
      }
      const buttons = [...(popup.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
      if (!buttons.length) return;
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
        : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    }
  }

  return (
    <header className="top-menu" ref={header} onMouseDown={onDragRegion}>
      <div className="top-brand" title="GideonDB">
        <img className="top-mark" src={markUrl} width={16} height={16} alt="" draggable={false} />
      </div>
      <nav className="top-menu-items" aria-label="Menu do aplicativo">
        {MENUS.map(({ id: key, label }) => (
          <div className="top-menu-section" key={key} onKeyDown={(event) => onMenuKeys(event, key)}>
            <button
              type="button" ref={(node) => { if (node) labels.current[key] = node; }}
              aria-haspopup="menu" aria-expanded={menu === key && !paletteOpen}
              onPointerEnter={() => { if (menu && !paletteOpen) setMenu(key); }}
              onClick={() => { onPalette(false); setMenu(menu === key && !paletteOpen ? null : key); }}
            >{label}</button>
            {menu === key && !paletteOpen ? (
              <div className="top-menu-popup" role="menu" aria-label={label} ref={popup}>
                {sections[key].map((action, index) => action ? (
                  <button type="button" role="menuitem" tabIndex={-1} key={action.id} disabled={action.disabled} onClick={() => choose(action, key)}>
                    <span>{action.label}</span>{action.shortcut ? <kbd>{action.shortcut}</kbd> : null}
                  </button>
                ) : <div key={index} role="separator" />)}
              </div>
            ) : null}
          </div>
        ))}
      </nav>
      <div className="top-search">
        <button type="button" className="top-search-trigger" aria-expanded={paletteOpen} aria-keyshortcuts="Control+Shift+P"
          title="Pesquisar comandos (Ctrl+Shift+P)" ref={search} onClick={() => { setMenu(null); onPalette(!paletteOpen); }}>
          <Search size={13} aria-hidden="true" />
          <span>GideonDB</span>
        </button>
        {paletteOpen ? (
          <div className="top-palette">
            <input ref={input} role="combobox" aria-label="Pesquisar comandos" aria-autocomplete="list" aria-expanded="true"
              aria-controls={`${id}-matches`} aria-activedescendant={selected >= 0 ? optionId(selected) : undefined}
              placeholder="Digite o nome de um comando..."
              value={query} onChange={(event) => { setQuery(event.target.value); setCursor(0); }}
              onKeyDown={(event) => {
                if (event.key === "Escape" || event.key === "Tab") {
                  if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); }
                  setMenu(null);
                  onPalette(false);
                  search.current?.focus();
                } else if (event.key === "Enter" && selected >= 0) {
                  event.preventDefault();
                  choose(matches[selected].action, "palette");
                } else if (matches.length && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
                  event.preventDefault();
                  setCursor((selected + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length);
                }
              }} />
            <div className="top-palette-matches" role="listbox" aria-label="Comandos encontrados" id={`${id}-matches`}>
              {matches.map(({ action, label }, index) => (
                <button key={action.id} id={optionId(index)} type="button" tabIndex={-1} role="option" aria-selected={index === selected}
                  disabled={action.disabled} onClick={() => choose(action, "palette")}>
                  <span>{action.label} <small>{label}</small></span>{action.shortcut ? <kbd>{action.shortcut}</kbd> : null}
                </button>
              ))}
            </div>
            {!matches.length ? <p role="status">Nenhum comando disponível encontrado.</p> : null}
          </div>
        ) : null}
      </div>
      <div className="top-layout" role="group" aria-label="Painéis">
        <button type="button" aria-label="Painel de conexões" aria-pressed={connectionsOpen} title="Alternar painel de conexões (Ctrl+B)"
          onClick={() => { setMenu(null); onPalette(false); onConnections(); }}><PanelLeft size={15} aria-hidden="true" /></button>
        <button type="button" aria-label="Painel de resultados" aria-pressed={resultsOpen ?? false} title="Alternar resultados (Ctrl+R)"
          disabled={resultsOpen === undefined}
          onClick={() => { setMenu(null); onPalette(false); onResults(); }}><PanelBottom size={15} aria-hidden="true" /></button>
        <WindowControls />
      </div>
    </header>
  );
}
