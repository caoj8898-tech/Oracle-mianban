import { useEffect, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim, setFailureNoticeText } from "@hatch/space-sdk/client";
import { api, type ApiResponse } from "./api";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();

setFailureNoticeText((error) =>
  error instanceof Error && error.message ? error.message : "操作失败，请重试",
);

type Tenancy = ApiResponse<typeof api, "listTenancies">["tenancies"][number];
type Task = ApiResponse<typeof api, "listTasks">["tasks"][number];
type Instance = ApiResponse<typeof api, "listInstances">["instances"][number];
type Network = ApiResponse<typeof api, "listNetworks">["networks"][number];
type LogEntry = ApiResponse<typeof api, "listLogs">["logs"][number];
type Dashboard = ApiResponse<typeof api, "getDashboard">;

type Tab =
  | "dashboard"
  | "tasks"
  | "tenancies"
  | "instances"
  | "networks"
  | "ops"
  | "settings";

// Oracle Cloud 全部 44 个商业区域（与 oracle-panel 的区域清单逐条对齐），选区域不用手打。
const REGIONS: { id: string; label: string }[] = [
  { id: "af-casablanca-1", label: "卡萨布兰卡" },
  { id: "af-johannesburg-1", label: "约翰内斯堡" },
  { id: "ap-batam-1", label: "巴淡岛" },
  { id: "ap-chuncheon-1", label: "春川" },
  { id: "ap-hyderabad-1", label: "海得拉巴" },
  { id: "ap-kulai-2", label: "古来" },
  { id: "ap-melbourne-1", label: "墨尔本" },
  { id: "ap-mumbai-1", label: "孟买" },
  { id: "ap-osaka-1", label: "大阪" },
  { id: "ap-seoul-1", label: "首尔" },
  { id: "ap-singapore-1", label: "新加坡" },
  { id: "ap-singapore-2", label: "新加坡 2" },
  { id: "ap-sydney-1", label: "悉尼" },
  { id: "ap-tokyo-1", label: "东京" },
  { id: "ca-montreal-1", label: "蒙特利尔" },
  { id: "ca-toronto-1", label: "多伦多" },
  { id: "eu-amsterdam-1", label: "阿姆斯特丹" },
  { id: "eu-frankfurt-1", label: "法兰克福" },
  { id: "eu-madrid-1", label: "马德里" },
  { id: "eu-madrid-3", label: "马德里 3" },
  { id: "eu-marseille-1", label: "马赛" },
  { id: "eu-milan-1", label: "米兰" },
  { id: "eu-paris-1", label: "巴黎" },
  { id: "eu-stockholm-1", label: "斯德哥尔摩" },
  { id: "eu-turin-1", label: "都灵" },
  { id: "eu-zurich-1", label: "苏黎世" },
  { id: "il-jerusalem-1", label: "耶路撒冷" },
  { id: "me-abudhabi-1", label: "阿布扎比" },
  { id: "me-dubai-1", label: "迪拜" },
  { id: "me-jeddah-1", label: "吉达" },
  { id: "me-riyadh-1", label: "利雅得" },
  { id: "mx-monterrey-1", label: "蒙特雷" },
  { id: "mx-queretaro-1", label: "克雷塔罗" },
  { id: "sa-bogota-1", label: "波哥大" },
  { id: "sa-santiago-1", label: "圣地亚哥" },
  { id: "sa-saopaulo-1", label: "圣保罗" },
  { id: "sa-valparaiso-1", label: "瓦尔帕莱索" },
  { id: "sa-vinhedo-1", label: "维涅杜" },
  { id: "uk-cardiff-1", label: "加的夫" },
  { id: "uk-london-1", label: "伦敦" },
  { id: "us-ashburn-1", label: "阿什本（美东）" },
  { id: "us-chicago-1", label: "芝加哥" },
  { id: "us-phoenix-1", label: "凤凰城（美西）" },
  { id: "us-sanjose-1", label: "圣何塞" },
];

const SHAPES = [
  "VM.Standard.A1.Flex",
  "VM.Standard.E2.1.Micro",
  "VM.Standard.E3.Flex",
  "VM.Standard.E4.Flex",
  "VM.Standard3.Flex",
  "VM.Standard.E5.Flex",
];

function regionLabel(id: string): string {
  if (!id) return "未指定区域";
  const r = REGIONS.find((x) => x.id === id);
  return r ? `${r.label} · ${r.id}` : id;
}

function fmtTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${fmtTime(iso)}`;
}

/* ---------------- icons (inline SVG, stroke style) ---------------- */

function Icon({ d, filled }: { d: ReactNode; filled?: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-[22px] w-[22px]"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {d}
    </svg>
  );
}

const ICONS = {
  grid: (
    <>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.6" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.6" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.6" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="1.6" />
    </>
  ),
  clipboard: (
    <>
      <rect x="5" y="4.5" width="14" height="16.5" rx="2" />
      <path d="M9 4.8V3.2h6v1.6" />
      <path d="M9 11h6M9 15h4" />
    </>
  ),
  users: (
    <>
      <circle cx="9" cy="8" r="3.2" />
      <path d="M3.5 19.2c.6-3.1 2.8-4.7 5.5-4.7s4.9 1.6 5.5 4.7" />
      <circle cx="17.2" cy="9" r="2.4" />
      <path d="M16.2 14.6c2.2.3 3.7 1.8 4.2 4.6" />
    </>
  ),
  monitor: (
    <>
      <rect x="3" y="4.5" width="18" height="12" rx="2" />
      <path d="M9.5 20.5h5M12 16.5v4" />
    </>
  ),
  alert: (
    <>
      <circle cx="12" cy="12" r="8.6" />
      <path d="M12 7.8V13" />
      <circle cx="12" cy="16.3" r="0.4" fill="currentColor" />
    </>
  ),
  gauge: (
    <>
      <path d="M4 15a8 8 0 1 1 16 0" />
      <path d="m12 15 3.8-4.2" />
      <path d="M3.5 19h17" />
    </>
  ),
  bell: (
    <>
      <path d="M6 16v-5a6 6 0 1 1 12 0v5l1.3 2.6H4.7L6 16Z" />
      <path d="M10 21a2.2 2.2 0 0 0 4 0" />
    </>
  ),
  moon: <path d="M20 13.6A8.2 8.2 0 1 1 10.4 4a6.6 6.6 0 0 0 9.6 9.6Z" />,
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5 5l1.7 1.7M17.3 17.3 19 19M19 5l-1.7 1.7M6.7 17.3 5 19" />
    </>
  ),
  refresh: (
    <>
      <path d="M20 12a8 8 0 1 1-2.34-5.66" />
      <path d="M20.2 3.4v4.4h-4.4" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  x: <path d="M6 6l12 12M18 6 6 18" />,
  trash: (
    <>
      <path d="M4.5 6.5h15M9.5 6.2V4h5v2.2M6.5 6.5l.9 13.5h9.2l.9-13.5" />
      <path d="M10 10.5v6M14 10.5v6" />
    </>
  ),
  pause: <path d="M9 5.5v13M15 5.5v13" />,
  play: <path d="M8 5.5v13l11-6.5Z" />,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  stop: <rect x="6.5" y="6.5" width="11" height="11" rx="2" />,
};

/* ---------------- shared UI pieces ---------------- */

const inputCls =
  "w-full rounded-xl border border-[var(--border)] bg-[var(--surface-soft)] px-3 py-2 text-sm text-[var(--text)] outline-none focus:border-[var(--accent)]";
const labelCls =
  "mb-1.5 block text-[13px] font-medium text-[var(--dim)]";

function Field({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div>
      <span className={labelCls}>{label}</span>
      {children}
    </div>
  );
}

function Sheet({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
      <button
        type="button"
        aria-label="关闭"
        className="absolute inset-0 bg-black/40"
        onClick={onClose}
      />
      <div className="relative max-h-[88vh] w-full max-w-lg overflow-y-auto rounded-t-[26px] bg-[var(--surface)] p-5 pb-7 shadow-xl sm:rounded-[26px]">
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-lg font-bold">{title}</h3>
          <button
            type="button"
            aria-label="关闭弹窗"
            onClick={onClose}
            className="grid h-9 w-9 place-items-center rounded-full bg-[var(--surface-soft)] text-[var(--dim)]"
          >
            <Icon d={ICONS.x} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function Pill({
  text,
  tone,
}: {
  text: string;
  tone: "green" | "red" | "gray" | "orange" | "blue";
}) {
  const tones = {
    green: "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400",
    red: "bg-red-500/12 text-red-600 dark:text-red-400",
    gray: "bg-zinc-500/12 text-[var(--dim)]",
    orange: "bg-orange-500/12 text-orange-600 dark:text-orange-400",
    blue: "bg-blue-500/12 text-blue-600 dark:text-blue-400",
  } as const;
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-medium ${tones[tone]}`}
    >
      {text}
    </span>
  );
}

function EmptyState({ text }: { text: string }) {
  return (
    <div className="rounded-[var(--radius)] bg-[var(--surface)] px-5 py-10 text-center text-sm text-[var(--dim)] shadow-[var(--shadow-card)]">
      {text}
    </div>
  );
}

function SmallBtn({
  children,
  onClick,
  danger,
  ariaLabel,
}: {
  children: ReactNode;
  onClick: () => void;
  danger?: boolean;
  ariaLabel: string;
}) {
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      onClick={onClick}
      className={`inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-[13px] font-medium ${
        danger
          ? "bg-red-500/10 text-red-600 dark:text-red-400"
          : "bg-[var(--surface-soft)] text-[var(--text)]"
      }`}
    >
      {children}
    </button>
  );
}

function DeleteBtn({
  id,
  pendingId,
  setPendingId,
  onDelete,
  label,
}: {
  id: number;
  pendingId: number | null;
  setPendingId: (v: number | null) => void;
  onDelete: (id: number) => void;
  label: string;
}) {
  if (pendingId === id) {
    return (
      <span className="inline-flex gap-1.5">
        <button
          type="button"
          aria-label={`确认删除${label}`}
          onClick={() => {
            onDelete(id);
            setPendingId(null);
          }}
          className="rounded-full bg-red-500 px-3 py-1.5 text-[13px] font-medium text-white"
        >
          确认删除
        </button>
        <button
          type="button"
          aria-label="取消删除"
          onClick={() => setPendingId(null)}
          className="rounded-full bg-[var(--surface-soft)] px-3 py-1.5 text-[13px] font-medium"
        >
          取消
        </button>
      </span>
    );
  }
  return (
    <SmallBtn danger ariaLabel={`删除${label}`} onClick={() => setPendingId(id)}>
      <Icon d={ICONS.trash} /> 删除
    </SmallBtn>
  );
}

function FormError({ error }: { error: string }) {
  if (!error) return null;
  return <p className="text-sm text-red-500">{error}</p>;
}

function SubmitBtn({ children }: { children: ReactNode }) {
  return (
    <button
      type="submit"
      className="w-full rounded-2xl bg-[var(--accent)] py-3 text-base font-bold text-white shadow-[0_8px_20px_rgba(255,122,26,0.35)] active:bg-[var(--accent-deep)]"
    >
      {children}
    </button>
  );
}

/* ---------------- dashboard ---------------- */

function StatCard({
  title,
  value,
  link,
  bg,
  tick,
  onClick,
}: {
  title: string;
  value: number;
  link: string;
  bg: string;
  tick: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`${title}：${value}，${link}`}
      className="relative overflow-hidden rounded-[var(--radius)] px-5 pb-5 pt-6 text-left shadow-[var(--shadow-card)]"
      style={{ background: bg }}
    >
      <span
        className="absolute left-6 top-0 h-[5px] w-11 rounded-b-full"
        style={{ background: tick }}
      />
      <span className="block text-[15px] text-[var(--dim)]">{title}</span>
      <span className="mt-1 block text-[44px] font-bold leading-none">
        {value}
      </span>
      <span className="mt-3 block text-sm text-[var(--dim)]">{link} ↗</span>
    </button>
  );
}

function DashboardView({
  data,
  onNavigate,
  onNewTask,
  onRefresh,
  refreshing,
}: {
  data: Dashboard;
  onNavigate: (t: Tab) => void;
  onNewTask: () => void;
  onRefresh: () => void;
  refreshing: boolean;
}) {
  const updated = new Date(data.updatedAt);
  const max = Math.max(1, ...data.trend.map((b) => b.count));
  const totalRecent = data.trend.reduce((s, b) => s + b.count, 0);
  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-[32px] font-bold leading-tight">运行总览</h2>
        <p className="mt-1.5 text-sm text-[var(--dim)]">
          {updated.getMonth() + 1}月{updated.getDate()}日 · 更新于{" "}
          {fmtTime(data.updatedAt)}
        </p>
        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
          开机任务由服务端执行器直接调用 Oracle API 自动抢机，每次创建结果都会自动写入日志；统计来自本面板的任务与实例记录。
        </p>
      </div>

      <div className="flex gap-3">
        <button
          type="button"
          onClick={onRefresh}
          className="inline-flex items-center gap-1.5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-6 py-3 text-base font-bold shadow-[var(--shadow-card)]"
        >
          <span className={refreshing ? "animate-spin" : ""}>
            <Icon d={ICONS.refresh} />
          </span>
          刷新
        </button>
        <button
          type="button"
          onClick={onNewTask}
          className="rounded-2xl bg-[var(--accent)] px-6 py-3 text-base font-bold text-white shadow-[0_10px_24px_rgba(255,122,26,0.4)] active:bg-[var(--accent-deep)]"
        >
          新建任务
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3.5">
        <StatCard
          title="租户"
          value={data.tenancyCount}
          link="租户管理"
          bg="var(--card-tenancy)"
          tick="var(--tick-tenancy)"
          onClick={() => onNavigate("tenancies")}
        />
        <StatCard
          title="运行实例"
          value={data.runningInstanceCount}
          link="已同步的实例记录"
          bg="var(--card-instance)"
          tick="var(--tick-instance)"
          onClick={() => onNavigate("instances")}
        />
        <StatCard
          title="运行任务"
          value={data.runningTaskCount}
          link="开机任务"
          bg="var(--card-task)"
          tick="var(--tick-task)"
          onClick={() => onNavigate("tasks")}
        />
        <StatCard
          title="创建成功"
          value={data.successCount}
          link="累计成功次数"
          bg="var(--card-success)"
          tick="var(--tick-success)"
          onClick={() => onNavigate("tasks")}
        />
      </div>

      <section className="rounded-[var(--radius)] bg-[var(--surface)] p-5 shadow-[var(--shadow-card)]">
        <div className="flex items-baseline justify-between">
          <h3 className="text-xl font-bold">运行日志趋势</h3>
          <span className="text-sm text-[var(--dim)]">近 30 分钟</span>
        </div>
        <div className="mt-5 flex h-36 items-end gap-2" aria-hidden="true">
          {data.trend.map((b, i) => (
            <div
              key={i}
              className="flex h-full flex-1 flex-col items-center justify-end gap-1.5"
            >
              <span className="text-sm font-medium">{b.count}</span>
              <div
                className="w-full rounded-t-md bg-gradient-to-t from-orange-400/70 to-orange-300/40"
                style={{
                  height: `${Math.max(3, (b.count / max) * 78)}%`,
                }}
              />
            </div>
          ))}
        </div>
        <div className="mt-2 flex gap-2 border-t border-[var(--border)] pt-2">
          {data.trend.map((b, i) => (
            <span
              key={i}
              className="flex-1 text-center text-xs text-[var(--dim)]"
            >
              {b.label}
            </span>
          ))}
        </div>
        <div className="mt-4 flex items-center justify-between border-t border-[var(--border)] pt-3.5">
          <span className="text-sm text-[var(--dim)]">
            {totalRecent === 0
              ? "近 30 分钟暂无日志"
              : `近 30 分钟共 ${totalRecent} 条日志`}
          </span>
          <button
            type="button"
            onClick={() => onNavigate("ops")}
            className="text-sm font-medium"
          >
            查看日志 →
          </button>
        </div>
      </section>

      {data.recentLogs.length > 0 && (
        <section className="rounded-[var(--radius)] bg-[var(--surface)] p-5 shadow-[var(--shadow-card)]">
          <h3 className="mb-3 text-base font-bold">最近动态</h3>
          <ul className="space-y-2.5">
            {data.recentLogs.map((l) => (
              <li key={l.id} className="flex items-start gap-2.5 text-sm">
                <LogDot level={l.level} />
                <span className="min-w-0 flex-1 leading-snug [overflow-wrap:anywhere]">
                  {l.message}
                </span>
                <span className="shrink-0 text-xs text-[var(--dim)]">
                  {fmtTime(l.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function LogDot({ level }: { level: LogEntry["level"] }) {
  const colors = {
    info: "bg-blue-500",
    success: "bg-emerald-500",
    warn: "bg-amber-500",
    error: "bg-red-500",
  } as const;
  return (
    <span
      className={`mt-[7px] h-2 w-2 shrink-0 rounded-full ${colors[level]}`}
    />
  );
}

/* ---------------- tasks ---------------- */

const TASK_STATUS: Record<
  Task["status"],
  { text: string; tone: "green" | "red" | "gray" | "orange" | "blue" }
> = {
  running: { text: "运行中", tone: "green" },
  paused: { text: "已暂停", tone: "orange" },
  success: { text: "创建成功", tone: "blue" },
  failed: { text: "已失败", tone: "red" },
  stopped: { text: "已停止", tone: "gray" },
};

// 常用规格预设：点一下自动填好机型 / OCPU / 内存，不用逐项输入。
const SHAPE_PRESETS: {
  label: string;
  shape: string;
  ocpus: string;
  memoryGb: string;
}[] = [
  { label: "ARM 免费 4C24G", shape: "VM.Standard.A1.Flex", ocpus: "4", memoryGb: "24" },
  { label: "ARM 2C12G", shape: "VM.Standard.A1.Flex", ocpus: "2", memoryGb: "12" },
  { label: "ARM 1C6G", shape: "VM.Standard.A1.Flex", ocpus: "1", memoryGb: "6" },
  { label: "AMD 免费微型", shape: "VM.Standard.E2.1.Micro", ocpus: "1", memoryGb: "1" },
  { label: "E4 通用 2C16G", shape: "VM.Standard.E4.Flex", ocpus: "2", memoryGb: "16" },
];

type OciImage = ApiResponse<typeof api, "listImages">["images"][number];

function TaskForm({
  tenancies,
  defaults,
  onClose,
}: {
  tenancies: Tenancy[];
  defaults: { region: string; shape: string; retryIntervalMin: number };
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [tenancyId, setTenancyId] = useState("");
  const [region, setRegion] = useState(defaults.region);
  const [shape, setShape] = useState(defaults.shape);
  const [ocpus, setOcpus] = useState("4");
  const [memoryGb, setMemoryGb] = useState("24");
  const [bootVolumeGb, setBootVolumeGb] = useState("50");
  const [osImage, setOsImage] = useState("");
  const [availabilityDomain, setAvailabilityDomain] = useState("");
  const [imageOcid, setImageOcid] = useState("");
  const [subnetOcid, setSubnetOcid] = useState("");
  const [compartmentOcid, setCompartmentOcid] = useState("");
  const [retryIntervalMin, setRetryIntervalMin] = useState(
    String(defaults.retryIntervalMin),
  );
  const [maxRetries, setMaxRetries] = useState("0");
  const [loginType, setLoginType] = useState<"key" | "password">("key");
  const [sshPassword, setSshPassword] = useState("");
  const [images, setImages] = useState<OciImage[]>([]);
  const [imageMsg, setImageMsg] = useState("");
  const [error, setError] = useState("");

  const imagesMut = useMutation({
    mutationFn: async () =>
      await api.listImages({
        tenancyId: Number(tenancyId),
        shape,
        region,
      }),
    onSuccess: (res) => {
      setImages(res.images);
      setImageMsg(
        res.ok
          ? `已从 OCI 获取 ${res.images.length} 个镜像，选一个即可`
          : res.message,
      );
    },
    onError: (e) =>
      setImageMsg(e instanceof Error ? e.message : "获取镜像失败"),
  });

  const add = useMutation({
    mutationFn: async () =>
      await api.addTask({
        tenancyId: tenancyId ? Number(tenancyId) : null,
        name: name.trim(),
        region,
        shape,
        ocpus: Number(ocpus) || 1,
        memoryGb: Number(memoryGb) || 1,
        bootVolumeGb: Number(bootVolumeGb) || 50,
        osImage: osImage.trim(),
        availabilityDomain: availabilityDomain.trim(),
        imageOcid: imageOcid.trim(),
        subnetOcid: subnetOcid.trim(),
        compartmentOcid: compartmentOcid.trim(),
        loginType,
        sshPassword: loginType === "password" ? sshPassword : "",
        retryIntervalMin: Number(retryIntervalMin) || 5,
        maxRetries: Number(maxRetries) || 0,
      }),
    onSuccess: onClose,
    onError: (e) => setError(e instanceof Error ? e.message : "创建失败"),
  });

  return (
    <Sheet title="新建开机任务" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) {
            setError("请填写任务名称");
            return;
          }
          if (loginType === "password" && !sshPassword) {
            setError("密码登录需要填写 SSH 登录密码");
            return;
          }
          add.mutate();
        }}
      >
        <Field label="任务名称 *">
          <input
            aria-label="任务名称"
            className={inputCls}
            {...FIELDS.addTask.name}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="如：新加坡 ARM 4C24G"
          />
        </Field>
        <Field label="所属租户">
          <select
            aria-label="所属租户"
            className={inputCls}
            value={tenancyId}
            onChange={(e) => setTenancyId(e.target.value)}
          >
            <option value="">未指定</option>
            {tenancies.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="常用规格（点选自动填）">
          <div className="flex flex-wrap gap-2">
            {SHAPE_PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                aria-label={`规格预设：${p.label}`}
                onClick={() => {
                  setShape(p.shape);
                  setOcpus(p.ocpus);
                  setMemoryGb(p.memoryGb);
                }}
                className={`rounded-full px-3.5 py-1.5 text-[13px] font-medium ${
                  shape === p.shape && ocpus === p.ocpus && memoryGb === p.memoryGb
                    ? "bg-[var(--accent)] text-white"
                    : "bg-[var(--surface-soft)] text-[var(--dim)]"
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="区域">
            <select
              aria-label="区域"
              className={inputCls}
              value={region}
              onChange={(e) => setRegion(e.target.value)}
            >
              <option value="">未指定</option>
              {REGIONS.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label} · {r.id}
                </option>
              ))}
            </select>
          </Field>
          <Field label="规格 Shape">
            <select
              aria-label="规格 Shape"
              className={inputCls}
              value={shape}
              onChange={(e) => setShape(e.target.value)}
            >
              {SHAPES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </Field>
          <Field label="OCPU">
            <input
              aria-label="OCPU"
              className={inputCls}
              {...FIELDS.addTask.ocpus}
              value={ocpus}
              onChange={(e) => setOcpus(e.target.value)}
            />
          </Field>
          <Field label="内存 (GB)">
            <input
              aria-label="内存 GB"
              className={inputCls}
              {...FIELDS.addTask.memoryGb}
              value={memoryGb}
              onChange={(e) => setMemoryGb(e.target.value)}
            />
          </Field>
          <Field label="启动卷 (GB)">
            <input
              aria-label="启动卷 GB"
              className={inputCls}
              {...FIELDS.addTask.bootVolumeGb}
              value={bootVolumeGb}
              onChange={(e) => setBootVolumeGb(e.target.value)}
            />
          </Field>
          <Field label="系统镜像（留空自动选最新 Ubuntu）">
            <input
              aria-label="系统镜像"
              className={inputCls}
              {...FIELDS.addTask.osImage}
              value={osImage}
              onChange={(e) => setOsImage(e.target.value)}
              placeholder="留空自动选，或填 Ubuntu 24.04 / ocid1.image…"
            />
          </Field>
          <Field label="镜像 OCID（优先）">
            <input
              aria-label="镜像 OCID"
              className={inputCls}
              {...FIELDS.addTask.imageOcid}
              value={imageOcid}
              onChange={(e) => setImageOcid(e.target.value)}
              placeholder="ocid1.image.oc1…"
            />
          </Field>
          <Field label="可用性域 AD">
            <input
              aria-label="可用性域"
              className={inputCls}
              {...FIELDS.addTask.availabilityDomain}
              value={availabilityDomain}
              onChange={(e) => setAvailabilityDomain(e.target.value)}
              placeholder="留空自动取第一个 AD"
            />
          </Field>
          <Field label="子网 OCID（覆盖租户）">
            <input
              aria-label="任务子网 OCID"
              className={inputCls}
              {...FIELDS.addTask.subnetOcid}
              value={subnetOcid}
              onChange={(e) => setSubnetOcid(e.target.value)}
              placeholder="ocid1.subnet.oc1…"
            />
          </Field>
          <Field label="区间 OCID（覆盖租户）">
            <input
              aria-label="任务区间 OCID"
              className={inputCls}
              {...FIELDS.addTask.compartmentOcid}
              value={compartmentOcid}
              onChange={(e) => setCompartmentOcid(e.target.value)}
              placeholder="留空用租户区间/租户 OCID"
            />
          </Field>
          <Field label="重试间隔 (分钟)">
            <input
              aria-label="重试间隔分钟"
              className={inputCls}
              {...FIELDS.addTask.retryIntervalMin}
              value={retryIntervalMin}
              onChange={(e) => setRetryIntervalMin(e.target.value)}
            />
          </Field>
          <Field label="最大重试次数 (0 = 不限)">
            <input
              aria-label="最大重试次数"
              className={inputCls}
              {...FIELDS.addTask.maxRetries}
              value={maxRetries}
              onChange={(e) => setMaxRetries(e.target.value)}
            />
          </Field>
        </div>
        <Field label="从 OCI 选择镜像（细分版本，实时获取）">
          <div className="space-y-2">
            <button
              type="button"
              aria-label="从 OCI 获取镜像列表"
              disabled={!tenancyId || imagesMut.isPending}
              onClick={() => imagesMut.mutate()}
              className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-soft)] px-3.5 py-1.5 text-[13px] font-medium text-[var(--text)] disabled:opacity-50"
            >
              <Icon d={ICONS.refresh} />{" "}
              {imagesMut.isPending
                ? "正在从 OCI 获取…"
                : tenancyId
                  ? "获取该机型的镜像列表"
                  : "先选择所属租户"}
            </button>
            {images.length > 0 && (
              <select
                aria-label="选择 OCI 镜像"
                className={inputCls}
                value={imageOcid}
                onChange={(e) => {
                  const picked = images.find((im) => im.id === e.target.value);
                  setImageOcid(e.target.value);
                  if (picked) setOsImage(picked.displayName);
                }}
              >
                <option value="">不指定（自动选最新 Ubuntu）</option>
                {images.map((im) => (
                  <option key={im.id} value={im.id}>
                    {im.displayName}
                  </option>
                ))}
              </select>
            )}
            {imageMsg && (
              <p className="text-[13px] text-[var(--dim)]">{imageMsg}</p>
            )}
          </div>
        </Field>
        <Field label="SSH 登录方式">
          <div className="space-y-2">
            <div className="flex gap-2">
              {(
                [
                  { key: "key", text: "密钥登录（用租户的 SSH 公钥）" },
                  { key: "password", text: "密码登录（cloud-init 自动设置）" },
                ] as const
              ).map((o) => (
                <button
                  key={o.key}
                  type="button"
                  aria-label={`登录方式：${o.text}`}
                  onClick={() => setLoginType(o.key)}
                  className={`rounded-full px-3.5 py-1.5 text-[13px] font-medium ${
                    loginType === o.key
                      ? "bg-[var(--accent)] text-white"
                      : "bg-[var(--surface-soft)] text-[var(--dim)]"
                  }`}
                >
                  {o.text}
                </button>
              ))}
            </div>
            {loginType === "password" && (
              <input
                aria-label="SSH 登录密码"
                type="password"
                className={inputCls}
                {...FIELDS.addTask.sshPassword}
                value={sshPassword}
                onChange={(e) => setSshPassword(e.target.value)}
                placeholder="实例创建后用 opc / ubuntu 用户 + 此密码 SSH 登录"
              />
            )}
          </div>
        </Field>
        <FormError error={error} />
        <SubmitBtn>创建并开始运行</SubmitBtn>
      </form>
    </Sheet>
  );
}

function TasksView({
  tasks,
  tenancies,
  defaults,
  sheetOpen,
  setSheetOpen,
}: {
  tasks: Task[];
  tenancies: Tenancy[];
  defaults: { region: string; shape: string; retryIntervalMin: number };
  sheetOpen: boolean;
  setSheetOpen: (v: boolean) => void;
}) {
  const [pendingDelete, setPendingDelete] = useState<number | null>(null);
  const [runMsg, setRunMsg] = useState<Record<number, string>>({});

  const statusMut = useMutation({
    mutationFn: async (v: { id: number; status: Task["status"] }) =>
      await api.updateTaskStatus(v),
  });
  const deleteMut = useMutation({
    mutationFn: async (id: number) => await api.deleteTask({ id }),
  });
  const runOnceMut = useMutation({
    mutationFn: async (id: number) => await api.runTaskOnce({ id }),
    onSuccess: (res, id) =>
      setRunMsg((m) => ({ ...m, [id]: res.message })),
    onError: (e, id) =>
      setRunMsg((m) => ({
        ...m,
        [id]: e instanceof Error ? e.message : "执行失败",
      })),
  });

  return (
    <div className="space-y-3.5">
      <div className="flex items-center justify-between">
        <p className="text-sm text-[var(--dim)]">
          共 {tasks.length} 个任务 ·{" "}
          {tasks.filter((t) => t.status === "running").length} 个运行中
        </p>
        <button
          type="button"
          onClick={() => setSheetOpen(true)}
          className="inline-flex items-center gap-1 rounded-2xl bg-[var(--accent)] px-4 py-2.5 text-sm font-bold text-white shadow-[0_8px_20px_rgba(255,122,26,0.35)]"
        >
          <Icon d={ICONS.plus} /> 新建任务
        </button>
      </div>

      <p className="rounded-2xl bg-[var(--surface-soft)] px-4 py-3 text-[13px] leading-relaxed text-[var(--dim)]">
        执行器在服务端每分钟自动推进到期任务，直接调用 Oracle API
        抢机；不用打开这个页面、不用电脑开机。你只需填租户、机型和规格，其余全自动：规格可点预设一键填，镜像可从
        OCI 实时列表里选细分版本（留空则自动选该机型最新的 Ubuntu
        镜像），可用区没指定自动遍历，某个可用区容量不足会在同一次尝试里自动换下一个可用区（可在系统设置里关），登录方式可选密钥或密码（密码由
        cloud-init 在开机时自动设置），每次尝试的结果都会自动写入运维日志。
      </p>
      {tasks.length === 0 ? (
        <EmptyState text="暂无开机任务。先在租户里填好 API 私钥、子网 OCID 和 SSH 公钥，再点「新建任务」创建自动抢机任务。" />
      ) : (
        tasks.map((t) => {
          const st = TASK_STATUS[t.status];
          return (
            <article
              key={t.id}
              className="rounded-[var(--radius)] bg-[var(--surface)] p-5 shadow-[var(--shadow-card)]"
            >
              <div className="flex items-start justify-between gap-3">
                <h3 className="text-base font-bold leading-snug">{t.name}</h3>
                <Pill text={st.text} tone={st.tone} />
              </div>
              <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--dim)]">
                {t.tenancyName ? `租户：${t.tenancyName} · ` : ""}
                {regionLabel(t.region)}
                <br />
                {t.shape} · {t.ocpus} OCPU · {t.memoryGb} GB · 启动卷{" "}
                {t.bootVolumeGb} GB
                {t.osImage ? ` · ${t.osImage}` : ""}
                {" · "}
                {t.loginType === "password"
                  ? `密码登录${t.hasSshPassword ? "（已设置）" : ""}`
                  : "密钥登录"}
              </p>
              <p className="mt-2 text-[13px] text-[var(--dim)]">
                已尝试{" "}
                <span className="font-bold text-[var(--text)]">
                  {t.attempts}
                </span>{" "}
                次 · 每 {t.retryIntervalMin} 分钟自动重试
                {t.maxRetries > 0 ? ` · 上限 ${t.maxRetries} 次` : " · 不限次数"}
                {t.lastAttemptAt && (
                  <>
                    <br />
                    上次尝试：{fmtDateTime(t.lastAttemptAt)}
                  </>
                )}
                {t.status === "running" && t.nextAttemptAt && (
                  <>
                    {" "}· 下次：{fmtDateTime(t.nextAttemptAt)}
                  </>
                )}
                {(t.imageOcid || t.osImage) && (
                  <>
                    <br />
                    镜像：{t.imageOcid || t.osImage}
                  </>
                )}
              </p>
              {t.lastMessage && (
                <p className="mt-1.5 rounded-xl bg-[var(--surface-soft)] px-3 py-2 text-[13px] text-[var(--dim)]">
                  {t.lastMessage}
                </p>
              )}
              {runMsg[t.id] && (
                <p className="mt-1.5 rounded-xl bg-[var(--accent-soft)] px-3 py-2 text-[13px]">
                  立即抢一次结果：{runMsg[t.id]}
                </p>
              )}
              <div className="mt-3.5 flex flex-wrap gap-2">
                {t.status === "running" && (
                  <>
                    <SmallBtn
                      ariaLabel={`立即抢一次：${t.name}`}
                      onClick={() => runOnceMut.mutate(t.id)}
                    >
                      <Icon d={ICONS.refresh} />{" "}
                      {runOnceMut.isPending ? "正在调用 OCI…" : "立即抢一次"}
                    </SmallBtn>
                    <SmallBtn
                      ariaLabel={`暂停任务：${t.name}`}
                      onClick={() =>
                        statusMut.mutate({ id: t.id, status: "paused" })
                      }
                    >
                      <Icon d={ICONS.pause} /> 暂停
                    </SmallBtn>
                  </>
                )}
                {t.status === "paused" && (
                  <SmallBtn
                    ariaLabel={`继续任务：${t.name}`}
                    onClick={() =>
                      statusMut.mutate({ id: t.id, status: "running" })
                    }
                  >
                    <Icon d={ICONS.play} /> 继续
                  </SmallBtn>
                )}
                {(t.status === "running" || t.status === "paused") && (
                  <SmallBtn
                    ariaLabel={`停止任务：${t.name}`}
                    onClick={() =>
                      statusMut.mutate({ id: t.id, status: "stopped" })
                    }
                  >
                    <Icon d={ICONS.stop} /> 停止
                  </SmallBtn>
                )}
                {(t.status === "stopped" || t.status === "failed") && (
                  <SmallBtn
                    ariaLabel={`重新运行任务：${t.name}`}
                    onClick={() =>
                      statusMut.mutate({ id: t.id, status: "running" })
                    }
                  >
                    <Icon d={ICONS.play} /> 重新运行
                  </SmallBtn>
                )}
                <DeleteBtn
                  id={t.id}
                  pendingId={pendingDelete}
                  setPendingId={setPendingDelete}
                  onDelete={(id) => deleteMut.mutate(id)}
                  label="任务"
                />
              </div>
            </article>
          );
        })
      )}

      {sheetOpen && (
        <TaskForm
          tenancies={tenancies}
          defaults={defaults}
          onClose={() => setSheetOpen(false)}
        />
      )}
    </div>
  );
}

/* ---------------- tenancies ---------------- */

const TENANCY_STATUS: Record<
  Tenancy["status"],
  { text: string; tone: "green" | "red" | "gray" }
> = {
  active: { text: "正常", tone: "green" },
  error: { text: "异常", tone: "red" },
  unchecked: { text: "待检测", tone: "gray" },
};

function TenancyForm({
  initial,
  onClose,
}: {
  initial: Tenancy | null;
  onClose: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [region, setRegion] = useState(initial?.region ?? "");
  const [email, setEmail] = useState(initial?.email ?? "");
  const [userOcid, setUserOcid] = useState(initial?.userOcid ?? "");
  const [tenancyOcid, setTenancyOcid] = useState(initial?.tenancyOcid ?? "");
  const [fingerprint, setFingerprint] = useState(initial?.fingerprint ?? "");
  const [privateKeyPem, setPrivateKeyPem] = useState("");
  const [compartmentOcid, setCompartmentOcid] = useState(
    initial?.compartmentOcid ?? "",
  );
  const [subnetOcid, setSubnetOcid] = useState(initial?.subnetOcid ?? "");
  const [sshPublicKey, setSshPublicKey] = useState(initial?.sshPublicKey ?? "");
  const [availabilityDomain, setAvailabilityDomain] = useState(
    initial?.availabilityDomain ?? "",
  );
  const [status, setStatus] = useState<Tenancy["status"]>(
    initial?.status ?? "unchecked",
  );
  const [note, setNote] = useState(initial?.note ?? "");
  const [error, setError] = useState("");

  const save = useMutation({
    mutationFn: async () => {
      const payload = {
        name: name.trim(),
        region,
        email: email.trim(),
        userOcid: userOcid.trim(),
        tenancyOcid: tenancyOcid.trim(),
        fingerprint: fingerprint.trim(),
        privateKeyPem: privateKeyPem.trim(),
        compartmentOcid: compartmentOcid.trim(),
        subnetOcid: subnetOcid.trim(),
        sshPublicKey: sshPublicKey.trim(),
        availabilityDomain: availabilityDomain.trim(),
        note: note.trim(),
      };
      return initial
        ? await api.updateTenancy({ id: initial.id, status, ...payload })
        : await api.addTenancy(payload);
    },
    onSuccess: onClose,
    onError: (e) => setError(e instanceof Error ? e.message : "保存失败"),
  });

  return (
    <Sheet title={initial ? "编辑租户" : "添加租户"} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) {
            setError("请填写租户名称");
            return;
          }
          save.mutate();
        }}
      >
        <Field label="租户名称 *">
          <input
            aria-label="租户名称"
            className={inputCls}
            {...FIELDS.addTenancy.name}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="如：主账号-新加坡"
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="主区域">
            <select
              aria-label="主区域"
              className={inputCls}
              value={region}
              onChange={(e) => setRegion(e.target.value)}
            >
              <option value="">未指定</option>
              {REGIONS.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label} · {r.id}
                </option>
              ))}
            </select>
          </Field>
          {initial && (
            <Field label="检测状态">
              <select
                aria-label="检测状态"
                className={inputCls}
                value={status}
                onChange={(e) =>
                  setStatus(e.target.value as Tenancy["status"])
                }
              >
                <option value="unchecked">待检测</option>
                <option value="active">正常</option>
                <option value="error">异常</option>
              </select>
            </Field>
          )}
        </div>
        <Field label="登录邮箱">
          <input
            aria-label="登录邮箱"
            className={inputCls}
            {...FIELDS.addTenancy.email}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="账号邮箱"
          />
        </Field>
        <Field label="User OCID">
          <input
            aria-label="User OCID"
            className={inputCls}
            {...FIELDS.addTenancy.userOcid}
            value={userOcid}
            onChange={(e) => setUserOcid(e.target.value)}
            placeholder="ocid1.user.oc1.."
          />
        </Field>
        <Field label="Tenancy OCID">
          <input
            aria-label="Tenancy OCID"
            className={inputCls}
            {...FIELDS.addTenancy.tenancyOcid}
            value={tenancyOcid}
            onChange={(e) => setTenancyOcid(e.target.value)}
            placeholder="ocid1.tenancy.oc1.."
          />
        </Field>
        <Field label="API 密钥指纹 Fingerprint">
          <input
            aria-label="API 密钥指纹"
            className={inputCls}
            {...FIELDS.addTenancy.fingerprint}
            value={fingerprint}
            onChange={(e) => setFingerprint(e.target.value)}
            placeholder="aa:bb:cc:…"
          />
        </Field>
        <Field
          label={
            initial?.hasPrivateKey
              ? "API 私钥 PEM（已保存，留空不修改）"
              : "API 私钥 PEM *（自动抢机必填）"
          }
        >
          <textarea
            aria-label="API 私钥 PEM"
            className={`${inputCls} min-h-28 font-mono text-xs`}
            {...FIELDS.addTenancy.privateKeyPem}
            value={privateKeyPem}
            onChange={(e) => setPrivateKeyPem(e.target.value)}
            placeholder={"-----BEGIN PRIVATE KEY-----\n…\n-----END PRIVATE KEY-----"}
          />
          <span className="mt-1 block text-xs leading-relaxed text-[var(--dim)]">
            私钥只保存在本面板服务端数据库，用于给 OCI API 请求签名；不会显示在列表里，也不会写入日志。
          </span>
        </Field>
        <Field label="区间 Compartment OCID（留空用 Tenancy OCID）">
          <input
            aria-label="区间 OCID"
            className={inputCls}
            {...FIELDS.addTenancy.compartmentOcid}
            value={compartmentOcid}
            onChange={(e) => setCompartmentOcid(e.target.value)}
            placeholder="ocid1.compartment.oc1.. 或 ocid1.tenancy.oc1.."
          />
        </Field>
        <Field label="子网 Subnet OCID（抢机必填，可在任务里覆盖）">
          <input
            aria-label="子网 OCID"
            className={inputCls}
            {...FIELDS.addTenancy.subnetOcid}
            value={subnetOcid}
            onChange={(e) => setSubnetOcid(e.target.value)}
            placeholder="ocid1.subnet.oc1.."
          />
        </Field>
        <Field label="默认可用性域 Availability Domain">
          <input
            aria-label="默认可用性域"
            className={inputCls}
            {...FIELDS.addTenancy.availabilityDomain}
            value={availabilityDomain}
            onChange={(e) => setAvailabilityDomain(e.target.value)}
            placeholder="留空自动取第一个 AD，如 Uocm:AP-SINGAPORE-1-AD-1"
          />
        </Field>
        <Field label="SSH 公钥（登录新实例用）">
          <textarea
            aria-label="SSH 公钥"
            className={`${inputCls} min-h-16 font-mono text-xs`}
            {...FIELDS.addTenancy.sshPublicKey}
            value={sshPublicKey}
            onChange={(e) => setSshPublicKey(e.target.value)}
            placeholder="ssh-rsa AAAA… 或 ssh-ed25519 AAAA…"
          />
        </Field>
        <Field label="备注">
          <input
            aria-label="租户备注"
            className={inputCls}
            {...FIELDS.addTenancy.note}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="如：免费层 / 已升级付费"
          />
        </Field>
        <FormError error={error} />
        <SubmitBtn>{initial ? "保存修改" : "添加租户"}</SubmitBtn>
      </form>
    </Sheet>
  );
}

function maskOcid(v: string): string {
  if (!v) return "";
  return v.length > 26 ? `${v.slice(0, 26)}…` : v;
}

function ImportConfigSheet({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState("");
  const [configText, setConfigText] = useState("");
  const [privateKeyPem, setPrivateKeyPem] = useState("");
  const [error, setError] = useState("");
  const imp = useMutation({
    mutationFn: async () =>
      await api.importTenancyConfig({
        name: name.trim(),
        configText,
        privateKeyPem,
      }),
    onSuccess: onClose,
    onError: (e) => setError(e instanceof Error ? e.message : "导入失败"),
  });
  return (
    <Sheet title="导入 OCI 配置" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) {
            setError("请填写租户名称");
            return;
          }
          if (!configText.trim() || !privateKeyPem.trim()) {
            setError("请粘贴配置文件内容和 API 私钥");
            return;
          }
          imp.mutate();
        }}
      >
        <p className="text-[13px] leading-relaxed text-[var(--dim)]">
          把 Oracle 控制台下载的配置文件（~/.oci/config 的内容，含
          user / fingerprint / tenancy / region）和对应的 API
          私钥分别粘贴进来，软件会自动解析出全部参数，不用逐项抄。
        </p>
        <Field label="租户名称 *">
          <input
            aria-label="导入租户名称"
            className={inputCls}
            {...FIELDS.importTenancyConfig.name}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="如：主账号-新加坡"
          />
        </Field>
        <Field label="配置文件内容">
          <textarea
            aria-label="OCI 配置文件内容"
            className={`${inputCls} min-h-28 font-mono text-xs`}
            {...FIELDS.importTenancyConfig.configText}
            value={configText}
            onChange={(e) => setConfigText(e.target.value)}
            placeholder={"[DEFAULT]\nuser=ocid1.user.oc1..\nfingerprint=aa:bb:..\ntenancy=ocid1.tenancy.oc1..\nregion=ap-singapore-1"}
          />
        </Field>
        <Field label="API 私钥 PEM">
          <textarea
            aria-label="导入 API 私钥 PEM"
            className={`${inputCls} min-h-28 font-mono text-xs`}
            {...FIELDS.importTenancyConfig.privateKeyPem}
            value={privateKeyPem}
            onChange={(e) => setPrivateKeyPem(e.target.value)}
            placeholder={"-----BEGIN PRIVATE KEY-----\n…\n-----END PRIVATE KEY-----"}
          />
        </Field>
        <FormError error={error} />
        <SubmitBtn>导入租户</SubmitBtn>
      </form>
    </Sheet>
  );
}

function TenanciesView({ tenancies }: { tenancies: Tenancy[] }) {
  const [sheetOpen, setSheetOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [editing, setEditing] = useState<Tenancy | null>(null);
  const [pendingDelete, setPendingDelete] = useState<number | null>(null);
  const [checkMsg, setCheckMsg] = useState<Record<number, string>>({});
  const deleteMut = useMutation({
    mutationFn: async (id: number) => await api.deleteTenancy({ id }),
  });
  const checkMut = useMutation({
    mutationFn: async (id: number) => await api.checkTenancy({ id }),
    onSuccess: (res, id) =>
      setCheckMsg((m) => ({ ...m, [id]: res.message })),
    onError: (e, id) =>
      setCheckMsg((m) => ({
        ...m,
        [id]: e instanceof Error ? e.message : "检测失败",
      })),
  });
  const syncMut = useMutation({
    mutationFn: async (id: number) => await api.syncInstances({ tenancyId: id }),
    onSuccess: (res, id) =>
      setCheckMsg((m) => ({ ...m, [id]: res.message })),
    onError: (e, id) =>
      setCheckMsg((m) => ({
        ...m,
        [id]: e instanceof Error ? e.message : "同步失败",
      })),
  });
  const syncAllMut = useMutation({
    mutationFn: async (id: number) =>
      await api.syncAllRegions({ tenancyId: id }),
    onSuccess: (res, id) =>
      setCheckMsg((m) => ({ ...m, [id]: res.message })),
    onError: (e, id) =>
      setCheckMsg((m) => ({
        ...m,
        [id]: e instanceof Error ? e.message : "扫描失败",
      })),
  });

  return (
    <div className="space-y-3.5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-[var(--dim)]">共 {tenancies.length} 个租户</p>
        <span className="flex gap-2">
          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="inline-flex items-center gap-1 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-sm font-bold shadow-[var(--shadow-card)]"
          >
            导入配置
          </button>
          <button
            type="button"
            onClick={() => setSheetOpen(true)}
            className="inline-flex items-center gap-1 rounded-2xl bg-[var(--accent)] px-4 py-2.5 text-sm font-bold text-white shadow-[0_8px_20px_rgba(255,122,26,0.35)]"
          >
            <Icon d={ICONS.plus} /> 添加租户
          </button>
        </span>
      </div>

      {tenancies.length === 0 ? (
        <EmptyState text="暂无租户。点「添加租户」，填入 User OCID、Tenancy OCID、指纹和 API 私钥 PEM，面板就能直接连 Oracle API 自动抢机。" />
      ) : (
        tenancies.map((t) => {
          const st = TENANCY_STATUS[t.status];
          return (
            <article
              key={t.id}
              className="rounded-[var(--radius)] bg-[var(--surface)] p-5 shadow-[var(--shadow-card)]"
            >
              <div className="flex items-start justify-between gap-3">
                <h3 className="text-base font-bold leading-snug">{t.name}</h3>
                <Pill text={st.text} tone={st.tone} />
              </div>
              <dl className="mt-2.5 space-y-1 text-[13px] leading-relaxed text-[var(--dim)]">
                <div>{regionLabel(t.region)}</div>
                {t.email && <div>邮箱：{t.email}</div>}
                {t.userOcid && <div>User：{maskOcid(t.userOcid)}</div>}
                {t.tenancyOcid && (
                  <div>Tenancy：{maskOcid(t.tenancyOcid)}</div>
                )}
                {t.fingerprint && <div>指纹：{t.fingerprint}</div>}
                <div>
                  API 私钥：{t.hasPrivateKey ? "已保存 ✓" : "未填写（无法自动抢机）"}
                </div>
                {t.compartmentOcid && (
                  <div>区间：{maskOcid(t.compartmentOcid)}</div>
                )}
                {t.subnetOcid && <div>子网：{maskOcid(t.subnetOcid)}</div>}
                {t.availabilityDomain && (
                  <div>可用性域：{t.availabilityDomain}</div>
                )}
                {t.note && <div>备注：{t.note}</div>}
              </dl>
              {checkMsg[t.id] && (
                <p className="mt-2 rounded-xl bg-[var(--accent-soft)] px-3 py-2 text-[13px]">
                  {checkMsg[t.id]}
                </p>
              )}
              <div className="mt-3.5 flex flex-wrap gap-2">
                <SmallBtn
                  ariaLabel={`检测连接：${t.name}`}
                  onClick={() => checkMut.mutate(t.id)}
                >
                  <Icon d={ICONS.check} />{" "}
                  {checkMut.isPending ? "检测中…" : "检测连接"}
                </SmallBtn>
                <SmallBtn
                  ariaLabel={`同步实例：${t.name}`}
                  onClick={() => syncMut.mutate(t.id)}
                >
                  <Icon d={ICONS.refresh} /> 同步实例
                </SmallBtn>
                <SmallBtn
                  ariaLabel={`扫描全部区域：${t.name}`}
                  onClick={() => syncAllMut.mutate(t.id)}
                >
                  <Icon d={ICONS.grid} />{" "}
                  {syncAllMut.isPending ? "扫描中…" : "扫描全部区域"}
                </SmallBtn>
                <SmallBtn
                  ariaLabel={`编辑租户：${t.name}`}
                  onClick={() => setEditing(t)}
                >
                  编辑
                </SmallBtn>
                <DeleteBtn
                  id={t.id}
                  pendingId={pendingDelete}
                  setPendingId={setPendingDelete}
                  onDelete={(id) => deleteMut.mutate(id)}
                  label="租户"
                />
              </div>
            </article>
          );
        })
      )}

      {sheetOpen && (
        <TenancyForm initial={null} onClose={() => setSheetOpen(false)} />
      )}
      {importOpen && (
        <ImportConfigSheet onClose={() => setImportOpen(false)} />
      )}
      {editing && (
        <TenancyForm initial={editing} onClose={() => setEditing(null)} />
      )}
    </div>
  );
}

/* ---------------- instances ---------------- */

const INSTANCE_STATE: Record<
  Instance["state"],
  { text: string; tone: "green" | "red" | "gray" | "orange" }
> = {
  RUNNING: { text: "运行中", tone: "green" },
  STOPPED: { text: "已停止", tone: "gray" },
  TERMINATED: { text: "已终止", tone: "red" },
  PROVISIONING: { text: "创建中", tone: "orange" },
};

function InstanceForm({
  tenancies,
  onClose,
}: {
  tenancies: Tenancy[];
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [tenancyId, setTenancyId] = useState("");
  const [region, setRegion] = useState("");
  const [shape, setShape] = useState("VM.Standard.A1.Flex");
  const [state, setState] = useState<Instance["state"]>("RUNNING");
  const [publicIp, setPublicIp] = useState("");
  const [privateIp, setPrivateIp] = useState("");
  const [ocpus, setOcpus] = useState("4");
  const [memoryGb, setMemoryGb] = useState("24");
  const [error, setError] = useState("");

  const add = useMutation({
    mutationFn: async () =>
      await api.addInstance({
        tenancyId: tenancyId ? Number(tenancyId) : null,
        name: name.trim(),
        region,
        shape,
        state,
        publicIp: publicIp.trim(),
        privateIp: privateIp.trim(),
        ocpus: Number(ocpus) || 0,
        memoryGb: Number(memoryGb) || 0,
      }),
    onSuccess: onClose,
    onError: (e) => setError(e instanceof Error ? e.message : "添加失败"),
  });

  return (
    <Sheet title="添加实例记录" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) {
            setError("请填写实例名称");
            return;
          }
          add.mutate();
        }}
      >
        <Field label="实例名称 *">
          <input
            aria-label="实例名称"
            className={inputCls}
            {...FIELDS.addInstance.name}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="如：新加坡主节点"
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="所属租户">
            <select
              aria-label="实例所属租户"
              className={inputCls}
              value={tenancyId}
              onChange={(e) => setTenancyId(e.target.value)}
            >
              <option value="">未指定</option>
              {tenancies.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="状态">
            <select
              aria-label="实例状态"
              className={inputCls}
              value={state}
              onChange={(e) => setState(e.target.value as Instance["state"])}
            >
              <option value="RUNNING">运行中</option>
              <option value="STOPPED">已停止</option>
              <option value="PROVISIONING">创建中</option>
              <option value="TERMINATED">已终止</option>
            </select>
          </Field>
          <Field label="区域">
            <select
              aria-label="实例区域"
              className={inputCls}
              value={region}
              onChange={(e) => setRegion(e.target.value)}
            >
              <option value="">未指定</option>
              {REGIONS.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label} · {r.id}
                </option>
              ))}
            </select>
          </Field>
          <Field label="规格 Shape">
            <select
              aria-label="实例规格"
              className={inputCls}
              value={shape}
              onChange={(e) => setShape(e.target.value)}
            >
              {SHAPES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </Field>
          <Field label="公网 IP">
            <input
              aria-label="公网 IP"
              className={inputCls}
              {...FIELDS.addInstance.publicIp}
              value={publicIp}
              onChange={(e) => setPublicIp(e.target.value)}
              placeholder="如 170.9.26.154"
            />
          </Field>
          <Field label="内网 IP">
            <input
              aria-label="内网 IP"
              className={inputCls}
              {...FIELDS.addInstance.privateIp}
              value={privateIp}
              onChange={(e) => setPrivateIp(e.target.value)}
              placeholder="如 10.0.0.15"
            />
          </Field>
          <Field label="OCPU">
            <input
              aria-label="实例 OCPU"
              className={inputCls}
              {...FIELDS.addInstance.ocpus}
              value={ocpus}
              onChange={(e) => setOcpus(e.target.value)}
            />
          </Field>
          <Field label="内存 (GB)">
            <input
              aria-label="实例内存 GB"
              className={inputCls}
              {...FIELDS.addInstance.memoryGb}
              value={memoryGb}
              onChange={(e) => setMemoryGb(e.target.value)}
            />
          </Field>
        </div>
        <FormError error={error} />
        <SubmitBtn>添加实例</SubmitBtn>
      </form>
    </Sheet>
  );
}

function InstancesView({
  instances,
  tenancies,
}: {
  instances: Instance[];
  tenancies: Tenancy[];
}) {
  const [sheetOpen, setSheetOpen] = useState(false);
  const [filter, setFilter] = useState<"ALL" | Instance["state"]>("ALL");
  const [pendingDelete, setPendingDelete] = useState<number | null>(null);
  const [pendingTerminate, setPendingTerminate] = useState<number | null>(null);
  const [actionMsg, setActionMsg] = useState<Record<number, string>>({});
  const stateMut = useMutation({
    mutationFn: async (v: { id: number; state: Instance["state"] }) =>
      await api.updateInstanceState(v),
  });
  const ociMut = useMutation({
    mutationFn: async (v: {
      id: number;
      action: "START" | "STOP" | "RESET" | "TERMINATE" | "CHANGE_IP";
    }) => await api.instanceAction(v),
    onSuccess: (res, v) =>
      setActionMsg((m) => ({ ...m, [v.id]: res.message })),
    onError: (e, v) =>
      setActionMsg((m) => ({
        ...m,
        [v.id]: e instanceof Error ? e.message : "操作失败",
      })),
  });
  const deleteMut = useMutation({
    mutationFn: async (id: number) => await api.deleteInstance({ id }),
  });
  const shown =
    filter === "ALL"
      ? instances
      : instances.filter((i) => i.state === filter);
  const chips: { key: "ALL" | Instance["state"]; text: string }[] = [
    { key: "ALL", text: "全部" },
    { key: "RUNNING", text: "运行中" },
    { key: "STOPPED", text: "已停止" },
    { key: "PROVISIONING", text: "创建中" },
    { key: "TERMINATED", text: "已终止" },
  ];

  return (
    <div className="space-y-3.5">
      <div className="flex items-center justify-between">
        <p className="text-sm text-[var(--dim)]">
          共 {instances.length} 条实例记录
        </p>
        <button
          type="button"
          onClick={() => setSheetOpen(true)}
          className="inline-flex items-center gap-1 rounded-2xl bg-[var(--accent)] px-4 py-2.5 text-sm font-bold text-white shadow-[0_8px_20px_rgba(255,122,26,0.35)]"
        >
          <Icon d={ICONS.plus} /> 添加实例
        </button>
      </div>

      <div className="flex flex-wrap gap-2">
        {chips.map((c) => (
          <button
            key={c.key}
            type="button"
            aria-label={`筛选：${c.text}`}
            onClick={() => setFilter(c.key)}
            className={`rounded-full px-3.5 py-1.5 text-[13px] font-medium ${
              filter === c.key
                ? "bg-[var(--accent)] text-white"
                : "bg-[var(--surface)] text-[var(--dim)] shadow-[var(--shadow-card)]"
            }`}
          >
            {c.text}
          </button>
        ))}
      </div>

      {shown.length === 0 ? (
        <EmptyState
          text={
            instances.length === 0
              ? "暂无实例记录。开机任务创建成功后会自动生成，也可以手动添加。"
              : "该状态下暂无实例。"
          }
        />
      ) : (
        shown.map((i) => {
          const st = INSTANCE_STATE[i.state];
          return (
            <article
              key={i.id}
              className="rounded-[var(--radius)] bg-[var(--surface)] p-5 shadow-[var(--shadow-card)]"
            >
              <div className="flex items-start justify-between gap-3">
                <h3 className="text-base font-bold leading-snug">{i.name}</h3>
                <Pill text={st.text} tone={st.tone} />
              </div>
              <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--dim)]">
                {i.tenancyName ? `租户：${i.tenancyName} · ` : ""}
                {regionLabel(i.region)}
                <br />
                {i.shape || "未记录规格"} · {i.ocpus} OCPU · {i.memoryGb} GB
                {i.source === "task" ? " · 由开机任务创建" : ""}
              </p>
              {(i.publicIp || i.privateIp) && (
                <p className="mt-1.5 text-[13px] text-[var(--dim)]">
                  {i.publicIp && <>公网 {i.publicIp} </>}
                  {i.privateIp && <>· 内网 {i.privateIp}</>}
                </p>
              )}
              {i.ociId && (
                <p className="mt-1 break-all text-xs text-[var(--dim)]">
                  OCI ID：{i.ociId}
                </p>
              )}
              <p className="mt-1 text-xs text-[var(--dim)]">
                记录于 {fmtDateTime(i.createdAt)}
                {i.ociId
                  ? " · 状态由执行器自动同步，按钮直接操作云端实例"
                  : " · 本地记录（无 OCI ID，按钮只改本地状态）"}
              </p>
              {actionMsg[i.id] && (
                <p className="mt-2 rounded-xl bg-[var(--accent-soft)] px-3 py-2 text-[13px]">
                  {actionMsg[i.id]}
                </p>
              )}
              <div className="mt-3.5 flex flex-wrap gap-2">
                {i.ociId ? (
                  <>
                    {i.state !== "RUNNING" && i.state !== "TERMINATED" && (
                      <SmallBtn
                        ariaLabel={`启动实例：${i.name}`}
                        onClick={() =>
                          ociMut.mutate({ id: i.id, action: "START" })
                        }
                      >
                        <Icon d={ICONS.play} /> 启动
                      </SmallBtn>
                    )}
                    {i.state === "RUNNING" && (
                      <>
                        <SmallBtn
                          ariaLabel={`停止实例：${i.name}`}
                          onClick={() =>
                            ociMut.mutate({ id: i.id, action: "STOP" })
                          }
                        >
                          <Icon d={ICONS.stop} /> 停止
                        </SmallBtn>
                        <SmallBtn
                          ariaLabel={`重启实例：${i.name}`}
                          onClick={() =>
                            ociMut.mutate({ id: i.id, action: "RESET" })
                          }
                        >
                          <Icon d={ICONS.refresh} /> 重启
                        </SmallBtn>
                        <SmallBtn
                          ariaLabel={`一键换 IP：${i.name}`}
                          onClick={() =>
                            ociMut.mutate({ id: i.id, action: "CHANGE_IP" })
                          }
                        >
                          <Icon d={ICONS.refresh} />{" "}
                          {ociMut.isPending ? "处理中…" : "换 IP"}
                        </SmallBtn>
                      </>
                    )}
                    {i.state !== "TERMINATED" &&
                      (pendingTerminate === i.id ? (
                        <span className="inline-flex gap-1.5">
                          <button
                            type="button"
                            aria-label={`确认终止实例：${i.name}`}
                            onClick={() => {
                              ociMut.mutate({ id: i.id, action: "TERMINATE" });
                              setPendingTerminate(null);
                            }}
                            className="rounded-full bg-red-500 px-3 py-1.5 text-[13px] font-medium text-white"
                          >
                            确认终止（云端删除）
                          </button>
                          <button
                            type="button"
                            aria-label="取消终止"
                            onClick={() => setPendingTerminate(null)}
                            className="rounded-full bg-[var(--surface-soft)] px-3 py-1.5 text-[13px] font-medium"
                          >
                            取消
                          </button>
                        </span>
                      ) : (
                        <SmallBtn
                          danger
                          ariaLabel={`终止实例：${i.name}`}
                          onClick={() => setPendingTerminate(i.id)}
                        >
                          终止
                        </SmallBtn>
                      ))}
                  </>
                ) : (
                  <>
                    {i.state !== "RUNNING" && i.state !== "TERMINATED" && (
                      <SmallBtn
                        ariaLabel={`启动实例：${i.name}`}
                        onClick={() =>
                          stateMut.mutate({ id: i.id, state: "RUNNING" })
                        }
                      >
                        <Icon d={ICONS.play} /> 启动
                      </SmallBtn>
                    )}
                    {i.state === "RUNNING" && (
                      <SmallBtn
                        ariaLabel={`停止实例：${i.name}`}
                        onClick={() =>
                          stateMut.mutate({ id: i.id, state: "STOPPED" })
                        }
                      >
                        <Icon d={ICONS.stop} /> 停止
                      </SmallBtn>
                    )}
                    {i.state !== "TERMINATED" && (
                      <SmallBtn
                        ariaLabel={`终止实例：${i.name}`}
                        onClick={() =>
                          stateMut.mutate({ id: i.id, state: "TERMINATED" })
                        }
                      >
                        终止
                      </SmallBtn>
                    )}
                  </>
                )}
                <DeleteBtn
                  id={i.id}
                  pendingId={pendingDelete}
                  setPendingId={setPendingDelete}
                  onDelete={(id) => deleteMut.mutate(id)}
                  label="实例"
                />
              </div>
            </article>
          );
        })
      )}

      {sheetOpen && (
        <InstanceForm tenancies={tenancies} onClose={() => setSheetOpen(false)} />
      )}
    </div>
  );
}

/* ---------------- networks ---------------- */

const NETWORK_KIND: Record<Network["kind"], string> = {
  vcn: "VCN 虚拟云网络",
  subnet: "子网",
  security: "安全列表",
  nsg: "网络安全组",
};

function NetworkForm({
  tenancies,
  onClose,
}: {
  tenancies: Tenancy[];
  onClose: () => void;
}) {
  const [kind, setKind] = useState<Network["kind"]>("vcn");
  const [name, setName] = useState("");
  const [tenancyId, setTenancyId] = useState("");
  const [cidr, setCidr] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const add = useMutation({
    mutationFn: async () =>
      await api.addNetwork({
        tenancyId: tenancyId ? Number(tenancyId) : null,
        kind,
        name: name.trim(),
        cidr: cidr.trim(),
        note: note.trim(),
      }),
    onSuccess: onClose,
    onError: (e) => setError(e instanceof Error ? e.message : "添加失败"),
  });
  return (
    <Sheet title="添加网络记录" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) {
            setError("请填写名称");
            return;
          }
          add.mutate();
        }}
      >
        <div className="grid grid-cols-2 gap-3">
          <Field label="类型">
            <select
              aria-label="网络类型"
              className={inputCls}
              value={kind}
              onChange={(e) => setKind(e.target.value as Network["kind"])}
            >
              <option value="vcn">VCN 虚拟云网络</option>
              <option value="subnet">子网</option>
              <option value="security">安全列表</option>
              <option value="nsg">网络安全组</option>
            </select>
          </Field>
          <Field label="所属租户">
            <select
              aria-label="网络所属租户"
              className={inputCls}
              value={tenancyId}
              onChange={(e) => setTenancyId(e.target.value)}
            >
              <option value="">未指定</option>
              {tenancies.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label="名称 *">
          <input
            aria-label="网络名称"
            className={inputCls}
            {...FIELDS.addNetwork.name}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="如：主 VCN"
          />
        </Field>
        <Field label="CIDR / 规则摘要">
          <input
            aria-label="CIDR 或规则摘要"
            className={inputCls}
            {...FIELDS.addNetwork.cidr}
            value={cidr}
            onChange={(e) => setCidr(e.target.value)}
            placeholder="如 10.0.0.0/16"
          />
        </Field>
        <Field label="备注">
          <input
            aria-label="网络备注"
            className={inputCls}
            {...FIELDS.addNetwork.note}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="如：已放行 22 / 443 端口"
          />
        </Field>
        <FormError error={error} />
        <SubmitBtn>添加记录</SubmitBtn>
      </form>
    </Sheet>
  );
}

function NetworksView({
  networks,
  tenancies,
}: {
  networks: Network[];
  tenancies: Tenancy[];
}) {
  const [sheetOpen, setSheetOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<number | null>(null);
  const [netTenancyId, setNetTenancyId] = useState("");
  const [netSteps, setNetSteps] = useState<string[]>([]);
  const [netError, setNetError] = useState("");
  const deleteMut = useMutation({
    mutationFn: async (id: number) => await api.deleteNetwork({ id }),
  });
  const ensureMut = useMutation({
    mutationFn: async (tenancyId: number) =>
      await api.ensureNetwork({ tenancyId }),
    onSuccess: (res) => {
      setNetSteps(res.steps);
      setNetError(res.ok ? "" : res.message);
    },
    onError: (e) =>
      setNetError(e instanceof Error ? e.message : "自动建网失败"),
  });
  const kinds: Network["kind"][] = ["vcn", "subnet", "security", "nsg"];

  return (
    <div className="space-y-5">
      <section className="rounded-[var(--radius)] bg-[var(--surface)] p-5 shadow-[var(--shadow-card)]">
        <h3 className="text-base font-bold">一键自动建网</h3>
        <p className="mt-1 text-[13px] leading-relaxed text-[var(--dim)]">
          选一个租户，软件会自动在 Oracle 上准备好抢机需要的网络：有现成的
          VCN / 子网 / NSG 就复用，没有就自动创建（VCN 10.0.0.0/16、公网子网
          10.0.0.0/24、NSG 放行 22/80/443），并把子网 OCID
          自动回填到租户，之后建开机任务不用再填子网。
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <select
            aria-label="自动建网的租户"
            className={`${inputCls} w-auto min-w-44 flex-1`}
            value={netTenancyId}
            onChange={(e) => setNetTenancyId(e.target.value)}
          >
            <option value="">选择租户</option>
            {tenancies.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            aria-label="开始自动建网"
            disabled={!netTenancyId || ensureMut.isPending}
            onClick={() => {
              setNetSteps([]);
              setNetError("");
              ensureMut.mutate(Number(netTenancyId));
            }}
            className="rounded-2xl bg-[var(--accent)] px-4 py-2.5 text-sm font-bold text-white shadow-[0_8px_20px_rgba(255,122,26,0.35)] disabled:opacity-50"
          >
            {ensureMut.isPending ? "正在建网…" : "开始自动建网"}
          </button>
        </div>
        {netSteps.length > 0 && (
          <ul className="mt-3 list-disc space-y-1 pl-5 text-[13px] leading-relaxed">
            {netSteps.map((s, idx) => (
              <li key={idx}>{s}</li>
            ))}
          </ul>
        )}
        {netError && <p className="mt-2 text-sm text-red-500">{netError}</p>}
      </section>

      <div className="flex items-center justify-between">
        <p className="text-sm text-[var(--dim)]">
          共 {networks.length} 条网络记录
        </p>
        <button
          type="button"
          onClick={() => setSheetOpen(true)}
          className="inline-flex items-center gap-1 rounded-2xl bg-[var(--accent)] px-4 py-2.5 text-sm font-bold text-white shadow-[0_8px_20px_rgba(255,122,26,0.35)]"
        >
          <Icon d={ICONS.plus} /> 添加记录
        </button>
      </div>

      {networks.length === 0 ? (
        <EmptyState text="暂无网络记录。可以把各租户的 VCN、子网和安全规则记在这里备查。" />
      ) : (
        kinds.map((k) => {
          const rows = networks.filter((n) => n.kind === k);
          if (rows.length === 0) return null;
          return (
            <section key={k}>
              <h3 className="mb-2.5 text-[15px] font-bold">
                {NETWORK_KIND[k]}
                <span className="ml-2 text-[13px] font-normal text-[var(--dim)]">
                  {rows.length} 条
                </span>
              </h3>
              <div className="space-y-3">
                {rows.map((n) => (
                  <article
                    key={n.id}
                    className="rounded-[var(--radius)] bg-[var(--surface)] p-4.5 px-5 py-4 shadow-[var(--shadow-card)]"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <h4 className="text-[15px] font-bold leading-snug">
                        {n.name}
                      </h4>
                      <DeleteBtn
                        id={n.id}
                        pendingId={pendingDelete}
                        setPendingId={setPendingDelete}
                        onDelete={(id) => deleteMut.mutate(id)}
                        label="网络记录"
                      />
                    </div>
                    <p className="mt-1 text-[13px] leading-relaxed text-[var(--dim)]">
                      {n.tenancyName ? `租户：${n.tenancyName}` : "未指定租户"}
                      {n.cidr ? ` · ${n.cidr}` : ""}
                      {n.note ? <br /> : null}
                      {n.note}
                    </p>
                  </article>
                ))}
              </div>
            </section>
          );
        })
      )}

      {sheetOpen && (
        <NetworkForm tenancies={tenancies} onClose={() => setSheetOpen(false)} />
      )}
    </div>
  );
}

/* ---------------- ops center ---------------- */

function OpsView({ logs }: { logs: LogEntry[] }) {
  const [confirmClear, setConfirmClear] = useState(false);
  const [levelFilter, setLevelFilter] = useState<"ALL" | LogEntry["level"]>(
    "ALL",
  );
  const clearMut = useMutation({
    mutationFn: async () => await api.clearLogs({}),
    onSuccess: () => setConfirmClear(false),
  });
  const levelText: Record<LogEntry["level"], string> = {
    info: "信息",
    success: "成功",
    warn: "提醒",
    error: "错误",
  };
  const shownLogs =
    levelFilter === "ALL"
      ? logs
      : logs.filter((l) => l.level === levelFilter);
  const filterChips: { key: "ALL" | LogEntry["level"]; text: string }[] = [
    { key: "ALL", text: "全部" },
    { key: "success", text: "成功" },
    { key: "info", text: "信息" },
    { key: "warn", text: "提醒" },
    { key: "error", text: "错误" },
  ];
  return (
    <div className="space-y-3.5">
      <p className="rounded-2xl bg-[var(--surface-soft)] px-4 py-3 text-[13px] leading-relaxed text-[var(--dim)]">
        所有操作都会自动记录到这里：抢机每次尝试、换区重试、创建成功、实例启停、一键换 IP、自动建网、自动同步、全区域扫描和凭据检测，一条都不会漏。
      </p>
      <div className="flex flex-wrap gap-2">
        {filterChips.map((c) => (
          <button
            key={c.key}
            type="button"
            aria-label={`日志筛选：${c.text}`}
            onClick={() => setLevelFilter(c.key)}
            className={`rounded-full px-3.5 py-1.5 text-[13px] font-medium ${
              levelFilter === c.key
                ? "bg-[var(--accent)] text-white"
                : "bg-[var(--surface)] text-[var(--dim)] shadow-[var(--shadow-card)]"
            }`}
          >
            {c.text}
          </button>
        ))}
      </div>
      <div className="flex items-center justify-between">
        <p className="text-sm text-[var(--dim)]">
          共 {logs.length} 条日志{levelFilter !== "ALL" ? `，当前显示 ${shownLogs.length} 条` : ""}
        </p>
        {logs.length > 0 &&
          (confirmClear ? (
            <span className="inline-flex gap-1.5">
              <button
                type="button"
                aria-label="确认清空全部日志"
                onClick={() => clearMut.mutate()}
                className="rounded-full bg-red-500 px-3.5 py-2 text-[13px] font-medium text-white"
              >
                确认清空
              </button>
              <button
                type="button"
                aria-label="取消清空日志"
                onClick={() => setConfirmClear(false)}
                className="rounded-full bg-[var(--surface)] px-3.5 py-2 text-[13px] font-medium shadow-[var(--shadow-card)]"
              >
                取消
              </button>
            </span>
          ) : (
            <button
              type="button"
              aria-label="清空日志"
              onClick={() => setConfirmClear(true)}
              className="inline-flex items-center gap-1 rounded-full bg-[var(--surface)] px-3.5 py-2 text-[13px] font-medium text-red-500 shadow-[var(--shadow-card)]"
            >
              <Icon d={ICONS.trash} /> 清空日志
            </button>
          ))}
      </div>

      {logs.length === 0 ? (
        <EmptyState text="暂无日志。新增、暂停、删除等操作都会记到这里，仪表盘的趋势图也来自这些记录。" />
      ) : shownLogs.length === 0 ? (
        <EmptyState text="该类型下暂无日志。" />
      ) : (
        <section className="rounded-[var(--radius)] bg-[var(--surface)] px-5 py-2 shadow-[var(--shadow-card)]">
          <ul className="divide-y divide-[var(--border)]">
            {shownLogs.map((l) => (
              <li key={l.id} className="flex items-start gap-3 py-3">
                <LogDot level={l.level} />
                <div className="min-w-0 flex-1">
                  <p className="text-sm leading-snug [overflow-wrap:anywhere]">
                    {l.message}
                  </p>
                  <p className="mt-0.5 text-xs text-[var(--dim)]">
                    {levelText[l.level]} · {fmtDateTime(l.createdAt)}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/* ---------------- settings ---------------- */

type RunMode = "cloud" | "vps" | "cloudflare";

const REPO_URL = "https://github.com/caoj8898-tech/Oracle-mianban";
const DEPLOY_CMD = `git clone ${REPO_URL}.git
cd Oracle-mianban
bash deploy/install.sh`;

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

function downloadBase64File(filename: string, base64: string) {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(
    new Blob([bytes], { type: "application/zip" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function SettingsView({
  settings,
  onSaved,
}: {
  settings: {
    defaultRegion: string;
    defaultShape: string;
    retryIntervalMin: string;
    notifyEnabled: string;
    runMode: string;
    autoSyncEnabled: string;
    rotateAds: string;
  };
  onSaved: () => void;
}) {
  const [region, setRegion] = useState(settings.defaultRegion);
  const [shape, setShape] = useState(settings.defaultShape);
  const [retry, setRetry] = useState(settings.retryIntervalMin);
  const [notify, setNotify] = useState(settings.notifyEnabled === "1");
  const [autoSync, setAutoSync] = useState(settings.autoSyncEnabled !== "0");
  const [rotateAds, setRotateAds] = useState(settings.rotateAds !== "0");
  const [runMode] = useState<RunMode>("cloud");
  const [error, setError] = useState("");
  const [savedAt, setSavedAt] = useState("");
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [dlError, setDlError] = useState("");
  const [dlInfo, setDlInfo] = useState("");

  const downloadPkg = useMutation({
    mutationFn: async () => await api.downloadSourcePackage({}),
    onSuccess: (res) => {
      downloadBase64File(res.filename, res.contentBase64);
      setDlError("");
      setDlInfo(
        `源码包已生成并开始下载：共 ${res.fileCount} 个文件，约 ${Math.max(1, Math.round(res.totalBytes / 1024))} KB。解压后打开仓库，点 Add file → Upload files，把文件全部拖进去提交就行。`,
      );
    },
    onError: (e) => {
      setDlInfo("");
      setDlError(e instanceof Error ? e.message : "生成源码包失败，请重试");
    },
  });

  useEffect(() => {
    setRegion(settings.defaultRegion);
    setShape(settings.defaultShape);
    setRetry(settings.retryIntervalMin);
    setNotify(settings.notifyEnabled === "1");
    setAutoSync(settings.autoSyncEnabled !== "0");
    setRotateAds(settings.rotateAds !== "0");
  }, [settings]);

  const save = useMutation({
    mutationFn: async () =>
      await api.updateSettings({
        defaultRegion: region,
        defaultShape: shape,
        retryIntervalMin: Number(retry) || 5,
        notifyEnabled: notify,
        runMode,
        autoSyncEnabled: autoSync,
        rotateAds,
      }),
    onSuccess: () => {
      setSavedAt(fmtTime(new Date().toISOString()));
      onSaved();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "保存失败"),
  });

  return (
    <div className="space-y-4">
      <section className="rounded-[var(--radius)] bg-[var(--surface)] p-5 shadow-[var(--shadow-card)]">
        <h3 className="mb-4 text-base font-bold">新建任务默认值</h3>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <Field label="默认区域">
            <select
              aria-label="默认区域"
              className={inputCls}
              value={region}
              onChange={(e) => setRegion(e.target.value)}
            >
              <option value="">未指定</option>
              {REGIONS.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label} · {r.id}
                </option>
              ))}
            </select>
          </Field>
          <Field label="默认规格 Shape">
            <select
              aria-label="默认规格"
              className={inputCls}
              value={shape}
              onChange={(e) => setShape(e.target.value)}
            >
              {SHAPES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </Field>
          <Field label="默认重试间隔 (分钟)">
            <input
              aria-label="默认重试间隔分钟"
              className={inputCls}
              {...FIELDS.updateSettings.retryIntervalMin}
              value={retry}
              onChange={(e) => setRetry(e.target.value)}
            />
          </Field>
          <label className="flex min-h-9 cursor-pointer items-center justify-between gap-3">
            <span className="text-sm font-medium">任务状态通知</span>
            <input
              type="checkbox"
              aria-label="任务状态通知"
              className="h-5 w-5 accent-[#ff7a1a]"
              checked={notify}
              onChange={(e) => setNotify(e.target.checked)}
            />
          </label>
          <label className="flex min-h-9 cursor-pointer items-center justify-between gap-3">
            <span>
              <span className="block text-sm font-medium">实例状态自动同步</span>
              <span className="block text-xs text-[var(--dim)]">
                执行器每分钟自动从 Oracle 同步实例状态和公网 IP
              </span>
            </span>
            <input
              type="checkbox"
              aria-label="实例状态自动同步"
              className="h-5 w-5 shrink-0 accent-[#ff7a1a]"
              checked={autoSync}
              onChange={(e) => setAutoSync(e.target.checked)}
            />
          </label>
          <label className="flex min-h-9 cursor-pointer items-center justify-between gap-3">
            <span>
              <span className="block text-sm font-medium">容量不足自动换可用区</span>
              <span className="block text-xs text-[var(--dim)]">
                一个可用区没容量时，同一次尝试里自动换下一个可用区继续抢
              </span>
            </span>
            <input
              type="checkbox"
              aria-label="容量不足自动换可用区"
              className="h-5 w-5 shrink-0 accent-[#ff7a1a]"
              checked={rotateAds}
              onChange={(e) => setRotateAds(e.target.checked)}
            />
          </label>
          <FormError error={error} />
          <SubmitBtn>保存设置</SubmitBtn>
          {savedAt && (
            <p className="text-center text-[13px] text-emerald-600 dark:text-emerald-400">
              已保存 · {savedAt}
            </p>
          )}
        </form>
      </section>

      <section className="rounded-[var(--radius)] bg-[var(--surface)] p-5 shadow-[var(--shadow-card)]">
        <h3 className="mb-1.5 text-base font-bold">自动抢机执行器 · 已在服务端运行</h3>
        <p className="text-[13px] leading-relaxed text-[var(--dim)]">
          不用你部署，也不用看 VPS / Cloudflare 说明：抢机执行器就跑在本面板的服务端，每分钟自动检查一次到期的开机任务，直接调用
          Oracle API 创建实例。你只要在「租户管理」填好 API
          私钥、子网和 SSH 公钥，再建一个开机任务，剩下的全自动：容量不足会自动按间隔重试，创建成功会自动生成实例记录，每一次尝试的结果都会自动写进「运维中心」的日志。
        </p>
        <ul className="mt-3 list-disc space-y-1.5 pl-5 text-[13px] leading-relaxed text-[var(--dim)]">
          <li>手机、电脑关机或断网都不影响，任务在服务端继续跑。</li>
          <li>想马上试一次：到「开机任务」点任务上的「立即抢一次」。</li>
          <li>前提是本面板保持部署在线；面板下线期间任务会暂停，上线后自动继续。</li>
        </ul>
      </section>

      <section className="rounded-[var(--radius)] bg-[var(--surface)] p-5 shadow-[var(--shadow-card)]">
        <h3 className="mb-1.5 text-base font-bold">部署与仓库 · Oracle-mianban</h3>
        <p className="text-[13px] leading-relaxed text-[var(--dim)]">
          源码放你自己的 GitHub 仓库，部署的事不用你看说明——仓库和一键部署都已经准备好了，你最多只需要把源码包传上去这一步。
        </p>

        <div className="mt-4 space-y-2">
          <p className="text-sm font-medium">GitHub 仓库（你建的，公开）</p>
          <a
            href={REPO_URL}
            target="_blank"
            rel="noreferrer"
            className="block break-all text-sm font-semibold text-[var(--accent-deep)] underline decoration-dotted underline-offset-4"
          >
            Oracle-mianban · github.com/caoj8898-tech/Oracle-mianban ↗
          </a>
          <p className="text-[13px] leading-relaxed text-[var(--dim)]">
            仓库是空的也能先点开看；把下面下载的源码包传上去之后，仓库里就是完整的面板 +
            独立执行器源码（README、.env.example 模板、Dockerfile、docker-compose 和一键部署脚本都齐了，不含数据库和任何真实密钥）。
          </p>
          <button
            type="button"
            disabled={downloadPkg.isPending}
            onClick={() => downloadPkg.mutate()}
            className="w-full rounded-2xl bg-[var(--accent)] py-3 text-base font-bold text-white shadow-[0_8px_20px_rgba(255,122,26,0.35)] active:bg-[var(--accent-deep)] disabled:opacity-60"
          >
            {downloadPkg.isPending ? "正在打包源码…" : "下载源码包（传到仓库用）"}
          </button>
          {dlInfo && (
            <p className="text-[13px] leading-relaxed text-emerald-600 dark:text-emerald-400">
              {dlInfo}
            </p>
          )}
          {dlError && (
            <p className="text-[13px] leading-relaxed text-red-500">{dlError}</p>
          )}
          <ol className="list-decimal space-y-1 pl-5 text-[13px] leading-relaxed text-[var(--dim)]">
            <li>点上面的按钮下载源码包，解压得到 Oracle-mianban 文件夹。</li>
            <li>打开仓库页面，点 Add file → Upload files。</li>
            <li>把文件夹里的文件全部拖进去，点 Commit changes，上传完成。</li>
          </ol>
        </div>

        <div className="mt-5 space-y-2">
          <p className="text-sm font-medium">VPS 一键部署命令（仓库传好后，在服务器上跑这一段）</p>
          <pre className="overflow-x-auto whitespace-pre rounded-xl bg-[var(--surface-soft)] p-3 text-[13px] leading-relaxed text-[var(--text)] select-all">
            {DEPLOY_CMD}
          </pre>
          <button
            type="button"
            aria-label="复制一键部署命令"
            onClick={async () => {
              const ok = await copyText(DEPLOY_CMD);
              setCopied(ok);
              setCopyFailed(!ok);
              if (ok) setTimeout(() => setCopied(false), 2500);
            }}
            className="rounded-full border border-[var(--border)] px-4 py-2 text-sm font-semibold text-[var(--text)] active:bg-[var(--surface-soft)]"
          >
            {copied ? "已复制 ✓" : "复制部署命令"}
          </button>
          {copyFailed && (
            <p className="text-[13px] text-[var(--dim)]">
              自动复制没成功，长按上面命令框全选手动复制也一样。
            </p>
          )}
          <p className="text-[13px] leading-relaxed text-[var(--dim)]">
            脚本会自动装 Docker、生成配置并启动独立抢机执行器；唯一要填的是
            standalone/config.json 里的 OCI 凭据。不用 Docker 也可以用
            deploy/oracle-executor.service 注册 systemd 服务；Cloudflare 版在
            standalone/worker 里，配置用 wrangler secret 存，不写进代码。
          </p>
          <p className="text-[13px] leading-relaxed text-[var(--dim)]">
            如实说明：源码包已经能在这里直接下载，仓库也建好了；真正的上传和 VPS
            部署还没执行，等源码包传进仓库后就能按上面的命令一键部署，本面板里的执行器则一直在服务端自动运行，不受影响。
          </p>
        </div>
      </section>

      <section className="rounded-[var(--radius)] bg-[var(--surface)] p-5 text-[13px] leading-relaxed text-[var(--dim)] shadow-[var(--shadow-card)]">
        <h3 className="mb-2 text-base font-bold text-[var(--text)]">说明</h3>
        <p>
          本面板直接连接 Oracle Cloud API：租户里保存的 User OCID、Tenancy
          OCID、指纹和 API 私钥用于给每次 API 请求签名。私钥只保存在服务端数据库，不会显示在列表中，也不会写入日志。仪表盘统计来自本面板的任务与实例记录；实例可随时在「租户管理」里点「同步实例」从
          Oracle 拉取最新状态核对。
        </p>
      </section>
    </div>
  );
}

/* ---------------- app shell ---------------- */

const TABS: { key: Tab; label: string; icon: ReactNode }[] = [
  { key: "dashboard", label: "仪表盘", icon: ICONS.grid },
  { key: "tasks", label: "开机任务", icon: ICONS.clipboard },
  { key: "tenancies", label: "租户管理", icon: ICONS.users },
  { key: "instances", label: "实例管理", icon: ICONS.monitor },
  { key: "networks", label: "网络管理", icon: ICONS.alert },
  { key: "ops", label: "运维中心", icon: ICONS.gauge },
  { key: "settings", label: "系统设置", icon: ICONS.bell },
];

const TAB_TITLES: Record<Tab, string> = {
  dashboard: "仪表盘",
  tasks: "开机任务",
  tenancies: "租户管理",
  instances: "实例管理",
  networks: "网络管理",
  ops: "运维中心",
  settings: "系统设置",
};

export function App() {
  const [tab, setTab] = useState<Tab>("dashboard");
  const [taskSheetOpen, setTaskSheetOpen] = useState(false);
  const [dark, setDark] = useState(false);
  const queryClient = useQueryClient();

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    setDark(mq.matches);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  }, [dark]);

  // Belt-and-braces refresh: after any successful mutation, invalidate
  // locally as well, so lists update even if the server's invalidation
  // push is delayed.
  useEffect(() => {
    const unsubscribe = queryClient.getMutationCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        event.mutation.state.status === "success"
      ) {
        void queryClient.invalidateQueries();
      }
    });
    return unsubscribe;
  }, [queryClient]);

  const dashboard = useQuery({
    queryKey: ["dashboard"],
    queryFn: () => api.getDashboard({}),
  });
  const tenancies = useQuery({
    queryKey: ["tenancies"],
    queryFn: () => api.listTenancies({}),
  });
  const tasks = useQuery({
    queryKey: ["tasks"],
    queryFn: () => api.listTasks({}),
  });
  const instances = useQuery({
    queryKey: ["instances"],
    queryFn: () => api.listInstances({}),
  });
  const networks = useQuery({
    queryKey: ["networks"],
    queryFn: () => api.listNetworks({}),
  });
  const logs = useQuery({
    queryKey: ["logs"],
    queryFn: () => api.listLogs({ limit: 100 }),
  });
  const settings = useQuery({
    queryKey: ["settings"],
    queryFn: () => api.getSettings({}),
  });

  const refreshAll = () => {
    void queryClient.invalidateQueries();
  };

  const taskDefaults = {
    region: settings.data?.settings.defaultRegion ?? "",
    shape: settings.data?.settings.defaultShape ?? "VM.Standard.A1.Flex",
    retryIntervalMin: Number(settings.data?.settings.retryIntervalMin ?? "5") || 5,
  };

  const loading =
    dashboard.isPending ||
    tenancies.isPending ||
    tasks.isPending ||
    instances.isPending ||
    networks.isPending ||
    logs.isPending ||
    settings.isPending;
  const loadError =
    dashboard.error ||
    tenancies.error ||
    tasks.error ||
    instances.error ||
    networks.error ||
    logs.error ||
    settings.error;

  return (
    <div className="app-bg min-h-screen text-[var(--text)]">
        <SafeAreaTopScrim backgroundColor="transparent" />
        <div className="mx-auto w-full max-w-3xl px-4 pb-32 pt-safe sm:px-6">
          <header className="flex items-center justify-between pb-2 pt-4">
            <h1 className="text-[26px] font-bold">{TAB_TITLES[tab]}</h1>
            <div className="flex items-center gap-3">
              <button
                type="button"
                aria-label={dark ? "切换到浅色模式" : "切换到深色模式"}
                onClick={() => setDark((v) => !v)}
                className="grid h-11 w-11 place-items-center rounded-full bg-[var(--surface)] shadow-[var(--shadow-card)]"
              >
                <Icon d={dark ? ICONS.sun : ICONS.moon} />
              </button>
              <span className="text-[15px] text-[var(--dim)]">已认证</span>
            </div>
          </header>

          {loading ? (
            <p className="py-16 text-center text-sm text-[var(--dim)]">
              加载中…
            </p>
          ) : loadError ? (
            <div className="py-16 text-center">
              <p className="text-sm text-red-500">数据加载失败</p>
              <button
                type="button"
                onClick={refreshAll}
                className="mt-3 rounded-2xl bg-[var(--accent)] px-5 py-2.5 text-sm font-bold text-white"
              >
                重新加载
              </button>
            </div>
          ) : (
            <>
              {tab === "dashboard" && dashboard.data && (
                <DashboardView
                  data={dashboard.data}
                  onNavigate={setTab}
                  onNewTask={() => {
                    setTab("tasks");
                    setTaskSheetOpen(true);
                  }}
                  onRefresh={refreshAll}
                  refreshing={dashboard.isFetching}
                />
              )}
              {tab === "tasks" && (
                <TasksView
                  tasks={tasks.data?.tasks ?? []}
                  tenancies={tenancies.data?.tenancies ?? []}
                  defaults={taskDefaults}
                  sheetOpen={taskSheetOpen}
                  setSheetOpen={setTaskSheetOpen}
                />
              )}
              {tab === "tenancies" && (
                <TenanciesView tenancies={tenancies.data?.tenancies ?? []} />
              )}
              {tab === "instances" && (
                <InstancesView
                  instances={instances.data?.instances ?? []}
                  tenancies={tenancies.data?.tenancies ?? []}
                />
              )}
              {tab === "networks" && (
                <NetworksView
                  networks={networks.data?.networks ?? []}
                  tenancies={tenancies.data?.tenancies ?? []}
                />
              )}
              {tab === "ops" && <OpsView logs={logs.data?.logs ?? []} />}
              {tab === "settings" && settings.data && (
                <SettingsView
                  settings={settings.data.settings}
                  onSaved={refreshAll}
                />
              )}
            </>
          )}
        </div>

        <nav
          aria-label="主导航"
          className="fixed inset-x-0 bottom-0 z-40 border-t border-[var(--border)] pb-safe"
          style={{ background: "var(--nav-bg)", backdropFilter: "blur(14px)" }}
        >
          <div className="mx-auto grid w-full max-w-3xl grid-cols-7">
            {TABS.map((t) => {
              const active = tab === t.key;
              return (
                <button
                  key={t.key}
                  type="button"
                  aria-label={t.label}
                  aria-current={active ? "page" : undefined}
                  onClick={() => setTab(t.key)}
                  className="flex flex-col items-center gap-0.5 px-0.5 py-2"
                >
                  <span
                    className={`grid h-9 w-11 place-items-center rounded-xl ${
                      active
                        ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                        : "text-[var(--dim)]"
                    }`}
                  >
                    <Icon d={t.icon} />
                  </span>
                  <span
                    className={`whitespace-nowrap text-[10.5px] leading-tight ${
                      active
                        ? "font-bold text-[var(--accent)]"
                        : "text-[var(--dim)]"
                    }`}
                  >
                    {t.label}
                  </span>
                </button>
              );
            })}
          </div>
        </nav>
    </div>
  );
}
