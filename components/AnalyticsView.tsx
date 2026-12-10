import React from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type {
  ForecastPoint,
  InventoryItem,
  Locale,
} from '../types';
import { formatBDT, TRANSLATIONS } from '../i18n';

interface AnalyticsViewProps {
  locale: Locale;
  forecast: ForecastPoint[];
  items: InventoryItem[];
}

export const AnalyticsView: React.FC<AnalyticsViewProps> = ({
  locale,
  forecast,
  items,
}) => {
  const t = TRANSLATIONS[locale];
  const hasSalesHistory = forecast.some((point) => (point.actualRevenue ?? 0) > 0);

  const stockChartData = [...items]
    .map((it) => ({
      name: it.name.length > 18 ? `${it.name.slice(0, 18)}…` : it.name,
      value: Math.round(it.quantity * it.price),
      quantity: it.quantity,
    }))
    .sort((a, b) => b.value - a.value)
    .slice(0, 6);

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="text-sm font-semibold text-slate-900 mb-1">
            {t.revenueForecast}
          </h2>
          <p className="text-xs text-slate-500 mb-5">
            {t.actualSales} · {t.projectedForecast}
          </p>
          {hasSalesHistory ? (
        <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={forecast} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fill: '#64748b', fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fill: '#64748b', fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(v: number) => `৳${Math.round(v / 1000)}k`}
                />
                <Tooltip
                  formatter={(value) =>
                    typeof value === 'number' ? formatBDT(value) : ''
                  }
                />
                <Area
                  type="monotone"
                  dataKey="actualRevenue"
                  name={t.actualSales}
                  stroke="#059669"
                  fill="#059669"
                  fillOpacity={0.14}
                  strokeWidth={2}
                  connectNulls={false}
                />
                <Area
                  type="monotone"
                  dataKey="forecastRevenue"
                  name={t.projectedForecast}
                  stroke="#0284c7"
                  strokeDasharray="5 4"
                  fill="#0284c7"
                  fillOpacity={0.08}
                  strokeWidth={2}
                  connectNulls={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <p className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
            {locale === 'bn' ? 'গত সাত দিনে বিক্রি নেই। বিক্রি রেকর্ড করলে এখানে হিসাব ও পূর্বাভাস দেখা যাবে।' : 'No sales in the past seven days. Record a sale to see the chart and estimate.'}
          </p>
        )}
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="text-sm font-semibold text-slate-900 mb-1">
            {t.topStockValue}
          </h2>
          <p className="text-xs text-slate-500 mb-5">{locale === 'bn' ? 'মজুদের দামে শীর্ষ পণ্য (টাকা)' : 'Stock value of the top products (BDT)'}</p>
          {stockChartData.length ? (
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={stockChartData}
                margin={{ top: 8, right: 12, left: 0, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                <XAxis
                  dataKey="name"
                  tick={{ fill: '#64748b', fontSize: 10 }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fill: '#64748b', fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(v: number) => `৳${Math.round(v / 1000)}k`}
                />
                <Tooltip
                  formatter={(value) =>
                    typeof value === 'number' ? formatBDT(value) : ''
                  }
                />
                <Bar dataKey="value" fill="#0f172a" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          ) : (
            <p className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
              {locale === 'bn' ? 'এখনো কোনো পণ্য যোগ করা হয়নি।' : 'No stock has been added yet.'}
            </p>
          )}
        </div>
      </div>
    </div>
  );
};
