export interface HotkeyDefaults {
  snip_hotkey: string;
  record_hotkey: string;
  quick_menu_hotkey: string;
}

export interface HotkeyKeyEventLike {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

const MODIFIER_KEYS = new Set(["Meta", "Control", "Alt", "Shift", "CapsLock"]);

export function defaultHotkeys(isMac: boolean): HotkeyDefaults {
  return isMac
    ? {
        snip_hotkey: "Cmd+Option+S",
        record_hotkey: "Cmd+Option+R",
        quick_menu_hotkey: "Cmd+Option+M",
      }
    : {
        snip_hotkey: "Ctrl+Shift+S",
        record_hotkey: "Ctrl+Shift+R",
        quick_menu_hotkey: "Ctrl+Shift+M",
      };
}

export function formatHotkeyTokens(value: string, isMac: boolean): string[] {
  if (!value.trim()) return [];
  return value
    .split("+")
    .map((token) => token.trim())
    .filter(Boolean)
    .map((token) => {
      const upper = token.toUpperCase();
      if (isMac) {
        if (upper === "CMD" || upper === "COMMAND" || upper === "SUPER" || upper === "CMDORCTRL" || upper === "CMDORCONTROL" || upper === "COMMANDORCONTROL" || upper === "COMMANDORCTRL") return "⌘";
        if (upper === "CTRL" || upper === "CONTROL" || upper === "CTRLORCMD") return "⌃";
        if (upper === "OPTION" || upper === "ALT") return "⌥";
        if (upper === "SHIFT") return "⇧";
        return token.length === 1 ? token.toUpperCase() : token;
      }
      if (upper === "CMD" || upper === "COMMAND" || upper === "SUPER") return "Win";
      if (upper === "OPTION" || upper === "ALT") return "Alt";
      if (upper === "CTRL" || upper === "CONTROL") return "Ctrl";
      if (upper === "SHIFT") return "Shift";
      if (upper === "CMDORCTRL" || upper === "CMDORCONTROL" || upper === "COMMANDORCONTROL" || upper === "COMMANDORCTRL") return "Ctrl";
      return token.length === 1 ? token.toUpperCase() : token;
    });
}

export function formatHotkeyLabel(value: string, isMac: boolean): string {
  const tokens = formatHotkeyTokens(value, isMac);
  return isMac ? tokens.join("") : tokens.join(" + ");
}

function keyTokenFromEvent(event: HotkeyKeyEventLike): string | null {
  const { key, code } = event;
  if (MODIFIER_KEYS.has(key)) return null;
  if (key === " " || code === "Space") return "Space";
  if (key === "Escape" || code === "Escape") return "Escape";
  if (key === "Enter" || code === "Enter" || code === "NumpadEnter") return "Enter";
  if (key === "Tab" || code === "Tab") return "Tab";
  if (key === "Backspace" || code === "Backspace") return "Backspace";
  if (key === "Delete" || code === "Delete") return "Delete";
  if (key.startsWith("Arrow")) return key;
  if (/^F([1-9]|1[0-2])$/.test(key)) return key;
  if (key.length === 1) return key.toUpperCase();
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  return null;
}

export function hotkeyComboFromEventLike(
  event: HotkeyKeyEventLike,
  isMac: boolean,
): { combo: string | null; error: string | null } {
  if (MODIFIER_KEYS.has(event.key)) {
    return { combo: null, error: null };
  }
  const key = keyTokenFromEvent(event);
  if (!key) {
    return { combo: null, error: "That key is not supported for global shortcuts." };
  }
  const hasPrimaryModifier = event.metaKey || event.ctrlKey || event.altKey;
  if (!hasPrimaryModifier) {
    return {
      combo: null,
      error: isMac
        ? "Include at least one modifier: ⌘, ⌃, or ⌥."
        : "Include at least one modifier: Ctrl, Alt, or Win.",
    };
  }
  const parts: string[] = [];
  if (isMac) {
    if (event.metaKey) parts.push("Cmd");
    if (event.ctrlKey) parts.push("Ctrl");
    if (event.altKey) parts.push("Option");
  } else {
    if (event.ctrlKey) parts.push("Ctrl");
    if (event.altKey) parts.push("Alt");
    if (event.metaKey) parts.push("Super");
  }
  if (event.shiftKey) parts.push("Shift");
  parts.push(key);
  return { combo: parts.join("+"), error: null };
}
