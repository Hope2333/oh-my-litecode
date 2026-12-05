import { describe, expect, test } from "bun:test";
import {
  CFG_MARK,
  findBlock,
  hasBlock,
  prepareYamlBase,
  renderDshOverlay,
  stripBlock,
  stripYaml,
  upsertBlock,
  upsertYaml,
  type DshOverlayInput,
} from "./lib.ts";

const overlay: DshOverlayInput = {
  skillDirs: ["/home/miao/Projects/OML/OC/omo/skills", "/home/miao/.agents/skills"],
  mcpServers: [{ serverName: "multi-tools", command: "/usr/bin/python3", args: ["/tmp/mcp.py"] }],
  provider: {
    route: "neko-olmr",
    displayName: "NekoOLMR",
    baseURL: "http://127.0.0.1:8100/v1",
    apiKeyEnv: "NEKO_OLMR_KEY",
    defaultInput: ["text", "image"],
    models: [
      { id: "sensenova-6.8-flash", name: "SenseNova 6.8 Flash", contextWindow: 1048576, maxTokens: 65536 },
    ],
  },
  agentModel: { provider: "neko-olmr", model: "sensenova-6.8-flash" },
  ids: { skillFilesystem: true, mcpClient: true, piAi: true, agentDefaultModel: true },
};

const block = renderDshOverlay(overlay);

describe("dsh 块合并", () => {
  test("空数组基线：写入后去掉 []，保留注释", () => {
    const base = "# profile patch\n[]\n";
    const out = upsertYaml(base, block);
    expect(out).toContain("# profile patch");
    expect(out).toContain("OML:DSH:BEGIN");
    expect(out.split("\n").some((l) => l.trim() === "[]")).toBe(false);
    expect(out).toContain("customSkillDirs");
    expect(hasBlock(out)).toBe(true);
  });

  test("幂等：重复写入结果不变", () => {
    const once = upsertYaml("# c\n[]\n", block);
    const twice = upsertYaml(once, block);
    expect(twice).toBe(once);
  });

  test("保留用户条目", () => {
    const base = "# c\n- insert:\n    - id: user-thing\n      name: '@x/y'\n";
    const out = upsertYaml(base, block);
    expect(out).toContain("id: user-thing");
    expect(out).toContain("OML:DSH:BEGIN");
    // 用户条目在前，我们的块在后
    expect(out.indexOf("user-thing")).toBeLessThan(out.indexOf("OML:DSH:BEGIN"));
  });

  test("strip：只剩我们的块时回到 []", () => {
    const out = upsertYaml("# c\n[]\n", block);
    expect(stripYaml(out)).toBe("[]\n");
  });

  test("strip：保留用户条目", () => {
    const base = "# c\n- insert:\n    - id: user-thing\n      name: '@x/y'\n";
    const out = upsertYaml(base, block);
    const back = stripYaml(out);
    expect(back).toContain("id: user-thing");
    expect(back).not.toContain("OML:DSH");
  });

  test("prepareYamlBase：有用户条目时不动 [] 之外的内容", () => {
    const base = "# c\n- a: 1\n";
    expect(prepareYamlBase(base)).toBe(base.replace(/\s+$/, ""));
  });

  test("findBlock/stripBlock：标记缺失返回 null/原文", () => {
    expect(findBlock("no markers", CFG_MARK)).toBeNull();
    expect(stripBlock("no markers", CFG_MARK)).toBe("no markers");
  });
});

describe("renderDshOverlay", () => {
  test("包含 skills / MCP / provider / 默认模型", () => {
    expect(block).toContain("customSkillDirs:");
    expect(block).toContain("'/home/miao/Projects/OML/OC/omo/skills'");
    expect(block).toContain("- insert:");
    expect(block).toContain("serverName: 'multi-tools'");
    expect(block).toContain("apiKeyEnv: 'NEKO_OLMR_KEY'");
    expect(block).toContain("api: openai-completions");
    expect(block).toContain("contextWindow: 1048576");
    expect(block).toContain("id: agent-default-model");
    expect(block).toContain("model: 'sensenova-6.8-flash'");
  });

  test("按 ids 开关裁剪条目", () => {
    const onlySkill = renderDshOverlay({
      ...overlay,
      ids: { skillFilesystem: true, mcpClient: false, piAi: false, agentDefaultModel: false },
    });
    expect(onlySkill).toContain("customSkillDirs");
    expect(onlySkill).not.toContain("mcp-client");
    expect(onlySkill).not.toContain("llm-pi-ai");
    expect(onlySkill).not.toContain("agent-default-model");
  });

  test("确定性：同输入同输出", () => {
    expect(renderDshOverlay(overlay)).toBe(renderDshOverlay(overlay));
  });
});

describe("charter 块", () => {
  const mark = { begin: "<!-- B -->", end: "<!-- E -->" };

  test("upsert 保留用户内容且幂等", () => {
    const base = "# 用户自己的说明\n";
    const once = upsertBlock(base, "<!-- B -->\n章程\n<!-- E -->\n", mark);
    expect(once).toContain("# 用户自己的说明");
    expect(once).toContain("章程");
    expect(upsertBlock(once, "<!-- B -->\n章程\n<!-- E -->\n", mark)).toBe(once);
  });

  test("strip 后回到用户内容", () => {
    const base = "# 用户自己的说明\n";
    const once = upsertBlock(base, "<!-- B -->\n章程\n<!-- E -->\n", mark);
    expect(stripBlock(once, mark).trim()).toBe("# 用户自己的说明");
  });
});
