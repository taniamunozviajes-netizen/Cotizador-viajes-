/**
 * Plataforma del usuario para atajos de teclado. La usuaria trabaja en Windows:
 * mostrar "⌘" ahí es mentir. Todo atajo visible pasa por `modKey()`.
 */

/** Detecta Mac a partir de un string de plataforma/userAgent (inyectable para tests). */
export function isMacPlatform(platform: string): boolean {
  return /mac|iphone|ipad|ipod/i.test(platform);
}

/** `true` en Mac. En el servidor (sin navigator) asume no-Mac. */
export function isMac(): boolean {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  return isMacPlatform(nav.userAgentData?.platform ?? nav.platform ?? nav.userAgent ?? "");
}

/** Símbolo de la tecla modificadora principal: "⌘" en Mac, "Ctrl" en el resto. */
export function modKey(mac: boolean = isMac()): string {
  return mac ? "⌘" : "Ctrl";
}

/** Rótulo legible de un atajo, p. ej. `shortcutLabel("K")` → "Ctrl K" / "⌘ K". */
export function shortcutLabel(key: string, opts: { shift?: boolean; mac?: boolean } = {}): string {
  const mac = opts.mac ?? isMac();
  const parts = [modKey(mac)];
  if (opts.shift) parts.push(mac ? "⇧" : "Shift");
  parts.push(key);
  return parts.join(" ");
}
