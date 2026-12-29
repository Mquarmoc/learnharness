import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const relay = fileURLToPath(new URL("../scripts/wsl-windows-relay.cjs", import.meta.url));
async function freePort() {
	const probe = net.createServer().listen(0, "127.0.0.1");
	await once(probe, "listening");
	const { port } = probe.address() as net.AddressInfo;
	probe.close(); await once(probe, "close");
	return port;
}

test("relay carries concurrent requests, bodies and open streams, and rejects an unknown pool client", async () => {
	const app = http.createServer(async (req, res) => {
		if (req.url === "/stream") { res.write("first\n"); return; }
		let body = ""; for await (const chunk of req) body += chunk;
		res.end(req.url + ":" + body.length);
	}).listen(0, "127.0.0.1");
	await once(app, "listening");
	const [listen, pool] = [await freePort(), await freePort()];
	const child = spawn(process.execPath, [relay, String(listen), String(pool), String((app.address() as net.AddressInfo).port), process.execPath], { stdio: "ignore" });
	const send = (path: string, body = "") => new Promise<string>((resolve, reject) => {
		const req = http.request({ host: "127.0.0.1", port: listen, path, method: "POST", agent: false }, (res) => {
			let data = ""; res.on("data", (chunk) => data += chunk); res.on("end", () => resolve(data));
		});
		req.on("error", reject); req.end(body);
	});
	try {
		for (let attempt = 0; ; attempt++) {
			try { assert.equal(await send("/up"), "/up:0"); break; } catch (error) { if (attempt > 50) throw error; await new Promise((resolve) => setTimeout(resolve, 100)); }
		}
		const intruder = net.connect(pool, "127.0.0.1");
		intruder.on("error", () => {});
		intruder.write("0".repeat(64));
		await once(intruder, "close");
		const stream = http.get({ host: "127.0.0.1", port: listen, path: "/stream", agent: false });
		const [response] = await once(stream, "response") as [http.IncomingMessage];
		assert.equal(String((await once(response, "data"))[0]), "first\n");
		const big = "x".repeat(2_000_000);
		assert.deepEqual(await Promise.all(Array.from({ length: 30 }, (_, i) => send("/r" + i, big))), Array.from({ length: 30 }, (_, i) => `/r${i}:2000000`));
		stream.destroy();
	} finally { child.kill(); app.closeAllConnections(); app.close(); }
});
