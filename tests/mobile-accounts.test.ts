import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
const require = createRequire(import.meta.url);
const { createChatGPT, SCOPES } = require("../electron/chatgpt.cjs");
const { createMobileAccounts } = require("../electron/mobile-accounts.cjs");
const { createMobileCompanion } = require("../electron/mobile-companion.cjs");
const { privateKey, publicKey } = await generateKeyPair("RS256");
const jwk = { ...await exportJWK(publicKey), kid: "scratch", alg: "RS256", use: "sig" };

function fixture() {
	let saved: any = null, nonce = "", opened = 0, statusOfNative: any[] = [];
	const calls: unknown[][] = [];
	const chatgpt = createChatGPT({
		store: { async read() { return structuredClone(saved); }, async write(next: any) { saved = structuredClone(next); } },
		openExternal: async () => { opened++; },
		fetch: async (target: string, init: RequestInit = {}) => {
			if (target.endsWith("jwks.json")) return Response.json({ keys: [jwk] });
			const client = (init.body as URLSearchParams).get("client_id")!;
			const id_token = await new SignJWT({ nonce, email: "learner@example.invalid" }).setProtectedHeader({ alg: "RS256", kid: "scratch" })
				.setIssuer("https://auth.openai.com").setSubject("learner").setAudience(client).setIssuedAt().setExpirationTime("1h").sign(privateKey);
			return Response.json({ access_token: "scratch-access", refresh_token: "scratch-refresh", id_token, token_type: "Bearer", expires_in: 3600, scope: SCOPES.join(" ") });
		},
	});
	const subscriptions = {
		status: async () => statusOfNative,
		signInTarget: (...args: unknown[]) => { calls.push(["target", ...args]); return "https://accounts.x.ai/device?user_code=ABCD"; },
		login: async (provider: string) => { calls.push(["login", provider]); },
		respond: async (...args: unknown[]) => { calls.push(["respond", ...args]); },
		cancel: (provider: string) => { calls.push(["cancel", provider]); },
	};
	const accounts = createMobileAccounts({ chatgpt, subscriptions });
	return { accounts, chatgpt, calls, get saved() { return saved; }, get opened() { return opened; },
		native(value: any[]) { statusOfNative = value; },
		redirect(url: string, changes: Record<string, string> = {}) {
			const params = new URL(url).searchParams; nonce = params.get("nonce")!;
			const address = new URL(params.get("redirect_uri")!);
			address.search = new URLSearchParams({ state: params.get("state")!, code: "scratch-code", client_id: "oaiapp_scratch", ...changes }).toString();
			return address.toString();
		} };
}

test("a phone finishes ChatGPT sign-in by pasting the unreachable loopback address", async () => {
	const f = fixture();
	try {
		const started = await f.accounts.control({ provider: "chatgpt", op: "login" });
		assert.equal(started.chatgpt.pending, true);
		assert.equal(f.opened, 0, "the PC browser stays closed");
		const address = f.redirect(started.chatgpt.url);
		for (const wrong of ["not an address", "https://evil.test/auth/callback?code=x", address.replace("/auth/callback", "/other"), f.redirect(started.chatgpt.url, { state: "forged" })]) {
			await assert.rejects(f.accounts.control({ provider: "chatgpt", op: "finish", address: wrong }), /does not match this sign-in/);
		}
		assert.equal((await f.accounts.status()).chatgpt.pending, true, "a wrong paste does not end the attempt");
		const done = await f.accounts.control({ provider: "chatgpt", op: "finish", address });
		assert.deepEqual([done.chatgpt.pending, done.chatgpt.url, done.chatgpt.accounts[0].connected], [false, undefined, true]);
		assert.equal(f.saved.registrations[0].tokens.refreshToken, "scratch-refresh");
		assert.doesNotMatch(JSON.stringify(done), /scratch-(access|refresh)|idToken/);
		await assert.rejects(f.accounts.control({ provider: "chatgpt", op: "finish", address }), /cancelled/);
	} finally { f.chatgpt.close(); }
});

test("cancelling clears the phone sign-in address and signing in again omits the identity token", async () => {
	const f = fixture();
	try {
		const first = await f.accounts.control({ provider: "chatgpt", op: "login" });
		const cancelled = await f.accounts.control({ provider: "chatgpt", op: "cancel" });
		assert.deepEqual([cancelled.chatgpt.pending, cancelled.chatgpt.url], [false, undefined]);
		const second = await f.accounts.control({ provider: "chatgpt", op: "login" });
		assert.notEqual(second.chatgpt.url, first.chatgpt.url);
		const { chatgpt } = await f.accounts.control({ provider: "chatgpt", op: "finish", address: f.redirect(second.chatgpt.url) });
		const again = await f.accounts.control({ provider: "chatgpt", op: "login", id: chatgpt.accounts[0].id });
		assert.equal(new URL(again.chatgpt.url).searchParams.has("id_token_hint"), false);
		assert.equal(new URL(again.chatgpt.url).searchParams.get("login_hint"), "learner@example.invalid");
	} finally { f.chatgpt.close(); }
});

test("device-code accounts expose only the sign-in steps", async () => {
	const f = fixture();
	try {
		f.native([{ providerId: "xai", available: true, connected: false, pending: true, connectionId: "private", interaction: { attemptId: "a1", userCode: "ABCD", progress: "Complete sign-in in your browser.", browser: { id: "b1", url: "https://accounts.x.ai/device" } } }]);
		const { native } = await f.accounts.control({ provider: "xai", op: "login" });
		assert.deepEqual(native[0], { providerId: "xai", label: "Grok", available: true, connected: false, pending: true, error: null,
			attemptId: "a1", progress: "Complete sign-in in your browser.", userCode: "ABCD", prompt: undefined, url: "https://accounts.x.ai/device?user_code=ABCD" });
		await f.accounts.control({ provider: "xai", op: "respond", attemptId: "a1", promptId: "p1", value: "" });
		assert.deepEqual(f.calls.filter(([name]) => name !== "target"), [["login", "xai"], ["respond", "xai", "a1", "p1", ""]]);
		for (const command of [null, {}, { provider: "xai", op: "disconnect" }, { provider: "chatgpt", op: "logout", id: "x" }, { provider: "constructor", op: "login" }, { provider: "xai", op: "respond", attemptId: 1 }]) {
			await assert.rejects(f.accounts.control(command), /Unsupported account action/);
		}
	} finally { f.chatgpt.close(); }
});

test("account control needs a paired phone and the companion's own origin", async () => {
	const publicOrigin = "https://phone.tail.test", commands: unknown[] = [];
	const companion = await createMobileCompanion({ target: "http://127.0.0.1:9", secret: "a".repeat(64), publicOrigin,
		accounts: { status: async () => ({ ok: true }), control: async (command: any) => { commands.push(command); if (command.op === "leak") throw new Error("secret detail"); return { ok: true }; } } });
	const port = await companion.listen();
	const send = (method: string, authorization: string, body = "", origin = publicOrigin, path = "/mobile/accounts") => new Promise<{ status: number; body: string }>((resolve, reject) => {
		const req = http.request({ hostname: "127.0.0.1", port, path, method, agent: false, headers: { host: "phone.tail.test", authorization, origin, accept: "application/json" } }, (res) => {
			let data = ""; res.on("data", (chunk) => data += chunk); res.on("end", () => resolve({ status: res.statusCode!, body: data }));
		});
		req.on("error", reject); req.end(body);
	});
	try {
		assert.notEqual((await send("GET", "")).body, '{"ok":true}');
		await send("POST", "", '{"op":"login"}');
		assert.equal(commands.length, 0);
		const token = "Bearer " + JSON.parse((await send("POST", "", new URLSearchParams({ code: companion.issuePairing().code }).toString(), publicOrigin, "/pair")).body).token;
		assert.equal((await send("GET", token)).body, '{"ok":true}');
		assert.equal((await send("POST", token, '{"op":"login"}', "https://evil.test")).status, 403);
		assert.equal((await send("POST", token, "nope")).status, 400);
		assert.equal((await send("POST", token, "x".repeat(20_000))).status, 413);
		assert.equal(commands.length, 0);
		assert.equal((await send("POST", token, '{"op":"login"}')).status, 200);
		assert.doesNotMatch((await send("POST", token, '{"op":"leak"}')).body, /secret detail/);
	} finally { await companion.close(); }
});

test("a month-long pairing does not end requests at once, and phone use is recorded", async () => {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), "lh-pair-")), publicOrigin = "https://phone.tail.test";
	const companion = await createMobileCompanion({ target: "http://127.0.0.1:9", secret: "a".repeat(64), publicOrigin, stateFile: path.join(folder, "phone-sessions.json"),
		accounts: { status: async () => { await new Promise((resolve) => setTimeout(resolve, 100)); return { ok: true }; } } });
	const port = await companion.listen();
	const send = (pathname: string, body?: string, token?: string) => new Promise<any>((resolve, reject) => {
		const req = http.request({ hostname: "127.0.0.1", port, path: pathname, method: body ? "POST" : "GET", agent: false,
			headers: { host: "phone.tail.test", origin: publicOrigin, accept: "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } }, (res) => {
			let data = ""; res.on("data", (chunk) => data += chunk); res.on("end", () => resolve(JSON.parse(data)));
		});
		req.on("error", reject); req.end(body);
	});
	try {
		const { token, expiresAt } = await send("/pair", new URLSearchParams({ code: companion.issuePairing().code }).toString());
		assert.ok(expiresAt - Date.now() > 29 * 24 * 60 * 60 * 1000);
		assert.equal(fs.existsSync(path.join(folder, "phone-active")), false);
		assert.deepEqual(await send("/mobile/accounts", undefined, token), { ok: true });
		assert.equal(fs.existsSync(path.join(folder, "phone-active")), false, "a status poll is not learning");
		await send("/api/chats/chat_1", undefined, token);
		await new Promise((resolve) => setTimeout(resolve, 50));
		assert.equal(fs.existsSync(path.join(folder, "phone-active")), true);
	} finally { await companion.close(); fs.rmSync(folder, { recursive: true, force: true }); }
});
