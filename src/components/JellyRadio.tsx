import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import './JellyRadio.css';

export interface JellyRadioItem {
  value: string;
  label: ReactNode;
  disabled?: boolean;
}

export interface JellyRadioProps {
  items: JellyRadioItem[];
  value?: string;
  defaultValue?: string;
  onChange?: (value: string, index: number) => void;
  chipColor?: string;
  activeColor?: string;
  textColor?: string;
  activeTextColor?: string;
  size?: 'sm' | 'md' | 'lg';
  gap?: number;
  radius?: number;
  swell?: number;
  barge?: number;
  shrink?: number;
  jelly?: number;
  bounce?: number;
  stagger?: number;
  stiffness?: number;
  disabled?: boolean;
  ariaLabel: string;
  className?: string;
}

const SIZES = {
  sm: { height: 32, fontSize: 13, padding: 10 },
  md: { height: 36, fontSize: 13, padding: 14 },
  lg: { height: 44, fontSize: 14, padding: 18 },
} as const;

export default function JellyRadio({
  items,
  value,
  defaultValue,
  onChange,
  chipColor = 'var(--surface-sidebar)',
  activeColor = 'var(--surface-hover)',
  textColor = 'var(--gb-fg-muted)',
  activeTextColor = 'var(--gb-fg)',
  size = 'md',
  gap = 6,
  radius = 999,
  swell = 0.08,
  barge = 4,
  shrink = 0.03,
  jelly = 0.8,
  bounce = 0.22,
  stagger = 18,
  stiffness = 580,
  disabled = false,
  ariaLabel,
  className = '',
}: JellyRadioProps) {
  const firstEnabled = items.find((item) => !item.disabled)?.value;
  const [internalValue, setInternalValue] = useState(defaultValue ?? firstEnabled ?? '');
  const currentValue = value ?? internalValue;
  const selectedIndex = Math.max(0, items.findIndex((item) => item.value === currentValue));
  const buttonsRef = useRef<Array<HTMLButtonElement | null>>([]);
  const animationsRef = useRef<Animation[]>([]);
  const animationFrameRef = useRef<number | null>(null);
  const reduceMotionRef = useRef(false);
  const [pulseIndex, setPulseIndex] = useState<number | null>(null);
  const [pulseGeneration, setPulseGeneration] = useState(0);
  const metrics = SIZES[size];

  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => { reduceMotionRef.current = media.matches; };
    update();
    media.addEventListener('change', update);
    return () => {
      media.removeEventListener('change', update);
      if (animationFrameRef.current !== null) window.cancelAnimationFrame(animationFrameRef.current);
      for (const animation of animationsRef.current) animation.cancel();
      animationsRef.current = [];
    };
  }, []);

  const animateSelection = (index: number) => {
    for (const animation of animationsRef.current) animation.cancel();
    animationsRef.current = [];
    if (reduceMotionRef.current) return;
    const button = buttonsRef.current[index];
    const skin = button?.querySelector<HTMLElement>('.jelly-radio__skin');
    if (!skin) return;
    const widen = 1 + Math.max(0, swell) + Math.max(0, jelly) * 0.025;
    const press = 1 - Math.max(0, shrink) * 0.35;
    const duration = Math.max(160, Math.min(420, 260 + (Math.max(0, stiffness) - 580) * -0.12 + Math.max(0, bounce) * 80));
    const animation = skin.animate([
      { transform: `scale(${press})` },
      { transform: `scale(${widen}, ${1 - Math.max(0, swell) * 0.35})`, offset: 0.55 },
      { transform: 'scale(1)' },
    ], { duration, easing: 'cubic-bezier(.2,.78,.25,1)' });
    animationsRef.current.push(animation);
  };

  const commit = (index: number) => {
    const item = items[index];
    if (disabled || !item || item.disabled || item.value === currentValue) return;
    if (value === undefined) setInternalValue(item.value);
    setPulseIndex(index);
    setPulseGeneration((generation) => generation + 1);
    onChange?.(item.value, index);
    if (animationFrameRef.current !== null) window.cancelAnimationFrame(animationFrameRef.current);
    animationFrameRef.current = window.requestAnimationFrame(() => {
      animationFrameRef.current = null;
      animateSelection(index);
    });
  };

  const findNextEnabled = (from: number, direction: 1 | -1) => {
    for (let stepIndex = 1; stepIndex <= items.length; stepIndex += 1) {
      const index = (from + stepIndex * direction + items.length) % items.length;
      if (!items[index]?.disabled) return index;
    }
    return from;
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next: number | null = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = findNextEnabled(index, 1);
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = findNextEnabled(index, -1);
    else if (event.key === 'Home') next = items.findIndex((item) => !item.disabled);
    else if (event.key === 'End') {
      for (let itemIndex = items.length - 1; itemIndex >= 0; itemIndex -= 1) {
        if (!items[itemIndex].disabled) {
          next = itemIndex;
          break;
        }
      }
    }
    else if (event.key === ' ' || event.key === 'Enter') next = index;
    if (next === null || next < 0) return;
    event.preventDefault();
    commit(next);
    buttonsRef.current[next]?.focus({ preventScroll: true });
  };

  const style = {
    '--jr-chip': chipColor,
    '--jr-active': activeColor,
    '--jr-text': textColor,
    '--jr-active-text': activeTextColor,
    '--jr-gap': `${gap}px`,
    '--jr-radius': `${radius}px`,
    '--jr-height': `${metrics.height}px`,
    '--jr-font-size': `${metrics.fontSize}px`,
    '--jr-padding': `${metrics.padding}px`,
    '--jr-barge': `${barge}px`,
    '--jr-shrink': String(Math.max(0, 1 - shrink)),
    '--jr-stagger': `${Math.max(0, stagger)}ms`,
  } as CSSProperties;

  return (
    <div
      className={`jelly-radio${className ? ` ${className}` : ''}`}
      role="radiogroup"
      aria-label={ariaLabel}
      aria-disabled={disabled || undefined}
      data-disabled={disabled ? '' : undefined}
      style={style}
    >
      {items.map((item, index) => {
        const isSelected = index === selectedIndex;
        const distance = index - selectedIndex;
        const offset = isSelected ? 0 : Math.sign(distance) * Math.max(0, barge) * (Math.abs(distance) === 1 ? 1 : 0.55);
        const tabStopIndex = items[selectedIndex]?.disabled ? items.findIndex((option) => !option.disabled) : selectedIndex;
        return (
          <button
            key={item.value}
            ref={(element) => { buttonsRef.current[index] = element; }}
            type="button"
            role="radio"
            aria-checked={isSelected}
            aria-disabled={disabled || item.disabled || undefined}
            tabIndex={!disabled && !item.disabled && index === tabStopIndex ? 0 : -1}
            disabled={disabled || item.disabled}
            className="jelly-radio__chip"
            data-on={isSelected ? 'true' : 'false'}
            data-pulse={pulseIndex === index ? pulseGeneration : undefined}
            style={{ '--jr-offset': `${offset}px`, '--jr-delay': `${Math.abs(distance) * Math.max(0, stagger)}ms` } as CSSProperties}
            onClick={() => commit(index)}
            onKeyDown={(event) => onKeyDown(event, index)}
          >
            <span className="jelly-radio__skin">{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}
