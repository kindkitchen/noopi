// noopi's extension: a `nushell` tool in the place of Pi's `bash` tool, and `!`
// and `!!` commands run in Nushell. The tool is Pi's own shell tool (streaming,
// truncation, temp files, timeouts, process cleanup, PI_* variables, codemode
// output) started through nushell/run instead of bash. cli.mjs passes in the
// running Pi's module, so this file needs no Pi import at run time, and
// `node --test` loads it as is. See README.md.

import type {
	createBashToolDefinition,
	createLocalBashOperations,
	ExtensionFactory,
	Theme,
} from "@earendil-works/pi-coding-agent";

/** What the extension uses from the running Pi. */
export interface Pi {
	createBashToolDefinition: typeof createBashToolDefinition;
	createLocalBashOperations: typeof createLocalBashOperations;
	DEFAULT_MAX_BYTES: number;
	DEFAULT_MAX_LINES: number;
}

export const TOOL = "nushell";

/** Shown before a command in the transcript, where Pi shows `$` for bash and `PS>` for PowerShell. */
const PROMPT = "nu>";

/** Pi's rule for bash, which it gives only while none of these tools is active. */
const FILE_TOOLS = ["grep", "find", "ls"];
const FILE_RULE = "Use nushell for file operations like ls, glob, rg and fd";

/** How nushell/config.nu writes a resulting value, for the tool description. */
const FORMAT =
	"A resulting Nushell value prints as plain text: lists one item per line, tables as a header and rows of cells joined by ` | `, records as `key: value` lines, nested values and ambiguous strings as JSON, sizes rounded and dates relative. Past 100 items or 16KB, only the first 40 and last 10 show, around a line counting the rest; large nested values show as `[table 3 rows]` and the like, binary as its size and first bytes. `to json` writes any value in full and exact.";

const GUIDELINES = [
	"nushell runs Nushell, not bash: chain commands with `;` (not `&&`), read environment variables as `$env.NAME`, and prefix an external program that a Nushell command shadows with `^` (`^find`, `^sort`).",
	// Nushell takes `echo text > file` for a list of three words: no file, no error.
	"Write files with `save` or `o>`, `e>`, `o+e>`: a bare `>` is not redirection, and there are no heredocs (use a multi-line string).",
	"A failing external command stops the script; `| complete` returns its stdout, stderr and exit_code instead.",
	"Shape data in the pipeline (`where`, `select`, `get`, `sort-by`, `skip`, `first`, `length`) so the output holds only what you need.",
	// Values of earlier statements are dropped, and print lays tables out 80 columns wide, cutting columns.
	"Only the last value is shown (external programs print as they run): gather several results in one record, like `{branch: (git branch --show-current), files: (ls | get name)}`, rather than printing tables.",
	// Pi's guideline for its shell tools.
	"You can inspect PI_* environment variables for current model and session details.",
];

/**
 * The active tools with nushell in the place of bash. Undefined, for no change, when bash is not
 * active or nushell already is: a selection that names nushell as well as bash keeps both.
 */
export function withNushell(active: readonly string[]): string[] | undefined {
	if (!active.includes("bash") || active.includes(TOOL)) return undefined;
	return active.map((name) => (name === "bash" ? TOOL : name));
}

/** Whether the prompt rules get FILE_RULE, as Pi decides for bash. Hidden tools are not declared. */
export function needsFileRule(active: readonly string[], hidden: readonly string[]): boolean {
	const declared = active.filter((name) => !hidden.includes(name));
	return declared.includes(TOOL) && !FILE_TOOLS.some((name) => declared.includes(name));
}

/** The tool call line: Pi's shell call line with Nushell's prompt. */
export function callLine(
	args: { command?: unknown; timeout?: unknown } | undefined,
	theme: Pick<Theme, "fg" | "bold">,
): string {
	const command = args?.command;
	const shown =
		typeof command === "string" && command
			? command
			: command == null || command === ""
				? theme.fg("toolOutput", "...")
				: theme.fg("error", "[invalid arg]");
	const timeout = args?.timeout ? theme.fg("muted", ` (timeout ${args.timeout}s)`) : "";
	return theme.fg("toolTitle", theme.bold(`${PROMPT} ${shown}`)) + timeout;
}

/** `shell` is run as `<shell> -c <command>` for both the tool and `!` commands: nushell/run. */
export function noopi(pi: Pi, { shell }: { shell: string }): ExtensionFactory {
	return (api) => {
		const operations = pi.createLocalBashOperations({ shellPath: shell });
		const base = pi.createBashToolDefinition(process.cwd(), { operations });
		const baseRenderCall = base.renderCall;
		api.registerTool({
			...base,
			name: TOOL,
			label: TOOL,
			description: `Execute a Nushell command in the current working directory. Returns stdout and stderr. ${FORMAT} Output is truncated to last ${pi.DEFAULT_MAX_LINES} lines or ${pi.DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first). If truncated, full output is saved to a temp file. Optionally provide a timeout in seconds.`,
			promptSnippet: "Execute Nushell commands (ls, open, where, rg, git, etc.)",
			promptGuidelines: GUIDELINES,
			// Activated where bash would be, below, or by naming it in --tools or defaultTools.
			defaultActive: false,
			// Pi's renderer, which also times the call, with the line text replaced.
			renderCall: baseRenderCall
				? (args, theme, context) => {
						const component = baseRenderCall(args, theme, context);
						if ("setText" in component && typeof component.setText === "function") {
							component.setText(callLine(args, theme));
						}
						return component;
					}
				: undefined,
		});

		// A new, resumed, forked or reloaded session, or a /tree jump, can bring bash back. A --tools
		// list without nushell, or --exclude-tools nushell, leaves it unregistered; bash stays then.
		const replaceBash = () => {
			if (!api.getAllTools().some((tool) => tool.name === TOOL)) return;
			const tools = withNushell(api.getActiveTools());
			if (tools) api.setActiveTools(tools);
		};
		api.on("session_start", replaceBash);
		api.on("session_tree", replaceBash);

		api.on("before_agent_start", (event) => {
			const { hiddenTools, promptGuidelines } = event.systemPromptOptions;
			if (needsFileRule(api.getActiveTools(), hiddenTools)) promptGuidelines.unshift(FILE_RULE);
		});

		// Pi puts the shellCommandPrefix setting, which is bash code, in front of the command it
		// passes here. Run the command as typed instead.
		api.on("user_bash", (event) => ({
			operations: { exec: (_command, cwd, options) => operations.exec(event.command, cwd, options) },
		}));
	};
}
