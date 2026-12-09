import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "react";

function windowApi() {
  return isTauri() ? getCurrentWindow() : null;
}

export function WindowControls() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const current = windowApi();
    if (!current) return;
    let active = true;
    const sync = () => current.isMaximized().then((value) => {
      if (active) setMaximized(value);
    }).catch(() => undefined);
    void sync();
    let stop = () => undefined as void;
    void current.onResized(() => void sync()).then((unlisten) => {
      if (active) stop = unlisten;
      else unlisten();
    }).catch(() => undefined);
    return () => {
      active = false;
      stop();
    };
  }, []);

  return (
    <div className="window-controls" role="group" aria-label="Controles da janela">
      <button type="button" aria-label="Minimizar" title="Minimizar" onClick={() => void windowApi()?.minimize()}>
        <span aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label={maximized ? "Restaurar" : "Maximizar"}
        title={maximized ? "Restaurar" : "Maximizar"}
        data-maximized={maximized ? "" : undefined}
        onClick={() => void windowApi()?.toggleMaximize()}
      >
        <span aria-hidden="true" />
      </button>
      <button type="button" className="window-close" aria-label="Fechar" title="Fechar" onClick={() => void windowApi()?.close()}>
        <span aria-hidden="true" />
      </button>
    </div>
  );
}

export function startWindowDrag() {
  void windowApi()?.startDragging().catch(() => undefined);
}

export function toggleWindowMaximize() {
  void windowApi()?.toggleMaximize().catch(() => undefined);
}
