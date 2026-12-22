import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import './SwipeToast.css';

export type ToastTone = 'success' | 'info' | 'warning' | 'error';

export interface SwipeToastProps {
  title: string;
  message?: string;
  tone?: ToastTone;
  duration?: number;
  pauseOnHover?: boolean;
  dismissible?: boolean;
  width?: number;
  radius?: number;
  onClose: () => void;
}

export function SwipeToast({
  title,
  message,
  tone = 'info',
  duration = 3500,
  pauseOnHover = true,
  dismissible = true,
  width = 340,
  radius = 10,
  onClose,
}: SwipeToastProps) {
  const [remaining, setRemaining] = useState(duration);
  const [dragX, setDragX] = useState(0);
  const [paused, setPaused] = useState(false);
  const startedAt = useRef(0);
  const onCloseRef = useRef(onClose);
  const pointerStartX = useRef(0);
  const pointerId = useRef<number | null>(null);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (remaining <= 0 || paused) return;
    startedAt.current = Date.now();
    const timer = window.setTimeout(() => onCloseRef.current(), remaining);
    return () => window.clearTimeout(timer);
  }, [paused, remaining]);

  const startDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dismissible || event.button !== 0) return;
    pointerId.current = event.pointerId;
    pointerStartX.current = event.clientX - dragX;
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const moveDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (pointerId.current !== event.pointerId) return;
    const delta = event.clientX - pointerStartX.current;
    if (Math.abs(delta) > 6) setDragX(delta);
  };
  const endDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (pointerId.current !== event.pointerId) return;
    pointerId.current = null;
    if (Math.abs(dragX) > 90) onClose();
    else setDragX(0);
  };
  const onEnter = () => {
    if (!pauseOnHover || paused) return;
    setRemaining((value) => Math.max(0, value - (Date.now() - startedAt.current)));
    setPaused(true);
  };
  const onLeave = () => { if (pauseOnHover) setPaused(false); };

  return (
    <div
      className={`swipe-toast is-${tone}${paused ? ' is-paused' : ''}`}
      role={tone === 'error' || tone === 'warning' ? 'alert' : 'status'}
      aria-live={tone === 'error' || tone === 'warning' ? 'assertive' : 'polite'}
      style={{ width: `min(${width}px, calc(100vw - 24px))`, borderRadius: radius, transform: `translateX(${dragX}px)` }}
      onPointerDown={startDrag}
      onPointerMove={moveDrag}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      onKeyDown={(event) => { if (event.key === 'Escape' && dismissible) onClose(); }}
    >
      <div className="swipe-toast-copy"><strong>{title}</strong>{message ? <span>{message}</span> : null}</div>
      {dismissible ? <button type="button" className="swipe-toast-close" aria-label="Tutup notifikasi" onClick={onClose}><X size={16} aria-hidden="true" /></button> : null}
      <div className="swipe-toast-fuse" aria-hidden="true" style={{ animationDuration: `${duration}ms` }} />
    </div>
  );
}
