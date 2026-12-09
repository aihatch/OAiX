import { existsSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { arch, cpus, freemem, loadavg, platform, release, totalmem, uptime } from "node:os";
import type { AgentTool } from "./types";

const runFile = promisify(execFile);

function bytesLabel(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function percent(value: number): string {
  return `${value.toFixed(value >= 10 ? 0 : 1)}%`;
}

interface ProcessRow {
  pid: number;
  name: string;
  cpu: number;
  memoryMb: number;
}

async function processNames(): Promise<Map<number, string>> {
  try {
    const { stdout } = await runFile("ps", ["-Ao", "pid=,args=", "-ww"], {
      timeout: 8000,
      maxBuffer: 8 * 1024 * 1024,
    });
    const map = new Map<number, string>();
    for (const line of stdout.split(/\r?\n/)) {
      const match = /^\s*(\d+)\s+(.+)$/.exec(line);
      if (!match) continue;
      const firstToken = match[2].trim().split(/\s+/)[0] ?? "";
      map.set(Number(match[1]), firstToken.split("/").filter(Boolean).pop() || firstToken);
    }
    return map;
  } catch {
    return new Map();
  }
}

async function topProcesses(sort: "cpu" | "memory"): Promise<ProcessRow[]> {
  if (platform() !== "darwin") return [];
  try {
    const names = await processNames();
    const args = sort === "cpu" ? ["-Ao", "pid=,%cpu=,rss=", "-r"] : ["-Ao", "pid=,rss=", "-m"];
    const { stdout } = await runFile("ps", args, { timeout: 8000, maxBuffer: 2 * 1024 * 1024 });
    return stdout
      .split(/\r?\n/)
      .map((line) => {
        if (sort === "cpu") {
          const match = /^\s*(\d+)\s+(\d+(?:\.\d+)?)\s+(\d+)\s*$/.exec(line);
          if (!match) return null;
          return {
            pid: Number(match[1]),
            name: names.get(Number(match[1])) || `进程 ${match[1]}`,
            cpu: Number(match[2]),
            memoryMb: Math.round(Number(match[3]) / 1024),
          };
        }
        const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
        if (!match) return null;
        return {
          pid: Number(match[1]),
          name: names.get(Number(match[1])) || `进程 ${match[1]}`,
          cpu: 0,
          memoryMb: Math.round(Number(match[2]) / 1024),
        };
      })
      .filter((row): row is ProcessRow => Boolean(row && row.pid))
      .slice(0, 6);
  } catch {
    return [];
  }
}

async function memoryPressure(): Promise<{ freePercent: number } | null> {
  if (platform() !== "darwin") return null;
  try {
    const result = await runFile("memory_pressure", [], { timeout: 8000, maxBuffer: 4 * 1024 * 1024 });
    const percent = /System-wide memory free percentage:\s*(\d+)%/i.exec(result.stdout)?.[1];
    return percent ? { freePercent: Number(percent) } : null;
  } catch (err) {
    const stdout = typeof err === "object" && err && "stdout" in err ? String((err as { stdout?: unknown }).stdout ?? "") : "";
    const percent = /System-wide memory free percentage:\s*(\d+)%/i.exec(stdout)?.[1];
    return percent ? { freePercent: Number(percent) } : null;
  }
}

async function diskStatus() {
  try {
    const target = platform() === "darwin" && existsSync("/System/Volumes/Data") ? "/System/Volumes/Data" : "/";
    const { stdout } = await runFile("df", ["-k", target], { timeout: 5000, maxBuffer: 1024 * 1024 });
    const line = stdout.split(/\r?\n/).find((item) => /^\s*\/dev\/|\s\/\s*$/.test(item)) ?? "";
    const match = /^\S+\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)%\s+\d+\s+\d+\s+\d+%\s+/.exec(line);
    if (!match) return null;
    const total = Number(match[1]) * 1024;
    const used = Number(match[2]) * 1024;
    const free = Number(match[3]) * 1024;
    const usedPercent = Number(match[4]);
    return {
      total,
      used,
      free,
      usedPercent,
      totalLabel: bytesLabel(total),
      usedLabel: bytesLabel(used),
      freeLabel: bytesLabel(free),
    };
  } catch {
    return null;
  }
}

async function batteryStatus() {
  if (platform() !== "darwin") return null;
  try {
    const { stdout } = await runFile("pmset", ["-g", "batt"], { timeout: 5000, maxBuffer: 1024 * 1024 });
    const charge = /(\d+)%/.exec(stdout)?.[1];
    const charging = /AC Power|charging/i.test(stdout);
    const condition = /;\s*(Normal|Service Needed|Replace Soon|Replace Now)/i.exec(stdout)?.[1];
    return {
      percent: charge ? Number(charge) : null,
      powerSource: /AC Power/i.test(stdout) ? "电源适配器" : "电池",
      charging,
      condition: condition ?? "未知",
    };
  } catch {
    return null;
  }
}

async function thermalStatus() {
  if (platform() !== "darwin") return null;
  try {
    const { stdout } = await runFile("pmset", ["-g", "therm"], { timeout: 5000, maxBuffer: 1024 * 1024 });
    const level = /CPU_Speed_Limit\s*=\s*(\d+)/.exec(stdout)?.[1];
    const limited = level !== undefined && Number(level) < 100;
    return { cpuSpeedLimit: level ? Number(level) : 100, limited, raw: stdout.trim().slice(0, 400) };
  } catch {
    return null;
  }
}

async function systemHealth() {
  const cpuList = cpus();
  const cpuModel = cpuList[0]?.model?.trim() || "未知处理器";
  const physicalCores = Math.max(1, cpuList.length);
  const load = loadavg();
  const loadPerCore = load[0] / physicalCores;
  const memTotal = totalmem();
  const memFree = freemem();
  const [pressure, disk, battery, thermal, cpuProcesses, memoryProcesses] = await Promise.all([
    memoryPressure(),
    diskStatus(),
    batteryStatus(),
    thermalStatus(),
    topProcesses("cpu"),
    topProcesses("memory"),
  ]);
  const availablePercent = pressure?.freePercent
    ?? Math.max(0, Math.min(100, Math.round(memTotal ? (memFree / memTotal) * 100 : 0)));
  const uptimeSec = Math.floor(uptime());

  const findings: Array<{ level: "ok" | "info" | "warning" | "critical"; title: string; detail: string }> = [];
  if (loadPerCore > 1) {
    findings.push({
      level: "critical",
      title: "CPU 负载偏高",
      detail: `1 分钟平均负载 ${load[0].toFixed(2)}，约为 ${physicalCores} 核的 ${percent(loadPerCore * 100)}。先检查高占用进程，再决定是否结束。`,
    });
  } else if (loadPerCore > 0.7) {
    findings.push({
      level: "warning",
      title: "CPU 负载略高",
      detail: `1 分钟平均负载 ${load[0].toFixed(2)}；短暂峰值可能来自索引、编译或浏览器标签。`,
    });
  } else {
    findings.push({ level: "ok", title: "CPU 负载正常", detail: `1 分钟平均负载 ${load[0].toFixed(2)}。` });
  }

  if (availablePercent < 10) {
    findings.push({
      level: "critical",
      title: "内存余量告急",
      detail: `系统可用内存约 ${percent(availablePercent)}。关闭高内存应用并保存工作，必要时重启后再继续大任务。`,
    });
  } else if (availablePercent < 20) {
    findings.push({
      level: "warning",
      title: "内存余量偏低",
      detail: `系统可用内存约 ${percent(availablePercent)}。macOS 会压缩和换页，可先关闭不用的高内存应用。`,
    });
  } else {
    findings.push({
      level: "ok",
      title: "内存余量正常",
      detail: `系统可用内存约 ${percent(availablePercent)}，内存压力不高。`,
    });
  }

  if (disk) {
    if (disk.usedPercent >= 92) {
      findings.push({
        level: "critical",
        title: "磁盘空间告急",
        detail: `启动盘已用 ${disk.usedPercent}%，仅剩 ${disk.freeLabel}。建议先用 /clean 扫描缓存，并清理下载目录与大文件。`,
      });
    } else if (disk.usedPercent >= 82) {
      findings.push({
        level: "warning",
        title: "磁盘空间偏紧",
        detail: `启动盘已用 ${disk.usedPercent}%，剩余 ${disk.freeLabel}。可先用 /clean 做一次安全扫描。`,
      });
    } else {
      findings.push({ level: "ok", title: "磁盘空间充足", detail: `已用 ${disk.usedPercent}%，剩余 ${disk.freeLabel}。` });
    }
  }

  if (thermal?.limited) {
    findings.push({
      level: "warning",
      title: "系统正在限制 CPU 速度",
      detail: `当前 CPU 速度上限 ${thermal.cpuSpeedLimit}%，可能因温度或功耗限制导致卡顿。检查散热与高负载进程。`,
    });
  }

  if (battery?.condition && /service|replace/i.test(battery.condition)) {
    findings.push({
      level: "warning",
      title: "电池状态需要关注",
      detail: `系统报告电池状态为“${battery.condition}”，建议在“系统设置 → 电池”查看维修建议。`,
    });
  }

  const highCpu = cpuProcesses[0];
  return {
    ok: true,
    skill: "health",
    system: {
      os: platform() === "darwin" ? "macOS" : platform(),
      version: release(),
      arch: arch(),
      uptimeSec,
      uptime: uptimeSec > 86400 ? `${Math.floor(uptimeSec / 86400)} 天 ${Math.floor((uptimeSec % 86400) / 3600)} 小时` : `${Math.floor(uptimeSec / 3600)} 小时 ${Math.floor((uptimeSec % 3600) / 60)} 分`,
      cpuModel,
      cores: physicalCores,
    },
    cpu: {
      load,
      loadPerCore: Math.round(loadPerCore * 1000) / 1000,
      loadPercent: Math.round(loadPerCore * 100),
    },
    memory: {
      total: memTotal,
      freeBytes: memFree,
      availablePercent,
      pressurePercent: 100 - availablePercent,
      totalLabel: bytesLabel(memTotal),
      availableLabel: bytesLabel((memTotal * availablePercent) / 100),
      pressure: availablePercent >= 20 ? "normal" : availablePercent >= 10 ? "warning" : "critical",
    },
    disk,
    battery,
    thermal,
    processes: {
      topCpu: cpuProcesses,
      topMemory: memoryProcesses,
    },
    findings,
    message: highCpu
      ? `系统体检完成；当前 CPU 占用最高的是 ${highCpu.name}（${percent(highCpu.cpu)}）。`
      : "系统体检完成。",
  };
}

export const healthTools: AgentTool[] = [
  {
    name: "system_health",
    description:
      "只读扫描本机健康状态：CPU 型号、核心数与负载，内存使用，磁盘剩余空间，前 6 个高 CPU / 高内存进程，电池与温度限速，并给出可执行的建议。用户说 /health、电脑卡不卡、内存够不够、磁盘满了、系统体检时使用。",
    risk: "R0",
    permissionTool: "system.check",
    permissionTitle: "检查系统健康",
    permissionDetail: () => "读取系统负载、内存、磁盘、进程、电池与温度状态，不修改任何设置",
    parameters: { type: "object", properties: {} },
    run: async () => systemHealth(),
  },
];
