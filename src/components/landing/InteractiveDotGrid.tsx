import { useEffect, useRef, type RefObject } from 'react';

interface Props {
  className?: string;
  targetRef: RefObject<HTMLElement | null>;
  dotDistance?: number;
  dotRadius?: number;
  minProximity?: number;
}

export function InteractiveDotGrid({ className = '', targetRef, dotDistance = 30, dotRadius = 1.6, minProximity = 170 }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  const hueRef = useRef(150);
  const sizeRef = useRef({ width: 0, height: 0, dpr: 1 });

  const draw = () => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;
    const { width, height, dpr } = sizeRef.current;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, width, height);
    const pointer = pointerRef.current;
    const proximitySquared = minProximity * minProximity;
    const dark = canvas.closest<HTMLElement>('[data-theme]')?.dataset.theme !== 'light';

    for (let x = dotDistance / 2; x < width; x += dotDistance) {
      for (let y = dotDistance / 2; y < height; y += dotDistance) {
        const dx = pointer ? x - pointer.x : Infinity;
        const dy = pointer ? y - pointer.y : Infinity;
        const distanceSquared = dx * dx + dy * dy;
        if (pointer && distanceSquared <= proximitySquared) {
          const influence = 1 - Math.sqrt(distanceSquared / proximitySquared);
          const lightness = 43 + influence * 22;
          const color = `hsl(${hueRef.current}, 78%, ${lightness}%)`;
          context.fillStyle = color;
          context.strokeStyle = color;
          context.globalAlpha = 0.34 + influence * 0.58;
          context.beginPath();
          context.moveTo(x, y);
          context.lineTo(pointer.x, pointer.y);
          context.stroke();
          context.beginPath();
          context.arc(x, y, dotRadius + influence * 0.8, 0, Math.PI * 2);
          context.fill();
        } else {
          context.globalAlpha = dark ? 0.42 : 0.5;
          context.fillStyle = dark ? '#91a99d' : '#4f7162';
          context.beginPath();
          context.arc(x, y, dotRadius * 0.8, 0, Math.PI * 2);
          context.fill();
        }
      }
    }
    context.globalAlpha = 1;
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const resize = () => {
      const bounds = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      sizeRef.current = { width: bounds.width, height: bounds.height, dpr };
      canvas.width = Math.round(bounds.width * dpr);
      canvas.height = Math.round(bounds.height * dpr);
      draw();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();
    return () => observer.disconnect();
  }, [dotDistance, dotRadius, minProximity]);

  useEffect(() => {
    const target = targetRef.current;
    const canvas = canvasRef.current;
    if (!target || !canvas) return;
    const handlePointerMove = (event: globalThis.PointerEvent) => {
    if (event.pointerType !== 'mouse') return;
    const bounds = canvas.getBoundingClientRect();
    const x = event.clientX - bounds.left;
    const y = event.clientY - bounds.top;
    pointerRef.current = { x, y };
    hueRef.current = ((x / Math.max(1, bounds.width) + y / Math.max(1, bounds.height)) * 180 + 135) % 360;
    draw();
    };
    const handlePointerLeave = () => {
    pointerRef.current = null;
    draw();
    };
    target.addEventListener('pointermove', handlePointerMove);
    target.addEventListener('pointerleave', handlePointerLeave);
    return () => {
      target.removeEventListener('pointermove', handlePointerMove);
      target.removeEventListener('pointerleave', handlePointerLeave);
    };
  }, [targetRef, dotDistance, dotRadius, minProximity]);

  return <canvas ref={canvasRef} className={className} aria-hidden="true" />;
}
