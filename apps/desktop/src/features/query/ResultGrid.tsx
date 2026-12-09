import type { QueryPage } from "@gideondb/contracts";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";

const ROW_HEIGHT = 28;
const OVERSCAN = 6;

type Cell = { row: number; column: number };
type Context = { cell: Cell; x: number; y: number };

function cellAt(target: EventTarget): Cell | null {
  const td = target instanceof Element ? target.closest<HTMLTableCellElement>("td[data-row]") : null;
  return td ? { row: Number(td.dataset.row), column: td.cellIndex - 1 } : null;
}

function selectedTextIn(table: HTMLTableElement) {
  const selection = table.ownerDocument.getSelection();
  return selection && !selection.isCollapsed && table.contains(selection.anchorNode) ? selection : null;
}

export function ResultGrid({ page }: { page: QueryPage }) {
  // Appended batches keep their query ID and offset; switching results resets the entire view.
  return <ResultGridView key={`${page.queryId}:${page.offset}`} page={page} />;
}

function ResultGridView({ page }: { page: QueryPage }) {
  const id = useId();
  const scroller = useRef<HTMLDivElement>(null);
  const table = useRef<HTMLTableElement>(null);
  const header = useRef<HTMLTableSectionElement>(null);
  const contextButton = useRef<HTMLButtonElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(240);
  const [filter, setFilter] = useState("");
  const [cursor, setCursor] = useState<Cell>({ row: 0, column: 0 });
  const [context, setContext] = useState<Context | null>(null);
  const [notice, setNotice] = useState("");

  useLayoutEffect(() => {
    const node = scroller.current;
    const head = header.current;
    if (!node || !head) {
      return;
    }
    const measure = () => setHeight(Math.max(ROW_HEIGHT, node.clientHeight - head.offsetHeight));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    observer.observe(head);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (context) {
      contextButton.current?.focus({ preventScroll: true });
    }
  }, [context]);

  const matches = useMemo(() => {
    if (!filter) {
      return null;
    }
    const term = filter.toLowerCase();
    const indices: number[] = [];
    page.rows.forEach((row, index) => {
      if (row.some((cell) => cell !== null && cell.toLowerCase().includes(term))) {
        indices.push(index);
      }
    });
    return indices;
  }, [filter, page.rows]);

  const total = matches?.length ?? page.rows.length;
  const first = Math.max(0, Math.min(total - 1, Math.floor(scrollTop / ROW_HEIGHT)));
  const last = Math.min(total, Math.ceil((scrollTop + height) / ROW_HEIGHT));
  const start = Math.max(0, first - OVERSCAN);
  const end = Math.min(total, last + OVERSCAN);
  const columnCount = page.columns.length;
  const active = total > 0 && columnCount > 0
    ? { row: cursor.row >= first && cursor.row < last ? cursor.row : first, column: Math.min(cursor.column, columnCount - 1) }
    : null;
  const sourceRow = (row: number) => matches?.[row] ?? row;
  const cellId = ({ row, column }: Cell) => `${id}-${row}-${column}`;
  const cellText = ({ row, column }: Cell) => page.rows[sourceRow(row)][column] ?? "NULL";

  function closeContext(restoreFocus: boolean) {
    setContext(null);
    if (restoreFocus) {
      table.current?.focus({ preventScroll: true });
    }
  }

  function moveTo(cell: Cell) {
    const node = scroller.current;
    if (!node) {
      return;
    }
    const top = cell.row * ROW_HEIGHT;
    const bottom = top + ROW_HEIGHT;
    if (top < node.scrollTop || bottom > node.scrollTop + height) {
      node.scrollTop = top < node.scrollTop ? top : bottom - height;
      setScrollTop(node.scrollTop);
    }
    const bounds = header.current?.rows[0]?.cells[cell.column + 1]?.getBoundingClientRect();
    if (bounds) {
      const left = node.getBoundingClientRect().left;
      const right = left + node.clientWidth;
      if (bounds.left < left) {
        node.scrollLeft += bounds.left - left;
      } else if (bounds.right > right) {
        node.scrollLeft += Math.min(bounds.right - right, bounds.left - left);
      }
    }
    setCursor(cell);
  }

  function onGridKeyDown(event: KeyboardEvent<HTMLTableElement>) {
    if (!active || event.altKey) {
      return;
    }
    let { row, column } = active;
    switch (event.key) {
      case "ArrowUp": row -= 1; break;
      case "ArrowDown": row += 1; break;
      case "ArrowLeft": column -= 1; break;
      case "ArrowRight": column += 1; break;
      case "Home": column = 0; if (event.ctrlKey || event.metaKey) row = 0; break;
      case "End": column = columnCount - 1; if (event.ctrlKey || event.metaKey) row = total - 1; break;
      case "ContextMenu":
      case "F10": {
        if (event.key === "F10" && !event.shiftKey) {
          return;
        }
        event.preventDefault();
        const bounds = event.currentTarget.ownerDocument.getElementById(cellId(active))?.getBoundingClientRect();
        if (bounds) {
          setCursor(active);
          setContext({ cell: active, x: bounds.left, y: bounds.bottom });
        }
        return;
      }
      default: return;
    }
    event.preventDefault();
    selectedTextIn(event.currentTarget)?.removeAllRanges();
    moveTo({ row: Math.max(0, Math.min(row, total - 1)), column: Math.max(0, Math.min(column, columnCount - 1)) });
  }

  async function copyFromContext(cell: Cell) {
    const text = cellText(cell);
    closeContext(true);
    setNotice("");
    try {
      await navigator.clipboard.writeText(text);
      setNotice("Célula copiada.");
    } catch {
      setNotice("Não foi possível copiar. Use Ctrl+C ou ⌘C na célula.");
    }
  }

  return (
    <div className="result-grid-panel">
      <div className="result-grid-tools">
        <input
          type="search"
          aria-label="Filtrar valores carregados"
          title="Busca texto em qualquer coluna. Valores SQL NULL não são texto."
          placeholder="Filtrar valores carregados"
          value={filter}
          onChange={(event) => {
            setFilter(event.currentTarget.value);
            setCursor({ row: 0, column: 0 });
            setNotice("");
            closeContext(false);
            scroller.current?.scrollTo(0, 0);
            setScrollTop(0);
          }}
        />
        <span aria-live="polite">
          {filter ? `${total.toLocaleString("pt-BR")} de ${page.rows.length.toLocaleString("pt-BR")} linhas carregadas` : ""}
        </span>
        <span role="status">{notice}</span>
      </div>
      <span className="result-grid-instructions" id={`${id}-help`}>
        Use as setas para navegar, Ctrl+C ou ⌘C para copiar e Shift+F10 para abrir a ação da célula.
      </span>
      <div
        className="result-scroll"
        ref={scroller}
        onScroll={(event) => {
          setScrollTop(event.currentTarget.scrollTop);
          if (context) {
            closeContext(contextButton.current === document.activeElement);
          }
        }}
      >
        <table
          ref={table}
          className="result-grid"
          role="grid"
          tabIndex={0}
          aria-label="Resultado da consulta"
          aria-describedby={`${id}-help`}
          aria-rowcount={total + 1}
          aria-activedescendant={active ? cellId(active) : undefined}
          onKeyDown={onGridKeyDown}
          onClick={(event) => {
            const cell = cellAt(event.target);
            if (cell && !selectedTextIn(event.currentTarget)) {
              setCursor(cell);
              event.currentTarget.focus({ preventScroll: true });
            }
          }}
          onContextMenu={(event) => {
            const cell = cellAt(event.target);
            if (cell) {
              event.preventDefault();
              setCursor(cell);
              setContext({ cell, x: event.clientX, y: event.clientY });
            }
          }}
          onCopy={(event) => {
            if (!active || selectedTextIn(event.currentTarget)) {
              return;
            }
            event.preventDefault();
            event.clipboardData.setData("text/plain", cellText(active));
            setNotice("Célula copiada.");
          }}
        >
          <thead ref={header}>
            <tr aria-rowindex={1}>
              <th className="row-index" scope="col">#</th>
              {page.columns.map((column, index) => (
                <th key={index} scope="col">
                  <span>{column.name}</span>
                  <small>{column.dataType}</small>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {start > 0 ? (
              <tr aria-hidden="true">
                <td style={{ height: start * ROW_HEIGHT, padding: 0, border: 0 }} colSpan={columnCount + 1} />
              </tr>
            ) : null}
            {Array.from({ length: end - start }, (_, index) => {
              const row = start + index;
              const source = sourceRow(row);
              const rowNumber = page.offset + source + 1;
              return (
                <tr key={rowNumber} aria-rowindex={row + 2} style={{ height: ROW_HEIGHT }}>
                  <th className="row-index" scope="row">{rowNumber}</th>
                  {page.columns.map((_, column) => {
                    const value = page.rows[source][column];
                    return (
                      <td
                        key={column}
                        role="gridcell"
                        id={cellId({ row, column })}
                        data-row={row}
                        data-active={active?.row === row && active.column === column ? "" : undefined}
                        data-context={context?.cell.row === row && context.cell.column === column ? "" : undefined}
                        title={value ?? ""}
                      >
                        {value == null ? <span className="cell-null">NULL</span> : value}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
            {end < total ? (
              <tr aria-hidden="true">
                <td style={{ height: (total - end) * ROW_HEIGHT, padding: 0, border: 0 }} colSpan={columnCount + 1} />
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      {context ? (
        <button
          ref={contextButton}
          type="button"
          className="result-grid-context"
          style={{ left: `clamp(0px, ${context.x}px, 100vw - 140px)`, top: `clamp(0px, ${context.y}px, 100vh - 34px)` }}
          onBlur={() => closeContext(false)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              closeContext(true);
            }
          }}
          onClick={() => void copyFromContext(context.cell)}
        >
          Copiar célula
        </button>
      ) : null}
    </div>
  );
}
