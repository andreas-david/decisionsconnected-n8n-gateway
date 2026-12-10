import type {
	IDataObject,
	IExecuteFunctions,
	IHookFunctions,
	IHttpRequestMethods,
	ILoadOptionsFunctions,
	INodeListSearchResult,
	IPollFunctions,
} from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

export type ApiContext =
	| IExecuteFunctions
	| ILoadOptionsFunctions
	| IPollFunctions
	| IHookFunctions;

export type Opt = { key: string; title: string; accepted: boolean; votes?: number };

export type Card = {
	key: string;
	title: string;
	status: string;
	acceptedOption: string | null;
	options: Opt[];
	needsReview?: boolean;
	changeRequested?: boolean;
	affectedByChange?: boolean;
	url?: string;
	[k: string]: unknown;
};

export class ApiError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
	) {
		super(`${status} ${code}`);
	}
}

/** Calls the DecisionsConnected API with the credential of the node. Errors become ApiError with status and code. */
export async function api(
	ctx: ApiContext,
	method: IHttpRequestMethods,
	path: string,
	qs?: IDataObject,
	body?: IDataObject,
): Promise<IDataObject> {
	const cred = await ctx.getCredentials('decisionsConnectedApi');
	const base = String(cred.baseUrl || 'https://api.decisionsconnected.com').replace(/\/+$/, '');
	const res = (await ctx.helpers.httpRequestWithAuthentication.call(ctx, 'decisionsConnectedApi', {
		method,
		url: base + path,
		qs,
		body,
		json: true,
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
	})) as { statusCode: number; body: IDataObject };
	if (res.statusCode >= 400) {
		throw new ApiError(res.statusCode, String(res.body?.error ?? ''));
	}
	return res.body;
}

/** A readable message for the user, never containing the key. */
export function friendly(e: unknown, key?: string): string {
	if (!(e instanceof ApiError)) {
		return String((e as Error)?.message ?? 'Request failed').replace(/dct_[a-z0-9]+/gi, '[key]');
	}
	if (e.status === 401) return 'The API key is wrong or has been revoked';
	if (e.status === 403) {
		return 'The API key does not have the right for this (for example drafts or comments)';
	}
	if (e.status === 404) return key ? `Decision ${key} was not found` : 'Not found';
	if (e.status === 429) return 'Rate limit reached, try again later';
	if (e.status === 503 && e.code === 'scan_pending') {
		return 'The texts of this project are still being checked for pseudonymisation. Try again in a few minutes';
	}
	if (e.status >= 500) return 'DecisionsConnected is not available right now, try again later';
	return `DecisionsConnected refused the request (${e.code || e.status})`;
}

/** Calls the API and turns failures into a NodeOperationError with a readable message. */
export async function apiOrThrow(
	ctx: IExecuteFunctions | ILoadOptionsFunctions | IPollFunctions,
	method: IHttpRequestMethods,
	path: string,
	qs?: IDataObject,
	body?: IDataObject,
	key?: string,
): Promise<IDataObject> {
	try {
		return await api(ctx, method, path, qs, body);
	} catch (e) {
		throw new NodeOperationError(ctx.getNode(), friendly(e, key));
	}
}

/** Short stable hash (FNV-1a) so keys stay below the 100 characters the API accepts for idempotency keys. */
export function shortHash(text: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 0x01000193) >>> 0;
	}
	return h.toString(16);
}

/** Search for the "From List" mode of a decision field. `encode` decides what is stored as the value. */
export async function searchDecisions(
	ctx: ILoadOptionsFunctions,
	filter: string | undefined,
	encode: (d: Card) => string,
): Promise<INodeListSearchResult> {
	const r = (await apiOrThrow(ctx, 'GET', '/v1/decisions', { limit: 500 })) as unknown as {
		decisions: Card[];
	};
	const f = (filter ?? '').toLowerCase();
	const results = (r.decisions ?? [])
		.filter((d) => !f || d.title.toLowerCase().includes(f))
		.map((d) => ({ name: `${d.title} (${d.status})`, value: encode(d), url: d.url }));
	return { results };
}
