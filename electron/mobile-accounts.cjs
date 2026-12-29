"use strict";
const { publicError: chatGPTError } = require("./chatgpt.cjs");
const { publicError: subscriptionError, LABELS } = require("./subscriptions.cjs");

const NATIVE = Object.keys(LABELS);
const refuse = (message) => Object.assign(new Error(message), { mobile: true });

/** Sign-in for a paired phone. Tokens stay in the main process: the phone only ever
 *  receives the provider's sign-in address, a device code and connection status. */
function createMobileAccounts({ chatgpt, subscriptions }) {
	let authorizeUrl = null;

	async function status() {
		const [chat, native] = await Promise.all([chatgpt.status(), subscriptions.status()]);
		if (!chat.pending) authorizeUrl = null;
		return {
			chatgpt: {
				available: chat.available, pending: chat.pending, error: chat.error ?? null,
				accounts: chat.accounts.map(({ id, email, connected, canSignInAgain }) => ({ id, email, connected, canSignInAgain })),
				...(authorizeUrl ? { url: authorizeUrl } : {}),
			},
			native: native.map((entry) => {
				const attempt = entry.interaction;
				const url = attempt?.browser && subscriptions.signInTarget(entry.providerId, attempt.attemptId, attempt.browser.id);
				return {
					providerId: entry.providerId, label: LABELS[entry.providerId], available: entry.available,
					connected: entry.connected, pending: entry.pending, error: entry.error ?? null,
					...(attempt ? { attemptId: attempt.attemptId, progress: attempt.progress, userCode: attempt.userCode, prompt: attempt.prompt, ...(url ? { url } : {}) } : {}),
				};
			}),
		};
	}

	async function control(command) {
		const { op, provider } = command ?? {};
		if (provider === "chatgpt") {
			try {
				if (op === "login" && (command.id === undefined || typeof command.id === "string")) {
					const result = await chatgpt.login(command.id, { remote: (url) => { authorizeUrl = url; } });
					if (!result.pending) throw refuse(result.error ?? "ChatGPT sign-in could not start. Try again.");
				} else if (op === "finish" && typeof command.address === "string") {
					await chatgpt.completeLogin(command.address);
				} else if (op === "cancel") chatgpt.cancelLogin();
				else throw refuse("Unsupported account action.");
			} catch (error) { throw error.mobile ? error : refuse(chatGPTError(error)); }
			return status();
		}
		if (!NATIVE.includes(provider)) throw refuse("Unsupported account action.");
		try {
			if (op === "login") {
				// Resolves only once the provider confirms; the phone follows progress through status().
				subscriptions.login(provider).catch(() => {});
				await new Promise((resolve) => setTimeout(resolve, 50));
			} else if (op === "respond" && [command.attemptId, command.promptId, command.value].every((value) => typeof value === "string")) {
				await subscriptions.respond(provider, command.attemptId, command.promptId, command.value);
			} else if (op === "cancel") subscriptions.cancel(provider);
			else throw refuse("Unsupported account action.");
		} catch (error) { throw error.mobile ? error : refuse(subscriptionError(error)); }
		return status();
	}
	return { status, control };
}
module.exports = { createMobileAccounts };
