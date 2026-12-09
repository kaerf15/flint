import { useCallback, useEffect, useState } from "react";
import type { AgentSkillStatus, Settings } from "@flint/core";
import { flint } from "../../lib/api";
import { Button, Checkbox, useToast } from "../../ui";
import { useSettingsStore } from "./settingsStore";
import styles from "./settings.module.css";

type AgentsSettings = Settings["agents"];
type AgentInfo = Awaited<ReturnType<typeof flint.agentInfo>>;

export function AgentsTab() {
  const { settings, save } = useSettingsStore();
  const toast = useToast();
  const [info, setInfo] = useState<AgentInfo | null>(null);
  const [skill, setSkill] = useState<AgentSkillStatus | null>(null);
  const [busyCli, setBusyCli] = useState(false);
  const [busySkill, setBusySkill] = useState(false);

  const load = useCallback(async () => {
    const [a, s] = await Promise.all([
      flint.agentInfo().catch(() => null),
      flint.agentSkillStatus().catch(() => null),
    ]);
    if (a) setInfo(a);
    if (s) setSkill(s);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const agents = settings.agents;
  const patchAgents = (patch: Partial<AgentsSettings>) => void save({ agents: patch });

  const installCli = async () => {
    setBusyCli(true);
    try {
      const res = await flint.installCli();
      toast.show({ message: `已安装命令行工具至 ${res.path}` });
      await load();
    } catch (error) {
      toast.show({ message: `安装失败：${(error as Error).message}`, level: "error" });
    } finally {
      setBusyCli(false);
    }
  };

  const installSkill = async () => {
    setBusySkill(true);
    try {
      const next = await flint.installAgentSkill();
      setSkill(next);
      const target = next.targets[0];
      toast.show({
        message: next.installed
          ? `已安装/更新 Agent Skill 至 ${target?.label ?? "~/.agents/skills/flint"}`
          : target?.note ?? "未能安装 Agent Skill",
      });
    } catch (error) {
      toast.show({ message: `安装 Skill 失败：${(error as Error).message}`, level: "error" });
    } finally {
      setBusySkill(false);
    }
  };

  const removeSkill = async () => {
    setBusySkill(true);
    try {
      const next = await flint.removeAgentSkill();
      setSkill(next);
      toast.show({ message: "已移除 Flint Agent Skill" });
    } catch (error) {
      toast.show({ message: `移除失败：${(error as Error).message}`, level: "error" });
    } finally {
      setBusySkill(false);
    }
  };

  const skillTarget = skill?.targets[0];

  return (
    <div className={styles.prefForm}>
      <div className={styles.prefRow}>
        <span className={styles.prefLabel}>访问开关：</span>
        <div className={styles.prefControls}>
          <label className={styles.checkRow}>
            <Checkbox
              checked={agents.enabled}
              onChange={(on) => patchAgents({ enabled: on })}
              ariaLabel="允许本地智能体与 CLI 访问"
            />
            <span>允许本地智能体与 CLI 访问</span>
          </label>
          <span className={styles.mutedNote}>仅通过本机 Unix 域套接字与令牌鉴权通信，数据不会离开本机。</span>
        </div>
      </div>

      <div className={styles.prefRow}>
        <span className={styles.prefLabel}>整理邮件：</span>
        <div className={styles.prefControls}>
          <select
            className={styles.select}
            aria-label="整理邮件权限"
            disabled={!agents.enabled}
            value={agents.modify}
            onChange={(e) => patchAgents({ modify: e.target.value as AgentsSettings["modify"] })}
          >
            <option value="allow">允许（归档、彻底删除、星标、移动、规则、模板、签名与草稿）</option>
            <option value="deny">禁止（仅允许只读查询）</option>
          </select>
        </div>
      </div>

      <div className={styles.prefRow}>
        <span className={styles.prefLabel}>发送邮件：</span>
        <div className={styles.prefControls}>
          <select
            className={styles.select}
            aria-label="发送邮件权限"
            disabled={!agents.enabled}
            value={agents.send}
            onChange={(e) => patchAgents({ send: e.target.value as AgentsSettings["send"] })}
          >
            <option value="ask">需在应用内人工确认（推荐）</option>
            <option value="allow">允许直接发送</option>
            <option value="deny">禁止发送</option>
          </select>
        </div>
      </div>

      <div className={styles.prefRow}>
        <span className={styles.prefLabel}>管理账户：</span>
        <div className={styles.prefControls}>
          <select
            className={styles.select}
            aria-label="管理账户权限"
            disabled={!agents.enabled}
            value={agents.accounts}
            onChange={(e) => patchAgents({ accounts: e.target.value as AgentsSettings["accounts"] })}
          >
            <option value="allow">允许增删改邮箱账户与非敏感设置</option>
            <option value="deny">禁止修改账户与设置</option>
          </select>
        </div>
      </div>

      <div className={styles.prefRow}>
        <span className={styles.prefLabel}>命令行工具：</span>
        <div className={styles.prefControls}>
          <div className={styles.inlineRow}>
            <Button variant="ghost" disabled={busyCli} onClick={() => void installCli()}>
              {info?.cliInstalled ? "重新安装 flint 命令" : "安装 flint 命令"}
            </Button>
            <span className={styles.mutedNote}>
              {info?.cliInstalled ? `已安装：${info.cliPath}` : "安装后可在终端或脚本中直接运行 flint"}
            </span>
          </div>
        </div>
      </div>

      <div className={styles.prefRow}>
        <span className={styles.prefLabel}>Agent Skill：</span>
        <div className={styles.prefControls}>
          <div className={styles.inlineRow}>
            <Button variant="ghost" disabled={busySkill} onClick={() => void installSkill()}>
              {skill?.installed ? "更新 Agent Skill" : "安装 Agent Skill"}
            </Button>
            {skill?.installed ? (
              <Button variant="ghost" disabled={busySkill} onClick={() => void removeSkill()}>
                移除
              </Button>
            ) : null}
          </div>
          <span className={styles.mutedNote}>
            {skill?.installed
              ? `已安装：${skillTarget?.path ?? "~/.agents/skills/flint"}`
              : skillTarget?.note
                ? skillTarget.note
                : "安装至 ~/.agents/skills/flint，供兼容 Agent Skills 规范的本地智能体共用。"}
          </span>
        </div>
      </div>
    </div>
  );
}
