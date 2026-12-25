import { useId, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import './SquishSwitch.css';

export interface SquishSwitchProps {
  checked?: boolean;
  defaultChecked?: boolean;
  onChange?: (checked: boolean) => void;
  label?: string;
  ariaLabel?: string;
  disabled?: boolean;
  trackColor?: string;
  trackOnColor?: string;
  thumbColor?: string;
  thumbOnColor?: string;
  width?: number;
  height?: number;
  radius?: number;
  speed?: number;
  stretch?: number;
  hoverScale?: number;
  colorDuration?: number;
  className?: string;
  id?: string;
}

interface DragState {
  pointerId: number;
  startX: number;
  moved: boolean;
  position: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export default function SquishSwitch({
  checked,
  defaultChecked = false,
  onChange,
  label = '',
  ariaLabel,
  disabled = false,
  trackColor = 'var(--surface-hover)',
  trackOnColor = 'var(--surface-hover)',
  thumbColor = 'var(--gb-fg-muted)',
  thumbOnColor = 'var(--gb-fg)',
  width = 44,
  height = 24,
  radius = 999,
  speed = 60,
  stretch = 32,
  hoverScale = 1.04,
  colorDuration = 240,
  className = '',
  id,
}: SquishSwitchProps) {
  const internalId = useId();
  const controlId = id ?? internalId;
  const [internalChecked, setInternalChecked] = useState(defaultChecked);
  const [dragPosition, setDragPosition] = useState<number | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const suppressClickRef = useRef(false);
  const isOn = checked ?? internalChecked;
  const inset = Math.max(3, Math.round(height * 0.13));
  const thumbSize = height - inset * 2;
  const minPosition = inset;
  const maxPosition = Math.max(minPosition, width - inset - thumbSize);
  const restingPosition = isOn ? maxPosition : minPosition;
  const thumbPosition = dragPosition ?? restingPosition;
  const moveDuration = Math.max(120, Math.min(220, 220 - clamp(speed, 0, 100)));

  const update = (next: boolean) => {
    if (next === isOn) return;
    if (checked === undefined) setInternalChecked(next);
    onChange?.(next);
  };

  const pointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (disabled || event.button !== 0 || dragRef.current) return;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      moved: false,
      position: restingPosition,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const pointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const distance = event.clientX - drag.startX;
    if (!drag.moved && Math.abs(distance) < 4) return;
    drag.moved = true;
    const bounds = event.currentTarget.getBoundingClientRect();
    const scale = bounds.width / (event.currentTarget.offsetWidth || bounds.width) || 1;
    const localX = (event.clientX - bounds.left) / scale;
    drag.position = clamp(localX - thumbSize / 2, minPosition, maxPosition);
    setDragPosition(drag.position);
  };

  const finishPointer = (event: ReactPointerEvent<HTMLButtonElement>, cancelled: boolean) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!cancelled && drag.moved) {
      update(drag.position >= (minPosition + maxPosition) / 2);
      suppressClickRef.current = true;
      window.setTimeout(() => { suppressClickRef.current = false; }, 0);
    }
    setDragPosition(null);
  };

  const style = {
    '--ss-w': `${width}px`,
    '--ss-h': `${height}px`,
    '--ss-inset': `${inset}px`,
    '--ss-thumb-size': `${thumbSize}px`,
    '--ss-radius': `${Math.min(radius, height / 2)}px`,
    '--ss-thumb-radius': `${Math.max(2, Math.min(radius, height / 2) - inset)}px`,
    '--ss-thumb-x': `${thumbPosition}px`,
    '--ss-track-off': trackColor,
    '--ss-track-on': trackOnColor,
    '--ss-thumb-off': thumbColor,
    '--ss-thumb-on': thumbOnColor,
    '--ss-color-duration': `${colorDuration}ms`,
    '--ss-move-duration': `${moveDuration}ms`,
    '--ss-hover-scale': String(hoverScale),
    '--ss-stretch': String(1 + clamp(stretch, 0, 100) / 250),
  } as CSSProperties;

  return (
    <span className={`squish-switch-root${className ? ` ${className}` : ''}`}>
      <button
        id={controlId}
        type="button"
        role="switch"
        aria-checked={isOn}
        aria-label={ariaLabel ?? (label ? undefined : 'Toggle')}
        aria-disabled={disabled || undefined}
        disabled={disabled}
        className="squish-switch"
        data-on={isOn ? '' : undefined}
        data-dragging={dragPosition !== null ? '' : undefined}
        style={style}
        onPointerDown={pointerDown}
        onPointerMove={pointerMove}
        onPointerUp={(event) => finishPointer(event, false)}
        onPointerCancel={(event) => finishPointer(event, true)}
        onLostPointerCapture={(event) => finishPointer(event, true)}
        onClick={() => {
          if (suppressClickRef.current) {
            suppressClickRef.current = false;
            return;
          }
          update(!isOn);
        }}
      >
        <span className="squish-switch__track" aria-hidden="true">
          <span className="squish-switch__thumb" />
        </span>
      </button>
      {label ? <label htmlFor={controlId} className="squish-switch__label">{label}</label> : null}
    </span>
  );
}
