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
  const [dragX, setDragX] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [documentHidden, setDocumentHidden] = useState(() => document.hidden);
  const remainingRef = useRef(duration);
  const onCloseRef = useRef(onClose);
  const pointerStartX = useRef(0);
  const pointerId = useRef<number | null>(null);
  onCloseRef.current = onClose;
  const paused = (pauseOnHover && hovered) || dragging || documentHidden;

  useEffect(() => {
    const updateVisibility = () => setDocumentHidden(document.hidden);
    document.addEventListener('visibilitychange', updateVisibility);
    return () => document.removeEventListener('visibilitychange', updateVisibility);
  }, []);

  useEffect(() => {
    if (duration <= 0 || paused) return;
    const startedAt = Date.now();
    const timer = window.setTimeout(() => onCloseRef.current(), Math.max(0, remainingRef.current));
    return () => {
      window.clearTimeout(timer);
      remainingRef.current = Math.max(0, remainingRef.current - (Date.now() - startedAt));
    };
  }, [duration, paused]);

  const startDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dismissible || event.button !== 0) return;
    pointerId.current = event.pointerId;
    pointerStartX.current = event.clientX - dragX;
    setDragging(true);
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
    setDragging(false);
    const delta = event.clientX - pointerStartX.current;
    if (Math.abs(delta) > 90) onClose();
    else setDragX(0);
  };
  const onEnter = () => { if (pauseOnHover) setHovered(true); };
  const onLeave = () => { if (pauseOnHover) setHovered(false); };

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
