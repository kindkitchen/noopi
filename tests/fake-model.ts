// Test-only Pi extension: provider `fake`, model `scripted`, served by the fake
// OpenAI-compatible server that noopi.test.ts starts at $NOOPI_TEST_MODEL_URL.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
	pi.registerProvider("fake", {
		name: "Fake",
		baseUrl: process.env.NOOPI_TEST_MODEL_URL ?? "http://127.0.0.1:9/v1",
		apiKey: "fake",
		api: "openai-completions",
		models: [
			{
				type: "chat",
				id: "scripted",
				name: "Scripted",
				reasoning: false,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 128000,
				maxTokens: 4096,
			},
		],
	});
}
