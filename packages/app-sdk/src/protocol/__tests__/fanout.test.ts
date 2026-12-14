import { createEventFanout } from "../client";

type Ev = { id: number };

function setup() {
	const released: Ev[] = [];
	const fanout = createEventFanout<Ev>((event) => released.push(event));
	return { released, fanout };
}

describe("createEventFanout ownership", () => {
	it("releases an event when no listener is registered after the first has gone", () => {
		const { released, fanout } = setup();
		const off = fanout.subscribe(() => undefined);
		off();
		fanout.push({ id: 1 });
		expect(released).toEqual([{ id: 1 }]);
	});

	it("keeps an event a listener took, whether it returns true or nothing", () => {
		const { released, fanout } = setup();
		fanout.subscribe(() => true);
		fanout.subscribe(() => undefined);
		fanout.push({ id: 1 });
		expect(released).toEqual([]);
	});

	it("releases an event once when every listener declines it", () => {
		const { released, fanout } = setup();
		fanout.subscribe(() => false);
		fanout.subscribe(() => false);
		fanout.push({ id: 1 });
		expect(released).toEqual([{ id: 1 }]);
	});

	it("keeps an event when one listener declines and another takes it", () => {
		const { released, fanout } = setup();
		fanout.subscribe(() => false);
		fanout.subscribe(() => undefined);
		fanout.push({ id: 1 });
		expect(released).toEqual([]);
	});

	it("counts a listener that throws as having taken the event", () => {
		const { released, fanout } = setup();
		fanout.subscribe(() => {
			throw new Error("app bug");
		});
		fanout.push({ id: 1 });
		expect(released).toEqual([]);
	});

	it("releases a buffered event the first listener declines", () => {
		const { released, fanout } = setup();
		fanout.push({ id: 1 });
		fanout.subscribe(() => false);
		expect(released).toEqual([{ id: 1 }]);
	});
});
