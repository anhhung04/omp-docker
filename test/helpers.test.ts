import { describe, expect, test } from "bun:test";
import {
  clamp,
  formatCommand,
  getPath,
  parseJsonLines,
  requireConfirm,
  keyValueArgs,
  runDocker,
  table,
  getPath as resolvePath,
} from "../tools/_docker";

describe("clamp", () => {
  test("keeps short text unchanged", () => {
    expect(clamp("hello")).toBe("hello");
  });

  test("truncates in the middle and reports the dropped size", () => {
    const value = "a".repeat(100);
    const out = clamp(value, 20);
    expect(out).toContain("[81 chars truncated]");
    expect(out.length).toBeLessThanOrEqual(60);
  });

  test("tail mode keeps the end (build logs)", () => {
    const value = `${"x".repeat(100)}END`;
    const out = clamp(value, 10, "tail");
    expect(out).toContain("END");
  });

  test("zero and invalid caps do not leak the whole string", () => {
    expect(clamp("abcdef", 0)).toContain("6 chars truncated");
    expect(clamp("abcdef", -5)).toContain("6 chars truncated");
    expect(clamp("abcdef", Number.NaN)).toBe("abcdef");
  });
});

describe("formatCommand", () => {
  test("quotes arguments containing whitespace and keeps simple ones bare", () => {
    expect(formatCommand("docker", ["run", "--name", "my app", "alpine"])).toBe(
      'docker run --name "my app" alpine',
    );
  });
});

describe("runDocker", () => {
  test("turns a missing executable into exit 127 instead of throwing", async () => {
    const res = await runDocker(
      async () => {
        throw Object.assign(new Error("spawn docker ENOENT"), { code: "ENOENT" });
      },
      ["ps"],
    );
    expect(res.code).toBe(127);
    expect(res.stderr).toContain("ENOENT");
  });

  test("rethrows unrelated exec errors", async () => {
    await expect(
      runDocker(
        async () => {
          throw new Error("boom");
        },
        ["ps"],
      ),
    ).rejects.toThrow("boom");
  });
});

describe("parseJsonLines", () => {
  test("parses docker json output and skips junk", () => {
    const rows = parseJsonLines<{ Names: string }>(
      '{"Names":"a","ID":"1"}\n{"Names":"b","ID":"2"}\n[WARN] something',
    );
    expect(rows.map((row) => row.Names)).toEqual(["a", "b"]);
  });
});

describe("table", () => {
  test("aligns headers and truncates long cells", () => {
    const body = table(["NAME"], [["x".repeat(60)]], { maxColumnWidth: 10 });
    expect(body).toContain("-".repeat(10));
    expect(body).toContain("……".slice(0, 1));
  });

  test("renders missing cells as empty, not undefined", () => {
    const body = table(["A", "B"], [["a", undefined]]);
    expect(body).not.toContain("undefined");
  });
});

describe("getPath", () => {
  const obj = [{ State: { Health: { Log: [{ ExitCode: 1 }] }, ExitCode: 137 } }];

  test("resolves nested fields", () => {
    expect(resolvePath(obj, "0.State.ExitCode")).toBe(137);
  });

  test("resolves bracket indices", () => {
    expect(resolvePath(obj, "0.State.Health.Log[0].ExitCode")).toBe(1);
  });

  test("returns undefined for unknown paths instead of throwing", () => {
    expect(resolvePath(obj, "0.Nope.Deep")).toBeUndefined();
  });
});

describe("keyValueArgs", () => {
  test("emits flag/value pairs", () => {
    expect(keyValueArgs("-e", ["A=1", "B=2"], "env")).toEqual({ args: ["-e", "A=1", "-e", "B=2"] });
  });

  test("rejects entries without '=' so docker gets a clear error", () => {
    expect(keyValueArgs("-e", ["NOPE"], "env").error).toContain('must be in KEY=VALUE form');
  });

  test("allowBare accepts host-copy names and rejects malformed ones", () => {
    expect(keyValueArgs("-e", ["HOME", "A=1"], "env", { allowBare: true })).toEqual({
      args: ["-e", "HOME", "-e", "A=1"],
    });
    expect(keyValueArgs("-e", ["BAD-KEY"], "env", { allowBare: true }).error).toContain(
      "KEY or KEY=VALUE",
    );
  });
});

describe("requireConfirm", () => {
  test("blocks destructive actions until confirm=true", () => {
    expect(requireConfirm(undefined, "remove volume pgdata")?.isError).toBe(true);
    expect(requireConfirm(true, "remove volume pgdata")).toBeUndefined();
  });
});

describe("getPath on mixed shapes", () => {
  test("rejects array indexing with a non-numeric key", () => {
    expect(getPath([{ a: 1 }], "x")).toBeUndefined();
  });
});
