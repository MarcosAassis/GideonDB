import type { Catalog, Engine } from "@gideondb/contracts";
import { useLayoutEffect, useMemo, useRef } from "react";
import type { CatalogScope } from "./catalogScope";
import { currentEditorTheme, ensureMonaco, setEditorContext, type SqlCodeEditor } from "./monaco";

export function SqlEditor({
  value,
  onChange,
  onRun,
  engine,
  database,
  catalog,
  catalogScope,
}: {
  value: string;
  onChange: (sql: string) => void;
  onRun: () => void;
  engine: Engine;
  database: string | null;
  catalog: Catalog | null;
  catalogScope?: CatalogScope;
}) {
  const host = useRef<HTMLDivElement>(null);
  const instance = useRef<SqlCodeEditor>(null);
  const context = useMemo(() => ({ engine, database, catalog, scope: catalogScope }), [engine, database, catalog, catalogScope]);
  const onChangeRef = useRef(onChange);
  const onRunRef = useRef(onRun);
  onChangeRef.current = onChange;
  onRunRef.current = onRun;

  useLayoutEffect(() => {
    const node = host.current;
    if (!node) {
      return;
    }
    const monaco = ensureMonaco();
    const editor: SqlCodeEditor = monaco.editor.create(node, {
      value,
      language: "sql",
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
