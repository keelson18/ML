import { useEffect, useRef } from 'react';

const DEFAULT_COLORS = ['rgba(95, 216, 190, 0.19)', 'rgba(95, 216, 190, 0.08)', 'rgba(218, 171, 122, 0.1)'] as const;

interface WaveMeshProps {
  className?: string;
  colors?: readonly string[];
  crests?: boolean;
}

/** Decorative, low-density canvas mesh. Content and controls must sit above it. */
export function WaveMesh({ className = '', colors = DEFAULT_COLORS, crests = false }: WaveMeshProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d', { alpha: true });
    if (!canvas || !context) return;

    const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    const mobileQuery = window.matchMedia('(max-width: 700px)');
    let visible = true;
    let running = false;
    let disposed = false;
    let frame = 0;
    let lastDraw = 0;
    let width = 0;
    let height = 0;
    let pixelRatio = 1;

    const resize = () => {
      if (disposed) return;
      const bounds = canvas.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      width = bounds.width;
      height = bounds.height;
      pixelRatio = Math.min(window.devicePixelRatio || 1, mobileQuery.matches ? 1 : 1.35);
      const nextWidth = Math.round(width * pixelRatio);
      const nextHeight = Math.round(height * pixelRatio);
      if (canvas.width !== nextWidth || canvas.height !== nextHeight) {
        canvas.width = nextWidth;
        canvas.height = nextHeight;
      }
      context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
      draw(performance.now(), true);
    };

    const draw = (now: number, force = false) => {
      if (!width || !height || (!force && now - lastDraw < (mobileQuery.matches ? 90 : 42))) return;
      lastDraw = now;
      const time = reducedMotionQuery.matches ? 0.65 : now * 0.00016;
      context.clearRect(0, 0, width, height);
      const mobile = mobileQuery.matches;
      const columns = mobile ? 24 : 40;
      const rows = mobile ? 13 : 22;
      const stepX = width / columns;
      const stepY = height / rows;
      const amplitude = Math.min(18, height * 0.035);
      const points = Array.from({ length: rows + 1 }, (_, row) =>
        Array.from({ length: columns + 1 }, (_, column) => {
          const x = column * stepX;
          const y = row * stepY;
          const displacement = Math.sin(column * 0.22 + row * 0.12 + time) * amplitude
            + Math.cos(row * 0.31 - column * 0.08 + time * 0.72) * amplitude * 0.45;
          return { x, y: y + displacement };
        }),
      );

      const strokePath = (getPoint: (index: number) => { x: number; y: number }, count: number, color: string, alpha: number) => {
        context.beginPath();
        for (let index = 0; index < count; index += 1) {
          const point = getPoint(index);
          if (index === 0) context.moveTo(point.x, point.y);
          else context.lineTo(point.x, point.y);
        }
        context.strokeStyle = color;
        context.globalAlpha = alpha;
        context.lineWidth = 0.8;
        context.stroke();
      };

      for (let row = 0; row <= rows; row += 1) {
        const isCrest = crests && row === Math.round(rows * 0.42);
        strokePath((column) => points[row][column], columns + 1, colors[isCrest ? 2 : row % 3 === 0 ? 0 : 1] ?? DEFAULT_COLORS[0], isCrest ? 0.85 : 0.65);
      }
      for (let column = 0; column <= columns; column += 1) {
        const currentColumn = column;
        strokePath((row) => points[row][currentColumn], rows + 1, colors[1] ?? DEFAULT_COLORS[1], 0.42);
      }
      context.globalAlpha = 1;
    };

    const stop = () => {
      running = false;
      cancelAnimationFrame(frame);
    };
    const animate = (now: number) => {
      if (!running || disposed) return;
      draw(now);
      frame = requestAnimationFrame(animate);
    };
    const start = () => {
      if (disposed || running || !visible || document.hidden || reducedMotionQuery.matches) return;
      running = true;
      frame = requestAnimationFrame(animate);
    };
    const onMotionChange = () => {
      if (reducedMotionQuery.matches) stop();
      resize();
      start();
    };
    const onVisibilityChange = () => {
      if (document.hidden) stop();
      else start();
    };

    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    if (resizeObserver) resizeObserver.observe(canvas);
    else window.addEventListener('resize', resize);
    const intersectionObserver = typeof IntersectionObserver !== 'undefined' ? new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible) start();
      else stop();
    }, { threshold: 0.01 }) : null;
    if (intersectionObserver) intersectionObserver.observe(canvas);
    reducedMotionQuery.addEventListener('change', onMotionChange);
    mobileQuery.addEventListener('change', resize);
    document.addEventListener('visibilitychange', onVisibilityChange);
    resize();
    start();

    return () => {
      disposed = true;
      stop();
      resizeObserver?.disconnect();
      if (!resizeObserver) window.removeEventListener('resize', resize);
      intersectionObserver?.disconnect();
      reducedMotionQuery.removeEventListener('change', onMotionChange);
      mobileQuery.removeEventListener('change', resize);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      canvas.width = 0;
      canvas.height = 0;
    };
  }, [colors, crests]);

  return <canvas ref={canvasRef} className={className} aria-hidden="true" role="presentation" />;
}
