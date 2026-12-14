/** Error codes a host may send, and the client-side error type. */

export const PROTOCOL_ERROR_CODES = Object.freeze([
	/** The frame or its params do not match the contract. */
	"invalid_message",
	/** No shared protocol version, or a request at another version. */
	"protocol_mismatch",
	/** A request arrived before a successful hello. */
	"not_ready",
	/** The op is not part of the negotiated version. */
	"unknown_op",
	/** The manifest does not grant this scope or declare this collection. */
	"scope_denied",
	/** The data class does not match the collection's declaration. */
	"class_not_allowed",
	/** The person has not given the consent this op needs. */
	"consent_required",
	/** Cross-device sync is off for this app. */
	"sync_not_enabled",
	/** The named thing does not exist where existence is required. */
	"not_found",
	"payload_too_large",
	"quota_exceeded",
	"rate_limited",
	"storage_unavailable",
	/**
	 * The host knows the op but does not offer it here. Device ops use
	 * `capability_unsupported` instead.
	 */
	"not_supported",
	/** The person, or an admin, refused a sensor grant (see `detail` for why). */
	"permission_denied",
	/** The person took a sensor grant back; it stays refused until granted again. */
	"permission_revoked",
	/** The sensor is missing, not found, or in use elsewhere (`detail`: `in_use`). */
	"device_unavailable",
	/**
	 * This host or browser cannot give the capability to apps (`detail`:
	 * `disabled` when an admin turned it off). For `devices.*` and
	 * `catalog.list` only; every other op answers `not_supported`.
	 */
	"capability_unsupported",
	"internal",
] as const);

export type ProtocolErrorCode = (typeof PROTOCOL_ERROR_CODES)[number];

/** Failures raised on the client only; a host never sends these. */
export type ClientOnlyErrorCode =
	| "handshake_timeout"
	| "timeout"
	| "disposed"
	| "transport";

export type ProtocolClientErrorCode = ProtocolErrorCode | ClientOnlyErrorCode;

/** Errors a client may retry with the same request. */
export const RETRYABLE_PROTOCOL_ERROR_CODES: ReadonlySet<ProtocolErrorCode> =
	new Set<ProtocolErrorCode>([
		"internal",
		"storage_unavailable",
		"rate_limited",
	]);

const CODES: ReadonlySet<string> = new Set(PROTOCOL_ERROR_CODES);

export function isProtocolErrorCode(
	value: unknown,
): value is ProtocolErrorCode {
	return typeof value === "string" && CODES.has(value);
}

export function isRetryableProtocolError(
	code: ProtocolClientErrorCode,
): boolean {
	return RETRYABLE_PROTOCOL_ERROR_CODES.has(code as ProtocolErrorCode);
}

/** The error body a host sends. `message` is for developers, never for people. */
export interface ProtocolErrorBody {
	code: ProtocolErrorCode;
	message?: string;
	/**
	 * A short token that says more about `code`, such as `prompt_timeout`,
	 * `in_use` or `disabled`. Open vocabulary: treat an unknown token as absent.
	 */
	detail?: string;
}

/** Longest `detail` token a host may send. */
export const MAX_ERROR_DETAIL_LENGTH = 64;

export class ProtocolError extends Error {
	readonly code: ProtocolClientErrorCode;
	readonly retryable: boolean;
	/** The host's `detail` token, when it sent one. */
	readonly detail?: string;

	constructor(
		code: ProtocolClientErrorCode,
		message?: string,
		detail?: string,
	) {
		super(message ?? `app protocol error: ${code}`);
		this.name = "ProtocolError";
		this.code = code;
		this.retryable = isRetryableProtocolError(code);
		if (detail !== undefined) this.detail = detail;
	}
}
