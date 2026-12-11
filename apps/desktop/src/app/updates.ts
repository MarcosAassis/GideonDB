import { getVersion } from "@tauri-apps/api/app";
import { isTauri } from "@tauri-apps/api/core";
import { confirm } from "@tauri-apps/plugin-dialog";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { useCallback, useEffect, useRef, useState } from "react";

type UpdateState =
  | { phase: "idle" | "checking" | "current" | "check-error" }
  | { phase: "available" | "confirming" | "installing" | "install-error"; version: string }
  | { phase: "downloading"; version: string; percent: number | null };

export function useAppUpdate(enabled = import.meta.env.PROD && isTauri() && /Windows/i.test(navigator.userAgent)) {
  const [state, setState] = useState<UpdateState>({ phase: "idle" });
  const [installedVersion, setInstalledVersion] = useState<string>();
  const mounted = useRef(false);
  const running = useRef(false);
  const resource = useRef<Update | null>(null);

  const checkForUpdate = useCallback(async (manual = false) => {
    if (!enabled || running.current) return;
    running.current = true;
    setState({ phase: "checking" });
    const previous = resource.current;
    resource.current = null;
    if (previous) void previous.close().catch(() => undefined);
    try {
      const update = await check({ timeout: 8_000 });
      if (!mounted.current) {
        await update?.close();
        return;
      }
      resource.current = update;
      setState(update ? { phase: "available", version: update.version } : { phase: "current" });
    } catch {
      if (mounted.current) setState({ phase: manual ? "check-error" : "idle" });
    } finally {
      running.current = false;
    }
  }, [enabled]);

  useEffect(() => {
    mounted.current = true;
    if (enabled) {
      void getVersion().then((version) => {
        if (mounted.current) setInstalledVersion(version);
      }).catch(() => undefined);
      void checkForUpdate();
    }
    return () => {
      mounted.current = false;
      const update = resource.current;
      resource.current = null;
      if (update) void update.close().catch(() => undefined);
    };
  }, [enabled, checkForUpdate]);

  async function installUpdate() {
    const update = resource.current;
    if (!update || running.current) return;
    running.current = true;
    const { version } = update;
    setState({ phase: "confirming", version });
    try {
      const accepted = await confirm(
        `Instalar o GideonDB ${version}? O aplicativo vai fechar durante a instalação. Salve suas consultas antes de continuar.`,
        { title: "Atualização do GideonDB", okLabel: "Instalar", cancelLabel: "Agora não" },
      );
      if (!mounted.current) return;
      if (!accepted) {
        setState({ phase: "available", version });
        return;
      }

      let total: number | undefined;
      let received = 0;
      setState({ phase: "downloading", version, percent: null });
      // O instalador NSIS verifica a assinatura, fecha o app e o Node desta instalação, e substitui os arquivos.
      await update.downloadAndInstall((event) => {
        if (!mounted.current) return;
        if (event.event === "Started") {
          total = event.data.contentLength;
        } else if (event.event === "Progress") {
          received += event.data.chunkLength;
          setState({ phase: "downloading", version, percent: total ? Math.min(100, Math.floor(received / total * 100)) : null });
        } else {
          setState({ phase: "installing", version });
        }
      }, { timeout: 300_000 });
    } catch {
      if (mounted.current) setState({ phase: "install-error", version });
    } finally {
      running.current = false;
    }
  }

  const canInstall = state.phase === "available" || state.phase === "install-error";
  const busy = state.phase === "checking" || state.phase === "confirming" ||
    state.phase === "downloading" || state.phase === "installing";
  return { enabled, installedVersion, state, canInstall, busy, checkForUpdate, installUpdate };
}

export type AppUpdate = ReturnType<typeof useAppUpdate>;

export function updateStatus(state: AppUpdate["state"]) {
  switch (state.phase) {
    case "checking": return "Verificando atualizações…";
    case "current": return "O GideonDB está atualizado.";
    case "check-error": return "Não foi possível verificar atualizações. Confira sua conexão e tente novamente.";
    case "available": return `GideonDB ${state.version} disponível`;
    case "confirming": return "Aguardando confirmação…";
    case "downloading": return state.percent === null ? "Baixando atualização…" : `Baixando atualização… ${state.percent}%`;
    case "installing": return "Verificando atualização e iniciando a instalação…";
    case "install-error": return "Não foi possível instalar a atualização. Tente novamente em Configurações.";
    case "idle": return null;
  }
}
