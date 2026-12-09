// cargo build; node --test tests/noopi.test.ts
// Needs Node with TypeScript type stripping (22.18+), nu and Pi (`pi`) on PATH, and the
// binary built from this checkout (target/debug/noopi, or $NOOPI_BIN). The end-to-end tests
// run it against a fake local model (fake-model.ts) in temporary agent and working
// directories, offline: they never read or change ~/.pi/agent settings, sessions or
// credentials, never install anything, and never call a real model.

import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { callLine, needsFileRule, TOOL, withNushell } from "../runtime/extension.ts";

const root = path.resolve(import.meta.dirname, "..");
const binary = process.env.NOOPI_BIN ?? path.join(root, "target/debug/noopi");
const fakeModel = path.join(import.meta.dirname, "fake-model.ts");
const version = /^version = "(.+)"$/m.exec(fs.readFileSync(path.join(root, "Cargo.toml"), "utf8"))?.[1];
const nushell = /^const NUSHELL: &str = "(.+)";$/m.exec(fs.readFileSync(path.join(root, "src/main.rs"), "utf8"))?.[1];

/** The first `name` program on PATH. */
function onPath(name: string): string {
	const found = (process.env.PATH ?? "")
		.split(path.delimiter)
		.filter(Boolean)
		.map((dir) => path.join(dir, name))
		.find((file) => {
			try {
				fs.accessSync(file, fs.constants.X_OK);
				return fs.statSync(file).isFile();
			} catch {
				return false;
			}
		});
	assert.ok(found, `${name} is not on PATH`);
	return found;
}

/** The Pi that the first `pi` on PATH runs: its package directory, and its managed installation. */
function firstPi(): { package: string; install?: string } {
	const file = fs.realpathSync(onPath("pi"));
	const install = path.resolve(file, "../../install");
	const versionFile = path.join(install, "current-version");
	if (!fs.existsSync(versionFile)) return { package: path.resolve(file, "../../..") };
	const release = fs.readFileSync(versionFile, "utf8").split("\n")[0];
	return { package: path.join(install, "releases", release, "node_modules/@earendil-works/pi-coding-agent"), install };
}

test("nushell takes the place of bash, and only of bash", () => {
	assert.deepEqual(withNushell(["read", "bash", "edit", "write"]), ["read", TOOL, "edit", "write"]);
	assert.deepEqual(withNushell(["bash", "codemode"]), [TOOL, "codemode"]);
	assert.equal(withNushell(["read", "bash", TOOL]), undefined);
	assert.equal(withNushell(["read", "grep"]), undefined);
	assert.equal(withNushell([]), undefined);
});

test("the file rule follows Pi's rule for bash", () => {
	assert.equal(needsFileRule(["read", TOOL, "edit"], []), true);
	assert.equal(needsFileRule(["read", TOOL, "grep"], []), false);
	assert.equal(needsFileRule([TOOL, "ls"], []), false);
	assert.equal(needsFileRule([TOOL, "codemode"], [TOOL]), false);
	assert.equal(needsFileRule(["read"], []), false);
});

test("the call line shows Nushell's prompt", () => {
	const theme = { fg: (color: string, text: string) => `<${color}>${text}</>`, bold: (text: string) => `*${text}*` };
	assert.equal(callLine({ command: "ls | length" }, theme), "<toolTitle>*nu> ls | length*</>");
	assert.equal(callLine({ command: "sleep 9sec", timeout: 5 }, theme), "<toolTitle>*nu> sleep 9sec*</><muted> (timeout 5s)</>");
	assert.equal(callLine({}, theme), "<toolTitle>*nu> <toolOutput>...</>*</>");
	assert.equal(callLine({ command: "" }, theme), "<toolTitle>*nu> <toolOutput>...</>*</>");
	assert.equal(callLine({ command: 7 }, theme), "<toolTitle>*nu> <error>[invalid arg]</>*</>");
});

// --- End to end -------------------------------------------------------------------------------

interface ChatRequest {
	messages: Array<{ role: string; content: unknown }>;
	tools?: Array<{ function: { name: string; description: string } }>;
}

/** Requests the fake model received, in order. */
const requests: ChatRequest[] = [];
let server: http.Server;
let modelUrl = "";
let scratch = "";

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (Array.isArray(content)) return content.map((part) => (part as { text?: string }).text ?? "").join("");
	return "";
}

/**
 * The scripted model: it runs the user's prompt as a nushell command, then ends with "done".
 * It never decides anything, so the tests see exactly what Pi declares and runs.
 */
function serveModel(req: http.IncomingMessage, res: http.ServerResponse): void {
	let body = "";
	req.on("data", (chunk) => (body += chunk));
	req.on("end", () => {
		const request = JSON.parse(body) as ChatRequest;
		requests.push(request);
		const last = request.messages.at(-1);
		const chunk = (delta: object, finish: string | null = null) =>
			`data: ${JSON.stringify({ id: "fake", object: "chat.completion.chunk", created: 0, model: "scripted", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
		res.writeHead(200, { "content-type": "text/event-stream" });
		if (last?.role === "user") {
			const call = { index: 0, id: `call_${requests.length}`, type: "function" };
			const fn = { name: TOOL, arguments: JSON.stringify({ command: textOf(last.content) }) };
			res.write(chunk({ role: "assistant", tool_calls: [{ ...call, function: fn }] }));
			res.write(chunk({}, "tool_calls"));
		} else {
			res.write(chunk({ role: "assistant", content: "done" }));
			res.write(chunk({}, "stop"));
		}
		res.end("data: [DONE]\n\n");
	});
}

before(async () => {
	scratch = fs.mkdtempSync(path.join(os.tmpdir(), "noopi-test-"));
	server = http.createServer(serveModel);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	modelUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

after(() => {
	server.close();
	fs.rmSync(scratch, { recursive: true, force: true });
});

interface Sandbox {
	agentDir: string;
	cwd: string;
	/** Variables that replace those of this process for the run. */
	env?: Record<string, string>;
}

/** A fresh agent directory with these settings, and a working directory with a space in its path. */
function sandbox(settings: object = {}): Sandbox {
	const dir = fs.mkdtempSync(path.join(scratch, "run-"));
	const agentDir = path.join(dir, "agent");
	const cwd = path.join(dir, "work dir");
	fs.mkdirSync(agentDir);
	fs.mkdirSync(cwd);
	fs.writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify(settings));
	return { agentDir, cwd };
}

interface Run {
	code: number | null;
	stdout: string;
	stderr: string;
}

function noopi(args: string[], box: Sandbox = sandbox(), input?: (child: ChildProcess) => void): Promise<Run> {
	const env = { ...process.env, ...box.env, PI_CODING_AGENT_DIR: box.agentDir, PI_OFFLINE: "1", NOOPI_TEST_MODEL_URL: modelUrl };
	delete env.PI_CODING_AGENT_SESSION_DIR;
	return new Promise((resolve, reject) => {
		const child = spawn(binary, args, { cwd: box.cwd, env, stdio: ["pipe", "pipe", "pipe"] });
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (data) => (stdout += data));
		child.stderr.on("data", (data) => (stderr += data));
		child.on("error", reject);
		child.on("close", (code) => resolve({ code, stdout, stderr }));
		if (input) input(child);
		else child.stdin.end();
	});
}

const modelArgs = ["-e", fakeModel, "--model", "fake/scripted"];

/** Run one prompt in JSON mode. The prompt is the nushell command the fake model runs. */
async function runCommand(command: string, args: string[] = ["--no-session"], box?: Sandbox) {
	const first = requests.length;
	const run = await noopi([...modelArgs, ...args, "--mode", "json", command], box);
	assert.equal(run.code, 0, run.stderr);
	const events = run.stdout
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line));
	const result = events.find((event) => event.type === "tool_execution_end");
	const request = requests[first];
	assert.ok(request, `the fake model got no request: ${run.stderr}`);
	return {
		result,
		text: textOf(result?.result.content),
		tools: (request.tools ?? []).map((tool) => tool.function.name),
		description: request.tools?.find((tool) => tool.function.name === TOOL)?.function.description ?? "",
		system: textOf(request.messages[0]?.content),
		messages: request.messages,
	};
}

test("the model gets nushell where bash was, with its rules and Pi's session variables", async () => {
	const run = await runCommand("[1 2 3] | math sum | $'($in) ($env.PI_PROVIDER)/($env.PI_MODEL)'");
	assert.deepEqual(run.tools, ["read", "edit", "write", TOOL]);
	assert.equal(run.result.toolName, TOOL);
	assert.equal(run.result.isError, false);
	assert.equal(run.text.trim(), "6 fake/scripted");
	assert.match(run.system, /- nushell: Execute Nushell commands/);
	assert.match(run.system, /- Use nushell for file operations like ls, glob, rg and fd\n/);
	assert.match(run.system, /- nushell runs Nushell, not bash/);
	assert.match(run.system, /- Shape data in the pipeline/);
	assert.doesNotMatch(run.system, /- bash:|Use bash/);
	assert.match(run.description, /^Execute a Nushell command .* prints as plain text: lists one item per line/);
});

test("values reach the model as plain text, with no columns dropped for want of a terminal", async () => {
	const run = await runCommand("[{wide: ('' | fill --character x --width 120), next: 1}]");
	assert.equal(run.text, `wide | next\n${"x".repeat(120)} | 1\n`);
});

test("a long value reaches the model abbreviated with its header, where Pi would keep only its end", async () => {
	const run = await runCommand("1..5000 | each {|i| {n: $i} }");
	const lines = run.text.trimEnd().split("\n");
	assert.equal(lines.length, 52);
	assert.deepEqual(lines.slice(0, 3), ["n", "1", "2"]);
	assert.equal(lines[41], "… 4950 rows omitted (41-4990 of 5000) …");
	assert.equal(lines.at(-1), "5000");
	assert.equal(run.result.result.details?.truncation, undefined);

	// Text is not abbreviated: Pi keeps its end, as for bash.
	const text = await runCommand("1..5000 | each {|i| $i } | str join (char nl)");
	assert.equal(text.result.result.details?.truncation?.truncated, true);
	assert.match(text.text, /^3001\n[^]*\n5000\n\n\[Showing lines 3001-5000 of 5000\./);
});

test("a failing external command is an error result with its exit code, as with bash", async () => {
	const run = await runCommand("print before; ^sh -c 'exit 3'");
	assert.equal(run.result.isError, true);
	assert.equal(run.text, "before\n\n\nCommand exited with code 3");
});

test("tool selections: bash means nushell unless the selection rules nushell out or names it", async () => {
	const tools = async (args: string[], settings: object = {}) =>
		(await runCommand("1", ["--no-session", ...args], sandbox(settings))).tools;
	assert.deepEqual(await tools([], { defaultTools: ["+grep"] }), ["read", "edit", "write", "grep", TOOL]);
	assert.deepEqual(await tools(["--tools", "read,nushell"]), ["read", TOOL]);
	assert.deepEqual(await tools(["--tools", "read,bash"]), ["read", "bash"]);
	assert.deepEqual(await tools(["--exclude-tools", TOOL]), ["read", "bash", "edit", "write"]);
	assert.deepEqual(await tools(["--tools", "+nushell"]), ["read", "bash", "edit", "write", TOOL]);
	assert.deepEqual(await tools(["--no-extensions"]), ["read", "edit", "write", TOOL]);

	const fileTools = await runCommand("1", ["--no-session", "--tools", "+grep"]);
	assert.doesNotMatch(fileTools.system, /Use nushell for file operations/);
});

test("sessions live in <agent dir>/noopi/sessions, and continue with nushell", async () => {
	const box = sandbox();
	await runCommand("'first'", [], box);
	const sessions = path.join(box.agentDir, "noopi/sessions");
	assert.equal(fs.readdirSync(sessions).filter((name) => name.endsWith(".jsonl")).length, 1);
	assert.equal(fs.existsSync(path.join(box.agentDir, "sessions")), false);

	const next = await runCommand("'second'", ["-c"], box);
	assert.deepEqual(next.tools, ["read", "edit", "write", TOOL]);
	assert.ok(next.messages.some((message) => textOf(message.content) === "'first'"), "the first prompt was not continued");
	assert.equal(fs.readdirSync(sessions).filter((name) => name.endsWith(".jsonl")).length, 1);
});

test("! commands run in Nushell, without the bash shellCommandPrefix", async () => {
	const box = sandbox({ shellCommandPrefix: "shopt -s expand_aliases" });
	const run = await noopi([...modelArgs, "--no-session", "--mode", "rpc"], box, (child) => {
		let buffer = "";
		child.stdout?.on("data", (data) => {
			buffer += data;
			if (buffer.includes('"command":"bash"')) child.stdin?.end();
		});
		child.stdin?.write(`${JSON.stringify({ id: "1", type: "bash", command: "[1 2 3] | math sum" })}\n`);
	});
	const response = run.stdout
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line))
		.find((record) => record.type === "response" && record.command === "bash");
	assert.ok(response, run.stdout + run.stderr);
	assert.equal(response.success, true, JSON.stringify(response));
	assert.equal(response.data.output.trim(), "6");
	assert.equal(response.data.exitCode, 0);
});

test("subcommands and flags are Pi's, of the Pi that `pi` runs", async () => {
	const box = sandbox();
	const version = await noopi(["--version"], box);
	assert.equal(version.code, 0, version.stderr);
	const pi = spawnSync(onPath("pi"), ["--version"], { env: { ...process.env, PI_CODING_AGENT_DIR: box.agentDir, PI_OFFLINE: "1" } });
	assert.equal(version.stdout, pi.stdout.toString());

	const update = await noopi(["update", "--help"]);
	assert.equal(update.code, 0, update.stderr);
	assert.match(update.stdout, /^Usage:\n {2}pi update /);
});

/**
 * A directory to put first on PATH, with a `node` that answers like a version manager's shim:
 * inside `project` it is the old Node that the project pins, elsewhere the Node running these tests.
 */
function nodeShim(project: string): string {
	const dir = fs.mkdtempSync(path.join(scratch, "shim-"));
	const script = `#!/bin/sh
case "$(pwd -P)/" in
"${project}/"*) ;;
*) exec "${process.execPath}" "$@" ;;
esac
case "$1" in
--version) echo v20.0.0 ;;
--print) printf '20.0.0\\n%s\\n' "$0" ;;
*) echo "the pinned Node was started" >&2; exit 97 ;;
esac
`;
	fs.writeFileSync(path.join(dir, "node"), script, { mode: 0o755 });
	return dir;
}

test("where the project's node is too old for Pi, noopi starts with a newer one and its commands keep the project's", async () => {
	const box = sandbox();
	box.env = { PATH: [nodeShim(fs.realpathSync(box.cwd)), process.env.PATH].join(path.delimiter) };
	const run = await runCommand("^node --version", ["--no-session"], box);
	assert.equal(run.result.isError, false);
	assert.equal(run.text.trim(), "v20.0.0");
});

test("with no node new enough for Pi, noopi says so instead of starting", async () => {
	const box = sandbox();
	// Every directory is inside the pinned "project", and PATH has this node, nu and pi only.
	const bin = nodeShim("");
	fs.symlinkSync(onPath("nu"), path.join(bin, "nu"));
	fs.symlinkSync(onPath("pi"), path.join(bin, "pi"));
	box.env = { PATH: bin };
	const run = await noopi(["--version"], box);
	assert.equal(run.code, 1, run.stdout + run.stderr);
	assert.equal(run.stdout, "");
	assert.match(run.stderr, /^noopi: Pi needs Node \d+\.\d+\.\d+ or newer, but `node` is v20\.0\.0 in this directory, and no other `node` on PATH is new enough\.\n$/);
});


test("the binary writes its runtime to <agent dir>/noopi/runtime/<version>, and runs it from there", async () => {
	const box = sandbox();
	const own = await noopi(["--noopi-version"], box);
	assert.equal(own.stdout, `noopi ${version}\n`);
	assert.equal(fs.existsSync(path.join(box.agentDir, "noopi")), false, "--noopi-version writes nothing");

	assert.equal((await runCommand("1", ["--no-session"], box)).text.trim(), "1");
	const runtime = path.join(box.agentDir, "noopi/runtime", version ?? "");
	assert.deepEqual(fs.readdirSync(runtime).sort(), ["cli.mjs", "extension.ts", "noopi.nu", "nushell"]);
	for (const file of ["noopi.nu", "cli.mjs", "extension.ts", "nushell/run", "nushell/config.nu"]) {
		assert.equal(fs.readFileSync(path.join(runtime, file), "utf8"), fs.readFileSync(path.join(root, "runtime", file), "utf8"), file);
	}
	fs.accessSync(path.join(runtime, "nushell/run"), fs.constants.X_OK);
});

test("noopi runs the Pi that `pi` runs, installed by Pi's installer or by npm", async () => {
	// As `pi` has it: PI_MANAGED_INSTALL_ROOT for a managed installation, unset for npm.
	const variable = "$env.PI_MANAGED_INSTALL_ROOT? | default unset";
	assert.equal((await runCommand(variable)).text.trim(), firstPi().install ?? "unset");

	// npm links <prefix>/bin/pi to <package>/dist/bundle/cli.js; the variable may be inherited.
	const prefix = fs.mkdtempSync(path.join(scratch, "npm-"));
	const scope = path.join(prefix, "lib/node_modules/@earendil-works");
	fs.mkdirSync(scope, { recursive: true });
	fs.symlinkSync(firstPi().package, path.join(scope, "pi-coding-agent"));
	fs.mkdirSync(path.join(prefix, "bin"));
	fs.symlinkSync("../lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js", path.join(prefix, "bin/pi"));
	const box = sandbox();
	box.env = { PATH: [path.join(prefix, "bin"), process.env.PATH].join(path.delimiter), PI_MANAGED_INSTALL_ROOT: "/inherited" };
	assert.equal((await runCommand(variable, ["--no-session"], box)).text.trim(), "unset");

	// With no Pi at all, noopi says so.
	const bare = sandbox();
	const bin = fs.mkdtempSync(path.join(scratch, "bin-"));
	fs.symlinkSync(onPath("nu"), path.join(bin, "nu"));
	bare.env = { PATH: bin, HOME: bare.cwd };
	const missing = await noopi(["--version"], bare);
	assert.equal(missing.code, 1);
	assert.match(missing.stderr, /^noopi: Pi is not installed: there is no `pi` on PATH, nor ~\/\.pi\/agent\/install\./);
});

/** A PATH without nu: node, pi, the system's directories, and `cargo` when it is given, a fake one. */
function pathWithoutNu(cargo?: string): string {
	const bin = fs.mkdtempSync(path.join(scratch, "bin-"));
	fs.symlinkSync(process.execPath, path.join(bin, "node"));
	fs.symlinkSync(onPath("pi"), path.join(bin, "pi"));
	if (cargo) fs.writeFileSync(path.join(bin, "cargo"), cargo, { mode: 0o755 });
	return [bin, "/usr/bin", "/bin"].join(path.delimiter);
}

test("without nu on PATH, noopi installs its own Nushell with Cargo, once, for itself alone", async () => {
	const box = sandbox();
	const log = path.join(box.cwd, "..", "cargo.log");
	// Records how noopi runs it, then installs the real nu where --root says, as a link.
	const cargo = `#!/bin/sh
printf '%s\\n' "$*" >> '${log}'
while [ "$#" -gt 0 ]; do
	if [ "$1" = --root ]; then root=$2; fi
	shift
done
mkdir -p "$root/bin" && ln -s '${onPath("nu")}' "$root/bin/nu"
`;
	box.env = { PATH: pathWithoutNu(cargo) };
	const own = path.join(box.agentDir, "noopi/nu", nushell ?? "", "bin");
	const first = await runCommand("{sum: ([1 2 3] | math sum), last: ($env.PATH | last)}", ["--no-session"], box);
	assert.equal(first.text.trim(), `sum: 6\nlast: ${own}`);
	const calls = fs.readFileSync(log, "utf8").trim().split("\n");
	assert.equal(calls.length, 1);
	assert.match(calls[0], new RegExp(`^binstall --no-confirm --no-track --version ${nushell} --root \\S+/noopi/nu/\\.${nushell}\\.\\d+ nu$`));

	const again = await runCommand("[1 2 3] | math sum", ["--no-session"], box);
	assert.equal(again.text.trim(), "6");
	assert.equal(fs.readFileSync(log, "utf8").trim().split("\n").length, 1, "installed once");
});

test("without nu or Cargo on PATH, noopi says what to install", async () => {
	const box = sandbox();
	box.env = { PATH: pathWithoutNu() };
	const run = await noopi(["--version"], box);
	assert.equal(run.code, 1);
	assert.equal(run.stdout, "");
	assert.match(run.stderr, /^noopi: Nushell \(`nu`\) is not on PATH, and neither is Cargo, which noopi installs it with\. Install Nushell/);
});
