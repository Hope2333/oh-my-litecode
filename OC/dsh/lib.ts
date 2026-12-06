/**
 * dsh 适配层：纯函数部分（块幂等合并 / 渲染）。
 *
 * 设计约束：
 * - 零 IO、零依赖：apply.ts 负责读写，本文件只做文本变换，便于单测。
 * - 标记块：所有写入都带起止标记，重跑幂等，不覆盖用户已有内容。
 * - YAML：dsh 的 cordis.patch.yml 顶层是数组；用户可能已有条目，
 *   我们只在末尾追加自己的块，不重排、不删除用户条目。
 */

export const CFG_BEGIN = "# OML:DSH:BEGIN";
export const CFG_END = "# OML:DSH:END";

export interface MarkedBlock {
  begin: string;
  end: string;
}

export const CFG_MARK: MarkedBlock = { begin: CFG_BEGIN, end: CFG_END };

/** 取标记块（含标记）的起止下标；没有则 null。 */
export function findBlock(text: string, mark: MarkedBlock): { start: number; end: number } | null {
  const start = text.indexOf(mark.begin);
  if (start < 0) return null;
  const endAt = text.indexOf(mark.end, start);
  if (endAt < 0) return null;
  return { start, end: endAt + mark.end.length };
}

export function hasBlock(text: string, mark: MarkedBlock = CFG_MARK): boolean {
  return findBlock(text, mark) !== null;
}

/** 去掉标记块；保留块前后的用户内容。 */
export function stripBlock(text: string, mark: MarkedBlock = CFG_MARK): string {
  const span = findBlock(text, mark);
  if (span === null) return text;
  const before = text.slice(0, span.start);
  const after = text.slice(span.end);
  return (before + after).replace(/\n{3,}/g, "\n\n");
}

/** 把块插到末尾（先去掉旧块，保证幂等）。块自带标记。 */
export function upsertBlock(text: string, block: string, mark: MarkedBlock = CFG_MARK): string {
  const base = stripBlock(text, mark).replace(/\s+$/, "");
  const body = block.replace(/\s+$/, "");
  if (base === "") return body + "\n";
  return base + "\n" + body + "\n";
}

/** YAML 数组文件在「没有条目」时写成 `[]`；追加块前要把空数组占位去掉。 */
export function prepareYamlBase(text: string, mark: MarkedBlock = CFG_MARK): string {
  const base = stripBlock(text, mark);
  const hasItems = /^\s*-\s/m.test(base);
  if (hasItems) return base.replace(/\s+$/, "");
  // 无条目：去掉独立的 `[]` 行，避免 `[]` 与后续条目同时出现。
  return base
    .split("\n")
    .filter((line) => line.trim() !== "[]")
    .join("\n")
    .replace(/\s+$/, "");
}

/** 合并到 YAML patch 文件；保证结果仍是合法数组（无条目时补 `[]`）。 */
export function upsertYaml(text: string, block: string, mark: MarkedBlock = CFG_MARK): string {
  const base = prepareYamlBase(text, mark);
  const merged = upsertBlock(base === "" ? "" : base + "\n", block, mark);
  if (!/^\s*-\s/m.test(merged)) return "[]\n";
  return merged;
}

/** 去掉我们的块后，若文件没有条目则补回 `[]`，避免空文件不是合法 YAML。 */
export function stripYaml(text: string, mark: MarkedBlock = CFG_MARK): string {
  const base = stripBlock(text, mark).replace(/\s+$/, "");
  if (/^\s*-\s/m.test(base)) return base + "\n";
  return "[]\n";
}

export interface OverlayModel {
  id: string;
  name: string;
  contextWindow: number;
  maxTokens: number;
  input?: string[];
}

export interface OverlayMcp {
  serverName: string;
  command: string;
  args: string[];
}

export interface DshOverlayInput {
  mcpServers: OverlayMcp[];
  provider: {
    route: string;
    displayName: string;
    baseURL: string;
    apiKeyEnv: string;
    models: OverlayModel[];
    defaultInput?: string[];
  };
  agentModel?: { provider: string; model: string };
  /** 只写 dump 里真实存在的条目 id（缺的跳过，避免造出无 name 的空条目）。 */
  ids: { mcpClient: boolean; piAi: boolean; agentDefaultModel: boolean; acpModel?: { provider: string; model: string } };
}

function yamlStr(s: string): string {
  // 当前用到的值都不含引号/冒号；保守起见统一单引号转义。
  return "'" + s.replace(/'/g, "''") + "'";
}

function list(items: string[]): string {
  return "[" + items.map(yamlStr).join(", ") + "]";
}

/**
 * 渲染要写进 profile `cordis.patch.yml` 的块（含起止标记）。
 * 纯字符串拼接，不依赖 YAML 库；格式固定，便于 diff 与测试。
 */
export function renderDshOverlay(input: DshOverlayInput): string {
  const lines: string[] = [CFG_BEGIN, "# 由 OC/dsh/apply.ts 生成；改 OML 后重跑，勿手改本块。"];

  if (input.ids.mcpClient) {
    for (const m of input.mcpServers) {
      // 新增条目必须走 insert；直接写 id 是「覆盖已有条目」，会报 not found。
      lines.push(
        "- insert:",
        "    - id: mcp-" + m.serverName,
        "      name: '@deepseek-ai/dsh-mcp-client'",
        "      config:",
        "        transport: stdio",
        "        serverName: " + yamlStr(m.serverName),
        "        command: " + yamlStr(m.command),
        "        args: " + list(m.args),
        "        toolCallTimeoutMs: 60000",
        "        closeTimeoutMs: 5000",
        "        expandTemplates: false",
        "        failOnStartupError: false",
      );
    }
  }

  if (input.ids.piAi) {
    lines.push(
      "- id: llm-pi-ai",
      "  name: '@deepseek-ai/dsh-llm-pi-ai'",
      "  config:",
      "    providers:",
      "      " + input.provider.route + ":",
      "        displayName: " + yamlStr(input.provider.displayName),
      "        apiKeyEnv: " + yamlStr(input.provider.apiKeyEnv),
      "        api: openai-completions",
      "        baseURL: " + yamlStr(input.provider.baseURL),
    );
    if (input.provider.defaultInput !== undefined) {
      lines.push("        defaultInput: " + list(input.provider.defaultInput));
    }
    lines.push("        models:");
    for (const m of input.provider.models) {
      lines.push(
        "          - id: " + yamlStr(m.id),
        "            name: " + yamlStr(m.name),
        "            contextWindow: " + String(m.contextWindow),
        "            maxTokens: " + String(m.maxTokens),
        ...(m.input !== undefined ? ["            input: " + list(m.input)] : []),
      );
    }
  }

  if (input.ids.agentDefaultModel && input.agentModel !== undefined) {
    lines.push(
      "- id: agent-default-model",
      "  name: '@deepseek-ai/dsh-agent-default-model'",
      "  config:",
      "    provider: " + yamlStr(input.agentModel.provider),
      "    model: " + yamlStr(input.agentModel.model),
    );
  }

  if (input.ids.acpModel !== undefined) {
    lines.push(
      "- id: acp",
      "  name: '@deepseek-ai/dsh-acp'",
      "  config:",
      "    provider: " + yamlStr(input.ids.acpModel.provider),
      "    model: " + yamlStr(input.ids.acpModel.model),
    );
  }

  lines.push(CFG_END);
  return lines.join("\n") + "\n";
}


/** 凭据文件里是否已有指定 ref；启动环境有同名变量也算已配置。 */
export function credentialConfigured(
  current: string,
  env: Record<string, string | undefined> = process.env,
  ref = "NEKO_OLMR_KEY",
): boolean {
  if (env[ref] !== undefined) return true;
  if (current.trim() === "") return false;
  try {
    const doc: unknown = Bun.YAML.parse(current);
    const root = doc !== null && typeof doc === "object" && !Array.isArray(doc) ? (doc as Record<string, unknown>) : {};
    const refs = root["refs"];
    if (refs === null || typeof refs !== "object" || Array.isArray(refs)) return false;
    const value = (refs as Record<string, unknown>)[ref];
    return typeof value === "string" && value !== "";
  } catch {
    return false;
  }
}

/** 在保留注释/records 的前提下插入 refs.<ref>；文件为空时生成合法骨架。 */
export function withCredentialRef(current: string, value: string, ref = "NEKO_OLMR_KEY"): string {
  const entry = `  ${ref}: ${JSON.stringify(value)}`;
  if (current.trim() === "") return `version: 1\nrefs:\n${entry}\n`;
  if (/^refs:\s*$/m.test(current)) return current.replace(/^refs:\s*$/m, `refs:\n${entry}`);
  if (/^records:\s*$/m.test(current)) return current.replace(/^records:\s*$/m, `refs:\n${entry}\nrecords:`);
  return current.replace(/\s*$/, "") + `\nrefs:\n${entry}\n`;
}
