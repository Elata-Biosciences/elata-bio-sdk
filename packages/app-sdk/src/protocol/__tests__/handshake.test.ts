import {
	APP_INIT_MESSAGE_KIND,
	PROTOCOL_VERSIONS,
	ProtocolError,
	captureAppInitPort,
	postAppInit,
} from "../index";
import type { HandshakeMessageTarget } from "../index";

function fakeWindow() {
	const listeners = new Set<(event: MessageEvent) => void>();
	const target: HandshakeMessageTarget = {
		addEventListener: (_type, listener) => listeners.add(listener),
		removeEventListener: (_type, listener) => listeners.delete(listener),
	};
	const dispatch = (data: unknown, ports: MessagePort[] = []) => {
		for (const listener of [...listeners]) {
			listener({ data, ports } as unknown as MessageEvent);
		}
	};
	return { target, dispatch, listenerCount: () => listeners.size };
}

describe("handshake", () => {
	it("hands the client the port the host transferred", async () => {
		const win = fakeWindow();
		const capture = captureAppInitPort({ target: win.target, timeoutMs: 1000 });
		const { port1 } = postAppInit((message, transfer) =>
			win.dispatch(message, transfer as MessagePort[]),
		);
		const port = await capture;
		const received = new Promise((resolve) => {
			port1.onmessage = (event) => resolve(event.data);
		});
		port.postMessage("ping");
		await expect(received).resolves.toBe("ping");
		expect(win.listenerCount()).toBe(0);
		port.close();
		port1.close();
	});

	it("offers the versions this package speaks", () => {
		let posted: unknown;
		const { port1 } = postAppInit((message) => {
			posted = message;
		});
		expect(posted).toEqual({
			kind: APP_INIT_MESSAGE_KIND,
			protocol: "elata.app",
			versions: [...PROTOCOL_VERSIONS],
		});
		port1.close();
	});

	it("ignores other traffic and inits without a port", async () => {
		const win = fakeWindow();
		const capture = captureAppInitPort({ target: win.target, timeoutMs: 1000 });
		win.dispatch({ hello: "world" });
		win.dispatch({ kind: APP_INIT_MESSAGE_KIND, protocol: "elata.app", versions: [1] });
		const channel = new MessageChannel();
		win.dispatch(
			{ kind: APP_INIT_MESSAGE_KIND, protocol: "elata.app", versions: [1] },
			[channel.port2],
		);
		await expect(capture).resolves.toBe(channel.port2);
		channel.port1.close();
	});

	it("keeps the first init and ignores later ones", async () => {
		const win = fakeWindow();
		const capture = captureAppInitPort({ target: win.target, timeoutMs: 1000 });
		const first = new MessageChannel();
		const second = new MessageChannel();
		const init = { kind: APP_INIT_MESSAGE_KIND, protocol: "elata.app", versions: [1] };
		win.dispatch(init, [first.port2]);
		win.dispatch(init, [second.port2]);
		await expect(capture).resolves.toBe(first.port2);
		first.port1.close();
		second.port1.close();
	});

	it("rejects with protocol_mismatch when no version is shared", async () => {
		const win = fakeWindow();
		const capture = captureAppInitPort({ target: win.target, timeoutMs: 1000 });
		const channel = new MessageChannel();
		win.dispatch(
			{ kind: APP_INIT_MESSAGE_KIND, protocol: "elata.app", versions: [99] },
			[channel.port2],
		);
		await expect(capture).rejects.toMatchObject({ code: "protocol_mismatch" });
		channel.port1.close();
	});

	it("times out with handshake_timeout", async () => {
		const win = fakeWindow();
		let fire: (() => void) | undefined;
		const capture = captureAppInitPort({
			target: win.target,
			timeoutMs: 50,
			setTimeoutFn: (callback) => {
				fire = callback;
				return 1;
			},
			clearTimeoutFn: () => {},
		});
		fire?.();
		await expect(capture).rejects.toBeInstanceOf(ProtocolError);
		await expect(capture).rejects.toMatchObject({ code: "handshake_timeout" });
		expect(win.listenerCount()).toBe(0);
	});
});
