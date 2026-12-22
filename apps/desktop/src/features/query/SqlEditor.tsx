import type { Catalog, Engine } from "@gideondb/contracts";
import { useImperativeHandle, useLayoutEffect, useMemo, useRef, type Ref } from "react";
import type { SqlEditCommand } from "../../app/menuCommands";
import type { CatalogScope } from "./catalogScope";
import { enterInsertion } from "./indentEnter";
import { currentEditorTheme, ensureMonaco, setEditorContext, type SqlCodeEditor } from "./monaco";

type SqlModel = ReturnType<SqlCodeEditor["getModel"]> & object;
type SqlView = NonNullable<ReturnType<SqlCodeEditor["saveViewState"]>>;
type SqlRange = ReturnType<SqlModel["getFullModelRange"]>;

export interface SqlEditorHandle {
  run: (command: SqlEditCommand) => void;
  trigger: (action: string) => void;
  textToRun: () => string;
  selectedText: () => string;
  replaceAll: (text: string) => void;
  replaceSelection: (text: string) => boolean;
  replaceAllAnimated: (text: string) => Promise<boolean>;
  replaceSelectionAnimated: (text: string) => Promise<boolean>;
}

const sharedModels = new Map<string, SqlModel>();
const sharedViews = new Map<string, SqlView>();
let openEditors = 0;

const editorCommands = {
  undo: "undo", redo: "redo",
  cut: "editor.action.clipboardCutAction",
  copy: "editor.action.clipboardCopyAction",
  paste: "editor.action.clipboardPasteAction",
  find: "actions.find", replace: "editor.action.startFindReplaceAction",
};

const ASSISTANT_WRITE_CHUNK = 24;
const ASSISTANT_WRITE_DELAY = 14;

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function animateReplacement(editor: SqlCodeEditor, model: SqlModel, range: SqlRange, text: string): Promise<boolean> {
  const startOffset = model.getOffsetAt(range.getStartPosition());
  let written = 0;
  let expected = model.getValue();

  editor.pushUndoStop();
  const first = text.slice(0, ASSISTANT_WRITE_CHUNK);
  editor.executeEdits("gideon-assistant", [{ range, text: first, forceMoveMarkers: true }]);
  written = first.length;
  expected = model.getValue();

  while (written < text.length) {
    await pause(ASSISTANT_WRITE_DELAY);
    if (model.isDisposed() || model.getValue() !== expected) return false;
    const position = model.getPositionAt(startOffset + written);
    const next = text.slice(written, written + ASSISTANT_WRITE_CHUNK);
    editor.executeEdits("gideon-assistant", [{ range: { startLineNumber: position.lineNumber, startColumn: position.column, endLineNumber: position.lineNumber, endColumn: position.column }, text: next, forceMoveMarkers: true }]);
    written += next.length;
    expected = model.getValue();
  }

  editor.pushUndoStop();
  editor.focus();
  return true;
}

export function SqlEditor({
  modelId = "editor",
  retainedModelIds,
  value,
  onChange,
  onSelectionChange,
  onRun,
  engine,
  database,
  catalog,
  catalogScope,
  language = "sql",
  autoFocus = true,
  ref,
}: {
  modelId?: string;
  retainedModelIds?: string;
  value: string;
  onChange: (sql: string) => void;
  onSelectionChange?: (sql: string) => void;
  onRun: () => void;
  engine: Engine;
  database: string | null;
  catalog: Catalog | null;
  catalogScope?: CatalogScope;
  language?: "sql" | "plaintext";
  autoFocus?: boolean;
  ref?: Ref<SqlEditorHandle>;
}) {
  const host = useRef<HTMLDivElement>(null);
  const instance = useRef<SqlCodeEditor>(null);
  const attachedId = useRef<string | null>(null);
  const context = useMemo(() => ({ engine, database, catalog, scope: catalogScope }), [engine, database, catalog, catalogScope]);
  const onChangeRef = useRef(onChange);
  const onSelectionChangeRef = useRef(onSelectionChange);
  const onRunRef = useRef(onRun);
  onChangeRef.current = onChange;
  onSelectionChangeRef.current = onSelectionChange;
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
      return selectedText(editor, model) || model.getValue();
    },
    selectedText() {
      const editor = instance.current;
      const model = editor?.getModel();
      return editor && model ? selectedText(editor, model) : "";
    },
    replaceAll(text) {
      const editor = instance.current;
      const model = editor?.getModel();
      if (!editor || !model) return;
      editor.pushUndoStop();
      editor.executeEdits("gideon-assistant", [{ range: model.getFullModelRange(), text, forceMoveMarkers: true }]);
      editor.pushUndoStop();
      editor.focus();
    },
    replaceSelection(text) {
      const editor = instance.current;
      const model = editor?.getModel();
      const selection = editor?.getSelections()?.find((item) => !item.isEmpty());
      if (!editor || !model || !selection) return false;
      editor.pushUndoStop();
      editor.executeEdits("gideon-assistant", [{ range: selection, text, forceMoveMarkers: true }]);
      editor.pushUndoStop();
      editor.focus();
      return true;
    },
    async replaceAllAnimated(text) {
      const editor = instance.current;
      const model = editor?.getModel();
      if (!editor || !model) return false;
      return animateReplacement(editor, model, model.getFullModelRange(), text);
    },
    async replaceSelectionAnimated(text) {
      const editor = instance.current;
      const model = editor?.getModel();
      const selection = editor?.getSelections()?.find((item) => !item.isEmpty());
      if (!editor || !model || !selection) return false;
      return animateReplacement(editor, model, selection, text);
    },
  }), []);

  useLayoutEffect(() => {
    const node = host.current;
    if (!node) {
      return;
    }
    const monaco = ensureMonaco();
    openEditors += 1;
    let model = sharedModels.get(modelId);
    if (!model || model.isDisposed()) {
      model = monaco.editor.createModel(value, language);
      sharedModels.set(modelId, model);
    }
    attachedId.current = modelId;
    const editor: SqlCodeEditor = monaco.editor.create(node, {
      model,
      contextmenu: false,
      theme: currentEditorTheme(),
      minimap: { enabled: false },
      fontSize: 13,
      fontFamily: "Cascadia Code, Cascadia Mono, ui-monospace, monospace",
      automaticLayout: true,
      fixedOverflowWidgets: true,
      quickSuggestions: { other: true, comments: false, strings: false },
      suggest: { filterGraceful: true, previewMode: "subwordSmart" },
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
      bracketPairColorization: { enabled: true, independentColorPoolPerBracketType: false },
      guides: { bracketPairs: "active", bracketPairsHorizontal: "active", highlightActiveBracketPair: true },
      matchBrackets: "always",
    });
    instance.current = editor;
    const placeCursor = () => {
      if (!autoFocus || node.closest(".is-hidden")) return true;
      if (document.querySelector("[aria-modal='true']")) return false;
      const current = document.activeElement;
      if (current instanceof HTMLElement && current.getAttribute("role") === "tab") return true;
      editor.focus();
      return true;
    };
    let cursorWatch: MutationObserver | undefined;
    if (!placeCursor()) {
      cursorWatch = new MutationObserver(() => {
        if (placeCursor()) cursorWatch?.disconnect();
      });
      cursorWatch.observe(document.body, { childList: true, subtree: true });
    }
    monaco.editor.setTheme(currentEditorTheme());
    const editorKey = editor.getId();
    editor.createContextKey("gideonEditorId", editorKey);
    const mine = `gideonEditorId == '${editorKey}'`;
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
      if (!editor.hasTextFocus()) return;
      onRunRef.current();
    }, `editorTextFocus && ${mine}`);
    const breakLine = () => {
      if (!editor.hasTextFocus()) return;
      const model = editor.getModel();
      const selections = editor.getSelections();
      if (!model || !selections?.length) return;
      const ordered = [...selections].sort((left, right) =>
        right.startLineNumber - left.startLineNumber || right.startColumn - left.startColumn);
      const cursors: { lineNumber: number; column: number }[] = [];
      for (const selection of ordered) {
        const normalized = model.getValue().replaceAll("\r\n", "\n");
        const offset = normalized.split("\n").slice(0, selection.startLineNumber - 1)
          .reduce((sum, item) => sum + item.length + 1, 0) + selection.startColumn - 1;
        const insertion = enterInsertion(normalized, offset);
        const removed = model.getValueInRange(selection);
        const origin = selection.getStartPosition();
        editor.executeEdits("gideon-enter", [{ range: selection, text: insertion.text, forceMoveMarkers: true }]);
        const added = insertion.text.split("\n").length - removed.split("\n").length;
        for (const cursor of cursors) cursor.lineNumber += added;
        let lineNumber = origin.lineNumber;
        let column = origin.column;
        for (let index = 0; index < insertion.cursor; index++) {
          if (insertion.text[index] === "\n") {
            lineNumber++;
            column = 1;
          } else column++;
        }
        cursors.push({ lineNumber, column });
      }
      editor.setSelections(cursors.map((position) => ({
        selectionStartLineNumber: position.lineNumber,
        selectionStartColumn: position.column,
        positionLineNumber: position.lineNumber,
        positionColumn: position.column,
      })));
    };
    const editing = `editorTextFocus && !suggestWidgetVisible && ${mine}`;
    editor.addCommand(monaco.KeyCode.Enter, breakLine, editing);
    editor.addCommand(monaco.KeyMod.Shift | monaco.KeyCode.Enter, breakLine, editing);
    const addCursor = (action: string) => () => {
      if (!editor.hasTextFocus()) return;
      editor.trigger("gideon", action, null);
    };
    editor.addCommand(
      monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.UpArrow,
      addCursor("editor.action.insertCursorAbove"),
      mine,
    );
    editor.addCommand(
      monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.DownArrow,
      addCursor("editor.action.insertCursorBelow"),
      mine,
    );
    const subscription = editor.onDidChangeModelContent(() => {
      onChangeRef.current(editor.getValue());
    });
    const selectionSubscription = editor.onDidChangeCursorSelection(() => {
      const currentModel = editor.getModel();
      if (currentModel) onSelectionChangeRef.current?.(selectedText(editor, currentModel));
    });
    return () => {
      cursorWatch?.disconnect();
      instance.current = null;
      subscription.dispose();
      selectionSubscription.dispose();
      editor.setModel(null);
      attachedId.current = null;
      editor.dispose();
      openEditors -= 1;
      if (openEditors > 0) return;
      for (const item of sharedModels.values()) item.dispose();
      sharedModels.clear();
      sharedViews.clear();
    };
    // O editor vive enquanto a área de consulta está aberta. Cada aba guarda o próprio modelo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => {
    const editor = instance.current;
    if (!editor) return;
    const monaco = ensureMonaco();
    const previous = attachedId.current;
    if (previous && previous !== modelId) {
      const state = editor.saveViewState();
      if (state) sharedViews.set(previous, state);
    }
    let model = sharedModels.get(modelId);
    if (!model || model.isDisposed()) {
      model = monaco.editor.createModel(value, language);
      sharedModels.set(modelId, model);
    } else {
      if (model.getLanguageId() !== language) monaco.editor.setModelLanguage(model, language);
      if (model.getValue() !== value) model.setValue(value);
    }
    if (editor.getModel() !== model) {
      editor.setModel(model);
      const state = sharedViews.get(modelId);
      if (state) editor.restoreViewState(state);
      else editor.setPosition({ lineNumber: 1, column: 1 });
      if (autoFocus && !host.current?.closest(".is-hidden") && !document.querySelector("[aria-modal='true']")) {
        const current = document.activeElement;
        if (!(current instanceof HTMLElement && current.getAttribute("role") === "tab")) editor.focus();
      }
    }
    attachedId.current = modelId;
    const live = new Set((retainedModelIds ?? modelId).split("\n").filter(Boolean));
    live.add(modelId);
    for (const [id, item] of sharedModels) {
      if (live.has(id) || item.isDisposed()) continue;
      sharedViews.delete(id);
      sharedModels.delete(id);
      item.dispose();
    }
  }, [autoFocus, language, modelId, retainedModelIds, value]);

  useLayoutEffect(() => {
    if (instance.current) setEditorContext(instance.current, context);
  }, [context]);

  return <div className="sql-editor" ref={host} />;
}

function selectedText(editor: SqlCodeEditor, model: SqlModel): string {
  const selections = (editor.getSelections() ?? []).filter((item) => !item.isEmpty());
  if (selections.length === 0) return "";
  return selections
    .slice()
    .sort((left, right) => left.startLineNumber - right.startLineNumber || left.startColumn - right.startColumn)
    .map((item) => model.getValueInRange(item))
    .join("\n");
}
