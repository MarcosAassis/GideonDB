import type { QueryPage } from "@gideondb/contracts";
import { Braces, ChevronDown, CodeXml, FileSpreadsheet, FileText, Filter, TableProperties } from "lucide-react";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { RESULT_FORMATS, type ResultData, type ResultFormat } from "./exportResult";

const ROW_HEIGHT = 23;
const OVERSCAN = 6;
const formatIcons = { csv: TableProperties, xlsx: FileSpreadsheet, json: Braces, md: FileText, xml: CodeXml };
const collator = new Intl.Collator("pt-BR", { numeric: true });

type Cell = { row: number; column: number };
type Selection = "all" | { row: number } | null;
type Context = { x: number; y: number; column?: number; cell?: Cell; trigger?: HTMLElement };
type Sort = { column: number; direction: "ascending" | "descending" };
type CopyKind = "data" | "withHeaders" | "headers";
type MenuItem = { label: string; shortcut?: string; disabled?: boolean; run: () => void };
type GridProps = {
  page: QueryPage;
  onExport: (kind: ResultFormat, data: ResultData) => void;
};

function tsv(records: string[][]): string {
  return records.map((row) => row.map((value) =>
    /[\t\r\n"]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value,
  ).join("\t")).join("\r\n");
}

function cellAt(target: EventTarget): Cell | null {
  const td = target instanceof Element ? target.closest<HTMLTableCellElement>("td[data-row]") : null;
  return td ? { row: Number(td.dataset.row), column: td.cellIndex - 1 } : null;
}

function selectedTextIn(table: HTMLTableElement) {
  const selection = table.ownerDocument.getSelection();
  return selection && !selection.isCollapsed && table.contains(selection.anchorNode) ? selection : null;
}

export function ResultGrid(props: GridProps) {
  // Appended batches keep their query ID and offset; switching results resets the entire view.
  return <ResultGridView key={`${props.page.queryId}:${props.page.offset}`} {...props} />;
}

function ResultGridView({ page, onExport }: GridProps) {
  const id = useId();
  const scroller = useRef<HTMLDivElement>(null);
  const table = useRef<HTMLTableElement>(null);
  const header = useRef<HTMLTableSectionElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const filterInput = useRef<HTMLInputElement>(null);
  const chordUntil = useRef(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(240);
  const [filter, setFilter] = useState("");
  const [filterOpen, setFilterOpen] = useState(false);
  const [cursor, setCursor] = useState<Cell>({ row: 0, column: 0 });
  const [selection, setSelection] = useState<Selection>(null);
  const [sort, setSort] = useState<Sort | null>(null);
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
    if (!context || !menu.current) return;
    const node = menu.current;
    const fit = () => {
      node.style.left = `${Math.max(4, Math.min(context.x, window.innerWidth - node.offsetWidth - 4))}px`;
      node.style.top = `${Math.max(4, Math.min(context.y, window.innerHeight - node.offsetHeight - 4))}px`;
    };
    fit();
    node.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !node.contains(event.target) && !context.trigger?.contains(event.target)) setContext(null);
    };
    document.addEventListener("pointerdown", dismiss);
    window.addEventListener("resize", fit);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("resize", fit);
    };
  }, [context]);

  useLayoutEffect(() => {
    if (filterOpen) filterInput.current?.focus();
  }, [filterOpen]);

  const matches = useMemo(() => {
    if (!filter && !sort) return null;
    const term = filter.toLowerCase();
    const indices: number[] = [];
    page.rows.forEach((row, index) => {
      if (!term || row.some((cell) => cell !== null && cell.toLowerCase().includes(term))) {
        indices.push(index);
      }
    });
    if (sort) {
      indices.sort((left, right) => {
        const a = page.rows[left][sort.column];
        const b = page.rows[right][sort.column];
        if (a == null || b == null) return a == null ? (b == null ? 0 : 1) : -1;
        const order = collator.compare(a, b);
        return sort.direction === "ascending" ? order : -order;
      });
    }
    return indices;
  }, [filter, sort, page.rows]);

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
  const visibleRows = () => matches?.map((row) => page.rows[row]) ?? page.rows;

  function closeContext(restoreFocus: boolean) {
    setContext(null);
    if (restoreFocus) {
      (context?.trigger ?? table.current)?.focus({ preventScroll: true });
    }
  }

  function resetView() {
    setCursor({ row: 0, column: 0 });
    setSelection(null);
    setNotice("");
    scroller.current?.scrollTo(0, 0);
    setScrollTop(0);
  }

  function selectAll() {
    if (!total) return;
    table.current?.ownerDocument.getSelection()?.removeAllRanges();
    setSelection("all");
    setNotice(`${total.toLocaleString("pt-BR")} linhas selecionadas.`);
    table.current?.focus({ preventScroll: true });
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
      const scrollerLeft = node.getBoundingClientRect().left;
      const left = scrollerLeft + (header.current?.rows[0]?.cells[0]?.offsetWidth ?? 0);
      const right = scrollerLeft + node.clientWidth;
      if (bounds.left < left) {
        node.scrollLeft += bounds.left - left;
      } else if (bounds.right > right) {
        node.scrollLeft += Math.min(bounds.right - right, bounds.left - left);
      }
    }
    setCursor(cell);
  }

  function onGridKeyDown(event: KeyboardEvent<HTMLTableElement>) {
    if (event.altKey || event.target !== event.currentTarget) return;
    const modifier = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (modifier && !event.shiftKey && key === "a") {
      event.preventDefault();
      selectAll();
      return;
    }
    if (modifier && event.shiftKey && (key === "c" || key === "h")) {
      event.preventDefault();
      void copyToClipboard(key === "c" ? "withHeaders" : "headers");
      return;
    }
    if (event.key === "Escape" && selection) {
      setSelection(null);
      setNotice("");
      return;
    }
    if (!active) return;
    if (event.shiftKey && event.key === " ") {
      event.preventDefault();
      chooseRow(active.row);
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
    setSelection(null);
    setNotice("");
    selectedTextIn(event.currentTarget)?.removeAllRanges();
    moveTo({ row: Math.max(0, Math.min(row, total - 1)), column: Math.max(0, Math.min(column, columnCount - 1)) });
  }

  function copyPayload(kind: CopyKind, cell = active) {
    const headers = page.columns.map(({ name }) => name);
    if (kind === "headers") return { text: tsv([headers]), message: "Cabeçalhos copiados." };
    if (selection || !cell) {
      const rows = selection === "all" ? visibleRows() : selection
        ? [page.rows[sourceRow(selection.row)]] : [];
      if (!rows.length && kind === "data") return null;
      const values = rows.map((row) => headers.map((_, column) => row[column] ?? "NULL"));
      return { text: tsv(kind === "withHeaders" ? [headers, ...values] : values), message: "Seleção copiada." };
    }
    return {
      text: kind === "withHeaders" ? tsv([[headers[cell.column]], [cellText(cell)]]) : cellText(cell),
      message: kind === "withHeaders" ? "Célula e cabeçalho copiados." : "Célula copiada.",
    };
  }

  async function copyToClipboard(kind: CopyKind, cell = active) {
    const contents = copyPayload(kind, cell);
    if (!contents) return;
    try {
      await navigator.clipboard.writeText(contents.text);
      setNotice(contents.message);
    } catch {
      setNotice("Não foi possível acessar a área de transferência.");
    }
  }

  function exportVisible(kind: ResultFormat) {
    onExport(kind, { columns: page.columns, rows: visibleRows() });
  }

  function handleExportChord(event: KeyboardEvent) {
    if (event.target instanceof HTMLInputElement || event.altKey || event.shiftKey) return;
    if (event.key === "Control" || event.key === "Meta") return;
    const modifier = event.ctrlKey || event.metaKey;
    const key = event.key.toUpperCase();
    if (modifier && key === "K") {
      event.preventDefault();
      chordUntil.current = Date.now() + 1500;
      return;
    }
    const format = modifier && Date.now() <= chordUntil.current ? RESULT_FORMATS.find((item) => item.key === key) : undefined;
    chordUntil.current = 0;
    if (format) {
      event.preventDefault();
      closeContext(Boolean(context));
      exportVisible(format.kind);
    }
  }

  function applySort(next: Sort | null) {
    setSort(next);
    resetView();
    closeContext(true);
  }

  function chooseRow(row: number) {
    table.current?.ownerDocument.getSelection()?.removeAllRanges();
    setSelection({ row });
    setCursor({ row, column: 0 });
    setNotice(`Linha ${page.offset + sourceRow(row) + 1} selecionada.`);
    table.current?.focus({ preventScroll: true });
  }

  function menuItems(current: Context): (MenuItem | null)[] {
    const column = current.column;
    if (column !== undefined) return [
      { label: "Ordenar crescente", run: () => applySort({ column, direction: "ascending" }) },
      { label: "Ordenar decrescente", run: () => applySort({ column, direction: "descending" }) },
      { label: "Limpar ordenação", disabled: !sort, run: () => applySort(null) },
    ];
    const copyItem = (label: string, shortcut: string, kind: CopyKind): MenuItem => ({
      label, shortcut, disabled: kind === "data" && !total,
      run: () => { closeContext(true); void copyToClipboard(kind, current.cell); },
    });
    return [
      { label: "Selecionar tudo", shortcut: "Ctrl+A", disabled: !total, run: () => { closeContext(false); selectAll(); } },
      null,
      ...RESULT_FORMATS.map(({ kind, label, key }) => ({
        label: `Salvar como ${label}`, shortcut: `Ctrl+K Ctrl+${key}`,
        run: () => { closeContext(true); exportVisible(kind); },
      })),
      null,
      copyItem("Copiar", "Ctrl+C", "data"),
      copyItem("Copiar com cabeçalhos", "Ctrl+Shift+C", "withHeaders"),
      copyItem("Copiar cabeçalhos", "Ctrl+Shift+H", "headers"),
    ];
  }

  return (
    <div className="result-grid-panel" onKeyDown={handleExportChord}>
      {filterOpen ? (
        <div className="result-grid-tools">
          <input
            ref={filterInput}
            type="search"
            aria-label="Filtrar valores carregados"
            title="Busca texto em qualquer coluna. Valores SQL NULL não são texto."
            placeholder="Filtrar valores carregados"
            value={filter}
            onChange={(event) => {
              setFilter(event.currentTarget.value);
              resetView();
              closeContext(false);
            }}
          />
          <span aria-live="polite">
            {filter ? `${total.toLocaleString("pt-BR")} de ${page.rows.length.toLocaleString("pt-BR")} linhas carregadas` : ""}
          </span>
        </div>
      ) : null}
      <span className="result-grid-instructions" role="status">{notice}</span>
      <span className="result-grid-instructions" id={`${id}-help`}>
        Use as setas para navegar, Ctrl+A ou # para selecionar tudo, Ctrl+C para copiar e Shift+F10 para abrir o menu.
      </span>
      <div
        className="result-scroll"
        ref={scroller}
        onScroll={(event) => {
          setScrollTop(event.currentTarget.scrollTop);
          if (context) {
            closeContext(menu.current?.contains(document.activeElement) ?? false);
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
          aria-multiselectable="true"
          aria-activedescendant={active ? cellId(active) : undefined}
          onKeyDown={onGridKeyDown}
          onClick={(event) => {
            const cell = cellAt(event.target);
            if (cell && !selectedTextIn(event.currentTarget)) {
              setCursor(cell);
              setSelection(null);
              setNotice("");
              event.currentTarget.focus({ preventScroll: true });
            }
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            event.currentTarget.ownerDocument.getSelection()?.removeAllRanges();
            const cell = cellAt(event.target) ?? undefined;
            if (cell && selection !== "all" && selection?.row !== cell.row) {
              setCursor(cell);
              setSelection(null);
            }
            setContext({ cell, x: event.clientX, y: event.clientY });
          }}
          onCopy={(event) => {
            if (selectedTextIn(event.currentTarget)) return;
            const contents = copyPayload("data");
            if (!contents) return;
            event.preventDefault();
            event.clipboardData.setData("text/plain", contents.text);
            setNotice(contents.message);
          }}
        >
          <thead ref={header}>
            <tr aria-rowindex={1}>
              <th className="row-index" scope="col" style={{ width: `max(31px, calc(${String(page.offset + page.rows.length).length}ch + 16px))` }}>
                <button
                  type="button"
                  title="Selecionar tudo (Ctrl+A)"
                  aria-label="Selecionar tudo"
                  aria-pressed={selection === "all"}
                  disabled={!total}
                  onClick={selectAll}
                >#</button>
              </th>
              {page.columns.map((column, index) => (
                <th key={index} scope="col" aria-sort={sort?.column === index ? sort.direction : undefined}>
                  <button
                    className="result-column"
                    type="button"
                    aria-label={`Opções da coluna ${column.name}`}
                    title={`${column.name} · ${column.dataType}`}
                    aria-haspopup="menu"
                    aria-expanded={context?.column === index}
                    onClick={(event) => {
                      if (context?.column === index) {
                        closeContext(true);
                        return;
                      }
                      const trigger = event.currentTarget;
                      const bounds = trigger.getBoundingClientRect();
                      setContext({ column: index, trigger, x: bounds.left, y: bounds.bottom });
                    }}
                  >
                    <span>{column.name}</span>
                    <ChevronDown size={12} aria-hidden="true" />
                  </button>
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
              const selected = selection === "all" || selection?.row === row;
              return (
                <tr key={rowNumber} aria-rowindex={row + 2} aria-selected={selected} style={{ height: ROW_HEIGHT }}>
                  <th className="row-index" scope="row" onClick={() => {
                    if (table.current && selectedTextIn(table.current)) return;
                    chooseRow(row);
                  }}>{rowNumber}</th>
                  {page.columns.map((_, column) => {
                    const value = page.rows[source][column];
                    return (
                      <td
                        key={column}
                        role="gridcell"
                        id={cellId({ row, column })}
                        data-row={row}
                        data-active={active?.row === row && active.column === column ? "" : undefined}
                        data-context={context?.cell?.row === row && context.cell.column === column ? "" : undefined}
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
      <div className="result-grid-rail" role="group" aria-label="Ferramentas da grade">
        {RESULT_FORMATS.map(({ kind, label, key }) => {
          const Icon = formatIcons[kind];
          return (
            <button key={kind} type="button" aria-label={`Salvar como ${label}`} title={`Salvar como ${label} (Ctrl+K Ctrl+${key})`} onClick={() => exportVisible(kind)}>
              <Icon size={15} aria-hidden="true" />
            </button>
          );
        })}
        <button type="button" title="Filtrar valores" aria-label="Filtrar valores" aria-pressed={filterOpen} onClick={() => {
          if (filterOpen && filter) {
            setFilter("");
            resetView();
          }
          setFilterOpen(!filterOpen);
        }}><Filter size={15} aria-hidden="true" /></button>
      </div>
      {context ? createPortal(
        <div
          ref={menu}
          role="menu"
          aria-label={context.column === undefined ? "Ações do resultado" : "Ordenação da coluna"}
          className="result-grid-context"
          onBlur={(event) => {
            if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== context.trigger) closeContext(false);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              closeContext(true);
            } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
              event.preventDefault();
              const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
              const index = items.indexOf(document.activeElement as HTMLButtonElement);
              const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
                : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
              items[next]?.focus();
            }
          }}
        >
          {menuItems(context).map((item, index) => item ? (
            <button key={item.label} type="button" role="menuitem" disabled={item.disabled} onClick={item.run}>
              <span>{item.label}</span>{item.shortcut ? <kbd>{item.shortcut}</kbd> : null}
            </button>
          ) : <div key={index} role="separator" />)}
        </div>,
        document.body,
      ) : null}
    </div>
  );
}
