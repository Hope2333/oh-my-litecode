import { describe, expect, test } from "bun:test";
import {
  CFG_MARK,
  credentialConfigured,
  findBlock,
  hasBlock,
  prepareYamlBase,
  renderDshOverlay,
  stripBlock,
  stripYaml,
  upsertBlock,
  upsertYaml,
  withCredentialRef,
  type DshOverlayInput,
} from "./lib.ts";

const overlay: DshOverlayInput = {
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
  ids: { mcpClient: true, piAi: true, agentDefaultModel: true },
};

const block = renderDshOverlay(overlay);

describe("dsh 块合并", () => {
  test("空数组基线：写入后去掉 []，保留注释", () => {
    const base = "# profile patch\n[]\n";
    const out = upsertYaml(base, block);
    expect(out).toContain("# profile patch");
    expect(out).toContain("OML:DSH:BEGIN");
    expect(out.split("\n").some((l) => l.trim() === "[]")).toBe(false);
    expect(out).toContain("- insert:");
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
  test("包含 MCP / provider / 默认模型", () => {
    expect(block).not.toContain("skill-filesystem");
    expect(block).toContain("- insert:");
    expect(block).toContain("serverName: 'multi-tools'");
    expect(block).toContain("apiKeyEnv: 'NEKO_OLMR_KEY'");
    expect(block).toContain("api: openai-completions");
    expect(block).toContain("contextWindow: 1048576");
    expect(block).toContain("id: agent-default-model");
    expect(block).toContain("model: 'sensenova-6.8-flash'");
  });

  test("按 ids 开关裁剪条目", () => {
    const onlyMcp = renderDshOverlay({
      ...overlay,
      ids: { mcpClient: true, piAi: false, agentDefaultModel: false },
    });
    expect(onlyMcp).toContain("- insert:");
    expect(onlyMcp).not.toContain("llm-pi-ai");
    expect(onlyMcp).not.toContain("agent-default-model");
    expect(onlyMcp).not.toContain("skill-filesystem");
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

describe("凭据 ref", () => {
  test("空文件生成 version/refs 骨架", () => {
    const out = withCredentialRef("", "local");
    expect(out).toBe('version: 1\nrefs:\n  NEKO_OLMR_KEY: "local"\n');
  });

  test("已有 refs 时插到 refs 下并保留 records", () => {
    const base = 'version: 1\nrefs:\n  OTHER: "x"\nrecords:\n  a/b:\n    kind: grant\n';
    const out = withCredentialRef(base, "local");
    expect(out).toContain('  NEKO_OLMR_KEY: "local"');
    expect(out).toContain("  OTHER: \"x\"");
    expect(out).toContain("records:\n  a/b:");
  });

  test("没有 refs 时插在 records 前", () => {
    const base = "version: 1\nrecords:\n  a/b:\n    kind: grant\n";
    const out = withCredentialRef(base, "local");
    expect(out.indexOf("refs:")).toBeLessThan(out.indexOf("records:"));
    expect(out).toContain('  NEKO_OLMR_KEY: "local"');
  });

  test("已配置判定：refs / 环境变量 / 缺失", () => {
    expect(credentialConfigured('version: 1\nrefs:\n  NEKO_OLMR_KEY: "local"\n', {})).toBe(true);
    expect(credentialConfigured("version: 1\n", { NEKO_OLMR_KEY: "x" })).toBe(true);
    expect(credentialConfigured("version: 1\n", {})).toBe(false);
  });
});
