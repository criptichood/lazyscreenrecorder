import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";

import { nextSelectIndex, type SelectNavigationKey } from "../selectKeyboard";

export interface CustomSelectOption<T extends string = string> {
  value: T;
  label: string;
  description?: string;
}

interface CustomSelectProps<T extends string = string> {
  value: T;
  options: CustomSelectOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  ariaLabel?: string;
  placeholder?: string;
  className?: string;
}

interface MenuPosition {
  left: number;
  width: number;
  maxHeight: number;
  top?: number;
  bottom?: number;
}

export function CustomSelect<T extends string = string>({
  value,
  options,
  onChange,
  disabled = false,
  ariaLabel,
  placeholder = "Select…",
  className = "",
}: CustomSelectProps<T>) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<MenuPosition | null>(null);
  const [activeIndex, setActiveIndex] = useState(-1);
  const listboxId = useId();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLUListElement | null>(null);
  const selectedIndex = options.findIndex((opt) => opt.value === value);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : options[0];

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    const closeOnScroll = (event: Event) => {
      const target = event.target as Node | null;
      if (target && menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const close = () => setOpen(false);
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", closeOnScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", closeOnScroll, true);
    };
  }, [open]);

  const updatePosition = () => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(Math.max(rect.width, 220), window.innerWidth - 16);
    const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8));
    const spaceBelow = window.innerHeight - rect.bottom - 16;
    const spaceAbove = rect.top - 16;
    const opensUp = spaceBelow < 240 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(140, Math.min(300, opensUp ? spaceAbove : spaceBelow));
    setPosition(
      opensUp
        ? {
            left,
            width,
            maxHeight,
            bottom: window.innerHeight - rect.top + 8,
          }
        : {
            left,
            width,
            maxHeight,
            top: rect.bottom + 8,
          },
    );
  };

  useEffect(() => {
    if (open) updatePosition();
  }, [open]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const activeOption = document.getElementById(`${listboxId}-option-${activeIndex}`);
    activeOption?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex, listboxId]);

  useEffect(() => {
    if (!open) return;
    if (options.length === 0) {
      setActiveIndex(-1);
      return;
    }
    setActiveIndex((current) => Math.min(Math.max(current, 0), options.length - 1));
  }, [open, options.length]);

  const openMenu = (initialIndex: number) => {
    if (disabled) return;
    setActiveIndex(Math.max(0, Math.min(initialIndex, options.length - 1)));
    updatePosition();
    setOpen(true);
  };

  const selectOption = (optionValue: T, index: number) => {
    onChange(optionValue);
    setActiveIndex(index);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const handleTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (event.key === "Escape") {
      if (!open) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      return;
    }
    if (event.key === "Tab") {
      if (open) setOpen(false);
      return;
    }
    if (
      event.key === "ArrowDown" ||
      event.key === "ArrowUp" ||
      event.key === "Home" ||
      event.key === "End"
    ) {
      event.preventDefault();
      if (!open) {
        const initial =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? options.length - 1
              : selectedIndex >= 0
                ? selectedIndex
                : event.key === "ArrowUp"
                  ? options.length - 1
                  : 0;
        openMenu(initial);
        return;
      }
      setActiveIndex((current) =>
        nextSelectIndex(current, options.length, event.key as SelectNavigationKey),
      );
      return;
    }
    if ((event.key === "Enter" || event.key === " ") && open) {
      event.preventDefault();
      event.stopPropagation();
      const option = options[activeIndex] ?? options[selectedIndex] ?? options[0];
      if (option) {
        selectOption(option.value, options.indexOf(option));
      }
    }
  };

  const toggleOpen = () => {
    if (disabled) return;
    if (open) {
      setOpen(false);
      return;
    }
    openMenu(selectedIndex >= 0 ? selectedIndex : 0);
  };

  const portalTarget =
    typeof document === "undefined" ? null : document.querySelector(".lsr-studio") ?? document.body;

  return (
    <div ref={rootRef} className={`lsr-select-root ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={
          open && activeIndex >= 0 ? `${listboxId}-option-${activeIndex}` : undefined
        }
        aria-label={ariaLabel}
        onClick={toggleOpen}
        onKeyDown={handleTriggerKeyDown}
        className={`lsr-select-trigger ${open ? "is-open" : ""}`}
      >
        <span className="lsr-select-value" title={selected?.label ?? placeholder}>
          {selected?.label ?? placeholder}
        </span>
        <ChevronDown className="icon" />
      </button>

      {open &&
        position &&
        portalTarget &&
        createPortal(
          <ul
            ref={menuRef}
            id={listboxId}
            role="listbox"
            aria-label={ariaLabel}
            className="lsr-select-menu"
            style={{
              left: position.left,
              width: position.width,
              maxHeight: position.maxHeight,
              ...(position.top !== undefined ? { top: position.top } : {}),
              ...(position.bottom !== undefined ? { bottom: position.bottom } : {}),
            }}
          >
            {options.map((opt, index) => {
              const isActive = opt.value === value;
              const isHighlighted = activeIndex === index;
              return (
                <li key={opt.value} role="presentation">
                  <button
                    id={`${listboxId}-option-${index}`}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    aria-selected={isActive}
                    onPointerEnter={() => setActiveIndex(index)}
                    onClick={() => selectOption(opt.value, index)}
                    className={`lsr-select-option ${isActive ? "is-active" : ""} ${
                      isHighlighted ? "is-highlighted" : ""
                    }`}
                  >
                    <span className="lsr-select-copy">
                      <span className="lsr-select-label">{opt.label}</span>
                      {opt.description && <small>{opt.description}</small>}
                    </span>
                    {isActive && <Check className="icon" />}
                  </button>
                </li>
              );
            })}
          </ul>,
          portalTarget,
        )}
    </div>
  );
}
