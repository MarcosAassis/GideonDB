/** Mostra uma duração em segundos, com precisão de milissegundo abaixo de 10 s. */
export function formatDuration(ms: number): string {
  const seconds = ms / 1000;
  const text = seconds.toLocaleString("pt-BR", {
    maximumFractionDigits: seconds >= 10 ? 1 : 3,
    minimumFractionDigits: 0,
  });
  return `${text} s`;
}
