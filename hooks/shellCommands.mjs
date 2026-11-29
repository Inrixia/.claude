// Generic shell command tokenizer and invocation extractor shared by guard hooks.

export const HEREDOC = /<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n\s*\2\s*(?=\n|$)/g;

const SHELL_TOKEN =
	/\\\n|\d*[<>]&-?\d*|&>>?|(\|\||&&|[;&|\n()`])|((?:'[^']*'|"(?:\\.|[^"\\])*"|\\[\s\S]|[^\s;&|\n()`'"\\<>]|[<>](?!&))+)/g;
const WORD_SEGMENT = /'([^']*)'|"((?:\\.|[^"\\])*)"|\\([\s\S])|([^'"\\]+)/g;
const DOUBLE_QUOTE_ESCAPE = /\\([\s\S])/g;

const ENV_ASSIGN = /^[A-Za-z_]\w*=/;
const ENV_BIN = /(^|[\\/])env(\.exe)?$/i;
const SHELL_BIN = /(^|[\\/])(ba|z|da)?sh(\.exe)?$/i;
const SHELL_C_FLAG = /^-[a-zA-Z]*c$/;

const unquote = (raw) =>
	raw.replace(WORD_SEGMENT, (_, single, double, escaped, plain) => {
		if (single !== undefined) return single;
		if (double !== undefined) return double.replace(DOUBLE_QUOTE_ESCAPE, "$1");
		if (escaped !== undefined) return escaped === "\n" ? "" : escaped;
		return plain;
	});

/** Split a shell command into simple-command word lists, honoring quotes, escapes, heredocs and fd redirections. */
export const commands = (cmd, { pipelineHeads = false } = {}) => {
	const parsed = [];
	let words = [];
	let inPipeTail = false;
	const source = cmd.replace(HEREDOC, "<<$2$3");

	const flush = () => {
		if (words.length && (!pipelineHeads || !inPipeTail)) parsed.push(words);
		words = [];
	};

	for (const match of source.matchAll(SHELL_TOKEN)) {
		const [, separator, word] = match;
		if (separator) {
			flush();
			inPipeTail = separator === "|";
		} else if (word !== undefined) {
			words.push(unquote(word));
		}
	}

	flush();
	return parsed;
};

/** Extract `{ env, args }` for every invocation of `bin` in `cmd`, recursing into `sh|bash|zsh|dash -c`. */
export const invocations = (cmd, bin, options) => {
	const results = [];

	for (const words of commands(cmd, options)) {
		const env = [];
		let index = 0;

		while (index < words.length) {
			if (ENV_ASSIGN.test(words[index])) {
				env.push(words[index++]);
			} else if (ENV_BIN.test(words[index])) {
				index++;
				while (index < words.length && words[index].startsWith("-")) {
					const flag = words[index++];
					if (flag === "--") break;
					env.push(flag);
					if ((flag === "-u" || flag === "--unset") && index < words.length) env.push(words[index++]);
				}
			} else {
				break;
			}
		}

		const commandWord = words[index];
		if (!commandWord) continue;

		if (SHELL_BIN.test(commandWord) && SHELL_C_FLAG.test(words[index + 1] ?? "") && words[index + 2]) {
			for (const inner of invocations(words[index + 2], bin, options)) {
				results.push({ env: [...env, ...inner.env], args: inner.args });
			}
		} else if (bin.test(commandWord)) {
			results.push({ env, args: words.slice(index + 1) });
		}
	}

	return results;
};
