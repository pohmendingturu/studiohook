import { createPortal } from 'react-dom';
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import './GlideSelect.css';

export interface GlideSelectOption {
  value: string;
  label: string;
  tag?: string;
}

export interface GlideSelectProps {
  options: GlideSelectOption[];
  value?: string;
  defaultValue?: string;
  onChange?: (value: string, option: GlideSelectOption) => void;
  placeholder?: string;
  showTags?: boolean;
  accentColor?: string;
  surfaceColor?: string;
  highlightColor?: string;
  textColor?: string;
  size?: 'sm' | 'md' | 'lg';
  radius?: number;
  menuWidth?: number;
  placement?: 'top' | 'bottom';
  align?: 'left' | 'right';
  popDuration?: number;
  glideDuration?: number;
  rememberPosition?: boolean;
  disabled?: boolean;
  ariaLabel: string;
  className?: string;
}

type Phase = 'closed' | 'open' | 'closing';

interface MenuPosition {
  top: number;
  left: number;
  width: number;
  side: 'top' | 'bottom';
  maxHeight: number;
}

const SIZE_METRICS = {
  sm: { trigger: 32, row: 30, font: 13 },
  md: { trigger: 38, row: 34, font: 13 },
  lg: { trigger: 44, row: 40, font: 14 },
} as const;
const MENU_GAP = 6;
const VIEWPORT_GAP = 8;

export default function GlideSelect({
  options,
  value,
  defaultValue,
  onChange,
  placeholder = 'Pilih…',
  showTags = true,
  accentColor = 'var(--gb-fg-bright)',
  surfaceColor = 'var(--surface-sidebar)',
  highlightColor = 'var(--surface-hover)',
  textColor = 'var(--gb-fg)',
  size = 'md',
  radius = 9999,
  menuWidth = 200,
  placement = 'bottom',
  align = 'left',
  popDuration = 160,
  glideDuration = 180,
  rememberPosition = true,
  disabled = false,
  ariaLabel,
  className = '',
}: GlideSelectProps) {
  const id = useId();
  const [internalValue, setInternalValue] = useState(defaultValue ?? '');
  const currentValue = value ?? internalValue;
  const selectedIndex = options.findIndex((option) => option.value === currentValue);
  const [phase, setPhase] = useState<Phase>('closed');
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [position, setPosition] = useState<MenuPosition>({ top: 0, left: 0, width: menuWidth, side: placement, maxHeight: 300 });
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const closeTimerRef = useRef<number | null>(null);
  const activeIndexRef = useRef(activeIndex);
  const metrics = SIZE_METRICS[size];
  activeIndexRef.current = activeIndex;
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  const close = (animate: boolean) => {
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    setActiveIndex(null);
    if (!animate) {
      setPhase('closed');
      return;
    }
    setPhase('closing');
    closeTimerRef.current = window.setTimeout(() => setPhase('closed'), Math.max(0, popDuration));
  };

  const open = (viaKeyboard: boolean) => {
    if (disabled || options.length === 0) return;
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : viaKeyboard ? 0 : null);
    setPhase('open');
  };

  const pick = (index: number) => {
    const option = options[index];
    if (!option) return;
    if (option.value !== currentValue) {
      if (value === undefined) setInternalValue(option.value);
      onChange?.(option.value, option);
    }
    close(true);
    triggerRef.current?.focus({ preventScroll: true });
  };

  const updatePosition = () => {
    const trigger = triggerRef.current;
    const menu = menuRef.current;
    if (!trigger || !menu) return;
    const rect = trigger.getBoundingClientRect();
    const maxWidth = Math.max(0, window.innerWidth - VIEWPORT_GAP * 2);
    const width = Math.min(Math.max(menuWidth, rect.width), maxWidth);
    const left = align === 'right'
      ? Math.max(VIEWPORT_GAP, Math.min(window.innerWidth - VIEWPORT_GAP - width, rect.right - width))
      : Math.max(VIEWPORT_GAP, Math.min(window.innerWidth - VIEWPORT_GAP - width, rect.left));
    const roomBelow = Math.max(0, window.innerHeight - rect.bottom - MENU_GAP - VIEWPORT_GAP);
    const roomAbove = Math.max(0, rect.top - MENU_GAP - VIEWPORT_GAP);
    const menuHeight = menu.scrollHeight;
    let side = placement;
    if (placement === 'bottom' && menuHeight > roomBelow && roomAbove > roomBelow) side = 'top';
    if (placement === 'top' && menuHeight > roomAbove && roomBelow > roomAbove) side = 'bottom';
    const available = side === 'bottom' ? roomBelow : roomAbove;
    const top = side === 'bottom' ? rect.bottom + MENU_GAP : rect.top - MENU_GAP - Math.min(menuHeight, available);
    setPosition({ top, left, width, side, maxHeight: Math.max(metrics.row, available) });
  };

  useLayoutEffect(() => {
    if (phase !== 'open') return undefined;
    updatePosition();
    const onViewportChange = () => updatePosition();
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);
    return () => {
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
    };
  }, [phase, menuWidth, placement, align, metrics.row, options.length]);

  useEffect(() => {
    if (phase === 'closed') return undefined;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || rootRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      close(true);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [phase]);

  useEffect(() => {
    if (disabled && phase !== 'closed') close(false);
  }, [disabled]);

  useEffect(() => () => {
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
  }, []);

  const moveActive = (next: number) => {
    if (options.length === 0) return;
    setActiveIndex(Math.max(0, Math.min(options.length - 1, next)));
  };

  const onTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (phase !== 'open') {
      if (['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(event.key)) {
        event.preventDefault();
        open(true);
      }
      return;
    }
    const currentIndex = activeIndex ?? Math.max(0, selectedIndex);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      moveActive(currentIndex + (event.key === 'ArrowDown' ? 1 : -1));
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      moveActive(event.key === 'Home' ? 0 : options.length - 1);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      pick(currentIndex);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close(false);
    } else if (event.key === 'Tab') {
      close(false);
    } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const start = currentIndex + 1;
      for (let offset = 0; offset < options.length; offset += 1) {
        const index = (start + offset) % options.length;
        if (options[index].label.toLocaleLowerCase().startsWith(event.key.toLocaleLowerCase())) {
          event.preventDefault();
          moveActive(index);
          break;
        }
      }
    }
  };

  const onListPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const bounds = event.currentTarget.getBoundingClientRect();
    const index = Math.floor((event.clientY - bounds.top) / (metrics.row + 1));
    if (index >= 0 && index < options.length) setActiveIndex(index);
  };

  const onListPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const index = Math.floor((event.clientY - bounds.top) / (metrics.row + 1));
    setActiveIndex(index >= 0 && index < options.length ? index : null);
  };

  const onListPointerUp = (event: ReactPointerEvent<HTMLDivElement>, cancelled = false) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    const index = activeIndexRef.current;
    if (!cancelled && index !== null) pick(index);
  };

  const styles = {
    '--gs-accent': accentColor,
    '--gs-surface': surfaceColor,
    '--gs-highlight': highlightColor,
    '--gs-text': textColor,
    '--gs-radius': `${radius}px`,
    '--gs-trigger-height': `${metrics.trigger}px`,
    '--gs-row-height': `${metrics.row}px`,
    '--gs-font-size': `${metrics.font}px`,
    '--gs-menu-width': `${menuWidth}px`,
    '--gs-pop-duration': `${popDuration}ms`,
    '--gs-glide-duration': `${glideDuration}ms`,
  } as CSSProperties;
  const menuStyles = {
    ...styles,
    top: `${position.top}px`,
    left: `${position.left}px`,
    width: `${position.width}px`,
    maxHeight: `${position.maxHeight}px`,
    '--gs-origin': position.side === 'bottom' ? 'top left' : 'bottom left',
  } as CSSProperties;

  const menu = phase !== 'closed' ? createPortal(
    <div
      ref={menuRef}
      id={`${id}-list`}
      role="listbox"
      aria-label={ariaLabel}
      className="glide-select__menu"
      data-state={phase === 'open' ? 'open' : 'closed'}
      data-side={position.side}
      style={menuStyles}
    >
      <div
        className="glide-select__list"
        onPointerDown={onListPointerDown}
        onPointerMove={onListPointerMove}
        onPointerUp={(event) => onListPointerUp(event)}
        onPointerCancel={(event) => onListPointerUp(event, true)}
        onLostPointerCapture={(event) => onListPointerUp(event, true)}
        onPointerLeave={(event) => {
          if (event.pointerType === 'mouse' && rememberPosition) return;
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) setActiveIndex(null);
        }}
      >
        <span
          className="glide-select__pill"
          aria-hidden="true"
          style={{ transform: `translateY(${Math.max(0, activeIndex ?? selectedIndex) * (metrics.row + 1)}px)`, opacity: activeIndex === null ? 0 : 1 }}
        />
        {options.map((option, index) => (
          <div
            key={option.value}
            id={`${id}-option-${index}`}
            role="option"
            aria-selected={index === selectedIndex}
            className="glide-select__option"
            data-active={index === activeIndex ? '' : undefined}
            onPointerEnter={(event) => {
              if (event.pointerType === 'mouse') setActiveIndex(index);
            }}
            onClick={(event) => {
              if (event.detail === 0) pick(index);
            }}
          >
            <span className="glide-select__option-label">{option.label}</span>
            {showTags && option.tag ? <span className="glide-select__tag">{option.tag}</span> : null}
            <svg className="glide-select__check" viewBox="0 0 15 15" width="15" height="15" aria-hidden="true">
              <path d="m3 7.5 3 3 6-6" />
            </svg>
          </div>
        ))}
      </div>
    </div>,
    document.body,
  ) : null;

  return (
    <div ref={rootRef} className={`glide-select${className ? ` ${className}` : ''}`} style={styles} data-disabled={disabled ? '' : undefined}>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={phase === 'open'}
        aria-controls={`${id}-list`}
        aria-activedescendant={activeIndex === null ? undefined : `${id}-option-${activeIndex}`}
        disabled={disabled}
        className="glide-select__trigger"
        onClick={() => phase === 'open' ? close(true) : open(false)}
        onKeyDown={onTriggerKeyDown}
      >
        <span className="glide-select__label">{selectedOption?.label ?? placeholder}</span>
        <svg className="glide-select__chevron" viewBox="0 0 15 15" width="15" height="15" aria-hidden="true">
          <path d="m3.5 5.5 4 4 4-4" />
        </svg>
      </button>
      {menu}
    </div>
  );
}
