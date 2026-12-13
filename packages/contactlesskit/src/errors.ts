/**
 * The error this package raises. Its `code` uses the same words as the app
 * protocol's error codes (`permission_denied`, `device_unavailable`, ...), so an
 * app can handle a refusal from the host and one from a session alike. Errors
 * the host answers to a request keep their own class and code.
 */
export class ContactlessError extends Error {
	readonly code: string;
	/** A short token that says more, such as `prompt_timeout` or `in_use`. */
	readonly detail?: string;

	constructor(code: string, message?: string, detail?: string) {
		super(message ?? `contactless error: ${code}`);
		this.name = "ContactlessError";
		this.code = code;
		if (detail !== undefined) this.detail = detail;
	}
}
