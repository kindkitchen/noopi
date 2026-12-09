// noopi's entry: the CLI of the Pi that `pi` runs, with noopi's extension (extension.ts)
// added through Pi's own `main(args, { extensionFactories })`. The launcher (noopi.nu) finds
// that Pi, and starts this with Node and the Pi package's directory as the first argument.
// The other arguments go to Pi unchanged, so subcommands such as `noopi update` and
// `noopi config` are Pi's. Only sessions are kept apart, in <agent dir>/noopi/sessions.
// See README.md.

import { existsSync, readFileSync } from "node:fs";
import { enableCompileCache } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

enableCompileCache();
// Pi's CLI silences warnings too; doing it first also covers loading Pi and extension.ts.
process.emitWarning = () => {};

const here = path.dirname(fileURLToPath(import.meta.url));

// Taken out of process.argv, which then reads as Pi's own.
const [packageDir] = process.argv.splice(2, 1);
if (!packageDir || !existsSync(path.join(packageDir, "package.json"))) {
	process.stderr.write(`noopi: Pi's package is missing: ${packageDir}\n`);
	process.exit(1);
}

// The bundle is the code the `pi` command runs; a release without one still has the package's main entry.
const bundle = path.join(packageDir, "dist/bundle/index.js");
const pi = await import(pathToFileURL(existsSync(bundle) ? bundle : path.join(packageDir, "dist/index.js")).href);
const { noopi } = await import("./extension.ts");

// A session records its tools and Pi restores them on resume, so `pi -c` would continue a noopi
// session without any shell tool. Keep noopi's sessions apart from Pi's. --session-dir, or this
// variable set before, still choose; Pi lets the variable override the sessionDir setting.
process.env.PI_CODING_AGENT_SESSION_DIR ||= path.join(pi.getAgentDir(), "noopi", "sessions");

// The rest of Pi's CLI setup. It also configures HTTP before `main`; `main` does that itself
// before anything but the credential-printing auth commands.
const { piConfig } = JSON.parse(readFileSync(path.join(packageDir, "package.json"), "utf8"));
process.title = piConfig?.name || "pi";
process.env.PI_CODING_AGENT = "true";
process.env.AI_AGENT = "pi";

pi.main(process.argv.slice(2), {
	extensionFactories: [{ name: "noopi", factory: noopi(pi, { shell: path.join(here, "nushell/run") }) }],
});
