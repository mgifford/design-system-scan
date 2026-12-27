import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const workflowDir = new URL("../.github/workflows/", import.meta.url);
const workflows = fs.readdirSync(workflowDir).filter((name) => /\.ya?ml$/.test(name));

// Return the text of every `run:` or `script:` value, with its step name.
function scriptBlocks(source) {
  const lines = source.split("\n");
  const blocks = [];
  let step = "";
  for (let i = 0; i < lines.length; i += 1) {
    step = lines[i].match(/^\s*- name: (.+)$/)?.[1] ?? step;
    const start = lines[i].match(/^(\s*(?:- )?)(?:run|script): ?(.*)$/);
    if (!start) continue;
    const indent = start[1].length;
    const firstLine = i + 1;
    const body = /^[|>]/.test(start[2]) ? [] : [start[2]];
    while (i + 1 < lines.length && (lines[i + 1].trim() === "" || lines[i + 1].search(/\S/) > indent)) {
      i += 1;
      body.push(lines[i]);
    }
    const margin = Math.min(...body.filter((line) => line.trim()).map((line) => line.search(/\S/)));
    blocks.push({ step, firstLine, text: body.map((line) => line.slice(margin)).join("\n") });
  }
  return blocks;
}

test("workflow scripts never contain expressions, which would run issue text as code", () => {
  let checked = 0;
  for (const name of workflows) {
    for (const block of scriptBlocks(fs.readFileSync(new URL(name, workflowDir), "utf8"))) {
      checked += 1;
      assert.ok(
        !block.text.includes("${{"),
        `${name}:${block.firstLine} (${block.step}): pass the value through env: instead of \${{ }}`
      );
    }
  }
  assert.ok(checked > 0, "no script blocks found");
});

// Run the real "Resolve scan inputs" script for an issue, and parse its outputs.
function resolveIssue(body) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "scan-inputs-"));
  try {
    const source = fs.readFileSync(new URL("scan.yml", workflowDir), "utf8");
    const script = scriptBlocks(source).find((block) => block.step === "Resolve scan inputs").text;
    const output = path.join(cwd, "output.txt");
    const result = spawnSync("bash", ["-e", "-c", script], {
      cwd,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        GITHUB_OUTPUT: output,
        EVENT_NAME: "issues",
        EVENT_ISSUE_NUMBER: "7",
        ISSUE_TITLE: "SCAN: https://example.com/",
        ISSUE_BODY: body,
      },
    });
    assert.equal(result.status, 0, result.stderr);
    const lines = fs.readFileSync(output, "utf8").trim().split("\n");
    return Object.fromEntries(lines.map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

test("issue options are reduced to safe values", () => {
  const outputs = resolveIssue("crawl: $(echo injected)\nmax_pages: 5 --save src/archive.js");
  assert.equal(outputs.crawl, "false");
  assert.equal(outputs.max_pages, "5");
  assert.equal(outputs.issue_number, "7");
});

test("ordinary issue options and defaults still work", () => {
  const set = resolveIssue("system: uswds\r\ncrawl: true\r\nmax_pages: 20\r\n");
  assert.deepEqual([set.system, set.crawl, set.max_pages], ["uswds", "true", "20"]);
  const defaults = resolveIssue("Please scan this site.");
  assert.deepEqual([defaults.system, defaults.crawl, defaults.max_pages], ["auto", "true", "100"]);
  assert.equal(defaults.url, "https://example.com/");
  assert.equal(resolveIssue("crawl: false\nmax_pages: lots").max_pages, "100");
});
