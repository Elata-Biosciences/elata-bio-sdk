// app-sdk/dev: a local host for building apps without the Elata platform.
//
// Layer: dev. May import: every other layer.
//
//   // In a host page that frames the app:
//   const host = await startDevHost({ manifest, frame: iframe });
//
//   // Or in a test, or a single-page demo:
//   const app = await connectDev({ manifest });
//
// The dev host enforces the platform broker's rules and passes the protocol
// conformance suite. It keeps records in memory and never syncs.
import { platformApp } from "../index";
import type { ElataApp } from "../index";
import {
	createProtocolClient,
	postAppInit,
	portTransport,
	validateManifest,
} from "../protocol/index";
import type {
	ReservedScope,
	AppInitMessage,
	AppManifestV1,
	ConformanceTransport,
	SyncStatusV1,
} from "../protocol/index";
import { createDevTarget } from "./host";
import type { DevDevicesOptions, DevTarget } from "./host";

export { createDevTarget } from "./host";
export type {
	DevDeviceSession,
	DevDevicesOptions,
	DevHostFaults,
	DevTarget,
	DevTargetOptions,
} from "./host";

/** Anything the init can be posted to: an iframe's window, or this window. */
export interface InitReceiver {
	postMessage(
		message: unknown,
		targetOrigin: string,
		transfer?: Transferable[],
	): void;
}

export interface DevHostOptions {
	/** The app's manifest, checked with the platform's validator first. */
	manifest: AppManifestV1;
	/** An app id; default `dev-app`. Two apps with different ids cannot see each other's records. */
	appId?: string;
	/** The app frame (or its window). Default: this window, for an app on the same page. */
	frame?: { contentWindow: InitReceiver | null } | InitReceiver;
	/** Share one host between several apps or reloads. */
	target?: DevTarget;
	/** The sync state to report. Default `unavailable`. */
	sync?: SyncStatusV1;
	/** Simulate the host's sensors (`devices.open`, `catalog.list`). Default: none offered. */
	devices?: DevDevicesOptions;
	/**
	 * Reserved scopes (the sensor scopes, `wearables.read`) this dev host serves,
	 * so an app can be built against a sensor before the platform host ships it.
	 * Default: none, so the manifest check matches the platform's.
	 */
	enableReserved?: readonly ReservedScope[];
}

export interface DevHost {
	readonly target: DevTarget;
	/** Closes the port; the app's next request fails. */
	stop(): void;
}

function checkedManifest(
	manifest: AppManifestV1,
	enableReserved?: readonly ReservedScope[],
): AppManifestV1 {
	const checked = validateManifest(manifest, { enableReserved });
	if (!checked.ok)
		throw new Error(`app manifest is not valid: ${checked.issues.join("; ")}`);
	return checked.value;
}

/** Bridges one app connection of the target to a fresh MessageChannel. */
async function open(
	target: DevTarget,
	manifest: AppManifestV1,
	appId: string,
): Promise<{ channel: MessageChannel; transport: ConformanceTransport }> {
	const transport = await target.connect({ manifest, appId });
	const channel = new MessageChannel();
	channel.port1.onmessage = (event: MessageEvent) => transport.send(event.data);
	transport.receive((frame, ports) =>
		channel.port1.postMessage(frame, ports ? [...ports] : []),
	);
	return { channel, transport };
}

/** Serves an app frame (or this page) from an in-memory host. */
export async function startDevHost(options: DevHostOptions): Promise<DevHost> {
	const manifest = checkedManifest(options.manifest, options.enableReserved);
	const target =
		options.target ??
		createDevTarget({ sync: options.sync, devices: options.devices });
	const { channel, transport } = await open(
		target,
		manifest,
		options.appId ?? "dev-app",
	);
	const frame = options.frame;
	const receiver: InitReceiver | null =
		frame === undefined
			? (globalThis as unknown as { window: InitReceiver }).window
			: "contentWindow" in frame
				? frame.contentWindow
				: frame;
	if (!receiver)
		throw new Error(
			"the app frame has no window yet; start the host after it loads",
		);
	postAppInit(
		(message: AppInitMessage, transfer) =>
			receiver.postMessage(message, "*", transfer),
		channel,
	);
	return {
		target,
		stop() {
			transport.close();
			channel.port1.close();
		},
	};
}

/** An `ElataApp` connected straight to an in-memory host, without frames or a handshake. */
export async function connectDev(
	options: Omit<DevHostOptions, "frame">,
): Promise<ElataApp & { readonly target: DevTarget }> {
	const manifest = checkedManifest(options.manifest, options.enableReserved);
	const target =
		options.target ??
		createDevTarget({ sync: options.sync, devices: options.devices });
	const { channel } = await open(target, manifest, options.appId ?? "dev-app");
	const app = await platformApp(
		createProtocolClient(portTransport(channel.port2)),
	);
	return Object.assign(app, { target });
}
