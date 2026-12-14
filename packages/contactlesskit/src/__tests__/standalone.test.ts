import { receiveStandalonePort } from "../index";

function fakeTarget() {
	let listener: ((e: never) => void) | null = null;
	return {
		target: {
			addEventListener: (_: string, fn: (e: never) => void) => {
				listener = fn;
			},
			removeEventListener: () => {
				listener = null;
			},
		},
		deliver: (event: Record<string, unknown>) => listener?.(event as never),
		get listening() {
			return listener !== null;
		},
	};
}

const port = {} as MessagePort;
const msg = { type: "elata.contactless:port" };

describe("receiveStandalonePort", () => {
	it("takes the port from the host's origin", async () => {
		const t = fakeTarget();
		const got = receiveStandalonePort({
			target: t.target,
			hostOrigin: "https://host.example",
		});
		t.deliver({ data: msg, origin: "https://host.example", ports: [port] });
		await expect(got).resolves.toBe(port);
		expect(t.listening).toBe(false);
	});

	it("ignores another origin, another source, another type and a missing port", async () => {
		const t = fakeTarget();
		const parent = {};
		const got = receiveStandalonePort({
			target: t.target,
			hostOrigin: "https://host.example",
			source: parent,
			timeoutMs: 50,
		});
		t.deliver({ data: msg, origin: "https://evil.example", source: parent, ports: [port] });
		t.deliver({ data: msg, origin: "https://host.example", source: {}, ports: [port] });
		t.deliver({ data: { type: "other" }, origin: "https://host.example", source: parent, ports: [port] });
		t.deliver({ data: msg, origin: "https://host.example", source: parent, ports: [] });
		await expect(got).rejects.toMatchObject({ code: "handshake_timeout" });
		expect(t.listening).toBe(false);
	});

	it("refuses a wildcard, empty or opaque (\"null\") origin", async () => {
		const t = fakeTarget();
		for (const hostOrigin of ["*", "", "null"]) {
			await expect(
				receiveStandalonePort({ target: t.target, hostOrigin }),
			).rejects.toMatchObject({ code: "invalid_message" });
		}
		expect(t.listening).toBe(false);
	});
});
