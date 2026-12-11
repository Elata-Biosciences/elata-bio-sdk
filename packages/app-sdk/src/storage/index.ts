// app-sdk/storage: an app's own records, one typed collection at a time.
//
// Layer: storage. May import: protocol, sessions, analytics.
//
// On the platform, records go through the host, which stores them on the
// person's device and, when the person turns sync on for the app, syncs them
// end-to-end encrypted. Outside the platform (local development, a standalone
// deploy) the same API stores them in this browser only. Either way the
// collection's data class comes from its manifest declaration; the app never
// picks one per write.
import {
	PROTOCOL_LIMITS,
	ProtocolError,
	RECORD_SCHEMA,
	isWithinRecordSize,
	publicDataIssues,
	validateRecordPut,
} from "../protocol/index";
import type {
	CollectionDeclarationV1,
	JsonValue,
	ListParams,
	ListResultV1,
	ProtocolClient,
	RecordPutV1,
	RecordV1,
} from "../protocol/index";

/** Where records live: the host over the port, or this browser. */
export interface StorageBackend {
	put(record: RecordPutV1): Promise<RecordV1>;
	get(collection: string, id: string): Promise<RecordV1 | null>;
	list(params: ListParams): Promise<ListResultV1>;
	delete(collection: string, id: string): Promise<boolean>;
	clear(collection: string): Promise<void>;
}

export function hostBackend(client: ProtocolClient): StorageBackend {
	return {
		put: (record) => client.request("records.put", { record }),
		get: async (collection, id) =>
			(await client.request("records.get", { collection, id })).record,
		list: (params) => client.request("records.list", params),
		delete: async (collection, id) =>
			(await client.request("records.delete", { collection, id })).deleted,
		clear: async (collection) => {
			await client.request("records.clear", { collection });
		},
	};
}

/** The parts of `Storage` (`localStorage`) the local backend uses. */
export interface KeyValueStore {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
}

export interface LocalBackendOptions {
	/** Persist here (normally `localStorage`); without it records last until the page closes. */
	store?: KeyValueStore | null;
	/** Separates apps sharing one origin. */
	namespace?: string;
	now?: () => number;
}

/**
 * Records in this browser only, under the same rules the host applies:
 * idempotent ids, the size limit, and no health data in the public class.
 */
export function localBackend(
	options: LocalBackendOptions = {},
): StorageBackend {
	const key = `elata-app-sdk:${options.namespace ?? "app"}`;
	const now = options.now ?? (() => Date.now());
	let lastMs = 0;
	const rows = new Map<string, RecordV1>();
	try {
		const saved = options.store?.getItem(key);
		if (saved)
			for (const r of JSON.parse(saved) as RecordV1[])
				rows.set(`${r.collection}\u0000${r.id}`, r);
	} catch {
		// A damaged or unreadable copy starts empty rather than failing the app.
	}
	const save = () => {
		try {
			options.store?.setItem(key, JSON.stringify([...rows.values()]));
		} catch {
			// Storage full or blocked: the records stay in memory for this page.
		}
	};
	const ordered = (collection: string) =>
		[...rows.values()]
			.filter((r) => r.collection === collection)
			.sort((a, b) => a.updatedAtMs - b.updatedAtMs);

	return {
		async put(record) {
			const checked = validateRecordPut(record);
			if (!checked.ok)
				throw new ProtocolError("invalid_message", checked.issues.join("; "));
			if (!isWithinRecordSize(record.data))
				throw new ProtocolError("payload_too_large");
			if (
				record.dataClass === "public" &&
				publicDataIssues(record.data).length > 0
			)
				throw new ProtocolError("class_not_allowed");
			lastMs = Math.max(lastMs + 1, now());
			const stored: RecordV1 = {
				schema: RECORD_SCHEMA,
				collection: record.collection,
				id: record.id,
				dataClass: record.dataClass,
				data: structuredClone(record.data),
				updatedAtMs: lastMs,
			};
			rows.set(`${record.collection}\u0000${record.id}`, stored);
			save();
			return structuredClone(stored);
		},
		async get(collection, id) {
			const r = rows.get(`${collection}\u0000${id}`);
			return r ? structuredClone(r) : null;
		},
		async list({ collection, since, limit, cursor }) {
			const all = ordered(collection).filter(
				(r) => since === undefined || r.updatedAtMs >= since,
			);
			const start = cursor ? Number.parseInt(cursor, 10) || 0 : 0;
			const size = limit ?? PROTOCOL_LIMITS.defaultListLimit;
			return {
				records: all.slice(start, start + size).map((r) => structuredClone(r)),
				cursor: start + size < all.length ? String(start + size) : null,
			};
		},
		async delete(collection, id) {
			const deleted = rows.delete(`${collection}\u0000${id}`);
			if (deleted) save();
			return deleted;
		},
		async clear(collection) {
			for (const r of ordered(collection))
				rows.delete(`${collection}\u0000${r.id}`);
			save();
		},
	};
}

export interface StoredItem<T extends JsonValue> {
	id: string;
	data: T;
	updatedAtMs: number;
}

export interface Collection<T extends JsonValue = JsonValue> {
	readonly name: string;
	readonly declaration: CollectionDeclarationV1;
	/** Stores (or replaces) the record with this id. */
	put(id: string, data: T): Promise<StoredItem<T>>;
	get(id: string): Promise<T | null>;
	/** True when there was a record to delete. */
	delete(id: string): Promise<boolean>;
	clear(): Promise<void>;
	/** Every record, oldest change first; `since` keeps changes at or after that time. */
	list(options?: { since?: number }): AsyncIterable<StoredItem<T>>;
	all(options?: { since?: number }): Promise<StoredItem<T>[]>;
}

export interface AppStorage {
	/** The collections the app may use, as declared in its manifest. */
	readonly collections: readonly CollectionDeclarationV1[];
	/** One declared collection; throws `scope_denied` for any other name. */
	collection<T extends JsonValue = JsonValue>(name: string): Collection<T>;
}

export function createAppStorage(
	backend: StorageBackend,
	declarations: readonly CollectionDeclarationV1[],
): AppStorage {
	const item = <T extends JsonValue>(r: RecordV1): StoredItem<T> => ({
		id: r.id,
		data: r.data as T,
		updatedAtMs: r.updatedAtMs,
	});
	return {
		collections: declarations.map((d) => ({ ...d })),
		collection<T extends JsonValue = JsonValue>(name: string): Collection<T> {
			const declaration = declarations.find((d) => d.name === name);
			if (!declaration)
				throw new ProtocolError(
					"scope_denied",
					`collection ${name} is not declared in the manifest`,
				);
			async function* list(options: { since?: number } = {}) {
				let cursor: string | undefined;
				do {
					const params: ListParams = {
						collection: name,
						limit: PROTOCOL_LIMITS.maxListLimit,
					};
					if (options.since !== undefined) params.since = options.since;
					if (cursor) params.cursor = cursor;
					const page = await backend.list(params);
					for (const r of page.records) yield item<T>(r);
					cursor = page.cursor ?? undefined;
				} while (cursor);
			}
			return {
				name,
				declaration: { ...declaration },
				put: async (id, data) =>
					item<T>(
						await backend.put({
							collection: name,
							id,
							dataClass: declaration.dataClass,
							data,
						}),
					),
				get: async (id) => {
					const r = await backend.get(name, id);
					return r ? (r.data as T) : null;
				},
				delete: (id) => backend.delete(name, id),
				clear: () => backend.clear(name),
				list,
				async all(options) {
					const out: StoredItem<T>[] = [];
					for await (const r of list(options)) out.push(r);
					return out;
				},
			};
		},
	};
}
