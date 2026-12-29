"use client";

import { useCallback, useEffect, useState } from "react";
import { notifySettingsSaved } from "@/components/settings-signal";

interface Prompt { id: string; type: string; message: string; placeholder?: string; options?: { id: string; label: string }[] }
interface NativeAccount {
	providerId: string; label: string; available: boolean; connected: boolean; pending: boolean; error: string | null;
	attemptId?: string; progress?: string; userCode?: string; url?: string; prompt?: Prompt;
}
interface Accounts {
	chatgpt: { available: boolean; pending: boolean; error: string | null; url?: string; accounts: { id: string; email: string; connected: boolean; canSignInAgain: boolean }[] };
	native: NativeAccount[];
}
type Send = (command: Record<string, unknown>) => Promise<void>;

const BUTTON = "inline-flex min-h-11 items-center rounded-lg border border-border px-4 disabled:opacity-50";
const FIELD = "min-h-11 w-full rounded-lg border border-border bg-background px-3 text-base";

function SignInLink({ url, label }: { url: string; label: string }) {
	return <a href={url} target="_blank" rel="noopener noreferrer" className={`${BUTTON} my-3 underline underline-offset-4`}>{label}</a>;
}

function ChatGPTCard({ account, busy, send }: { account: Accounts["chatgpt"]; busy: boolean; send: Send }) {
	const [address, setAddress] = useState("");
	const connected = account.accounts.find((entry) => entry.connected);
	const expired = account.accounts.find((entry) => entry.canSignInAgain);
	const state = account.pending ? "Waiting for sign-in" : connected ? `Connected: ${connected.email}` : expired ? `Sign in again: ${expired.email}` : "Not connected";
	return <li className="rounded-lg border border-border bg-card p-4">
		<h2 className="font-title text-xl">ChatGPT</h2>
		<p className="break-words text-sm text-muted-foreground" role="status">{state}</p>
		{account.pending ? <>
			{account.url ? <>
				<SignInLink url={account.url} label="1. Open ChatGPT sign-in" />
				<p className="text-sm">2. After you approve, the phone shows a page that cannot load. This is expected. Copy the full address of that page. It starts with http://127.0.0.1.</p>
				<form className="my-3" onSubmit={(event) => { event.preventDefault(); void send({ provider: "chatgpt", op: "finish", address: address.trim() }).then(() => setAddress("")); }}>
					<label htmlFor="chatgpt-address" className="mb-2 block text-sm">3. Paste that address here</label>
					<input id="chatgpt-address" value={address} onChange={(event) => setAddress(event.target.value)} className={FIELD} inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="http://127.0.0.1…" />
					<button className={`${BUTTON} mt-3`} disabled={busy || !address.trim()}>Finish sign-in</button>
				</form>
			</> : <p className="my-3 text-sm">A sign-in is already open on the PC. Cancel it to start again here.</p>}
			<button type="button" className={BUTTON} disabled={busy} onClick={() => void send({ provider: "chatgpt", op: "cancel" })}>Cancel</button>
		</> : !connected && <button type="button" className={`${BUTTON} mt-3`} disabled={busy || !account.available} onClick={() => void send({ provider: "chatgpt", op: "login", ...(expired ? { id: expired.id } : {}) })}>{expired ? "Sign in again" : "Connect"}</button>}
		{account.error && !account.pending && <p role="alert" className="mt-3 text-sm text-error">{account.error}</p>}
	</li>;
}

function NativeCard({ account, busy, send }: { account: NativeAccount; busy: boolean; send: Send }) {
	const [value, setValue] = useState("");
	const { prompt, providerId: provider } = account;
	const field = `prompt-${provider}`;
	return <li className="rounded-lg border border-border bg-card p-4">
		<h2 className="font-title text-xl">{account.label}</h2>
		<p className="text-sm text-muted-foreground" role="status">{account.pending ? account.progress ?? "Starting sign-in…" : account.connected ? "Connected" : "Not connected"}</p>
		{account.pending ? <>
			{account.userCode && <p className="my-3">Your code: <code className="select-all font-mono text-xl">{account.userCode}</code></p>}
			{account.url && <SignInLink url={account.url} label={`Open ${account.label} sign-in`} />}
			{prompt && <form className="my-3" onSubmit={(event) => { event.preventDefault(); void send({ provider, op: "respond", attemptId: account.attemptId, promptId: prompt.id, value }).then(() => setValue("")); }}>
				<label htmlFor={field} className="mb-2 block text-sm">{prompt.message}</label>
				{prompt.type === "select"
					? <select id={field} value={value} onChange={(event) => setValue(event.target.value)} className={FIELD}><option value="" disabled>Select…</option>{prompt.options?.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}</select>
					: <input id={field} type={prompt.type === "secret" ? "password" : "text"} value={value} onChange={(event) => setValue(event.target.value)} className={FIELD} placeholder={prompt.placeholder} autoComplete="off" autoCapitalize="none" spellCheck={false} />}
				<button className={`${BUTTON} mt-3`} disabled={busy || (prompt.type === "select" && !value)}>Continue</button>
			</form>}
			<div><button type="button" className={BUTTON} disabled={busy} onClick={() => void send({ provider, op: "cancel" })}>Cancel</button></div>
		</> : !account.connected && <button type="button" className={`${BUTTON} mt-3`} disabled={busy || !account.available} onClick={() => void send({ provider, op: "login" })}>Connect</button>}
		{account.error && !account.pending && <p role="alert" className="mt-3 text-sm text-error">{account.error}</p>}
	</li>;
}

/** Phone sign-in. The PC keeps every token; this page only relays the provider's own sign-in steps. */
export function MobileAccounts() {
	const [accounts, setAccounts] = useState<Accounts | null>(null);
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const call = useCallback(async (command?: Record<string, unknown>) => {
		const res = await fetch("/mobile/accounts", {
			cache: "no-store", signal: AbortSignal.timeout(30_000),
			...(command ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(command) } : {}),
		});
		if (res.status === 401) { window.location.assign("/pair"); return; }
		const body = await res.json();
		if (!res.ok) throw new Error(body.error);
		setAccounts(body);
	}, []);
	const load = useCallback(() => call().then(() => setError(""), () => setError("Could not reach the PC. Keep it awake and start LearnHarness, then try again.")), [call]);
	const send: Send = async (command) => {
		setBusy(true);
		try { await call(command); setError(""); notifySettingsSaved("keys"); }
		catch (failure) { await load(); setError(failure instanceof Error && failure.message ? failure.message : "That did not work. Try again."); }
		finally { setBusy(false); }
	};
	useEffect(() => {
		void load();
		const visible = () => { if (!document.hidden) void load(); };
		document.addEventListener("visibilitychange", visible);
		return () => document.removeEventListener("visibilitychange", visible);
	}, [load]);
	const pending = !!accounts && (accounts.chatgpt.pending || accounts.native.some((entry) => entry.pending));
	useEffect(() => {
		if (!pending) return;
		// Keep the last message on screen: a poll reports status, it does not answer the learner's last action.
		const timer = setInterval(() => { if (!document.hidden) void call().catch(() => {}); }, 2000);
		return () => clearInterval(timer);
	}, [pending, call]);
	return <section className="h-full overflow-y-auto px-4 py-6">
		<div className="mx-auto max-w-2xl">
			<h1 className="font-title text-3xl">AI accounts</h1>
			<p className="my-3 text-muted-foreground">Sign in with your own subscription. The PC stores the connection and sends your lessons to the provider you connect. Your phone never keeps the credentials.</p>
			{error && <div role="alert" className="my-3"><p>{error}</p></div>}
			{!accounts && (error ? <button className={BUTTON} onClick={() => void load()}>Try again</button> : <p role="status">Loading accounts…</p>)}
			{accounts && <ul className="space-y-3">
				<ChatGPTCard account={accounts.chatgpt} busy={busy} send={send} />
				{accounts.native.map((entry) => <NativeCard key={entry.providerId} account={entry} busy={busy} send={send} />)}
			</ul>}
			<p className="mt-6 text-sm text-muted-foreground">After connecting, choose a model below the message box of a lesson. API keys and disconnecting an account stay on the PC, in Settings.</p>
		</div>
	</section>;
}
