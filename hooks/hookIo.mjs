// Shared stdin payload reader and safe identifier helper for hook scripts.
import { text } from "node:stream/consumers";

const LEADING_BOM = /^\uFEFF/;
const INVALID_ID_CHARS = /[^\w.-]/g;

/** Read and JSON-parse hook stdin, returning `{}` on empty input. */
export const readHookInput = async () => {
	const raw = (await text(process.stdin)).replace(LEADING_BOM, "").trim();
	if (!raw) return {};

	try {
		return JSON.parse(raw);
	} catch (err) {
		throw new Error(`parse hook stdin JSON: ${err.message}`, { cause: err });
	}
};

/** Sanitize a session/conversation identifier for safe use as a filename. */
export const safeId = (id) => String(id || "default").replace(INVALID_ID_CHARS, "_");
