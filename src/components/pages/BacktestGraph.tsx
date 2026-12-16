// Balance, marked equity, buy-and-hold, and drawdown use separate line charts rather than price candles.
import { useEffect, useRef } from 'react';
import { ColorType, createChart, LineSeries, type IChartApi, type Time } from 'lightweight-charts';
import type { BacktestReport } from './backtest-report';

export default function BacktestGraph({ report, theme }: { report: BacktestReport; theme: 'light' | 'dark' }) {
  const equityRef = useRef<HTMLDivElement>(null);
  const drawdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const equityElement = equityRef.current; const drawdownElement = drawdownRef.current;
    if (!equityElement || !drawdownElement || !report.equity.length) return;
    const text = theme === 'dark' ? '#a7b0bd' : '#536171';
    const grid = theme === 'dark' ? '#26313b' : '#dce3e8';
    const background = theme === 'dark' ? '#101820' : '#ffffff';
    const makeChart = (element: HTMLDivElement, height: number): IChartApi => createChart(element, {
      width: Math.max(element.clientWidth, 1), height,
      layout: { background: { type: ColorType.Solid, color: background }, textColor: text, fontSize: 11 },
      grid: { vertLines: { color: grid }, horzLines: { color: grid } }, timeScale: { borderColor: grid, timeVisible: true },
      rightPriceScale: { borderColor: grid }, crosshair: { vertLine: { color: text }, horzLine: { color: text } },
    });
    const equityChart = makeChart(equityElement, 250); const drawdownChart = makeChart(drawdownElement, 120);
    const colors = { balance: '#6b9cff', equity: '#50c8a6', buyHold: '#d6a94e' };
    for (const [key, label] of [['balance', 'Balance'], ['equity', 'Equity'], ['buyHold', 'Buy and hold']] as const) {
      const line = equityChart.addSeries(LineSeries, { color: colors[key], lineWidth: key === 'equity' ? 2 : 1,
        title: label, priceLineVisible: false, lastValueVisible: true });
      line.setData(report.equity.flatMap((point) => point[key] === null ? [] : [{ time: point.time as Time, value: point[key]! }]));
    }
    const drawdown = drawdownChart.addSeries(LineSeries, { color: '#e46c78', lineWidth: 2, title: 'Drawdown',
      priceLineVisible: false, lastValueVisible: true, priceFormat: { type: 'custom', formatter: (value: number) => `${(value * 100).toFixed(1)}%` } });
    drawdown.setData(report.equity.flatMap((point) => point.drawdown === null ? [] : [{ time: point.time as Time, value: point.drawdown }]));
    equityChart.timeScale().fitContent(); drawdownChart.timeScale().fitContent();
    const resize = () => {
      if (equityElement.clientWidth) equityChart.applyOptions({ width: equityElement.clientWidth });
      if (drawdownElement.clientWidth) drawdownChart.applyOptions({ width: drawdownElement.clientWidth });
    };
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(resize);
    observer?.observe(equityElement); observer?.observe(drawdownElement);
    return () => { observer?.disconnect(); equityChart.remove(); drawdownChart.remove(); };
  }, [report, theme]);

  return <div className="space-y-4">
    <section aria-label="Balance, equity and buy-and-hold line chart" className="rounded-lg border border-border p-2">
      <h3 className="px-2 pt-1 text-xs font-medium text-muted">Balance, equity and buy-and-hold</h3>
      <div ref={equityRef} className="h-[250px] w-full" role="img" aria-label="Line chart comparing balance, marked equity, and buy-and-hold." />
    </section>
    <section aria-label="Marked equity drawdown chart" className="rounded-lg border border-border p-2">
      <h3 className="px-2 pt-1 text-xs font-medium text-muted">Marked equity drawdown</h3>
      <div ref={drawdownRef} className="h-[120px] w-full" role="img" aria-label="Drawdown line calculated from marked equity at every replay bar." />
    </section>
  </div>;
}
