import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import './ScrubField.css';

export type ScrubFieldSize = 'sm' | 'md' | 'lg';

export interface ScrubFieldProps {
  label?: string;
  ariaLabel: string;
  suffix?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  size?: ScrubFieldSize;
  sensitivity?: number;
  rubberReach?: number;
  returnDuration?: number;
  coarseMultiplier?: number;
  fineMultiplier?: number;
  showDelta?: boolean;
  showDirty?: boolean;
  showFill?: boolean;
  accent?: string;
  chipColor?: string;
  disabled?: boolean;
  onChange: (value: number) => void;
  onCommit?: (value: number) => void;
  className?: string;
}

interface DragState {
  pointerId: number;
  startX: number;
  startValue: number;
  lastValue: number;
  moved: boolean;
}

const SIZE_HEIGHT: Record<ScrubFieldSize, number> = { sm: 30, md: 34, lg: 42 };
const clamp = (number: number, min: number, max: number) => Math.min(max, Math.max(min, number));
const decimals = (number: number) => {
  const text = String(number);
  return text.includes('.') ? text.length - text.indexOf('.') - 1 : 0;
};

export default function ScrubField({
  label = '',
  ariaLabel,
  suffix = '',
  value,
  min,
  max,
  step = 1,
  size = 'md',
  sensitivity = 4,
  rubberReach = 8,
  returnDuration = 300,
  coarseMultiplier = 10,
  fineMultiplier = 0.1,
  showDelta = true,
  showDirty = false,
  showFill = true,
  accent = 'var(--gb-fg)',
  chipColor = 'var(--surface-sidebar)',
  disabled = false,
  onChange,
  onCommit,
  className = '',
}: ScrubFieldProps) {
  const [dragVisual, setDragVisual] = useState<{ delta: number; x: number; settling?: boolean } | null>(null);
  const [fillVisual, setFillVisual] = useState(() => clamp(((value - min) / Math.max(Number.EPSILON, max - min)) * 100, 0, 100));
  const dragRef = useRef<DragState | null>(null);
  const controlRef = useRef<HTMLSpanElement>(null);
  const deltaTimerRef = useRef<number | null>(null);
  const fillFrameRef = useRef<number | null>(null);
  const fillVisualRef = useRef(fillVisual);
  const valueRef = useRef(value);
  valueRef.current = value;
  const stepDecimals = decimals(step);
  const format = (number: number) => number.toFixed(stepDecimals);
  const range = Math.max(Number.EPSILON, max - min);
  const fillPercent = clamp(((value - min) / range) * 100, 0, 100);
  const pointerFillPercent = clamp(((valueRef.current - min) / range) * 100, 0, 100);
  const dirty = showDirty && value !== min;
  const height = SIZE_HEIGHT[size];

  useEffect(() => {
    if (fillFrameRef.current !== null) cancelAnimationFrame(fillFrameRef.current);
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      fillVisualRef.current = fillPercent;
      setFillVisual(fillPercent);
      fillFrameRef.current = null;
      return;
    }
    let previousTime = performance.now();
    const animate = (time: number) => {
      const elapsed = Math.max(1, time - previousTime);
      previousTime = time;
      const current = fillVisualRef.current;
      const next = current + (fillPercent - current) * (1 - Math.exp(-elapsed / 70));
      if (Math.abs(fillPercent - next) < 0.08) {
        fillVisualRef.current = fillPercent;
        setFillVisual(fillPercent);
        fillFrameRef.current = null;
        return;
      }
      fillVisualRef.current = next;
      setFillVisual(next);
      fillFrameRef.current = requestAnimationFrame(animate);
    };
    fillFrameRef.current = requestAnimationFrame(animate);
    return () => {
      if (fillFrameRef.current !== null) cancelAnimationFrame(fillFrameRef.current);
      fillFrameRef.current = null;
    };
  }, [fillPercent]);

  useEffect(() => () => {
    if (deltaTimerRef.current !== null) window.clearTimeout(deltaTimerRef.current);
  }, []);

  const commit = (requested: number, finish: boolean) => {
    if (!Number.isFinite(requested)) return;
    const stepped = min + Math.round((requested - min) / step) * step;
    const next = clamp(Number(stepped.toFixed(Math.max(stepDecimals, 4))), min, max);
    const changed = next !== valueRef.current;
    if (changed) {
      valueRef.current = next;
      onChange(next);
    }
    if (finish && changed) onCommit?.(next);
  };

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (disabled || event.button !== 0 || dragRef.current) return;
    event.preventDefault();
    controlRef.current?.focus({ preventScroll: true });
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startValue: valueRef.current,
      lastValue: valueRef.current,
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const distance = event.clientX - drag.startX;
    if (!drag.moved && Math.abs(distance) < 4) return;
    drag.moved = true;
    const multiplier = event.shiftKey ? coarseMultiplier : event.altKey ? fineMultiplier : 1;
    const raw = drag.startValue + Math.trunc(distance / Math.max(1, sensitivity)) * step * multiplier;
    const next = clamp(raw, min, max);
    if (next !== drag.lastValue) {
      drag.lastValue = next;
      commit(next, false);
    }
    const reach = Math.max(0, rubberReach / 100) * range;
    const shown = raw < min && reach > 0
      ? min - reach * (1 - Math.exp((raw - min) / reach))
      : raw > max && reach > 0
        ? max + reach * (1 - Math.exp((max - raw) / reach))
        : next;
    const bounds = event.currentTarget.getBoundingClientRect();
    setDragVisual({ delta: shown - drag.startValue, x: clamp(event.clientX - bounds.left, 0, bounds.width) });
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>, cancelled = false) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (cancelled && drag.moved) {
      commit(drag.startValue, false);
      onCommit?.(drag.startValue);
    } else if (drag.moved && drag.lastValue !== drag.startValue) {
      onCommit?.(drag.lastValue);
    }
    const settledFill = clamp(((valueRef.current - min) / range) * 100, 0, 100);
    fillVisualRef.current = settledFill;
    setFillVisual(settledFill);
    if (drag.moved) {
      setDragVisual((current) => current ? { ...current, settling: true } : null);
      if (deltaTimerRef.current !== null) window.clearTimeout(deltaTimerRef.current);
      deltaTimerRef.current = window.setTimeout(() => setDragVisual(null), Math.max(0, returnDuration));
    } else {
      setDragVisual(null);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLSpanElement>) => {
    const multiplier = event.shiftKey ? coarseMultiplier : event.altKey ? fineMultiplier : 1;
    const pageMultiplier = event.key === 'PageUp' || event.key === 'PageDown' ? coarseMultiplier : multiplier;
    const sign = event.key === 'ArrowDown' || event.key === 'PageDown' ? -1 : 1;
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown' || event.key === 'PageUp' || event.key === 'PageDown' || event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      const next = event.key === 'Home' ? min : event.key === 'End' ? max : valueRef.current + sign * step * pageMultiplier;
      commit(next, true);
    }
  };

  const style = {
    '--sf-height': `${height}px`,
    '--sf-accent': accent,
    '--sf-chip': chipColor,
    '--sf-fill': `${showFill ? dragVisual && !dragVisual.settling ? pointerFillPercent : fillVisual : 0}%`,
    '--sf-return-duration': `${returnDuration}ms`,
    '--sf-delta-left': `${dragVisual?.x ?? 0}px`,
  } as CSSProperties;

  return (
    <div
      className={`scrub-field${className ? ` ${className}` : ''}`}
      style={style}
      data-dragging={dragVisual && !dragVisual.settling ? 'true' : undefined}
      data-dirty={dirty ? 'true' : undefined}
      data-disabled={disabled ? 'true' : undefined}
      data-settling={dragVisual?.settling ? 'true' : undefined}
      onPointerDown={startDrag}
      onPointerMove={moveDrag}
      onPointerUp={(event) => endDrag(event)}
      onPointerCancel={(event) => endDrag(event, true)}
      onLostPointerCapture={(event) => endDrag(event, true)}
    >
      {showFill ? <span className="scrub-field__fill" aria-hidden="true" /> : null}
      {label ? <span className="scrub-field__label" aria-hidden="true">{label}</span> : null}
      <span
        ref={controlRef}
        className="scrub-field__value"
        role="spinbutton"
        tabIndex={disabled ? -1 : 0}
        aria-label={ariaLabel}
        aria-valuenow={value}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuetext={`${format(value)}${suffix ? ` ${suffix}` : ''}`}
        aria-disabled={disabled || undefined}
        onKeyDown={handleKeyDown}
      >
        {format(value)}
      </span>
      {suffix ? <span className="scrub-field__suffix" aria-hidden="true">{suffix}</span> : null}
      {showFill ? (
        <span className="scrub-field__accent-text" aria-hidden="true">
          <span className="scrub-field__value">{format(value)}</span>
          {suffix ? <span className="scrub-field__suffix">{suffix}</span> : null}
        </span>
      ) : null}
      {showDelta && dragVisual ? (
        <span className="scrub-field__delta" aria-hidden="true">{dragVisual.delta > 0 ? '+' : ''}{format(dragVisual.delta)}</span>
      ) : null}
    </div>
  );
}
