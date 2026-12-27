// A prompt of an ACP client's as pi takes it: its text with the files and selections you mentioned, and its images.
import { isAbsolute, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { ContentBlock } from "@agentclientprotocol/sdk";
import type { ImageContent } from "@earendil-works/pi-ai";
import { fenced } from "./tool-calls.ts";

/** A link as the agent reads it: a file by its path, relative to its folder when it is in it, with the lines named. */
export function mention(uri: string, name: string, cwd: string): string {
	let url: URL;
	try {
		url = new URL(uri);
	} catch {
		return uri;
	}
	if (url.protocol !== "file:") return `[${name}](${uri})`;
	const lines = /^#L(\d+)(?:[:-]L?(\d+))?/.exec(url.hash);
	url.hash = "";
	url.search = "";
	const path = fileURLToPath(url);
	const within = relative(cwd, path);
	const shown = within && !within.startsWith("..") && !isAbsolute(within) ? within : path;
	return `${shown}${lines ? `:${lines[1]}${lines[2] && lines[2] !== lines[1] ? `-${lines[2]}` : ""}` : ""}`;
}

export function piPrompt(blocks: readonly ContentBlock[], cwd: string): { message: string; images: ImageContent[] } {
	let message = "";
	const attached: string[] = [];
	const images: ImageContent[] = [];
	for (const block of blocks) {
		switch (block.type) {
			case "text":
				message += block.text;
				break;
			case "image":
				images.push({ type: "image", data: block.data, mimeType: block.mimeType });
				break;
			case "resource_link":
				message += mention(block.uri, block.title || block.name, cwd);
				break;
			case "resource": {
				const { resource } = block;
				const where = mention(resource.uri, resource.uri, cwd);
				message += where;
				if ("text" in resource) attached.push(`${where}:\n${fenced(resource.text)}`);
				break;
			}
		}
	}
	return { message: [message.trim(), ...attached].filter(Boolean).join("\n\n"), images };
}
