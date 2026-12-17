import { useEffect, useRef, useState } from "react";
import { ensureMonaco } from "../features/query/monaco";
import { Button, Dialog } from "../shared/ui";

export interface KeyCommand {
  id: string;
  label: string;
  defaultShortcut: string;
  /** Comandos do editor continuam no Monaco. Os demais o aplicativo escuta. */
  scope: "window" | "editor";
  monaco?: string;
}

export interface ListedShortcut {
  id: string;
  label: string;
  shortcut: string;
  group: string;
  /** query exige uma aba; result exige uma grade; unavailable só aparece. */
  needs?: "query" | "result";
  unavailable?: boolean;
}

/** Atalhos que já funcionam e não passam pelo menu. Ficam visíveis e não são reatribuídos. */
export const LISTED_SHORTCUTS: ListedShortcut[] = [
  { id: "execute", label: "Executar consulta", shortcut: "F5", group: "Consulta", needs: "query" },
  { id: "execute-ctrl", label: "Executar consulta", shortcut: "Ctrl+Enter", group: "Consulta", needs: "query" },
  { id: "suggest", label: "Sugestões no editor", shortcut: "Ctrl+Espaço", group: "Editor", needs: "query" },
  { id: "comment", label: "Comentar linha", shortcut: "Ctrl+K Ctrl+C", group: "Editor", needs: "query" },
  { id: "uncomment", label: "Descomentar linha", shortcut: "Ctrl+K Ctrl+U", group: "Editor", needs: "query" },
  { id: "cursor-above", label: "Adicionar cursor acima", shortcut: "Shift+Alt+↑", group: "Editor", needs: "query" },
  { id: "cursor-below", label: "Adicionar cursor abaixo", shortcut: "Shift+Alt+↓", group: "Editor", needs: "query" },
  { id: "word-left", label: "Palavra anterior", shortcut: "Ctrl+←", group: "Editor", needs: "query" },
  { id: "word-right", label: "Próxima palavra", shortcut: "Ctrl+→", group: "Editor", needs: "query" },
  { id: "change-all", label: "Alterar todas as ocorrências", shortcut: "Ctrl+F2", group: "Editor", needs: "query" },
  { id: "go-to-definition", label: "Ir para definição", shortcut: "F12", group: "Editor", unavailable: true },
  { id: "format-document", label: "Formatar o documento", shortcut: "Shift+Alt+F", group: "Editor", unavailable: true },
  { id: "refactor", label: "Refatorar", shortcut: "Ctrl+Shift+R", group: "Editor", unavailable: true },
  { id: "toggle-connections-alt", label: "Mostrar ou ocultar o painel de conexões", shortcut: "Ctrl+\\", group: "Ver" },
  { id: "zoom-in", label: "Aumentar o zoom", shortcut: "Ctrl++", group: "Ver" },
  { id: "zoom-out", label: "Diminuir o zoom", shortcut: "Ctrl+-", group: "Ver" },
  { id: "zoom-reset", label: "Zoom normal", shortcut: "Ctrl+0", group: "Ver" },
  { id: "zoom-wheel", label: "Zoom com a roda do mouse", shortcut: "Ctrl+Scroll", group: "Ver" },
  { id: "grid-select", label: "Selecionar tudo na grade", shortcut: "Ctrl+A", group: "Grade", needs: "result" },
  { id: "grid-copy", label: "Copiar da grade", shortcut: "Ctrl+C", group: "Grade", needs: "result" },
  { id: "grid-copy-headers", label: "Copiar da grade com cabeçalhos", shortcut: "Ctrl+Shift+C", group: "Grade", needs: "result" },
  { id: "grid-headers", label: "Copiar cabeçalhos da grade", shortcut: "Ctrl+Shift+H", group: "Grade", needs: "result" },
  { id: "grid-export-csv", label: "Salvar grade como CSV", shortcut: "Ctrl+K Ctrl+C", group: "Grade", needs: "result" },
  { id: "grid-export-xlsx", label: "Salvar grade como Excel", shortcut: "Ctrl+K Ctrl+E", group: "Grade", needs: "result" },
  { id: "grid-export-json", label: "Salvar grade como JSON", shortcut: "Ctrl+K Ctrl+J", group: "Grade", needs: "result" },
  { id: "grid-export-md", label: "Salvar grade como Markdown", shortcut: "Ctrl+K Ctrl+M", group: "Grade", needs: "result" },
  { id: "grid-export-xml", label: "Salvar grade como XML", shortcut: "Ctrl+K Ctrl+X", group: "Grade", needs: "result" },
];

export const KEY_COMMANDS: KeyCommand[] = [
  { id: "new-query", label: "Nova consulta", defaultShortcut: "Ctrl+N", scope: "window" },
  { id: "new-connection", label: "Nova conexão", defaultShortcut: "", scope: "window" },
  { id: "open-sql-file", label: "Abrir o arquivo", defaultShortcut: "Ctrl+O", scope: "window" },
  { id: "open-folder", label: "Abrir a pasta", defaultShortcut: "Ctrl+K Ctrl+O", scope: "window" },
  { id: "open-recent", label: "Abrir recente", defaultShortcut: "", scope: "window" },
  { id: "save-script", label: "Salvar script", defaultShortcut: "Ctrl+S", scope: "window" },
  { id: "close-query", label: "Fechar aba", defaultShortcut: "Ctrl+W", scope: "window" },
  { id: "next-query", label: "Próxima consulta", defaultShortcut: "Ctrl+Tab", scope: "window" },
  { id: "previous-query", label: "Consulta anterior", defaultShortcut: "Ctrl+Shift+Tab", scope: "window" },
  { id: "palette", label: "Mostrar todos os comandos", defaultShortcut: "Ctrl+Shift+P", scope: "window" },
  { id: "toggle-connections", label: "Mostrar ou ocultar o painel de conexões", defaultShortcut: "Ctrl+B", scope: "window" },
  { id: "toggle-results", label: "Mostrar ou ocultar resultados", defaultShortcut: "Ctrl+R", scope: "window" },
  { id: "undo", label: "Desfazer", defaultShortcut: "Ctrl+Z", scope: "editor", monaco: "undo" },
  { id: "redo", label: "Refazer", defaultShortcut: "Ctrl+Y", scope: "editor", monaco: "redo" },
  { id: "cut", label: "Recortar", defaultShortcut: "Ctrl+X", scope: "editor", monaco: "editor.action.clipboardCutAction" },
  { id: "copy", label: "Copiar", defaultShortcut: "Ctrl+C", scope: "editor", monaco: "editor.action.clipboardCopyAction" },
  { id: "paste", label: "Colar", defaultShortcut: "Ctrl+V", scope: "editor", monaco: "editor.action.clipboardPasteAction" },
  { id: "find", label: "Localizar no editor", defaultShortcut: "Ctrl+F", scope: "editor", monaco: "actions.find" },
  { id: "replace", label: "Substituir no editor", defaultShortcut: "Ctrl+H", scope: "editor", monaco: "editor.action.startFindReplaceAction" },
  { id: "select-all", label: "Selecionar tudo no editor", defaultShortcut: "Ctrl+A", scope: "editor", monaco: "editor.action.selectAll" },
];

const STORAGE_KEY = "gideondb-keybindings";
const RECENT_KEY = "gideondb-recent-sql";

export type KeyOverrides = Record<string, string>;

export function loadOverrides(): KeyOverrides {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const next: KeyOverrides = {};
    for (const command of KEY_COMMANDS) {
      const value = (parsed as Record<string, unknown>)[command.id];
      if (typeof value === "string" && (value === "" || isShortcut(value))) next[command.id] = value;
    }
    return next;
  } catch {
    return {};
  }
}

export function saveOverrides(overrides: KeyOverrides) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides));
}

export function shortcutFor(id: string, overrides: KeyOverrides): string {
  if (Object.prototype.hasOwnProperty.call(overrides, id)) return overrides[id] ?? "";
  return KEY_COMMANDS.find((command) => command.id === id)?.defaultShortcut ?? "";
}

export function formatCombo(event: KeyboardEvent): string {
  if (["Control", "Shift", "Alt", "Meta"].includes(event.key)) return "";
  const parts: string[] = [];
  if (event.ctrlKey || event.metaKey) parts.push("Ctrl");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  parts.push(event.key.length === 1 ? event.key.toUpperCase() : event.key);
  return parts.join("+");
}

export function matchShortcut(sequence: string, overrides: KeyOverrides): KeyCommand | null {
  return KEY_COMMANDS.find((command) => shortcutFor(command.id, overrides) === sequence) ?? null;
}

export function assignShortcut(overrides: KeyOverrides, id: string, shortcut: string): KeyOverrides {
  const next = { ...overrides };
  if (shortcut) {
    for (const command of KEY_COMMANDS) {
      if (command.id !== id && shortcutFor(command.id, next) === shortcut) next[command.id] = "";
    }
  }
  const command = KEY_COMMANDS.find((item) => item.id === id);
  if (command && shortcut === command.defaultShortcut) delete next[id];
  else next[id] = shortcut;
  return next;
}

export interface RecentSqlFile {
  path: string;
  name: string;
}

export function readRecentSql(): RecentSqlFile[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]") as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is RecentSqlFile =>
      !!item && typeof item === "object" && typeof item.path === "string" && typeof item.name === "string",
    ).slice(0, 10);
  } catch {
    return [];
  }
}

export function rememberRecentSql(file: RecentSqlFile) {
  const next = [file, ...readRecentSql().filter((item) => item.path !== file.path)].slice(0, 10);
  localStorage.setItem(RECENT_KEY, JSON.stringify(next));
}

export function ShortcutKeys({ shortcut }: { shortcut: string }) {
  if (!shortcut.trim()) return <span className="shortcut-unbound">Não Associado</span>;
  return (
    <span className="shortcut-keys">
      {shortcut.trim().split(/\s+/).map((chord, chordIndex) => (
        <span key={`${chord}-${chordIndex}`} className="shortcut-chord">
          {chord.split("+").map((part, partIndex) => (
            <span key={`${part}-${partIndex}`}>
              {partIndex > 0 ? <span className="shortcut-plus">+</span> : null}
              <kbd>{part}</kbd>
            </span>
          ))}
        </span>
      ))}
    </span>
  );
}

function isShortcut(value: string): boolean {
  return value.split(/\s+/).every((piece) => /^(Ctrl\+)?(Alt\+)?(Shift\+)?[^+\s]+$/.test(piece));
}

let editorBindings: { dispose(): void } | null = null;

export function applyEditorKeybindings(overrides: KeyOverrides) {
  const monaco = ensureMonaco();
  editorBindings?.dispose();
  const rules: { keybinding: number; command: string | null }[] = [];
  for (const command of KEY_COMMANDS) {
    if (command.scope !== "editor" || !command.monaco) continue;
    const shortcut = shortcutFor(command.id, overrides);
    if (shortcut === command.defaultShortcut || shortcut.includes(" ")) continue;
    const previous = monacoCombo(monaco, command.defaultShortcut);
    const next = shortcut ? monacoCombo(monaco, shortcut) : null;
    if (previous) rules.push({ keybinding: previous, command: null });
    if (next) rules.push({ keybinding: next, command: command.monaco });
  }
  editorBindings = monaco.editor.addKeybindingRules(rules);
}

function monacoCombo(monaco: ReturnType<typeof ensureMonaco>, shortcut: string): number | null {
  const [combo] = shortcut.split(/\s+/);
  if (!combo) return null;
  let value = 0;
  if (combo.includes("Ctrl+")) value |= monaco.KeyMod.CtrlCmd;
  if (combo.includes("Alt+")) value |= monaco.KeyMod.Alt;
  if (combo.includes("Shift+")) value |= monaco.KeyMod.Shift;
  const key = combo.split("+").at(-1) ?? "";
  const code = monacoCode(monaco, key);
  if (code == null) return null;
  return value | code;
}

function monacoCode(monaco: ReturnType<typeof ensureMonaco>, key: string): number | null {
  const codes = monaco.KeyCode as unknown as Record<string, number>;
  if (/^[A-Z]$/.test(key)) return codes[`Key${key}`] ?? null;
  if (/^[0-9]$/.test(key)) return codes[`Digit${key}`] ?? null;
  return codes[key] ?? null;
}

export function KeybindingsDialog({
  overrides,
  onChange,
  onReset,
  onClose,
}: {
  overrides: KeyOverrides;
  onChange: (id: string, shortcut: string) => void;
  onReset: () => void;
  onClose: () => void;
}) {
  const [recording, setRecording] = useState<string | null>(null);
  const [pending, setPending] = useState("");
  const [query, setQuery] = useState("");
  const term = query.trim().toLowerCase();
  const rows: { id: string; label: string; locked: boolean; fixed?: string }[] = [
    ...KEY_COMMANDS.map((command) => ({ id: command.id, label: command.label, locked: false })),
    ...LISTED_SHORTCUTS.map((command) => ({ id: command.id, label: command.label, locked: true, fixed: command.shortcut })),
  ];
  const commands = rows.filter((command) => `${command.label} ${command.fixed ?? shortcutFor(command.id, overrides)}`.toLowerCase().includes(term));
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    if (!recording) return;
    const id = recording;
    let chord = "";
    let timer = 0;
    function commit(shortcut: string) {
      window.clearTimeout(timer);
      onChangeRef.current(id, shortcut);
      setRecording(null);
      setPending("");
    }
    function onKey(event: KeyboardEvent) {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        window.clearTimeout(timer);
        setRecording(null);
        setPending("");
        return;
      }
      if (event.key === "Backspace") {
        commit("");
        return;
      }
      const piece = formatCombo(event);
      if (!piece) return;
      if (!chord && piece === "Ctrl+K") {
        chord = piece;
        setPending("Ctrl+K");
        timer = window.setTimeout(() => commit("Ctrl+K"), 1200);
        return;
      }
      commit(chord ? `${chord} ${piece}` : piece);
    }
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [recording]);

  return (
    <Dialog title="Atalhos de teclado" onClose={onClose}>
      <p>Clique no atalho e pressione a combinação nova. Backspace deixa o comando sem atalho. Esc cancela. A execução, o editor e a grade também aparecem aqui; esses atalhos continuam fixos.</p>
      <label className="field">
        <span>Pesquisar</span>
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Nome do comando" />
      </label>
      <ul className="keybinding-list">
        {commands.map((command) => {
          const shortcut = command.locked
            ? command.fixed ?? ""
            : recording === command.id && pending ? pending : shortcutFor(command.id, overrides);
          return (
            <li key={command.id}>
              <span>{command.label}</span>
              <button
                type="button"
                className={recording === command.id ? "recording" : ""}
                aria-label={`Atalho de ${command.label}`}
                disabled={command.locked}
                title={command.locked ? "Atalho fixo" : undefined}
                onClick={() => { setPending(""); setRecording(command.id); }}
              >
                <ShortcutKeys shortcut={shortcut} />
              </button>
            </li>
          );
        })}
      </ul>
      <div className="form-actions">
        <Button onClick={onReset}>Restaurar padrões</Button>
        <Button variant="primary" onClick={onClose}>Fechar</Button>
      </div>
    </Dialog>
  );
}
