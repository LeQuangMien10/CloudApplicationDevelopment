import { useId, useState } from "react";

interface CashflowTransaction {
  id: string;
  status: string;
  amount: string | number;
  createdAt: string;
  isIncoming: boolean;
}

interface CashflowPoint {
  id: string;
  time: number;
  value: bigint;
}

interface CashflowAnalyticsProps {
  transactions: readonly CashflowTransaction[];
  transactionLimit: number;
  totalTransactions?: number;
  loading: boolean;
  error?: string;
}

const numberFormat = new Intl.NumberFormat("vi-VN");
const shortDate = new Intl.DateTimeFormat("vi-VN", { day: "2-digit", month: "2-digit" });
const dateTime = new Intl.DateTimeFormat("vi-VN", {
  dateStyle: "short",
  timeStyle: "short",
});

function formatMoney(value: bigint, showSign = false) {
  const absolute = value < 0n ? -value : value;
  const fraction = absolute % 100n;
  const decimals = fraction === 0n ? "" : `,${fraction.toString().padStart(2, "0")}`;
  const sign = value < 0n ? "−" : showSign && value > 0n ? "+" : "";
  return `${sign}${numberFormat.format(absolute / 100n)}${decimals} ₫`;
}

function summarizeCashflow(transactions: readonly CashflowTransaction[]) {
  const completed = transactions.flatMap((tx) => {
    if (tx.status !== "completed") return [];

    // API trả numeric(18,2) dưới dạng chuỗi. Giữ chính xác đến hàng phần trăm.
    const amount = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(tx.amount));
    const time = Date.parse(tx.createdAt);
    if (!amount || !Number.isFinite(time)) return [];

    const [, whole, fraction = ""] = amount;
    return [{
      id: tx.id,
      time,
      isIncoming: tx.isIncoming,
      amount: BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0")),
    }];
  }).sort((a, b) => a.time - b.time);

  let inflow = 0n;
  let outflow = 0n;
  let inflowCount = 0;
  let outflowCount = 0;
  const points = completed.map(({ id, time, isIncoming, amount }) => {
    if (isIncoming) {
      inflow += amount;
      inflowCount++;
    } else {
      outflow += amount;
      outflowCount++;
    }

    return { id, time, value: inflow - outflow };
  });

  const gross = inflow + outflow;
  const inflowPercent = gross === 0n ? 0 : Number((inflow * 100n + gross / 2n) / gross);
  return {
    points,
    net: inflow - outflow,
    inflow,
    outflow,
    inflowCount,
    outflowCount,
    inflowPercent,
    outflowPercent: gross === 0n ? 0 : 100 - inflowPercent,
  };
}

const chartWidth = 560;
const chartHeight = 184;
const plotTop = 14;
const plotBottom = 170;
const plotInset = 10;

function CashflowChart({ points }: { points: CashflowPoint[] }) {
  const gradientId = useId();
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const lastIndex = points.length - 1;
  let min = points[0].value;
  let max = min;
  for (const { value } of points) {
    if (value < min) min = value;
    if (value > max) max = value;
  }

  const step = lastIndex > 0 ? (chartWidth - plotInset * 2) / lastIndex : 0;
  const plotted = points.map((point, index) => ({
    ...point,
    x: lastIndex === 0 ? chartWidth / 2 : plotInset + index * step,
    y: min === max
      ? (plotTop + plotBottom) / 2
      : plotBottom - Number(point.value - min) / Number(max - min) * (plotBottom - plotTop),
  }));
  const first = plotted[0];
  const last = plotted[lastIndex];
  const active = activeIndex === null ? undefined : plotted[activeIndex];
  const line = plotted.map(({ x, y }, index) => `${index === 0 ? "M" : "L"} ${x} ${y}`).join(" ");
  const area = `${line} L ${last.x} ${plotBottom} L ${first.x} ${plotBottom} Z`;

  return (
    <figure className="mt-5 min-w-0">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="text-xs text-slate-300">Lũy kế · {numberFormat.format(points.length)} giao dịch hoàn tất</span>
        <span className="break-all text-lg font-semibold tabular-nums text-sky-200">
          {formatMoney(last.value, true)}
        </span>
      </figcaption>

      <div className="relative mt-3">
        <svg
          viewBox={`0 0 ${chartWidth} ${chartHeight}`}
          className="block w-full rounded focus-visible:outline-2 focus-visible:outline-sky-300"
          role="group"
          aria-label="Biểu đồ dòng tiền lũy kế. Dùng phím mũi tên trái hoặc phải để xem từng điểm."
          tabIndex={0}
          onFocus={() => setActiveIndex((current) => current ?? lastIndex)}
          onBlur={() => setActiveIndex(null)}
          onMouseLeave={() => setActiveIndex(null)}
          onKeyDown={(event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            const delta = event.key === "ArrowRight" ? 1 : -1;
            setActiveIndex((current) => Math.max(0, Math.min(lastIndex, (current ?? lastIndex) + delta)));
          }}
        >
          <defs>
            <linearGradient id={gradientId} x1="0" x2="0" y1="0" y2="1" gradientUnits="objectBoundingBox">
              <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.28" />
              <stop offset="100%" stopColor="#38bdf8" stopOpacity="0" />
            </linearGradient>
          </defs>

          {Array.from({ length: 5 }, (_, index) => {
            const y = plotTop + (plotBottom - plotTop) * index / 4;
            return <line key={y} x1={plotInset} x2={chartWidth - plotInset} y1={y} y2={y} stroke="rgba(255,255,255,0.08)" />;
          })}

          {lastIndex > 0 && (
            <>
              <path d={area} fill={`url(#${gradientId})`} />
              <path d={line} fill="none" stroke="#38bdf8" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            </>
          )}
          {plotted.map(({ id, x, y }) => (
            <circle key={id} cx={x} cy={y} r={lastIndex > 0 ? 2.5 : 4.5} fill="#38bdf8" />
          ))}
          {active && (
            <g aria-hidden="true">
              <line x1={active.x} x2={active.x} y1={plotTop} y2={plotBottom} stroke="#7dd3fc" strokeOpacity="0.5" strokeDasharray="4 4" />
              <circle cx={active.x} cy={active.y} r="5" fill="#e0f2fe" stroke="#0284c7" strokeWidth="2" />
            </g>
          )}

          {plotted.map(({ id, x }, index) => {
            const left = index === 0 ? 0 : x - step / 2;
            const right = index === lastIndex ? chartWidth : x + step / 2;
            return (
              <rect
                key={id}
                x={left}
                width={right - left}
                height={chartHeight}
                fill="transparent"
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => setActiveIndex(index)}
              />
            );
          })}
        </svg>
        <div role="status" className={active ? "pointer-events-none absolute top-1 right-1 z-10 max-w-full rounded-lg border border-slate-600 bg-slate-950 px-3 py-2 text-xs shadow-lg" : "sr-only"}>
          {active && (
            <>
              <div className="text-slate-300">{dateTime.format(active.time)}</div>
              <div className="mt-0.5 break-all font-semibold text-sky-200">Lũy kế: {formatMoney(active.value, true)}</div>
            </>
          )}
        </div>
      </div>

      <div className="grid grid-cols-3 text-xs tabular-nums text-slate-300">
        {lastIndex > 0 && <time>{shortDate.format(first.time)}</time>}
        {points.length !== 2 && (
          <time className="col-start-2 text-center">
            {shortDate.format(plotted[Math.floor(lastIndex / 2)].time)}
          </time>
        )}
        {lastIndex > 0 && <time className="col-start-3 text-right">{shortDate.format(last.time)}</time>}
      </div>
    </figure>
  );
}

function BreakdownRow({ label, amount, count, percent, barColor }: {
  label: string;
  amount: bigint;
  count: number;
  percent: number;
  barColor: string;
}) {
  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-sm">
        <p className="font-medium">{label}</p>
        <p className="break-all font-semibold tabular-nums">{formatMoney(amount)}</p>
      </div>
      <div className="mt-1 flex justify-between gap-3 text-xs text-slate-300">
        <span>{numberFormat.format(count)} giao dịch</span>
        <span>{percent}%</span>
      </div>
      <div aria-hidden="true" className="mt-2 h-2 overflow-hidden rounded-full bg-slate-700">
        <div className={`h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none ${barColor}`} style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

export function CashflowAnalytics({
  transactions, transactionLimit, totalTransactions, loading, error,
}: CashflowAnalyticsProps) {
  const { points, net, inflow, outflow, inflowCount, outflowCount, inflowPercent, outflowPercent } =
    summarizeCashflow(transactions);
  const hasData = points.length > 0;
  const netColor = net > 0n ? "text-emerald-300" : net < 0n ? "text-rose-300" : "text-slate-100";

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      <section aria-busy={loading} className="min-w-0 rounded-2xl bg-gradient-to-br from-slate-900 via-slate-900 to-blue-950 p-6 text-white shadow-lg lg:col-span-7">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Biến động dòng tiền</h2>
          <span className="rounded-full bg-white/10 px-2.5 py-1 text-xs text-slate-200">
            Tối đa {numberFormat.format(transactionLimit)} giao dịch gần nhất
          </span>
        </div>
        {totalTransactions !== undefined && totalTransactions > transactions.length && (
          <p className="mt-2 text-xs text-slate-300">
            Đang phân tích {numberFormat.format(transactions.length)} / {numberFormat.format(totalTransactions)} giao dịch gần nhất
          </p>
        )}

        {loading ? (
          <div role="status" className="mt-5 space-y-3 motion-safe:animate-pulse">
            <span className="sr-only">Đang tải biểu đồ dòng tiền...</span>
            <div className="h-4 w-40 rounded bg-white/10" />
            <div className="aspect-[560/184] rounded-xl bg-white/5" />
            <div className="h-3 w-28 rounded bg-white/10" />
          </div>
        ) : error ? (
          <p role="alert" className="mt-5 py-8 text-sm text-rose-200">{error}</p>
        ) : hasData ? (
          <CashflowChart points={points} />
        ) : (
          <p className="mt-5 rounded-xl border border-white/10 px-4 py-10 text-center text-sm text-slate-300">
            Chưa đủ dữ liệu giao dịch hoàn tất để vẽ biểu đồ
          </p>
        )}
      </section>

      <section aria-busy={loading} className="min-w-0 rounded-2xl border border-slate-800 bg-slate-900 p-6 text-white shadow-lg lg:col-span-5">
        <h2 className="text-lg font-semibold">Tổng quan Thu / Chi</h2>
        {loading ? (
          <div aria-hidden="true" className="mt-5 space-y-4 motion-safe:animate-pulse">
            <div className="h-12 w-36 rounded-xl bg-white/10" />
            <div className="h-10 rounded-xl bg-white/5" />
            <div className="h-10 rounded-xl bg-white/5" />
          </div>
        ) : error ? (
          <p className="mt-5 text-sm text-slate-300">Không có dữ liệu để tổng hợp thu chi.</p>
        ) : hasData ? (
          <>
            <div className="mt-5 rounded-xl bg-white/5 p-4">
              <p className="text-sm text-slate-300">Chênh lệch ròng</p>
              <p className={`mt-1 break-all text-2xl font-semibold tracking-tight tabular-nums ${netColor}`}>
                {formatMoney(net, true)}
              </p>
            </div>
            <div className="mt-5 space-y-4">
              <BreakdownRow label="Tiền vào" amount={inflow} count={inflowCount} percent={inflowPercent} barColor="bg-emerald-400" />
              <BreakdownRow label="Tiền ra" amount={outflow} count={outflowCount} percent={outflowPercent} barColor="bg-rose-400" />
            </div>
          </>
        ) : (
          <p className="mt-5 text-sm text-slate-300">Chưa có giao dịch hoàn tất để tổng hợp thu chi.</p>
        )}
      </section>
    </div>
  );
}
