import type { Catalog, Engine } from "@gideondb/contracts";
import { useImperativeHandle, useLayoutEffect, useMemo, useRef, type Ref } from "react";
import type { SqlEditCommand } from "../../app/menuCommands";
import type { CatalogScope } from "./catalogScope";
import { currentEditorTheme, ensureMonaco, setEditorContext, type SqlCodeEditor } from "./monaco";

export interface SqlEditorHandle {
  run: (command: SqlEditCommand) => void;
  trigger: (action: string) => void;
  textToRun: () => string;
}

const editorCommands = {
  undo: "undo", redo: "redo",
  cut: "editor.action.clipboardCutAction",
  copy: "editor.action.clipboardCopyAction",
  paste: "editor.action.clipboardPasteAction",
  find: "actions.find", replace: "editor.action.startFindReplaceAction",
};

export function SqlEditor({
  value,
  onChange,
  onRun,
  engine,
  database,
  catalog,
  catalogScope,
  language = "sql",
  ref,
}: {
  value: string;
  onChange: (sql: string) => void;
  onRun: () => void;
  engine: Engine;
  database: string | null;
  catalog: Catalog | null;
  catalogScope?: CatalogScope;
  language?: "sql" | "plaintext";
  ref?: Ref<SqlEditorHandle>;
}) {
  const host = useRef<HTMLDivElement>(null);
  const instance = useRef<SqlCodeEditor>(null);
  const context = useMemo(() => ({ engine, database, catalog, scope: catalogScope }), [engine, database, catalog, catalogScope]);
  const onChangeRef = useRef(onChange);
  const onRunRef = useRef(onRun);
  onChangeRef.current = onChange;
  onRunRef.current = onRun;

  useImperativeHandle(ref, () => ({
    run(command) {
      const editor = instance.current;
      const model = editor?.getModel();
      if (!editor || !model) return;
      editor.focus();
      if (command === "select-all") editor.setSelection(model.getFullModelRange());
      else editor.trigger("gideon-menu", editorCommands[command], null);
    },
    trigger(action) {
      const editor = instance.current;
      if (!editor) return;
      editor.focus();
      editor.trigger("gideon-menu", action, null);
    },
    textToRun() {
      const editor = instance.current;
      const model = editor?.getModel();
      if (!editor || !model) return "";
      const selections = (editor.getSelections() ?? []).filter((item) => !item.isEmpty());
      if (selections.length === 0) return model.getValue();
      return selections
        .slice()
        .sort((left, right) => left.startLineNumber - right.startLineNumber || left.startColumn - right.startColumn)
        .map((item) => model.getValueInRange(item))
        .join("\n");
    },
  }), []);

  useLayoutEffect(() => {
    const node = host.current;
    if (!node) {
      return;
    }
    const monaco = ensureMonaco();
    const editor: SqlCodeEditor = monaco.editor.create(node, {
      value,
      language,
      contextmenu: false,
      theme: currentEditorTheme(),
      minimap: { enabled: false },
      fontSize: 13,
      fontFamily: "Cascadia Code, Cascadia Mono, ui-monospace, monospace",
      automaticLayout: true,
      fixedOverflowWidgets: true,
      quickSuggestions: { other: true, comments: false, strings: false },
      suggestOnTriggerCharacters: true,
      wordBasedSuggestions: "off",
      inlineSuggest: { enabled: false },
      scrollBeyondLastLine: false,
      wordWrap: "on",
      tabSize: 2,
      padding: { top: 8, bottom: 8 },
      overviewRulerLanes: 0,
      hideCursorInOverviewRuler: true,
      scrollbar: { verticalScrollbarSize: 8, horizontalScrollbarSize: 8 },
    });
    instance.current = editor;
    monaco.editor.setTheme(currentEditorTheme());
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => onRunRef.current());
    const addCursor = (action: string) => () => editor.trigger("gideon", action, null);
    editor.addCommand(
      monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.UpArrow,
      addCursor("editor.action.insertCursorAbove"),
    );
    editor.addCommand(
      monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.DownArrow,
      addCursor("editor.action.insertCursorBelow"),
    );
    const subscription = editor.onDidChangeModelContent(() => {
      onChangeRef.current(editor.getValue());
    });
    return () => {
      instance.current = null;
      subscription.dispose();
      editor.dispose();
    };
    // O valor inicial entra na criação. Trocar de aba recria o editor pela key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => {
    if (instance.current) setEditorContext(instance.current, context);
  }, [context]);

  return <div className="sql-editor" ref={host} />;
}
