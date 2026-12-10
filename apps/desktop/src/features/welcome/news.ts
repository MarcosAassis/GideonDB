/** Mostra o aviso quando esta versão ainda não foi dispensada. */
export function shouldShowNews(seen: string | null | undefined, version: string | undefined): boolean {
  return typeof version === "string" && version.length > 0 && seen !== version;
}
