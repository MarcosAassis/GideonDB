/** Mostra uma duração em segundos, com precisão de milissegundo abaixo de 10 s. */
export function formatDuration(ms: number): string {
  const seconds = ms / 1000;
  const text = seconds.toLocaleString("pt-BR", {
    maximumFractionDigits: seconds >= 10 ? 1 : 3,
    minimumFractionDigits: 0,
  });
  return `${text} s`;
}

/** Cronômetro da consulta: décimos de segundo, e segundos inteiros a partir de um minuto. */
export function formatClock(ms: number): string {
  const seconds = Math.max(0, ms) / 1000;
  const digits = seconds >= 60 ? 0 : 1;
  const text = seconds.toLocaleString("pt-BR", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  return `${text} s`;
}
