import type { QueryPage } from "@gideondb/contracts";
import {
  ArrowDownAZ, ArrowUpAZ, Braces, ChevronDown, CodeXml, FileSpreadsheet, FileText, Plus, SquareArrowOutUpRight, TableProperties,
} from "lucide-react";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { RESULT_FORMATS, type ResultData, type ResultFormat } from "./exportResult";

const ROW_HEIGHT = 23;
const OVERSCAN = 6;
const FILTER_SOURCE_ROWS = 50_000;
const NULL_KEY = "\0";
const formatIcons = { csv: TableProperties, xlsx: FileSpreadsheet, json: Braces, md: FileText, xml: CodeXml };
const collator = new Intl.Collator("pt-BR", { numeric: true });

type Cell = { row: number; column: number };
type Block = { kind: "block"; anchor: Cell; focus: Cell };
type Selection = "all" | { kind: "row"; row: number } | Block | null;
type Context = { x: number; y: number; column?: number; cell?: Cell; trigger?: HTMLElement };
type Sort = { column: number; direction: "ascending" | "descending" };
type CopyKind = "data" | "withHeaders" | "headers";
type MenuItem = { label: string; shortcut?: string; disabled?: boolean; run: () => void };
type DistinctValue = { key: string; label: string };
type FilterDraft = {
  column: number;
  search: string;
  selected: Set<string>;
  values: DistinctValue[];
  truncated: boolean;
};
type GridProps = {
  page: QueryPage;
  onExport: (kind: ResultFormat, data: ResultData) => void;
  maximized?: boolean;
  onToggleMaximize?: () => void;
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

function blockOf(value: Selection): Block | null {
  if (value === null || value === "all" || value.kind !== "block") return null;
  return value;
}

function rowOf(value: Selection): number | null {
  if (value === null || value === "all" || value.kind !== "row") return null;
  return value.row;
}

function blockBounds(block: Block) {
  return {
    rowStart: Math.min(block.anchor.row, block.focus.row),
    rowEnd: Math.max(block.anchor.row, block.focus.row),
    columnStart: Math.min(block.anchor.column, block.focus.column),
    columnEnd: Math.max(block.anchor.column, block.focus.column),
  };
}

function cellKey(value: string | null) {
  return value == null ? NULL_KEY : value;
}

function numericValue(value: string | null): number | null {
  if (value == null) return null;
  const text = value.trim();
  if (/^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) {
    const number = Number(text);
    return Number.isFinite(number) ? number : null;
  }
  if (/^-?\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(text) || /^-?\d+,\d+$/.test(text)) {
    const number = Number(text.replaceAll(".", "").replace(",", "."));
    return Number.isFinite(number) ? number : null;
  }
  return null;
}

function selectionSummary(rowCount: number, values: (string | null)[]): string {
  const rows = `${rowCount.toLocaleString("pt-BR")} ${rowCount === 1 ? "linha" : "linhas"}`;
  let sum = 0;
  let numeric = 0;
  for (const value of values) {
    const number = numericValue(value);
    if (number === null) continue;
    sum += number;
    numeric += 1;
  }
  if (!numeric) return rows;
  const format = (number: number) => number.toLocaleString("pt-BR", { maximumFractionDigits: 6 });
  return `${rows} · Soma ${format(sum)} · Média ${format(sum / numeric)}`;
}

function collectDistinct(rows: (string | null)[][], column: number, maxRows = FILTER_SOURCE_ROWS) {
  const seen = new Set<string>();
  const values: DistinctValue[] = [];
  const limit = Math.min(rows.length, maxRows);
  for (let index = 0; index < limit; index += 1) {
    const raw = rows[index][column];
    const key = cellKey(raw);
    if (seen.has(key)) continue;
    seen.add(key);
    values.push({ key, label: raw == null ? "(NULL)" : raw });
  }
  values.sort((left, right) => {
    if (left.key === NULL_KEY) return 1;
    if (right.key === NULL_KEY) return -1;
    return collator.compare(left.label, right.label);
  });
  return { values, truncated: rows.length > limit };
}

export function ResultGrid(props: GridProps) {
  // Appended batches keep their query ID and offset; switching results resets the entire view.
  return <ResultGridView key={`${props.page.queryId}:${props.page.offset}`} {...props} />;
}

function ResultGridView({ page, onExport, maximized = false, onToggleMaximize }: GridProps) {
  const id = useId();
  const scroller = useRef<HTMLDivElement>(null);
  const table = useRef<HTMLTableElement>(null);
  const header = useRef<HTMLTableSectionElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const filterSearch = useRef<HTMLInputElement>(null);
  const chordUntil = useRef(0);
  const dragAnchor = useRef<Cell | null>(null);
  const dragMoved = useRef(false);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(240);
  const [cursor, setCursor] = useState<Cell>({ row: 0, column: 0 });
  const [selection, setSelection] = useState<Selection>(null);
  const [sort, setSort] = useState<Sort | null>(null);
  const [columnFilters, setColumnFilters] = useState<Map<number, Set<string>>>(() => new Map());
  const [draft, setDraft] = useState<FilterDraft | null>(null);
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
    if (context.column === undefined) {
      node.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
    } else {
      filterSearch.current?.focus({ preventScroll: true });
    }
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !node.contains(event.target) && !context.trigger?.contains(event.target)) {
        setContext(null);
        setDraft(null);
      }
    };
    document.addEventListener("pointerdown", dismiss);
    window.addEventListener("resize", fit);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("resize", fit);
    };
  }, [context]);

  const matches = useMemo(() => {
    if (!sort && columnFilters.size === 0) return null;
    const indices: number[] = [];
    page.rows.forEach((row, index) => {
      for (const [column, selected] of columnFilters) {
        if (!selected.has(cellKey(row[column]))) return;
      }
      indices.push(index);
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
  }, [sort, columnFilters, page.rows]);

  const visibleDraftValues = useMemo(() => {
    if (!draft) return [];
    const term = draft.search.trim().toLowerCase();
    if (!term) return draft.values;
    return draft.values.filter(({ label }) => label.toLowerCase().includes(term));
  }, [draft]);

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
    const trigger = context?.trigger;
    setContext(null);
    setDraft(null);
    if (restoreFocus) {
      (trigger ?? table.current)?.focus({ preventScroll: true });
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
    if (event.shiftKey && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      let { row, column } = active;
      switch (event.key) {
        case "ArrowUp": row -= 1; break;
        case "ArrowDown": row += 1; break;
        case "ArrowLeft": column -= 1; break;
        case "ArrowRight": column += 1; break;
        case "Home": column = 0; if (modifier) row = 0; break;
        case "End": column = columnCount - 1; if (modifier) row = total - 1; break;
        default: break;
      }
      const focus = {
        row: Math.max(0, Math.min(row, total - 1)),
        column: Math.max(0, Math.min(column, columnCount - 1)),
      };
      const anchor = blockOf(selection)?.anchor ?? active;
      selectBlock(anchor, focus);
      moveTo(focus);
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
          setDraft(null);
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

  function selectBlock(anchor: Cell, focus: Cell) {
    table.current?.ownerDocument.getSelection()?.removeAllRanges();
    if (anchor.row === focus.row && anchor.column === focus.column) {
      setSelection(null);
      setNotice("");
      return;
    }
    setSelection({ kind: "block", anchor, focus });
    const rows = Math.abs(focus.row - anchor.row) + 1;
    const columns = Math.abs(focus.column - anchor.column) + 1;
    setNotice(`${rows.toLocaleString("pt-BR")}×${columns.toLocaleString("pt-BR")} células selecionadas.`);
  }

  function blockColumns() {
    const block = blockOf(selection);
    if (!block) return page.columns.map((_, index) => index);
    const { columnStart, columnEnd } = blockBounds(block);
    return Array.from({ length: columnEnd - columnStart + 1 }, (_, index) => columnStart + index);
  }

  function copyPayload(kind: CopyKind, cell = active) {
    const headers = page.columns.map(({ name }) => name);
    const columns = blockColumns();
    if (kind === "headers") {
      return { text: tsv([columns.map((column) => headers[column])]), message: "Cabeçalhos copiados." };
    }
    const selectedRow = rowOf(selection);
    if (selection === "all" || selectedRow !== null) {
      const rows = selectedRow === null ? visibleRows() : [page.rows[sourceRow(selectedRow)]];
      if (!rows.length && kind === "data") return null;
      const values = rows.map((row) => columns.map((column) => row[column] ?? "NULL"));
      return { text: tsv(kind === "withHeaders" ? [headers, ...values] : values), message: "Seleção copiada." };
    }
    const block = blockOf(selection);
    if (block) {
      const { rowStart, rowEnd, columnStart, columnEnd } = blockBounds(block);
      const values: string[][] = [];
      for (let row = rowStart; row <= rowEnd; row += 1) {
        const source = page.rows[sourceRow(row)];
        const line: string[] = [];
        for (let column = columnStart; column <= columnEnd; column += 1) line.push(source[column] ?? "NULL");
        values.push(line);
      }
      if (values.length === 1 && values[0].length === 1) {
        return {
          text: kind === "withHeaders" ? tsv([[headers[columnStart]], values[0]]) : values[0][0],
          message: kind === "withHeaders" ? "Célula e cabeçalho copiados." : "Célula copiada.",
        };
      }
      const head = headers.slice(columnStart, columnEnd + 1);
      return { text: tsv(kind === "withHeaders" ? [head, ...values] : values), message: "Seleção copiada." };
    }
    if (!cell) return null;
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

  function openColumnFilter(column: number, trigger: HTMLElement) {
    if (context?.column === column) {
      closeContext(true);
      return;
    }
    const { values, truncated } = collectDistinct(page.rows, column);
    const activeFilter = columnFilters.get(column);
    const bounds = trigger.getBoundingClientRect();
    setDraft({
      column,
      search: "",
      selected: new Set(activeFilter ?? values.map(({ key }) => key)),
      values,
      truncated,
    });
    setContext({ column, trigger, x: bounds.left, y: bounds.bottom });
  }

  function loadAllFilterValues() {
    setDraft((current) => {
      if (!current) return current;
      const { values } = collectDistinct(page.rows, current.column, page.rows.length);
      const activeFilter = columnFilters.get(current.column);
      const selected = new Set(current.selected);
      const known = new Set(current.values.map(({ key }) => key));
      const term = current.search.trim().toLowerCase();
      for (const { key, label } of values) {
        if (known.has(key)) continue;
        if (term && !label.toLowerCase().includes(term)) continue;
        if (!columnFilters.has(current.column) || activeFilter?.has(key)) selected.add(key);
      }
      return { ...current, values, selected, truncated: false };
    });
  }

  function toggleDraftValue(key: string) {
    setDraft((current) => {
      if (!current) return current;
      const selected = new Set(current.selected);
      if (selected.has(key)) selected.delete(key);
      else selected.add(key);
      return { ...current, selected };
    });
  }

  function toggleDraftVisible(select: boolean) {
    setDraft((current) => {
      if (!current) return current;
      const term = current.search.trim().toLowerCase();
      const visible = term
        ? current.values.filter(({ label }) => label.toLowerCase().includes(term))
        : current.values;
      // Com pesquisa ativa, "selecionar tudo" isola só os valores visíveis (como no ADS).
      if (select && term) {
        return { ...current, selected: new Set(visible.map(({ key }) => key)) };
      }
      const selected = new Set(current.selected);
      for (const { key } of visible) {
        if (select) selected.add(key);
        else selected.delete(key);
      }
      return { ...current, selected };
    });
  }

  function writeColumnFilter(selected: Set<string>) {
    if (!draft) return;
    const next = new Map(columnFilters);
    const allSelected = draft.values.length > 0 && draft.values.every(({ key }) => selected.has(key));
    if (allSelected) next.delete(draft.column);
    else next.set(draft.column, selected);
    setColumnFilters(next);
    resetView();
    closeContext(true);
  }

  function applyColumnFilter() {
    if (!draft) return;
    writeColumnFilter(new Set(draft.selected));
  }

  function addToColumnFilter() {
    if (!draft) return;
    const selected = new Set(columnFilters.get(draft.column));
    for (const key of draft.selected) selected.add(key);
    writeColumnFilter(selected);
  }

  function clearColumnFilter() {
    if (!draft) return;
    const next = new Map(columnFilters);
    next.delete(draft.column);
    setColumnFilters(next);
    resetView();
    closeContext(true);
  }

  function selectColumn(column: number) {
    if (!total) return;
    table.current?.ownerDocument.getSelection()?.removeAllRanges();
    const anchor = { row: 0, column };
    const focus = { row: total - 1, column };
    setSelection({ kind: "block", anchor, focus });
    setCursor(anchor);
    setNotice(selectionSummary(total, visibleRows().map((row) => row[column])));
    table.current?.focus({ preventScroll: true });
  }

  function chooseRow(row: number) {
    table.current?.ownerDocument.getSelection()?.removeAllRanges();
    setSelection({ kind: "row", row });
    setCursor({ row, column: 0 });
    setNotice(`Linha ${page.offset + sourceRow(row) + 1} selecionada.`);
    table.current?.focus({ preventScroll: true });
  }

  function cellInsideSelection(cell: Cell) {
    if (selection === "all") return true;
    const selectedRow = rowOf(selection);
    if (selectedRow !== null) return selectedRow === cell.row;
    const block = blockOf(selection);
    if (!block) return false;
    const { rowStart, rowEnd, columnStart, columnEnd } = blockBounds(block);
    return cell.row >= rowStart && cell.row <= rowEnd && cell.column >= columnStart && cell.column <= columnEnd;
  }

  function cellFromPointer(x: number, y: number): Cell | null {
    const node = scroller.current;
    const head = header.current;
    if (!node || !head || !total || !columnCount) return null;
    const rect = node.getBoundingClientRect();
    const yInContent = y - rect.top + node.scrollTop - head.offsetHeight;
    const row = Math.max(0, Math.min(total - 1, Math.floor(yInContent / ROW_HEIGHT)));
    const cells = head.rows[0]?.cells;
    let column = 0;
    if (cells) {
      for (let index = 1; index < cells.length; index += 1) {
        const bounds = cells[index].getBoundingClientRect();
        if (x < bounds.left) break;
        column = index - 1;
        if (x <= bounds.right) break;
      }
    }
    return { row, column: Math.max(0, Math.min(column, columnCount - 1)) };
  }

  function nudgeScroll(clientY: number) {
    const node = scroller.current;
    const head = header.current;
    if (!node || !head) return;
    const rect = node.getBoundingClientRect();
    const edge = ROW_HEIGHT + 8;
    if (clientY > rect.bottom - edge) node.scrollTop += ROW_HEIGHT * 3;
    else if (clientY < rect.top + head.offsetHeight + edge) node.scrollTop -= ROW_HEIGHT * 3;
    setScrollTop(node.scrollTop);
  }

  function menuItems(current: Context): (MenuItem | null)[] {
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

  const summary = useMemo(() => {
    if (!total || !columnCount || selection === null) return "";
    if (selection === "all") {
      const values: (string | null)[] = [];
      for (const row of visibleRows()) values.push(...row);
      return selectionSummary(total, values);
    }
    const selectedRow = rowOf(selection);
    if (selectedRow !== null) return selectionSummary(1, page.rows[sourceRow(selectedRow)] ?? []);
    const block = blockOf(selection);
    if (!block) return "";
    const { rowStart, rowEnd, columnStart, columnEnd } = blockBounds(block);
    const values: (string | null)[] = [];
    for (let row = rowStart; row <= rowEnd; row += 1) {
      const source = page.rows[sourceRow(row)];
      for (let column = columnStart; column <= columnEnd; column += 1) values.push(source?.[column] ?? null);
    }
    return selectionSummary(rowEnd - rowStart + 1, values);
  }, [selection, total, columnCount, page.rows, matches]);

  const visibleSelectedCount = draft
    ? visibleDraftValues.reduce((count, item) => count + (draft.selected.has(item.key) ? 1 : 0), 0)
    : 0;
  const activeDraftFilter = draft ? columnFilters.get(draft.column) : undefined;
  const additionalFilterValueCount = activeDraftFilter && draft
    ? [...draft.selected].filter((key) => !activeDraftFilter.has(key)).length
    : 0;
  const allVisibleSelected = visibleDraftValues.length > 0 && visibleSelectedCount === visibleDraftValues.length;
  const someVisibleSelected = visibleSelectedCount > 0 && !allVisibleSelected;

  return (
    <div className="result-grid-panel" onKeyDown={handleExportChord}>
      <span className="result-grid-instructions" role="status">{notice}</span>
      <span className="result-grid-instructions" id={`${id}-help`}>
        Use as setas para navegar. Arraste ou segure Shift para selecionar várias células. Ctrl+A ou # seleciona tudo e Ctrl+C copia a seleção.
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
          onPointerDown={(event) => {
            if (event.button !== 0 || event.shiftKey) return;
            dragAnchor.current = cellAt(event.target);
            dragMoved.current = false;
          }}
          onPointerMove={(event) => {
            const anchor = dragAnchor.current;
            if (!anchor || (event.buttons & 1) === 0) return;
            const cell = cellAt(event.target) ?? cellFromPointer(event.clientX, event.clientY);
            if (!cell || (cell.row === anchor.row && cell.column === anchor.column)) return;
            dragMoved.current = true;
            try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* evento sintético */ }
            selectBlock(anchor, cell);
            setCursor(cell);
            nudgeScroll(event.clientY);
          }}
          onPointerUp={() => { dragAnchor.current = null; }}
          onClick={(event) => {
            const cell = cellAt(event.target);
            if (!cell || selectedTextIn(event.currentTarget)) return;
            if (dragMoved.current) {
              dragMoved.current = false;
              event.currentTarget.focus({ preventScroll: true });
              return;
            }
            if (event.shiftKey) {
              const anchor = blockOf(selection)?.anchor ?? active ?? cursor;
              selectBlock(anchor, cell);
              moveTo(cell);
              event.currentTarget.focus({ preventScroll: true });
              return;
            }
            setCursor(cell);
            setSelection(null);
            setNotice("");
            event.currentTarget.focus({ preventScroll: true });
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            event.currentTarget.ownerDocument.getSelection()?.removeAllRanges();
            const cell = cellAt(event.target) ?? undefined;
            if (cell && !cellInsideSelection(cell)) {
              setCursor(cell);
              setSelection(null);
            }
            setDraft(null);
            setContext({ cell, x: event.clientX, y: event.clientY });
          }}
          onCopy={(event) => {
            if (!selection && selectedTextIn(event.currentTarget)) return;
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
              {page.columns.map((column, index) => {
                const filtered = columnFilters.has(index);
                const block = blockOf(selection);
                const bounds = block ? blockBounds(block) : null;
                const columnSelected = Boolean(bounds && total > 0
                  && bounds.columnStart === index && bounds.columnEnd === index
                  && bounds.rowStart === 0 && bounds.rowEnd === total - 1);
                return (
                  <th
                    key={index}
                    scope="col"
                    aria-sort={sort?.column === index ? sort.direction : undefined}
                    data-filtered={filtered ? "" : undefined}
                  >
                    <div className="result-column">
                      <button
                        className="result-column-select"
                        type="button"
                        aria-pressed={columnSelected}
                        aria-label={`Selecionar coluna ${column.name}`}
                        title={`${column.name} · ${column.dataType}`}
                        disabled={!total}
                        onClick={() => {
                          if (context) closeContext(false);
                          selectColumn(index);
                        }}
                      >
                        <span>{column.name}</span>
                      </button>
                      <button
                        className="result-column-menu"
                        type="button"
                        aria-label={`Abrir menu da coluna ${column.name}`}
                        title="Filtrar e ordenar"
                        aria-haspopup="dialog"
                        aria-expanded={context?.column === index}
                        onClick={(event) => openColumnFilter(index, event.currentTarget)}
                      >
                        <ChevronDown size={12} aria-hidden="true" />
                      </button>
                    </div>
                  </th>
                );
              })}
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
              const selected = selection === "all" || rowOf(selection) === row;
              return (
                <tr key={rowNumber} aria-rowindex={row + 2} aria-selected={selected} style={{ height: ROW_HEIGHT }}>
                  <th className="row-index" scope="row" onClick={() => {
                    if (table.current && selectedTextIn(table.current)) return;
                    chooseRow(row);
                  }}>{rowNumber}</th>
                  {page.columns.map((_, column) => {
                    const value = page.rows[source][column];
                    const inBlock = blockOf(selection) !== null && cellInsideSelection({ row, column });
                    return (
                      <td
                        key={column}
                        role="gridcell"
                        id={cellId({ row, column })}
                        data-row={row}
                        data-active={active?.row === row && active.column === column ? "" : undefined}
                        data-selected={inBlock ? "" : undefined}
                        aria-selected={inBlock ? true : undefined}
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
      {summary ? <p className="result-grid-summary">{summary}</p> : null}
      <div className="result-grid-rail" role="group" aria-label="Ferramentas da grade">
        {onToggleMaximize ? (
          <button
            type="button"
            className="result-grid-maximize"
            aria-label={maximized ? "Mostrar os outros resultados" : "Maximizar grade"}
            aria-pressed={maximized}
            title={maximized ? "Mostrar os outros resultados" : "Maximizar grade"}
            onClick={onToggleMaximize}
          >
            <SquareArrowOutUpRight size={15} aria-hidden="true" />
          </button>
        ) : null}
        {RESULT_FORMATS.map(({ kind, label, key }) => {
          const Icon = formatIcons[kind];
          return (
            <button key={kind} type="button" aria-label={`Salvar como ${label}`} title={`Salvar como ${label} (Ctrl+K Ctrl+${key})`} onClick={() => exportVisible(kind)}>
              <Icon size={15} aria-hidden="true" />
            </button>
          );
        })}
      </div>
      {context ? createPortal(
        context.column !== undefined && draft ? (
          <div
            ref={menu}
            role="dialog"
            aria-label={`Filtro da coluna ${page.columns[draft.column].name}`}
            className="result-column-filter"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                closeContext(true);
              }
            }}
          >
            <div className="result-column-filter-sort" role="group" aria-label="Ordenação">
              <button type="button" onClick={() => applySort({ column: draft.column, direction: "ascending" })}>
                <ArrowUpAZ size={14} aria-hidden="true" />
                <span>Classificação crescente</span>
              </button>
              <button type="button" onClick={() => applySort({ column: draft.column, direction: "descending" })}>
                <ArrowDownAZ size={14} aria-hidden="true" />
                <span>Classificação decrescente</span>
              </button>
            </div>
            {columnFilters.has(draft.column) ? (
              <div className="result-column-filter-filter" role="group" aria-label="Ações do filtro">
                <button
                  type="button"
                  data-filter-action="add"
                  disabled={additionalFilterValueCount === 0}
                  title={additionalFilterValueCount
                    ? `Adicionar ${additionalFilterValueCount} valor(es) à seleção atual`
                    : "Nenhum valor novo para adicionar"}
                  onClick={addToColumnFilter}
                >
                  <Plus size={14} aria-hidden="true" />
                  <span>{additionalFilterValueCount ? `Adicionar (${additionalFilterValueCount})` : "Adicionar"}</span>
                </button>
              </div>
            ) : null}
            <div className="result-column-filter-search">
              <input
                ref={filterSearch}
                type="search"
                aria-label="Pesquisar valores da coluna"
                placeholder="Pesquisar"
                value={draft.search}
                onChange={(event) => {
                  const search = event.currentTarget.value;
                  setDraft((current) => {
                    if (!current) return current;
                    const term = search.trim().toLowerCase();
                    if (!term) return { ...current, search };
                    const selected = new Set(
                      current.values.filter(({ label }) => label.toLowerCase().includes(term)).map(({ key }) => key),
                    );
                    return { ...current, search, selected };
                  });
                }}
              />
              <span aria-live="polite">{`${draft.selected.size} selecionado(s)`}</span>
            </div>
            {draft.truncated ? (
              <p className="result-column-filter-note" role="note">
                <span>Mostrando valores distintos das primeiras {FILTER_SOURCE_ROWS.toLocaleString("pt-BR")} linhas carregadas.</span>
                <button type="button" data-filter-action="load-all" onClick={loadAllFilterValues}>
                  Carregar todos
                </button>
              </p>
            ) : null}
            <div className="result-column-filter-values" role="group" aria-label="Valores da coluna">
              <label className="result-column-filter-option">
                <input
                  type="checkbox"
                  checked={allVisibleSelected}
                  ref={(node) => {
                    if (node) node.indeterminate = someVisibleSelected;
                  }}
                  disabled={!visibleDraftValues.length}
                  onChange={(event) => toggleDraftVisible(event.currentTarget.checked)}
                />
                <span>(Selecionar tudo)</span>
              </label>
              {visibleDraftValues.map(({ key, label }) => (
                <label key={key} className="result-column-filter-option">
                  <input
                    type="checkbox"
                    checked={draft.selected.has(key)}
                    onChange={() => toggleDraftValue(key)}
                  />
                  <span title={label}>{label}</span>
                </label>
              ))}
              {!visibleDraftValues.length ? <p role="status">Nenhum valor encontrado.</p> : null}
            </div>
            <div className="result-column-filter-actions">
              <button
                type="button"
                className="primary"
                data-filter-action="replace"
                title="Filtrar só pelos valores marcados"
                onClick={applyColumnFilter}
              >
                Aplicar filtro
              </button>
              <button type="button" onClick={clearColumnFilter}>Limpar</button>
              <button type="button" onClick={() => closeContext(true)}>Cancelar</button>
            </div>
          </div>
        ) : (
          <div
            ref={menu}
            role="menu"
            aria-label="Ações do resultado"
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
          </div>
        ),
        document.body,
      ) : null}
    </div>
  );
}
