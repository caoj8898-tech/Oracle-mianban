// Widget: a glanceable view of the local Oracle records — tenancy count,
// running instances, running boot tasks and successful creations, straight
// from the same getDashboard action the app uses. The cards carry their own
// pastel surfaces, so the widget itself stays transparent and lets the
// host's background show through.

import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { widgetId, widgetSize } from "./spaceTarget";

export function Widget() {
  const dashboard = useQuery({
    queryKey: ["dashboard"],
    queryFn: () => api.getDashboard({}),
  });
  const d = dashboard.data;
  const size = widgetSize ?? "small";
  const large = size === "large";

  const cells = d
    ? [
        { label: "租户", value: d.tenancyCount, bg: "var(--card-tenancy)" },
        {
          label: "运行实例",
          value: d.runningInstanceCount,
          bg: "var(--card-instance)",
        },
        {
          label: "运行任务",
          value: d.runningTaskCount,
          bg: "var(--card-task)",
        },
        {
          label: "创建成功",
          value: d.successCount,
          bg: "var(--card-success)",
        },
      ]
    : [];

  return (
    <div
      className={`grid h-screen w-screen place-items-center text-[var(--text)] ${
        large ? "p-4" : "p-2"
      }`}
      data-widget={widgetId ?? "default"}
      data-widget-size={size}
    >
      {dashboard.isPending ? (
        <p className="text-xs text-[var(--dim)]">加载中…</p>
      ) : dashboard.error || !d ? (
        <p className="text-xs text-[var(--dim)]">暂时无法加载</p>
      ) : (
        <div className="w-full min-w-0 overflow-hidden">
          <p className={`font-bold ${large ? "mb-3 text-base" : "mb-1.5 text-xs"}`}>
            Oracle 运行总览
          </p>
          <div className={`grid grid-cols-2 ${large ? "gap-3" : "gap-1.5"}`}>
            {cells.map((c) => (
              <div
                key={c.label}
                className={`min-w-0 rounded-2xl ${large ? "px-3.5 py-3" : "px-2.5 py-1.5"}`}
                style={{ background: c.bg }}
              >
                <p className={`text-[var(--dim)] ${large ? "text-xs" : "text-[10px]"}`}>
                  {c.label}
                </p>
                <p
                  className={`font-bold leading-tight ${
                    large ? "text-3xl" : "text-xl"
                  }`}
                >
                  {c.value}
                </p>
              </div>
            ))}
          </div>
          {large && d.recentLogs[0] && (
            <p className="mt-3 line-clamp-2 break-all text-xs leading-snug text-[var(--dim)]">
              最近：
              {d.recentLogs[0].message.length > 90
                ? `${d.recentLogs[0].message.slice(0, 90)}…`
                : d.recentLogs[0].message}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
