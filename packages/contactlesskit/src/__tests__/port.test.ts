import { subscribeCameraPort, type PortLike } from "../index";

function fakePort() {
	let listener: ((e: { data: unknown }) => void) | undefined;
	const port: PortLike & { emit(data: unknown): void; started: boolean } = {
		started: false,
		addEventListener(_t, l) {
			listener = l;
		},
		removeEventListener() {
			listener = undefined;
		},
		start() {
			port.started = true;
		},
		emit(data) {
			listener?.({ data });
		},
	};
	return port;
}

const beat = { proto: "elata.camera/1", type: "beat", seq: 1, tMs: 1, ibiMs: 800, confidence: 1 };

describe("subscribeCameraPort", () => {
	it("starts the port and delivers typed messages to the matching handler", () => {
		const port = fakePort();
		const onBeat = jest.fn();
		const onLive = jest.fn();
		subscribeCameraPort(port, { beat: onBeat, live: onLive });
		port.emit(beat);
		expect(port.started).toBe(true);
		expect(onBeat).toHaveBeenCalledWith(beat);
		expect(onLive).not.toHaveBeenCalled();
	});

	it("ignores unknown messages and types without a handler", () => {
		const port = fakePort();
		const onBeat = jest.fn();
		subscribeCameraPort(port, { beat: onBeat });
		port.emit({ proto: "elata.camera/1", type: "from_the_future" });
		port.emit("junk");
		port.emit({ ...beat, type: "state", state: "ok" });
		expect(onBeat).not.toHaveBeenCalled();
	});

	it("keeps delivering after a handler throws", () => {
		const port = fakePort();
		const onBeat = jest.fn(() => {
			throw new Error("app bug");
		});
		subscribeCameraPort(port, { beat: onBeat });
		port.emit(beat);
		port.emit({ ...beat, seq: 2 });
		expect(onBeat).toHaveBeenCalledTimes(2);
	});

	it("stops after unsubscribe", () => {
		const port = fakePort();
		const onBeat = jest.fn();
		const stop = subscribeCameraPort(port, { beat: onBeat });
		stop();
		port.emit(beat);
		expect(onBeat).not.toHaveBeenCalled();
	});
});
