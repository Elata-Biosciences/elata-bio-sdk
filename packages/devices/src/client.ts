import type {
	DeviceChannel,
	DevicesOpenParams,
} from "@elata-biosciences/app-sdk";
import {
	openPortSession,
	type DeviceStateInfo,
	type ObservedAt,
	type PortInfo,
} from "@elata-biosciences/contactlesskit/core";
import { DevicesError } from "./errors";
import { parseDevicesMessage } from "./parse";
import {
	DEVICES_CAPABILITIES,
	DEVICES_PROTOCOL,
	type DevicesCapability,
	type DevicesMessage,
	type DevicesMessageType,
} from "./protocol";

export type { DeviceStateInfo, ObservedAt, PortInfo };
export { observedAtFor } from "@elata-biosciences/contactlesskit/core";

const KIT_NAME = DEVICES_PROTOCOL.split("/")[0];
const KIT_VERSION = Number(DEVICES_PROTOCOL.split("/")[1]);

export interface OpenDeviceOptions {
	capability: DevicesCapability;
	/**
	 * Catalog grant groups the app wants whole (`headband.eeg`, ...). They are
	 * the groups its manifest `sensors` entry declares. Give this, `metrics`,
	 * or both.
	 */
	groups?: readonly string[];
	/** Catalog metric ids the app wants, granted one by one. */
	metrics?: readonly string[];
	/** What the app is doing, for the host's indicator (`spot` or `monitor`). */
	intent?: string;
	/** How long the app expects to run, in seconds; the host may cap it. */
	durationS?: number;
	/** Small plain values; the host ignores a hint it does not know. */
	hints?: Readonly<Record<string, string | number | boolean>>;
}

export interface DeviceHandle {
	readonly capability: DevicesCapability;
	/**
	 * The latest device state: the host's immediate answer (`prompt` or
	 * `acquiring`), then its events. `acquiring` may last as long as the
	 * person needs: after a page load the host waits for a click on Connect in
	 * its own sheet before the browser lets it pair the device again.
	 */
	readonly deviceState: string;
	/** The open port, or null before it arrives and after it closes. */
	readonly port: PortInfo | null;
	/**
	 * Resolves when the host delivers the port. It has no timeout. Rejects with
	 * a `DevicesError` when the person denies, the device is unavailable, the
	 * device stops or the grant is revoked before it opens, or when the handle
	 * is closed first.
	 */
	readonly ready: Promise<PortInfo>;
	/** Handle one message type of the port; returns the unsubscribe. */
	on<K extends DevicesMessageType>(
		type: K,
		handler: (message: Extract<DevicesMessage, { type: K }>) => void,
	): () => void;
	/** Every device state the host reports for this capability. */
	onDeviceState(listener: (state: DeviceStateInfo) => void): () => void;
	/** Epoch times for a window on the current port; null without a port clock. */
	observedAt(tMs: number, windowMs?: number): ObservedAt | null;
	/** Closes the port. The host sees the port close and stops the device. */
	close(): void;
}

/**
 * Ask the host for a headband or body-sensor port and handle what it sends.
 *
 * It calls `devices.open` and returns once the host has answered; the answer
 * never waits for the person. The port arrives later with `devices.opened`:
 * wait for `handle.ready`, or register handlers with `handle.on` and they
 * start receiving when it does. If the host opens the capability again, the
 * new port replaces the old one.
 *
 * The host's refusals to the request itself (`scope_denied`,
 * `permission_revoked`, `capability_unsupported` on a browser without Web
 * Bluetooth, ...) reject this call with the host's own error. Refusals that
 * come as events reject `handle.ready`.
 */
export async function openDevice(
	channel: DeviceChannel,
	options: OpenDeviceOptions,
): Promise<DeviceHandle> {
	if (
		!(DEVICES_CAPABILITIES as readonly unknown[]).includes(options.capability)
	) {
		throw new DevicesError(
			"invalid_argument",
			`capability must be one of ${DEVICES_CAPABILITIES.join(", ")}`,
		);
	}
	if (options.metrics === undefined && options.groups === undefined) {
		throw new DevicesError("invalid_argument", "name groups, metrics, or both");
	}
	for (const [name, list] of [
		["groups", options.groups],
		["metrics", options.metrics],
	] as const) {
		if (list === undefined) continue;
		if (
			!Array.isArray(list) ||
			list.length === 0 ||
			!list.every((id) => typeof id === "string" && id.length > 0)
		) {
			throw new DevicesError(
				"invalid_argument",
				`${name} must be a non-empty list of ids`,
			);
		}
	}
	const request: DevicesOpenParams = { capability: options.capability };
	if (options.groups !== undefined) request.groups = [...options.groups];
	if (options.metrics !== undefined) request.metrics = [...options.metrics];
	if (options.intent !== undefined) request.intent = options.intent;
	if (options.durationS !== undefined) request.durationS = options.durationS;
	if (options.hints !== undefined) request.hints = { ...options.hints };
	const session = await openPortSession<DevicesMessage>(channel, request, {
		kitProtocol: { name: KIT_NAME, version: KIT_VERSION },
		parse: parseDevicesMessage,
		error: (code, message, detail) => new DevicesError(code, message, detail),
	});
	return session as unknown as DeviceHandle;
}

export interface DevicesClient {
	/** See {@link openDevice}. */
	open(options: OpenDeviceOptions): Promise<DeviceHandle>;
}

/**
 * The devices client over an app's device channel, so an app writes
 * `devices.open({...})`:
 *
 * ```ts
 * const devices = createDevicesClient(app.devices);
 * const headband = await devices.open({
 *   capability: "headband",
 *   groups: ["headband.eeg"],
 *   intent: "monitor",
 * });
 * headband.on("metric", (m) => draw(m.metricId, m.channel, m.value));
 * ```
 */
export function createDevicesClient(channel: DeviceChannel): DevicesClient {
	return { open: (options) => openDevice(channel, options) };
}
