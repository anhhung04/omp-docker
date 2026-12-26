import { describe, expect, test } from "bun:test";
import * as zod from "@oh-my-pi/omptype/zod";
import type {
  CustomTool,
  CustomToolAPI,
  CustomToolFactory,
  ExecOptions,
  ExecResult,
} from "@oh-my-pi/pi-coding-agent";

interface RecordedCall {
  command: string;
  args: string[];
  options?: ExecOptions;
}

function harness(
  responder: (call: RecordedCall) => Partial<ExecResult> | Promise<Partial<ExecResult>> = () => ({}),
) {
  const calls: RecordedCall[] = [];
  const exec = async (command: string, args: string[], options?: ExecOptions): Promise<ExecResult> => {
    const call = { command, args, options };
    calls.push(call);
    return { stdout: "", stderr: "", code: 0, killed: false, ...(await responder(call)) };
  };
  const api = {
    cwd: "/tmp/project",
    exec,
    zod,
    ui: {},
    hasUI: false,
    logger: { error() {}, warn() {}, debug() {}, info() {} },
    pushPendingAction() {},
  } as unknown as CustomToolAPI;
  return { api, calls };
}

async function load(name: string, api: CustomToolAPI): Promise<CustomTool> {
  const factory = (await import(`../tools/${name}.ts`)).default as CustomToolFactory;
  const tool = [await factory(api)].flat()[0];
  if (!tool) throw new Error(`tool ${name} not created`);
  return tool;
}

function text(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content.map((block) => (block.type === "text" ? (block.text ?? "") : "")).join("\n");
}

describe("docker_network prune dryRun", () => {
  test("is reachable without confirm and only lists unused networks", async () => {
    const { api, calls } = harness((call) => {
      if (call.args.join(" ") === "network ls --format {{json .}}") {
        return {
          stdout: [
            JSON.stringify({ ID: "n1", Name: "bridge", Driver: "bridge", Scope: "local", IPv6: "false", Internal: "false" }),
            JSON.stringify({ ID: "n2", Name: "stale_net", Driver: "bridge", Scope: "local", IPv6: "false", Internal: "false" }),
          ].join("\n"),
        };
      }
      if (call.args[0] === "network" && call.args[1] === "inspect") {
        return { stdout: JSON.stringify([{ Containers: {} }]) };
      }
      return {};
    });
    const tool = await load("docker_network", api);
    const result = await tool.execute("t", { action: "prune", dryRun: true }, undefined, {} as never);

    expect(result.isError).toBeFalsy();
    expect(text(result)).toContain("stale_net");
    expect(calls.some((call) => call.args.join(" ") === "network prune --force")).toBe(false);
  });

  test("real prune still refuses without confirm", async () => {
    const { api, calls } = harness();
    const tool = await load("docker_network", api);
    const result = await tool.execute("t", { action: "prune" }, undefined, {} as never);
    expect(result.isError).toBe(true);
    expect(calls.length).toBe(0);
  });
});

describe("docker_stack deploy wait", () => {
  test("waits by default and detaches only when wait=false", async () => {
    const { api, calls } = harness();
    const tool = await load("docker_stack", api);
    await tool.execute(
      "t",
      { action: "deploy", stack: "app", composeFile: ["compose.yml"] },
      undefined,
      {} as never,
    );
    await tool.execute(
      "t",
      { action: "deploy", stack: "app", composeFile: ["compose.yml"], wait: false },
      undefined,
      {} as never,
    );

    const deployCalls = calls.filter((call) => call.args[0] === "stack" && call.args[1] === "deploy");
    expect(deployCalls[0]?.args).toContain("--detach");
    expect(deployCalls[0]?.args).toContain("false");
    expect(deployCalls[1]?.args).toContain("--detach");
    expect(deployCalls[1]?.args).toContain("true");
  });
});

describe("docker_service update", () => {
  test("forwards restart flags that the schema advertises", async () => {
    const { api, calls } = harness();
    const tool = await load("docker_service", api);
    const result = await tool.execute(
      "t",
      {
        action: "update",
        service: "api",
        restartCondition: "on-failure",
        restartDelay: "5s",
        restartMaxAttempts: 3,
        healthRetries: 4,
      },
      undefined,
      {} as never,
    );
    expect(result.isError).toBeFalsy();
    const args = calls[0]?.args ?? [];
    expect(args).toContain("--restart-condition");
    expect(args).toContain("--restart-delay");
    expect(args).toContain("--restart-max-attempts");
    expect(args).toContain("--health-retries");
  });

  test("rejects malformed env/labels before running", async () => {
    const { api, calls } = harness();
    const tool = await load("docker_service", api);
    const result = await tool.execute(
      "t",
      { action: "update", service: "api", env: ["NOT_AN_ASSIGNMENT"] },
      undefined,
      {} as never,
    );
    expect(result.isError).toBe(true);
    expect(calls.length).toBe(0);
  });
});

describe("docker_sandbox", () => {
  test("accepts bare KEY env entries and still passes KEY=VALUE", async () => {
    const { api, calls } = harness();
    const tool = await load("docker_sandbox", api);
    const result = await tool.execute(
      "t",
      { action: "run", agent: "claude", env: ["HOME", "DEBUG=1"] },
      undefined,
      {} as never,
    );
    expect(result.isError).toBeFalsy();
    const args = calls[0]?.args ?? [];
    expect(args).toContain("HOME");
    expect(args).toContain("DEBUG=1");
  });

  test("cp with two host paths is rejected before running", async () => {
    const { api, calls } = harness();
    const tool = await load("docker_sandbox", api);
    const result = await tool.execute(
      "t",
      { action: "cp", source: "/tmp/a", destination: "/tmp/b" },
      undefined,
      {} as never,
    );
    expect(result.isError).toBe(true);
    expect(calls.length).toBe(0);
  });
});

describe("docker_network dryRun resilience", () => {
  test("malformed inspect JSON does not throw", async () => {
    const { api } = harness((call) => {
      if (call.args.join(" ") === "network ls --format {{json .}}") {
        return {
          stdout: JSON.stringify({ ID: "n2", Name: "stale_net", Driver: "bridge", Scope: "local", IPv6: "false", Internal: "false" }),
        };
      }
      return { stdout: "not json" };
    });
    const tool = await load("docker_network", api);
    const result = await tool.execute("t", { action: "prune", dryRun: true }, undefined, {} as never);
    expect(result.isError).toBeFalsy();
    expect(text(result)).toContain("no unused networks");
  });
});