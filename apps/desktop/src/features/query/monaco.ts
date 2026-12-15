import { engineKeywords } from "@gideondb/dialects";
import * as monaco from "monaco-editor/editor/editor.api.js";
import "monaco-editor/editor/contrib/clipboard/browser/clipboard.js";
import "monaco-editor/editor/contrib/comment/browser/comment.js";
import "monaco-editor/editor/contrib/find/browser/findController.js";
import "monaco-editor/editor/contrib/multicursor/browser/multicursor.js";
import "monaco-editor/editor/contrib/suggest/browser/suggestController.js";
import "monaco-editor/editor/contrib/wordOperations/browser/wordOperations.js";
import editorWorker from "monaco-editor/editor/editor.worker?worker";
import "../../../node_modules/monaco-editor/min/vs/editor/editor.main.css";
import { completeSql, type CompletionContext } from "./autocomplete";

const modelContexts = new WeakMap<monaco.editor.ITextModel, CompletionContext>();

export function setEditorContext(editor: SqlCodeEditor, context: CompletionContext) {
  const model = editor.getModel();
  if (!model || modelContexts.get(model) === context) return;
  modelContexts.set(model, context);
  editor.trigger("gideon", "hideSuggestWidget", null);
}

export type SqlCodeEditor = monaco.editor.IStandaloneCodeEditor;

function preferredTheme(): "gideon-dark" | "gideon-light" {
  const explicit = document.documentElement.dataset.theme;
  if (explicit === "light") {
    return "gideon-light";
  }
  if (explicit === "dark") {
    return "gideon-dark";
  }
  return window.matchMedia("(prefers-color-scheme: light)").matches ? "gideon-light" : "gideon-dark";
}

let ready = false;

export function ensureMonaco(): typeof monaco {
  if (ready) {
    return monaco;
  }
  ready = true;
  globalThis.MonacoEnvironment = {
    getWorker() {
      return new editorWorker();
    },
  };

  const pairs = {
    brackets: [["(", ")"], ["[", "]"], ["{", "}"]] as [string, string][],
    autoClosingPairs: [
      { open: "(", close: ")" },
      { open: "[", close: "]" },
      { open: "{", close: "}" },
      { open: "'", close: "'", notIn: ["string", "comment"] },
      { open: "\"", close: "\"", notIn: ["string", "comment"] },
      { open: "`", close: "`", notIn: ["string", "comment"] },
      { open: "/*", close: "*/" },
    ],
    surroundingPairs: [
      { open: "(", close: ")" },
      { open: "[", close: "]" },
      { open: "{", close: "}" },
      { open: "'", close: "'" },
      { open: "\"", close: "\"" },
      { open: "`", close: "`" },
    ],
  };
  monaco.languages.register({ id: "sql" });
  monaco.languages.setLanguageConfiguration("sql", {
    comments: { lineComment: "--", blockComment: ["/*", "*/"] },
    ...pairs,
  });
  if (!monaco.languages.getLanguages().some((language) => language.id === "plaintext")) {
    monaco.languages.register({ id: "plaintext" });
  }
  monaco.languages.setLanguageConfiguration("plaintext", pairs);
  monaco.languages.setMonarchTokensProvider("sql", {
    ignoreCase: true,
    keywords: [...new Set(Object.values(engineKeywords).flat())],
    tokenizer: {
      root: [
        [/--.*$/, "comment"],
        [/\/\*/, "comment", "@block"],
        [/'/, "string", "@string"],
        [/\$[A-Za-z0-9_]*\$/, "string", "@dollar"],
        [/"/, "identifier", "@quoted"],
        [/`/, "identifier", "@backtick"],
        [/\d+(?:\.\d+)?/, "number"],
        [/[A-Za-z_][\w$]*/, { cases: { "@keywords": "keyword", "@default": "identifier" } }],
      ],
      block: [
        [/\*\//, "comment", "@pop"],
        [/./, "comment"],
      ],
      string: [
        [/''/, "string"],
        [/'/, "string", "@pop"],
        [/./, "string"],
      ],
      dollar: [
        [/\$[A-Za-z0-9_]*\$/, "string", "@pop"],
        [/./, "string"],
      ],
      quoted: [
        [/""/, "identifier"],
        [/"/, "identifier", "@pop"],
        [/./, "identifier"],
      ],
      backtick: [
        [/``/, "identifier"],
        [/`/, "identifier", "@pop"],
        [/./, "identifier"],
      ],
    },
  });

  monaco.languages.registerCompletionItemProvider("sql", {
    triggerCharacters: [".", " ", '"', "[", "`"],
    async provideCompletionItems(model, position, _, token) {
      const context = modelContexts.get(model);
      if (!context) return { suggestions: [] };
      const version = model.getVersionId();
      const stillCurrent = () => !token.isCancellationRequested && !model.isDisposed() &&
        model.getVersionId() === version && modelContexts.get(model) === context && context.scope?.valid !== false;
      const { items, start, end, incomplete } = await completeSql(model.getValue(), model.getOffsetAt(position), context, stillCurrent);
      if (!stillCurrent()) return { suggestions: [] };
      const from = model.getPositionAt(start);
      const to = model.getPositionAt(end);
      const range = { startLineNumber: from.lineNumber, startColumn: from.column, endLineNumber: to.lineNumber, endColumn: to.column };
      const kinds = monaco.languages.CompletionItemKind;
      const completionKinds = { keyword: kinds.Keyword, database: kinds.Module, schema: kinds.Module, table: kinds.Class, column: kinds.Field };
      return {
        incomplete,
        suggestions: items.map((item, index) => ({
          ...item,
          kind: completionKinds[item.kind],
          range,
          sortText: String(index).padStart(3, "0"),
        })),
      };
    },
  });

  monaco.editor.defineTheme("gideon-dark", {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "keyword", foreground: "2f8fff" },
      { token: "string", foreground: "e7c27a" },
      { token: "comment", foreground: "6d82a0" },
      { token: "number", foreground: "8eb6e8" },
    ],
    colors: {
      "editor.background": "#070d18",
      "editor.foreground": "#e8f1fb",
      "editorLineNumber.foreground": "#6d82a0",
      "editor.selectionBackground": "#2f8fff44",
      "editor.lineHighlightBackground": "#121c30",
      "editorSuggestWidget.background": "#121c30",
      "editorSuggestWidget.foreground": "#e8f1fb",
      "editorSuggestWidget.selectedBackground": "#1d4e89",
      "editorSuggestWidget.highlightForeground": "#8eb6e8",
      "editorSuggestWidget.border": "#243656",
      ...bracketColors(["#c792ea", "#82aaff", "#c3e88d", "#f78c6c", "#89ddff", "#ffcb6b"], "#ff5370"),
    },
  });
  monaco.editor.defineTheme("gideon-light", {
    base: "vs",
    inherit: true,
    rules: [
      { token: "keyword", foreground: "0d63c4" },
      { token: "string", foreground: "8a5a12" },
      { token: "comment", foreground: "73849a" },
      { token: "number", foreground: "0d63c4" },
    ],
    colors: {
      "editor.background": "#ffffff",
      "editor.foreground": "#122033",
      "editorLineNumber.foreground": "#73849a",
      "editor.selectionBackground": "#0d63c422",
      "editor.lineHighlightBackground": "#f3f6fb",
      "editorSuggestWidget.background": "#ffffff",
      "editorSuggestWidget.foreground": "#122033",
      "editorSuggestWidget.selectedBackground": "#d6e6f8",
      "editorSuggestWidget.highlightForeground": "#0d63c4",
      "editorSuggestWidget.border": "#d0dced",
      ...bracketColors(["#7c4dff", "#1565c0", "#2e7d32", "#e65100", "#00838f", "#f9a825"], "#d32f2f"),
    },
  });
  monaco.editor.setTheme(preferredTheme());

  const apply = () => monaco.editor.setTheme(preferredTheme());
  window.matchMedia("(prefers-color-scheme: light)").addEventListener("change", apply);
  new MutationObserver(apply).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  return monaco;
}

function bracketColors(levels: string[], missing: string): Record<string, string> {
  const colors: Record<string, string> = {
    "editorBracketHighlight.unexpectedBracket.foreground": missing,
  };
  levels.forEach((color, index) => {
    const level = index + 1;
    colors[`editorBracketHighlight.foreground${level}`] = color;
    colors[`editorBracketPairGuide.background${level}`] = `${color}55`;
    colors[`editorBracketPairGuide.activeBackground${level}`] = color;
  });
  return colors;
}

export function currentEditorTheme(): "gideon-dark" | "gideon-light" {
  return preferredTheme();
}
