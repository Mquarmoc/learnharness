"use strict";
// Reaches a Windows loopback listener from WSL without starting a Windows process per connection.
// WSL side:      node wsl-windows-relay.cjs <listen> <pool port> <windows port> <windows node.exe>
// Windows side:  started by the WSL side with "dial"; it keeps a few ready connections open to WSL.
const net = require("node:net");
const POOL = 8;
const quiet = (socket) => socket.on("error", () => socket.destroy());

function join(a, b) {
	a.on("close", () => b.destroy());
	b.on("close", () => a.destroy());
	a.pipe(b).pipe(a);
}

function dial(poolPort, target) {
	process.stdin.setEncoding("utf8");
	process.stdin.once("data", (line) => {
		const secret = line.trim();
		const open = () => {
			const ready = net.connect({ host: "127.0.0.1", port: poolPort, noDelay: true, keepAlive: true, allowHalfOpen: true });
			let used = false;
			quiet(ready);
			ready.on("connect", () => ready.write(secret));
			ready.once("data", (first) => {
				used = true;
				open();
				ready.pause();
				const app = net.connect({ host: "127.0.0.1", port: target, noDelay: true, allowHalfOpen: true });
				quiet(app);
				app.write(first);
				join(ready, app);
			});
			ready.on("close", () => { if (!used) setTimeout(open, 500); });
		};
		for (let i = 0; i < POOL; i++) open();
	});
	process.stdin.on("end", () => process.exit(0));
}

function serve(listen, poolPort, target, windowsNode) {
	const { spawn } = require("node:child_process");
	const { randomBytes, timingSafeEqual } = require("node:crypto");
	const path = require("node:path");
	// Other local programs can reach the pool port. Only the process given this secret may carry phone traffic.
	const secret = Buffer.from(randomBytes(32).toString("hex"));
	const ready = [], waiting = [];
	const pair = () => {
		while (ready.length && waiting.length) {
			const phone = waiting.shift();
			if (phone.destroyed) continue;
			clearTimeout(phone.deadline);
			join(phone, ready.shift());
		}
	};
	net.createServer({ allowHalfOpen: true, noDelay: true, keepAlive: true, pauseOnConnect: true }, (phone) => {
		quiet(phone);
		phone.deadline = setTimeout(() => phone.destroy(), 10_000);
		phone.on("close", () => clearTimeout(phone.deadline));
		waiting.push(phone);
		pair();
	}).listen(listen, "127.0.0.1");
	net.createServer({ allowHalfOpen: true, noDelay: true, keepAlive: true }, (agent) => {
		quiet(agent);
		let seen = Buffer.alloc(0);
		const deadline = setTimeout(() => agent.destroy(), 5000);
		agent.on("close", () => { clearTimeout(deadline); const at = ready.indexOf(agent); if (at >= 0) ready.splice(at, 1); });
		const check = (chunk) => {
			seen = Buffer.concat([seen, chunk]);
			if (seen.length < secret.length) return;
			agent.off("data", check);
			clearTimeout(deadline);
			if (seen.length !== secret.length || !timingSafeEqual(seen, secret)) return agent.destroy();
			agent.pause();
			ready.push(agent);
			pair();
		};
		agent.on("data", check);
	}).listen(poolPort, "127.0.0.1", () => {
		const child = spawn(windowsNode, [path.basename(__filename), "dial", String(poolPort), String(target)], { cwd: __dirname, stdio: ["pipe", "ignore", "inherit"] });
		child.stdin.on("error", () => {});
		child.stdin.write(secret + "\n");
		// systemd starts both sides again.
		child.on("error", () => process.exit(1));
		child.on("exit", () => process.exit(1));
	});
	let empty = 0;
	setInterval(() => {
		empty = ready.length ? 0 : empty + 1;
		if (empty >= 6) { console.error("No connection from Windows for a minute; restarting"); process.exit(1); }
	}, 10_000);
}

const args = process.argv.slice(2);
if (args[0] === "dial") dial(Number(args[1]), Number(args[2]));
else if (args.length === 4) serve(Number(args[0]), Number(args[1]), Number(args[2]), args[3]);
else { console.error("Usage: wsl-windows-relay.cjs <listen> <pool port> <windows port> <windows node.exe>"); process.exit(2); }
