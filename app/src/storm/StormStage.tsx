import { forwardRef, useEffect, useImperativeHandle, useRef, type ReactNode } from 'react';
import { loadNeighborhoods } from '../lib/neighborhoods';
import { StormMap, type CityJson, type Scene } from './map';
import { useT } from '../i18n';

export interface StageHandle { map: StormMap | null }
interface Props {
  city: Promise<CityJson>;
  scene: Partial<Scene>;
  /** Shows the button that brings the map back to where they are. */
  onMe?: () => void;
  /** They tapped a problem spot, or the map beside them (null). */
  onSpot?: (id: string | null) => void;
  onReady?: () => void;
  onFail: () => void;
  children?: ReactNode;
}

/** The storm map's canvas with its gestures: drag, pinch, wheel, double tap, + and −. It is a picture of what the page
 *  below says in words and lists, so it is hidden from screen readers. */
export default forwardRef<StageHandle, Props>(function StormStage({ city, scene, onMe, onSpot, onReady, onFail, children }, ref) {
  const t = useT();
  const canvas = useRef<HTMLCanvasElement>(null);
  const map = useRef<StormMap | null>(null);
  const latest = useRef({ scene, onSpot, onReady, onFail });
  latest.current = { scene, onSpot, onReady, onFail };
  useImperativeHandle(ref, () => ({ get map() { return map.current; } }), []);

  useEffect(() => {
    const el = canvas.current!;
    let live = true, ro: ResizeObserver | null = null;
    Promise.all([city, loadNeighborhoods()]).then(([c, hoods]) => {
      if (!live) return;
      const m = new StormMap(el, c, hoods, matchMedia('(prefers-reduced-motion: reduce)').matches);
      map.current = m;
      m.setInsets({ top: 0, right: 0, bottom: 0, left: 0 });
      m.update(latest.current.scene);
      ro = new ResizeObserver(() => m.resize());
      ro.observe(el);
      latest.current.onReady?.();
    }).catch(() => { if (live) latest.current.onFail(); });

    const pts = new Map<number, { x: number; y: number }>();
    let moved = 0, lastTap = 0, pinch = 0;
    const at = (e: PointerEvent) => { const r = el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const down = (e: PointerEvent) => { el.setPointerCapture(e.pointerId); pts.set(e.pointerId, at(e)); if (pts.size === 1) moved = 0; else pinch = 0; };
    const move = (e: PointerEvent) => {
      const was = pts.get(e.pointerId), m = map.current;
      if (!was && m && e.pointerType === 'mouse') { const p = at(e); el.style.cursor = m.spotAt(p.x, p.y) ? 'pointer' : ''; }
      if (!was || !m) return;
      const p = at(e);
      pts.set(e.pointerId, p);
      if (pts.size === 1) { moved += Math.hypot(p.x - was.x, p.y - was.y); if (moved > 6) m.pan(p.x - was.x, p.y - was.y); return; }
      const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
      m.pan((p.x - was.x) / 2, (p.y - was.y) / 2);
      if (pinch) m.zoom(d / pinch, (a.x + b.x) / 2, (a.y + b.y) / 2);
      pinch = d; moved = 99;
    };
    const up = (e: PointerEvent) => {
      const p = pts.get(e.pointerId), m = map.current;
      pts.delete(e.pointerId); pinch = 0;
      if (!p || !m || moved > 6 || pts.size || e.type !== 'pointerup') return;
      const spot = m.spotAt(p.x, p.y);
      latest.current.onSpot?.(spot);
      if (spot) { lastTap = 0; return; }
      if (e.timeStamp - lastTap < 320) { m.zoom(1.8, p.x, p.y); lastTap = 0; } else lastTap = e.timeStamp;
    };
    const wheel = (e: WheelEvent) => { if (!e.ctrlKey && !e.metaKey) return; e.preventDefault(); const p = at(e as unknown as PointerEvent); map.current?.zoom(Math.exp(-e.deltaY / 200), p.x, p.y); };
    el.addEventListener('pointerdown', down); el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    el.addEventListener('wheel', wheel, { passive: false });
    return () => {
      live = false; ro?.disconnect(); map.current?.destroy(); map.current = null;
      el.removeEventListener('pointerdown', down); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
      el.removeEventListener('wheel', wheel);
    };
  }, [city]);
  useEffect(() => { map.current?.update(scene); }, [scene]);

  return (
    <div className="storm-stage">
      <canvas ref={canvas} aria-hidden="true" />
      {children}
      <div className="storm-zoom">
        {onMe && <button type="button" onClick={onMe} aria-label={t('storm.map.me')}><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="6" /><circle cx="12" cy="12" r="1.6" fill="currentColor" /><path d="M12 2v4M12 18v4M2 12h4M18 12h4" /></svg></button>}
        <button type="button" onClick={() => map.current?.zoomBy(1.7)} aria-label={t('storm.map.in')}>+</button>
        <button type="button" onClick={() => map.current?.zoomBy(1 / 1.7)} aria-label={t('storm.map.out')}>−</button>
      </div>
      <a className="storm-osm" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap</a>
    </div>
  );
});
